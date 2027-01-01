import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { Locator, Page } from '@playwright/test'
import JSZip from 'jszip'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import type { Bridge } from '../bridge'
import { expect } from './fixtures'
import { pauseClock } from './gestures'
import { navigateToDataSettings } from './navigation'

/** Call a mock backend command directly, the way the frontend's IPC does; resolves to its result. */
export function ipc<T>(page: Page, cmd: string, args: unknown): Promise<T> {
  return page.evaluate(
    ({ c, a }) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__.invoke(c, a),
    { c: cmd, a: args },
  ) as Promise<T>
}

/**
 * Press an export button of the Data tab and read the ZIP it saved: from the
 * bridge's Downloads folder, or on the mock, which adds no attachment, from
 * `__mockSavedFiles`.
 */
export async function exportedZip(
  page: Page,
  bridge: Bridge | null,
  button: Locator,
): Promise<{ fileName: string; zip: JSZip }> {
  await button.click()
  const toast = page.getByText(/^Saved agaric-export-.*\.zip to Downloads$/)
  await expect(toast.last()).toBeVisible()
  if (bridge === null) {
    const saved = await page.evaluate(
      () =>
        (globalThis as { __mockSavedFiles?: Array<{ fileName: string; bytes: string }> })
          .__mockSavedFiles ?? [],
    )
    expect(saved).toHaveLength(1)
    const [{ fileName, bytes } = { fileName: '', bytes: '' }] = saved
    return { fileName, zip: await JSZip.loadAsync(bytes, { base64: true }) }
  }
  const saved = (): string[] => (existsSync(bridge.downloads) ? readdirSync(bridge.downloads) : [])
  await expect.poll(saved).toEqual([expect.stringMatching(/\.zip$/)])
  const [fileName = ''] = saved()
  const file = join(bridge.downloads, fileName)
  const zip = await JSZip.loadAsync(readFileSync(file))
  rmSync(file)
  return { fileName, zip }
}

/** The live children of `parentId` as the backend holds them. */
export async function childIds(page: Page, parentId: string | null): Promise<string[]> {
  const { items } = await ipc<{ items: Array<{ id: string }> }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  return items.map((b) => b.id)
}

/**
 * Attach a file to a block through `add_attachment_with_bytes`, on the mock and
 * the bridge alike; a string is its UTF-8 text. A view already showing the
 * block learns of it on its next read, so attach before opening the page.
 */
export function attachFile(
  page: Page,
  blockId: string,
  filename: string,
  mimeType: string,
  content: string | Uint8Array | number[],
): Promise<{ id: string; size_bytes: number }> {
  const bytes = Buffer.from(typeof content === 'string' ? content : Uint8Array.from(content))
  return ipc(page, 'add_attachment_with_bytes', {
    blockId,
    filename,
    mimeType,
    bytes: bytes.toString('base64'),
  })
}

/**
 * Create `count` pages "Bulk Page 001"… in Personal through the real commands,
 * each with one child block, so none is a stub or has a link. Pages are created
 * in title order and their children in reverse, so "Bulk Page 001" is the
 * oldest created and the most recently edited. Seed after boot, before opening
 * the view that lists them.
 */
