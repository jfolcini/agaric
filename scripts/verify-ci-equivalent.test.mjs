import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const SCRIPT = join(import.meta.dirname, 'verify-ci-equivalent.sh')
const NONE = { docs: 0, frontend: 0, backend: 0, ci: 0, rust_lib: 0, mcp: 0 }
const ALL = { docs: 1, frontend: 1, backend: 1, ci: 1, rust_lib: 1, mcp: 1 }
const KEYS = Object.keys(NONE)

/**
 * The categories a push of `paths` runs, as `{docs: 1, frontend: 0, …}`.
 * @param {string[]} paths
 * @returns {typeof NONE}
 */
function categories(paths, script = SCRIPT) {
  const r = spawnSync('bash', [script, '--print-categories'], {
    input: paths.join('\n'),
    encoding: 'utf8',
  })
  assert.equal(r.status, 0, r.stderr)
  const values = r.stdout.trim().split(' ').map(Number)
  assert.equal(values.length, KEYS.length, `unexpected output: ${r.stdout}`)
  return /** @type {typeof NONE} */ (Object.fromEntries(KEYS.map((key, i) => [key, values[i]])))
}

void test('each kind of change selects its own categories', () => {
  /** @type {Array<[string[], Partial<typeof NONE>]>} */
  const cases = [
    [['docs/BUILD.md', 'README.md'], { docs: 1 }],
    [['src/components/JournalPage.tsx'], { frontend: 1 }],
    [['e2e/journal.spec.ts'], { frontend: 1 }],
    [['src-tauri/agaric-store/src/fts/mod.rs'], { backend: 1, rust_lib: 1 }],
    [['src-tauri/tests/command_integration/blocks.rs'], { backend: 1 }],
    [['src-tauri/migrations/0100_example.sql'], { backend: 1 }],
    [['src-tauri/Cargo.toml'], { backend: 1, rust_lib: 1 }],
    [['.github/workflows/ci.yml'], { ci: 1 }],
    [['scripts/push.sh'], { ci: 1 }],
    [['src-tauri/gen/android/app/build.gradle.kts'], { ci: 1 }],
  ]
  for (const [paths, expected] of cases) {
    assert.deepEqual(categories(paths), { ...NONE, ...expected }, paths.join(' '))
  }
})

void test('a script whose hook or tests belong to a category re-enables that category', () => {
  // Classified as tooling alone, editing one would skip its own hook or tests.
  for (const path of [
    'scripts/check-axe-presence.sh',
    'scripts/check-test-file-naming.sh',
    'scripts/check-store-layering.mjs',
  ]) {
    assert.deepEqual(categories([path]), { ...NONE, frontend: 1, ci: 1 }, path)
  }
  assert.deepEqual(categories(['scripts/check-unsafe-allowlist.sh']), {
    ...NONE,
    backend: 1,
    ci: 1,
  })
})

void test('only what the agaric-mcp binary compiles selects the MCP phase', () => {
  for (const path of [
    'src-tauri/src/mcp/server.rs',
    'src-tauri/src/commands/mcp.rs',
    'src-tauri/src/bin/agaric-mcp.rs',
  ]) {
    assert.equal(categories([path]).mcp, 1, path)
  }
  assert.equal(categories(['src-tauri/binaries/agaric-mcp-x86_64-unknown-linux-gnu']).mcp, 1)
  for (const path of [
    'src-tauri/src/mcp/AGENTS.md',
    'src-tauri/src/mcp/tools_ro/snapshots/agaric_lib__mcp__tools_ro__tests__x.snap',
    'docs/mcp.md',
  ]) {
    assert.equal(categories([path]).mcp, 0, path)
  }
})

void test('a path no category owns runs the frontend, backend and CI hooks', () => {
  assert.deepEqual(categories(['rust-toolchain.toml']), {
    ...NONE,
    frontend: 1,
    backend: 1,
    ci: 1,
  })
})

void test('an empty change set selects nothing', () => {
  assert.deepEqual(categories([]), NONE)
})

void test('a classifier that fails, or omits a flag, runs every category', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-categories-'))
  try {
    mkdirSync(join(dir, 'scripts'))
    const script = join(dir, 'scripts', 'verify-ci-equivalent.sh')
    copyFileSync(SCRIPT, script)
    const classifier = join(dir, 'scripts', 'classify-changes.sh')
    writeFileSync(classifier, 'echo "no such ref" >&2\nexit 1\n')
    assert.deepEqual(categories(['docs/BUILD.md'], script), ALL)
    const failed = spawnSync('bash', [script, '--print-categories'], {
      input: 'docs/BUILD.md',
      encoding: 'utf8',
    })
    assert.match(failed.stderr, /no such ref/)
    writeFileSync(classifier, 'printf "docs=true\\nfrontend=false\\nci=false\\n"\n')
    assert.deepEqual(categories(['docs/BUILD.md'], script), ALL)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
