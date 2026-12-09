import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const SCRIPT = join(import.meta.dirname, 'heavy-lock.sh')

/** Runs `heavy-lock.sh <args>` on a lock of its own; a deadlock shows as the timeout's signal. */
function run(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heavy-lock-'))
  try {
    const lock = join(dir, 'heavy.lock')
    const r = spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, AGARIC_HEAVY_LOCK: lock, AGARIC_HEAVY_LOCK_HELD: '', ...env },
    })
    return { ...r, lock }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void test('holds the lock while the command runs', () => {
  const r = run(['bash', '-c', 'flock -n "$AGARIC_HEAVY_LOCK" true'])
  assert.equal(r.signal, null)
  assert.equal(r.status, 1, 'a second taker got the lock the wrapper should hold')
})

void test('a nested call under the same lock runs instead of waiting on its parent', () => {
  const r = run(['bash', '-c', `bash ${SCRIPT} bash -c 'echo nested-ran'`])
  assert.equal(r.signal, null, 'the nested call deadlocked')
  assert.equal(r.status, 0)
  assert.equal(r.stdout, 'nested-ran\n')
})

void test('a nested call under another lock path takes that lock', () => {
  const r = run([
    'bash',
    '-c',
    `AGARIC_HEAVY_LOCK="$AGARIC_HEAVY_LOCK.lane" bash ${SCRIPT} bash -c 'flock -n "$AGARIC_HEAVY_LOCK" true'`,
  ])
  assert.equal(r.signal, null)
  assert.equal(r.status, 1, 'the nested call skipped a lock it does not hold')
})

void test("passes the command's exit status through", () => {
  const r = run(['bash', '-c', 'exit 7'])
  assert.equal(r.status, 7)
})
