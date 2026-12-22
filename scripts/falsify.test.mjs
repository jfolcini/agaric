import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const SCRIPT = join(import.meta.dirname, 'falsify.mjs')

// Every `test()` below is `void`-ed: node:test's returned promise fulfils even
// when the test fails, so there is nothing for a caller to await or catch.

function withFile(text, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'falsify-test-'))
  const file = join(dir, 'code.txt')
  writeFileSync(file, text)
  try {
    fn(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const falsify = (...args) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8' })

void test('a command that fails under the mutation is caught, and the file is restored', () => {
  withFile('limit = 100\n', (file) => {
    const r = falsify(file, '100', '101', '--', 'grep', '-q', 'limit = 100', file)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /caught \(exit 1\)/)
    assert.equal(readFileSync(file, 'utf8'), 'limit = 100\n')
  })
})

void test('a command that passes under the mutation is reported as survived, exit 1', () => {
  withFile('limit = 100\n', (file) => {
    const r = falsify(file, '100', '101', '--', 'grep', '-q', 'limit = 101', file)
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stdout, /SURVIVED/)
    assert.equal(readFileSync(file, 'utf8'), 'limit = 100\n')
  })
})

void test('text that is not there exactly once is refused, and nothing runs', () => {
  withFile('a a\n', (file) => {
    for (const old of ['a', 'b']) {
      const r = falsify(file, old, 'c', '--', 'echo', 'ran')
      assert.equal(r.status, 2, r.stdout + r.stderr)
      assert.match(r.stderr, /occurs \d times, not once/)
      assert.doesNotMatch(r.stdout, /ran/)
      assert.equal(readFileSync(file, 'utf8'), 'a a\n')
    }
  })
})

void test('a command that cannot start is an error, not a caught mutation', () => {
  withFile('limit = 100\n', (file) => {
    const r = falsify(file, '100', '101', '--', 'no-such-command', '--flag')
    assert.equal(r.status, 2, r.stdout + r.stderr)
    assert.match(r.stderr, /no-such-command ENOENT/)
    assert.doesNotMatch(r.stdout, /caught/)
    assert.equal(readFileSync(file, 'utf8'), 'limit = 100\n')
  })
})

void test('several command arguments keep their quoting', () => {
  withFile('limit = 100\n', (file) => {
    const r = falsify(file, '100', '101', '--', 'grep', '-q', 'limit = (100)', '-E', file)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /caught \(exit 1\)/)
  })
})

for (const signal of ['TERM', 'HUP']) {
  void test(`a run killed by SIG${signal} still puts the file back`, () => {
    withFile('limit = 100\n', (file) => {
      const r = spawnSync(
        'node',
        [SCRIPT, file, '100', '101', '--', 'bash', '-c', `kill -${signal} $PPID; sleep 2`],
        { encoding: 'utf8' },
      )
      assert.equal(r.signal, `SIG${signal}`, r.stdout + r.stderr)
      assert.equal(readFileSync(file, 'utf8'), 'limit = 100\n')
    })
  })
}

void test('a replacement with $ patterns is inserted literally', () => {
  withFile('x = 1\n', (file) => {
    const r = falsify(file, '1', "'$&$&'", '--', 'grep', '-qF', "x = '$&$&'", file)
    assert.equal(r.status, 1, r.stdout + r.stderr)
  })
})