export async function seedBulkPages(page: Page, count: number): Promise<void> {
  await page.evaluate(
    async ({ n, spaceId }) => {
      const { invoke } = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const pages: Array<{ id: string; title: string }> = []
      for (let i = 1; i <= n; i++) {
        const title = `Bulk Page ${String(i).padStart(3, '0')}`
        const id = (await invoke('create_page_in_space', {
          parentId: null,
          content: title,
          spaceId,
        })) as string
        pages.push({ id, title })
      }
      for (const { id, title } of pages.toReversed()) {
        await invoke('create_block', {
          blockType: 'content',
          content: `${title} body`,
          parentId: id,
          index: null,
          scope: { kind: 'active', space_id: spaceId },
          blockId: null,
        })
      }
    },
    { n: count, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
  await settleBackend(page)
}

/**
 * Create "Facet Fixture" in Personal through the real commands: a page tagged
 * `work` at page level, with priority 1 and one child block, so the Tag and
 * Priority page facets each narrow to it alone.
 */
export async function seedFacetPage(page: Page): Promise<void> {
  const id = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Facet Fixture',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await ipc(page, 'add_tag', { blockId: id, tagId: SEED_IDS.TAG_WORK })
  await ipc(page, 'set_priority', { blockId: id, level: '1' })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: 'Facet Fixture body',
    parentId: id,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  await settleBackend(page)
}

/** A block for {@link seedSearchBlocks}. A numeric date is that many days from the browser's today. */
export interface SearchSeed {
  content: string
  /** Defaults to the seeded Projects page. */
  parentId?: string
  todo?: string
  priority?: string
  due?: string | number
  scheduled?: string | number
  /** By key: text, a number, or the value itself where it is of another type. */
  props?: Record<string, string | number | { value_date: string }>
  tagIds?: string[]
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
let idsMade = 0

/**
 * `count` new block ids that sort in this order. The backend's own are random within a
 * millisecond, so two blocks of one batch could list the wrong way round.
 */
export function orderedIds(count: number): string[] {
  let time = ''
  for (let ms = Date.now(); time.length < 10; ms = Math.floor(ms / 32)) {
    time = CROCKFORD.charAt(ms % 32) + time
  }
  return Array.from({ length: count }, () => time + String(++idsMade).padStart(16, '0'))
}

/**
 * Create the blocks in one write, a cache rebuild for each being most of a long seed's time;
 * returns their ids in order. Then settles the backend, so the real one has indexed them before
 * the first search.
 */
export async function seedSearchBlocks(page: Page, seeds: SearchSeed[]): Promise<string[]> {
  if (seeds.length === 0) return []
  const created = orderedIds(seeds.length)
  await page.evaluate(
    async ({ list, ids }) => {
      const { invoke } = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const isoDate = (d: string | number): string => {
        if (typeof d === 'string') return d
        const t = new Date()
        t.setDate(t.getDate() + d)
        return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
      }
      await invoke('create_blocks_batch', {
        specs: list.map((s, i) => ({
          blockId: ids[i],
          blockType: 'content',
          content: s.content,
          parentId: s.parentId ?? '00000000000000000000PAGE04',
          position: null,
          properties: {
            ...(s.priority && { priority: s.priority }),
            ...(s.due !== undefined && { due_date: isoDate(s.due) }),
            ...(s.scheduled !== undefined && { scheduled_date: isoDate(s.scheduled) }),
          },
          typedProperties: Object.fromEntries(
            Object.entries(s.props ?? {}).map(([key, value]) => [
              key,
              typeof value === 'string'
                ? { value_text: value }
                : typeof value === 'number'
                  ? { value_num: value }
                  : value,
            ]),
          ),
        })),
      })
      // A state set as the app sets it, which stamps when the task was made and finished.
      for (const state of new Set(list.flatMap(({ todo }) => todo ?? []))) {
        const blockIds = ids.filter((_, i) => list[i]?.todo === state)
        await invoke('set_todo_state_batch', { blockIds, state })
      }
      for (const [i, { tagIds = [] }] of list.entries()) {
        for (const tagId of tagIds) await invoke('add_tag', { blockId: ids[i], tagId })
      }
    },
    { list: seeds, ids: created },
  )
  await settleBackend(page)
  return created
}

/** `count` blocks on Projects linking to `target`; the References' filter controls start at six. */
export async function seedLinksTo(page: Page, target: string, count: number): Promise<void> {
  await seedSearchBlocks(
    page,
    Array.from({ length: count }, (_, i) => ({ content: `Link ${i + 1} to [[${target}]]` })),
  )
}

/**
 * Resolve once every write so far has had its `blocks:changed` sent, so a view
 * opened next is not refetched behind the test's back by a seed's late event.
 * A save the app holds back until an earlier one answers counts as a write, so a
 * test that holds an answer back itself must not wait here.
 * On the real backend that event waits for the writes' cache rebuilds,
 * debounced ones included.
 */
export function settleBackend(page: Page): Promise<void> {
  return page.evaluate(() =>
    (window as unknown as { __settleBackend: () => Promise<void> }).__settleBackend(),
  )
}

/** Fire a backend event at the app's `listen()` callbacks, as `emit()` from the Rust side would. */
export function emitMockEvent(page: Page, event: string, payload: unknown): Promise<void> {
  return page.evaluate(
    ({ event: evt, payload: data }) =>
      (
        window as unknown as { __emitMockEvent: (e: string, p: unknown) => Promise<void> }
      ).__emitMockEvent(evt, data),
    { event, payload },
  )
}

// `installIpcRecorder` / `getInvokeCalls` let a spec assert the *IPC payload*
// the UI sends. The Tauri mock installs `window.__TAURI_INTERNALS__.invoke`
// at boot (see `@tauri-apps/api/mocks` + `tauri-mock/index.ts`). We wrap that
// live function with a recorder that pushes `{ cmd, args }` onto a window
// array, then delegates to the original so the mock still answers. This is
// purely test-side — no production source is touched. Search specs assert the
// rendered rows instead (`seedSearchBlocks` + `searchResultIds`): the mock's
// `search_blocks` applies the filter struct and the toggles.
declare global {
  interface Window {
    __ipcCalls__?: Array<{ cmd: string; args: unknown }>
  }
}

/**
 * Wrap the live Tauri-mock `invoke` with a recorder. Must be called AFTER the
 * app has booted (the mock installs `invoke` during `setupMock()` on load).
 * Idempotent: a second call resets the buffer without double-wrapping.
 */
export async function installIpcRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> })
      .__TAURI_INTERNALS__
    if (!internals) return
    window.__ipcCalls__ = []
    const tagged = internals['invoke'] as { __recorderWrapped__?: boolean } | undefined
    if (tagged?.__recorderWrapped__) return
    const original = internals['invoke'] as (cmd: string, args: unknown, opts?: unknown) => unknown
    const wrapped = (cmd: string, args: unknown, opts?: unknown) => {
      window.__ipcCalls__?.push({ cmd, args })
      return original(cmd, args, opts)
    }
    ;(wrapped as { __recorderWrapped__?: boolean }).__recorderWrapped__ = true
    internals['invoke'] = wrapped
  })
}

