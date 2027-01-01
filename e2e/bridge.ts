/**
 * A Playwright worker's bridge to the real backend.
 *
 * With `AGARIC_E2E_BRIDGE` naming the `bridge` binary, each worker starts one
 * bridge process and every test runs the app against it: the real commands on
 * a real vault, reset before each test to a copy of the worker's template,
 * which holds the mock's seed (`src/lib/tauri-mock/seed-commands.ts`).
 * With the variable unset nothing here runs, and the specs run on the mock.
 *
 * The protocol is in `src-tauri/src/headless/bridge.rs`; the page's half is
 * `src/lib/tauri-mock/bridge.ts`.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { SEED_IDS, todayDate } from '@/lib/tauri-mock/seed'
import { seedCommands } from '@/lib/tauri-mock/seed-commands'

/** The `bridge` binary to run the specs against; unset means the mock. */
export const BRIDGE_BINARY = process.env['AGARIC_E2E_BRIDGE']

export interface Bridge {
  /** What the page connects to. */
  readonly url: string
  /** The Downloads folder of the app behind it, emptied by `reset`. */
  readonly downloads: string
  /** One request; resolves with the reply's `ok`, rejects with its `err`. */
  request(op: string, fields?: Record<string, unknown>): Promise<unknown>
  /** Date every op of `blockId` in the open vault `days` ago, which no command does. */
  backdate(blockId: string, days: number): Promise<void>
  /** Record the last op of `blockId` in the open vault as another device's, which no command does. */
  asAnotherDevices(blockId: string): Promise<void>
  /** Give the next test a fresh copy of the template vault. */
  reset(): Promise<void>
  stop(): Promise<void>
}

type SeededBridge = Omit<Bridge, 'reset'> & { readonly seededOn: string }

/** The port the bridge prints as its first line, once it is listening. */
function listeningPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    if (child.stdout === null) {
      reject(new Error('bridge: no stdout to read the port from'))
      return
    }
    const lines = createInterface({ input: child.stdout })
    lines.once('line', (line) => {
      lines.close()
      resolve((JSON.parse(line) as { port: number }).port)
    })
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`bridge: exited with ${code} before listening`)))
  })
}

/**
 * Write the mock's seed into the open vault's Personal space, through the
 * app's own commands, and keep that vault as the template every test's copy
 * is taken from.
 */
async function seedVault(request: Bridge['request']): Promise<void> {
  const spaces = (await request('invoke', { cmd: 'list_spaces', args: {} })) as Array<{
    id: string
  }>
  // The specs name the space by `SEED_IDS`, so the backend must have made it under that id.
  if (!spaces.some((space) => space.id === SEED_IDS.SPACE_PERSONAL)) {
    throw new Error(
      `bridge: the vault has no space ${SEED_IDS.SPACE_PERSONAL}: ${JSON.stringify(spaces)}`,
    )
  }
  for (const { cmd, args } of seedCommands(SEED_IDS.SPACE_PERSONAL)) {
    // One at a time: a block's parent and its tags exist before it names them.
    await request('invoke', { cmd, args })
  }
  await request('keep')
}

/**
 * `backgroundDelayMs` starts every background materializer batch that much
 * later (`AGARIC_E2E_BACKGROUND_DELAY_MS`, a debug build's seam), for a spec
 * whose view must not re-read before a cache rebuild has run.
 */
export async function startBridge(binary: string, backgroundDelayMs = 0): Promise<Bridge> {
  let current = await startSeededBridge(binary, backgroundDelayMs)
  return {
    get url() {
      return current.url
    },
    get downloads() {
      return current.downloads
    },
    request: (op, fields) => current.request(op, fields),
    backdate: (blockId, days) => current.backdate(blockId, days),
    asAnotherDevices: (blockId) => current.asAnotherDevices(blockId),
    async reset() {
      // The seed writes today's journal page and dates counted from today, while the
      // app and the specs read the day they run: a template seeded before midnight is
      // a day behind every test after it.
      if (current.seededOn !== todayDate()) {
        await current.stop()
        current = await startSeededBridge(binary, backgroundDelayMs)
      }
      await rm(current.downloads, { recursive: true, force: true })
      await current.request('reset')
    },
    stop: () => current.stop(),
  }
}

/** Run an `UPDATE op_log` on the ops of `blockId` in the open vault under `root`. */
async function rewriteOps(
  root: string,
  blockId: string,
  change: string,
  values: Array<string | number>,
): Promise<void> {
  const open = (await readdir(root)).find((name) => name.startsWith('vault-'))
  if (open === undefined) throw new Error(`bridge: no open vault under ${root}`)
  // Loaded here, not at the top: Node warns of it in every worker that loads it.
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(root, open, 'notes.db'), { timeout: 5000 })
  try {
    // The op log refuses an update while this table is empty.
    db.exec('BEGIN IMMEDIATE; INSERT INTO _op_log_mutation_allowed (token) VALUES (1)')
    const { changes } = db.prepare(`UPDATE op_log ${change}`).run(...values)
    if (changes === 0) throw new Error(`bridge: ${blockId} has no op to rewrite`)
    db.exec('DELETE FROM _op_log_mutation_allowed; COMMIT')
  } finally {
    db.close()
  }
}

async function startSeededBridge(binary: string, backgroundDelayMs: number): Promise<SeededBridge> {
  const root = await mkdtemp(path.join(tmpdir(), 'agaric-bridge-'))
  // Its stdin stays open for as long as this worker lives: the bridge exits
  // when it closes.
  const child = spawn(binary, [root], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...process.env,
      // What the app saves goes to this home's Downloads, not the developer's.
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, 'config'),
      AGARIC_E2E_BACKGROUND_DELAY_MS: String(backgroundDelayMs),
      // The app's two seconds are most of what a test of the Markdown mirror would wait for.
      AGARIC_E2E_MIRROR_TICK_MS: '200',
    },
  })
  const url = `ws://127.0.0.1:${await listeningPort(child)}`

  const socket = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('error', () => reject(new Error(`bridge: cannot reach ${url}`)))
  })
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
  >()
  let nextId = 1
  socket.addEventListener('message', (message: MessageEvent<string>) => {
    const frame = JSON.parse(message.data) as { id?: number; ok?: unknown; err?: unknown }
    // A pushed event has no id; this client asks for none.
    const asked = frame.id === undefined ? undefined : waiting.get(frame.id)
    if (asked === undefined) return
    waiting.delete(frame.id as number)
    if ('err' in frame) asked.reject(new Error(`bridge: ${JSON.stringify(frame.err)}`))
    else asked.resolve(frame.ok)
  })

  const request = (op: string, fields: Record<string, unknown> = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      waiting.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, op, ...fields }))
    })

  const seededOn = todayDate()
  await seedVault(request)

  return {
    url,
    downloads: path.join(root, 'Downloads'),
    request,
    seededOn,
    backdate: (blockId, days) =>
      rewriteOps(root, blockId, 'SET created_at = ? WHERE block_id = ?', [
        Date.now() - days * 86_400_000,
        blockId,
      ]),
    asAnotherDevices: (blockId) =>
      rewriteOps(
        root,
        blockId,
        'SET is_replicated = 1 WHERE rowid = (SELECT max(rowid) FROM op_log WHERE block_id = ?)',
        [blockId],
      ),
    async stop() {
      socket.close()
      child.kill()
      await rm(root, { recursive: true, force: true })
    },
  }
}