/** Return the recorded `{ cmd, args }` calls for a given command name. */
export function getInvokeCalls(page: Page, cmd: string): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(
    (name) =>
      (window.__ipcCalls__ ?? [])
        .filter((c) => c.cmd === name)
        .map((c) => c.args as Record<string, unknown>),
    cmd,
  )
}

/** Clear the IPC recorder buffer (e.g. between assertions). */
export async function clearInvokeCalls(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__ipcCalls__ = []
  })
}

/**
 * Read the harness clipboard via the SAME path the product uses
 * (`src/lib/clipboard.ts` → Tauri clipboard plugin). The plugin IPC is backed
 * by the mock's in-memory clipboard, so this observes exactly what a product
 * copy action wrote — proving the real system-clipboard pipeline fired (not a
 * store method). `navigator.clipboard` is a different surface the product
 * does NOT use here, so callers must not assert against it.
 */
export async function readClipboard(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const invoke = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__.invoke
    return ((await invoke('plugin:clipboard-manager|read_text')) as string | null) ?? ''
  })
}

/** Have the mock answer every command `ms` late. */
export function setMockLatency(page: Page, ms: number): Promise<void> {
  return page.evaluate((delay) => {
    ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(delay)
  }, ms)
}

/** Make the next call to `cmd` fail, as a backend error would; later calls go through. */
export function failNext(page: Page, cmd: string, message: string): Promise<void> {
  return page.evaluate(
    ({ c, m }) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown, o?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke
      let failed = false
      internals.invoke = (called, args, opts) => {
        if (called !== c || failed) return invoke(called, args, opts)
        failed = true
        return Promise.reject({ kind: 'database', message: m })
      }
    },
    { c: cmd, m: message },
  )
}

interface HeldAnswerWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> }
  __answerHeld?: () => void
}

/** `command` writes at once, and answers only on `answerHeld`; with `toText`, where its text starts so. */
export async function holdAnswer(page: Page, command: string, toText = ''): Promise<void> {
  await page.evaluate(
    ([held, start]) => {
      const w = window as unknown as HeldAnswerWindow
      const { invoke } = w.__TAURI_INTERNALS__
      const answerEarlier = w.__answerHeld
      const answered = new Promise<void>((resolve) => {
        w.__answerHeld = () => {
          answerEarlier?.()
          resolve()
        }
      })
      w.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        const answer = await invoke(cmd, args, opts)
        const text = (args as { toText?: string } | undefined)?.toText ?? ''
        if (cmd === held && text.startsWith(start)) await answered
        return answer
      }
    },
    [command, toText] as const,
  )
}

/** Every command held so far answers, in the same moment. */
export const answerHeld = (page: Page) =>
  page.evaluate(() => (window as unknown as HeldAnswerWindow).__answerHeld?.())

/**
 * Answer the updater plugin's `check` as the release server would: `null` is
 * "no newer release", metadata is an available one. The mock rejects every
 * `plugin:updater|*` call by design (`PLUGIN_HANDLERS` in
 * src/lib/tauri-mock/handlers.ts), so a caller stands in for the server by
 * wrapping the live `invoke`, as `installIpcRecorder` does.
 */
export async function answerUpdateCheck(page: Page, answer: Record<string, unknown> | null) {
  await page.evaluate((next) => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: Record<string, unknown>
      __updateCheckAnswer?: unknown
      __updateCheckWrapped?: boolean
    }
    w.__updateCheckAnswer = next
    if (w.__updateCheckWrapped) return
    w.__updateCheckWrapped = true
    const internals = w.__TAURI_INTERNALS__
    const original = internals['invoke'] as (c: string, a?: unknown, o?: unknown) => unknown
    internals['invoke'] = (cmd: string, args?: unknown, opts?: unknown) =>
      cmd === 'plugin:updater|check'
        ? Promise.resolve(w.__updateCheckAnswer)
        : original(cmd, args, opts)
  }, answer)
}

interface SyncChannelWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> }
  __syncChannels?: { onmessage?: (update: unknown) => void }[]
}

/**
 * Keep every progress channel `start_sync` is handed. The backend streams a session's
 * progress, and its end, over that channel after the command returned; the mock streams
 * nothing, so a spec plays the backend's side with `streamSyncProgress`.
 */
export function keepSyncChannels(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as SyncChannelWindow
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__syncChannels = []
    w.__TAURI_INTERNALS__.invoke = (cmd, args, opts) => {
      if (cmd === 'start_sync') {
        w.__syncChannels?.push((args as { progress: { onmessage?: () => void } }).progress)
      }
      return invoke(cmd, args, opts)
    }
  })
}

/** How many progress channels `start_sync` has been handed since `keepSyncChannels`. */
export function syncChannelCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as SyncChannelWindow).__syncChannels?.length ?? 0)
}

/** Send one update down the channel the latest `start_sync` registered, as the backend would. */
export function streamSyncProgress(page: Page, update: unknown): Promise<void> {
  return page.evaluate((u) => {
    const channels = (window as unknown as SyncChannelWindow).__syncChannels ?? []
    channels.at(-1)?.onmessage?.(u)
  }, update)
}

/** Pair one device: the confirm, and the other device's answer to it. */
export async function pairOnePeer(page: Page): Promise<void> {
  const peerCount = () => ipc<unknown[]>(page, 'list_peer_refs', undefined).then((r) => r.length)
  await ipc(page, 'confirm_pairing', {
    passphrase: 'alpha bravo charlie delta',
    scannedPeer: null,
  })
  await answerPairing(page)
  await expect.poll(peerCount).toBe(1)
}

/** The other device answers the pairing under way now, not after the mock's wait. */
export function answerPairing(page: Page): Promise<void> {
  return page.evaluate(() =>
    (window as unknown as { __answerMockPairing: () => void }).__answerMockPairing(),
  )
}

/** The sidebar Sync row. Its name changes with the network, so find it by the state it names. */
export function syncButton(page: Page): Locator {
  return page
    .locator('[data-sidebar="footer"]')
    .getByRole('button')
    .filter({ has: page.getByTestId('sync-state') })
}

/** Stop the clock just after a scheduled sync, so that the next is a whole minute away. */
export async function pauseBetweenSyncs(page: Page): Promise<void> {
  const ended = () => expect(syncButton(page)).toHaveAttribute('aria-disabled', 'false')
  await pauseClock(page)
  await ended()
  await page.clock.fastForward('01:00')
  await ended()
}

/** Run the stopped clock, which Sonner draws by, until `toast` is up. */
export async function expectRaised(page: Page, toast: Locator): Promise<void> {
  const shown = async () => {
    await page.clock.runFor(100)
    return toast.isVisible()
  }
  await expect.poll(shown).toBe(true)
}

/** The Sync row's tooltip lines (state, then last synced), opened from the keyboard. */
export async function syncTooltipLines(page: Page): Promise<Locator> {
  const button = syncButton(page)
  await button.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  return page.getByRole('tooltip').locator(':scope > div > span')
}

/** Press `label` in each confirmation the import asks, in turn, each a dialog of its own. */
export async function confirmEach(page: Page, labels: readonly string[]) {
  const dialogTexts = () =>
    page
      .locator('[role="alertdialog"], [role="dialog"]')
      .evaluateAll((open) => open.map((dialog) => dialog.textContent ?? ''))
  for (const label of labels) {
    const button = page.getByRole('button', { name: label, exact: true })
    await expect(button).toHaveCount(1)
    const [asked] = (await dialogTexts()).slice(-1)
    await button.click()
    // The next confirmation can open in the same node, so wait for this one's text to go.
    await expect.poll(dialogTexts).not.toContain(asked)
  }
}

/** Pick the file `name` holding `contents` in the Data tab's input `testid`; wait for `summary`. */
export async function importFile(
  page: Page,
  testid: string,
  name: string,
  contents: string | Buffer,
  summary: string,
  confirm: readonly string[] = [],
) {
  await navigateToDataSettings(page)
  await page
    .getByTestId(testid)
    .setInputFiles({ name, mimeType: '', buffer: Buffer.from(contents) })
  await confirmEach(page, confirm)
  await expect(page.getByTestId('import-result')).toContainText(summary)
}

/**
 * Pick a folder `folder` holding `files` (path → contents) in the input `testid`.
 * The FileList is set in the page, each File carrying the `webkitRelativePath`
 * a folder picker gives it: Playwright's own directory upload cannot read a
 * file whose name is not ASCII (`Über.md`).
 */
export async function importFolder(
  page: Page,
  testid: string,
  folder: string,
  files: Record<string, string | Buffer>,
  summary: string,
  confirm: readonly string[] = [],
) {
  await navigateToDataSettings(page)
  const entries = Object.entries(files).map(([rel, contents]) => ({
    name: rel.slice(rel.lastIndexOf('/') + 1),
    rel: `${folder}/${rel}`,
    b64: Buffer.from(contents).toString('base64'),
  }))
  await page.getByTestId(testid).evaluate((input: HTMLInputElement, list) => {
    const picked = new DataTransfer()
    for (const { name, rel, b64 } of list) {
      const file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name)
      Object.defineProperty(file, 'webkitRelativePath', { value: rel })
      picked.items.add(file)
    }
    input.files = picked.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, entries)
  await confirmEach(page, confirm)
  await expect(page.getByTestId('import-result')).toContainText(summary)
}

/**
 * Answer `pick_mirror_folder`, the system's folder dialog, with `folder`, passing every other
 * command through to the backend. Only the bridge can stub it: in the Tauri app
 * `__TAURI_INTERNALS__.invoke` is non-writable.
 */
export async function stubFolderPick(page: Page, folder: string): Promise<void> {
  await page.evaluate((picked) => {
    type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__
    const real = internals.invoke
    internals.invoke = (cmd, args, options) =>
      cmd === 'pick_mirror_folder' ? Promise.resolve(picked) : real(cmd, args, options)
  }, folder)
}

/** What `get_mirror_status` reports of the Markdown mirror's passes. */
export interface MirrorStatus {
  last_pass_ms: number | null
  diverged: Array<{ page_id: string; path: string }>
  failed: Array<{ page_id: string; path: string; reason: { kind: string } }>
}

/** Point the bridge vault's Markdown mirror at `folder` and wait for its first pass there. */
export async function startMirror(page: Page, folder: string, readBack = true): Promise<void> {
  await ipc(page, 'set_mirror_folder', { path: folder, readBack })
  await expect
    .poll(async () => (await ipc<MirrorStatus>(page, 'get_mirror_status', {})).last_pass_ms)
    .not.toBeNull()
}

/** The mirror's file for page `title` under `folder`, wherever its space put it. */
export function mirrorFile(folder: string, title: string): string | undefined {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === `${title}.md`)
    .map((entry) => join(entry.parentPath, entry.name))[0]
}

/** The text of the mirror's file for page `title`, or '' while it has none. */
export function mirrorText(folder: string, title: string): string {
  const file = mirrorFile(folder, title)
  return file === undefined ? '' : readFileSync(file, 'utf8')
}

/** Lets `pressBack` send Android's Back down the channel the app hands the plugin at launch. */
export async function keepBackChannel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
    const scope = window as unknown as { __pressBack?: () => void }
    let internals: object | undefined
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      get: () => internals,
      set: (value: object) => {
        if (value === internals) return
        internals = value
        let invoke: Invoke | undefined
        Object.defineProperty(value, 'invoke', {
          get: () => invoke,
          set: (real: Invoke) => {
            invoke = (cmd, args, opts) => {
              const { event, handler } = (args ?? {}) as {
                event?: string
                handler?: { onmessage: () => void }
              }
              if (cmd === 'plugin:app|register_listener' && event === 'back-button') {
                scope.__pressBack = () => handler?.onmessage()
              }
              return real(cmd, args, opts)
            }
          },
        })
      },
    })
  })
}

/** Android's Back; needs `keepBackChannel` before the boot. */
export const pressBack = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as { __pressBack: () => void }).__pressBack())
