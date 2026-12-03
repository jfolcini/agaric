import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseSync } from 'vite'

import { initScratchRepo, scrubbedGitEnv } from './lib/git-scratch-guard.mjs'

// `scripts/e2e-related.sh` picks the e2e specs a change can affect by their
// area tags, so an untagged spec is one no change ever selects. Every
// top-level test or describe title ends with its `@area` tags, in both lanes;
// Playwright reads title tags as native tags (`--grep @editor`). A node:test
// file so `lint`, which every non-docs PR runs, runs it on a spec-only change.

// Every `test()` below is `void`-ed: node:test's returned promise fulfils even
// when the test fails, so there is nothing for a caller to await or catch.

const ROOT = join(import.meta.dirname, '..')
const SCRIPT = join(ROOT, 'scripts/e2e-related.sh')
const AREAS = join(ROOT, 'scripts/lib/e2e-areas.sh')

const LANES = [
  {
    dir: 'e2e',
    suffix: '.spec.ts',
    callee: /^test(\.describe)?(\.(only|skip|fixme|fail|slow|serial|parallel))*$/,
  },
  { dir: 'e2e-tauri', suffix: '.e2e.ts', callee: /^(describe|it)(\.(only|skip))?$/ },
]

function vocabulary() {
  const table = /^AREA_WORDS=\(\n([\s\S]*?)\n\)$/m.exec(readFileSync(AREAS, 'utf8'))
  const areas = [...(table?.[1] ?? '').matchAll(/^\s*'([a-z]+):/gm)].map((m) => m[1])
  if (areas.length === 0) throw new Error(`no AREA_WORDS table in ${AREAS}`)
  return new Set(areas)
}

function calleeName(node) {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'MemberExpression' && node.computed !== true) {
    const object = calleeName(node.object)
    return object === null ? null : `${object}.${node.property.name}`
  }
  return null
}

const isFunction = (n) => n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'

// The text of a title literal; `${…}` parts read as a space.
function titleText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join(' ')
  return null
}

// Titles of the declarations no other declaration encloses: those inherit
// nothing, so each must carry its own tags. A loop or helper around them is
// walked through.
function topLevelTitles(program, callee) {
  const titles = []
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (node === null || typeof node !== 'object') return
    if (node.type === 'CallExpression') {
      const title = titleText(node.arguments[0])
      if (
        title !== null &&
        node.arguments.some(isFunction) &&
        callee.test(calleeName(node.callee) ?? '')
      ) {
        titles.push(title)
        return
      }
    }
    for (const value of Object.values(node)) walk(value)
  }
  walk(program)
  return titles
}

// Every spec file's areas, plus one problem per file that has none, an unknown
// one, or cannot be read.
function scanSpecs() {
  const known = vocabulary()
  const specs = []
  const problems = []
  for (const lane of LANES) {
    const files = readdirSync(join(ROOT, lane.dir)).filter((f) => f.endsWith(lane.suffix))
    if (files.length === 0) problems.push(`${lane.dir}/: no *${lane.suffix} file found`)
    for (const name of files.toSorted()) {
      const file = `${lane.dir}/${name}`
      const source = readFileSync(join(ROOT, file), 'utf8')
      const { program, errors } = parseSync(file, source, { lang: 'ts' })
      if (errors.length > 0) {
        problems.push(`${file}: cannot parse: ${errors[0]?.message}`)
        continue
      }
      const titles = topLevelTitles(program, lane.callee)
      if (titles.length === 0) {
        problems.push(`${file}: no top-level test or describe with a literal title`)
      }
      const areas = new Set()
      for (const title of titles) {
        const tags = [...title.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1])
        if (tags.length === 0) problems.push(`${file}: "${title}" ends with no @area tag`)
        for (const tag of tags) {
          if (known.has(tag)) areas.add(tag)
          else problems.push(`${file}: "${title}" has @${tag}, not one of ${[...known].join(' ')}`)
        }
      }
      specs.push({ file, areas })
    }
  }
  return { specs, problems }
}

// The spec files each lane's printed command names; `ALL` for a whole lane.
const select = (paths) => selectWith(['--stdin'], { input: paths.join('\n') })
const bridgePick = (paths) =>
  laneSpecs(related(['--stdin'], { input: paths.join('\n') }), 'just e2e-bridge')

/** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [opts] */
function related(args, { input, cwd = ROOT, env = process.env } = {}) {
  const res = spawnSync('bash', [SCRIPT, ...args], { input, cwd, env, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout
}

function laneSpecs(stdout, command) {
  const line = stdout.split('\n').find((l) => l === `  ${command}` || l.startsWith(`  ${command} `))
  if (line === undefined) return []
  const files = line.split(' ').filter((w) => /\.(spec|e2e)\.ts$/.test(w))
  return files.length === 0 ? 'ALL' : files
}

/** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [opts] */
function selectWith(args, opts) {
  const stdout = related(args, opts)
  return {
    playwright: laneSpecs(stdout, 'npx playwright test'),
    wdio: laneSpecs(stdout, 'npm run test:e2e-tauri'),
  }
}

const { specs, problems } = scanSpecs()
const tagged = (dir, area) =>
  specs
    .filter((s) => s.file.startsWith(`${dir}/`) && s.areas.has(area))
    .map((s) => s.file)
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))

void test('every spec in both lanes ends its top-level titles with known @area tags', () => {
  assert.deepEqual(problems, [])
})

void test('a change under src/editor/ selects exactly the editor specs of both lanes', () => {
  const editor = { playwright: tagged('e2e', 'editor'), wdio: tagged('e2e-tauri', 'editor') }
  assert.ok(editor.playwright.length > 0 && editor.wdio.length > 0)
  assert.deepEqual(select(['src/editor/use-roving-editor.ts']), editor)
})

void test('a backend change selects only real-backend specs', () => {
  assert.deepEqual(select(['src-tauri/agaric-sync/src/mdns.rs']), {
    playwright: [],
    wdio: tagged('e2e-tauri', 'sync'),
  })
})

const listedOut = spawnSync('bash', [join(ROOT, 'scripts/real-backend-specs.sh')], {
  cwd: ROOT,
  encoding: 'utf8',
})
const LISTED = listedOut.stdout.trim().split('\n')

// The UI path's pick is the mock pick's listed specs, tagged @search.
void test('a Rust change picks the bridge specs a UI change of its areas picks', () => {
  assert.equal(listedOut.status, 0, listedOut.stderr)
  const rust = bridgePick(['src-tauri/agaric-store/src/fts/mod.rs'])
  assert.ok(Array.isArray(rust) && rust.length > 0, String(rust))
  assert.deepEqual(rust, bridgePick(['src/components/SearchPanel.tsx']))
})

// A migration reshapes what every command reads; a path with no area could reach any of them.
for (const path of [
  'src-tauri/migrations/0015_page_aliases.sql',
  'src-tauri/Cargo.toml',
  'e2e/helpers.ts',
]) {
  void test(`${path} picks the whole bridge lane`, () => {
    assert.equal(bridgePick([path]), 'ALL')
  })
}

void test('a Rust test-only file picks nothing in any lane', () => {
  for (const path of [
    'src-tauri/agaric-store/src/fts/tests.rs',
    'src-tauri/agaric-store/src/fts/strip_tests.rs',
    'src-tauri/agaric-sync/src/dag_tests/mod.rs',
    'src-tauri/agaric-engine/tests/reverse_tests.rs',
  ]) {
    assert.deepEqual(
      { ...select([path]), bridge: bridgePick([path]) },
      {
        playwright: [],
        wdio: [],
        bridge: [],
      },
      path,
    )
  }
})

for (const { path, playwright, wdio } of [
  { path: 'e2e/helpers.ts', playwright: 'ALL', wdio: [] },
  { path: 'src/lib/tauri-mock/seed.ts', playwright: 'ALL', wdio: [] },
  { path: 'e2e-tauri/helpers.ts', playwright: [], wdio: 'ALL' },
  { path: 'src/components/ui/button.tsx', playwright: 'ALL', wdio: 'ALL' },
  { path: 'src-tauri/tauri.conf.json', playwright: 'ALL', wdio: 'ALL' },
  { path: 'tsconfig.app.json', playwright: 'ALL', wdio: 'ALL' },
]) {
  void test(`${path} runs whole lanes`, () => {
    assert.deepEqual(select([path]), { playwright, wdio })
  })
}

void test('a changed spec runs alone, and a deleted spec or a doc runs nothing', () => {
  const paths = ['e2e/smoke.spec.ts', 'e2e/gone.spec.ts', 'e2e-tauri/gone.e2e.ts', 'docs/BUILD.md']
  assert.deepEqual(select(paths), { playwright: ['e2e/smoke.spec.ts'], wdio: [] })
})

// A scratch repo whose `origin/main` holds `e2e/base.spec.ts`. `commit` specs
// land on the branch; then `base.spec.ts` is edited, one spec is staged and
// one left untracked, so each diff source names different specs.
function withBranch(commit, fn) {
  const root = mkdtempSync(join(tmpdir(), 'e2e-related-'))
  try {
    const dir = join(root, 'repo')
    const env = scrubbedGitEnv(root)
    const git = initScratchRepo(dir, env)
    mkdirSync(join(dir, 'e2e'))
    const write = (name) => writeFileSync(join(dir, 'e2e', name), `// ${name}\n`)
    write('base.spec.ts')
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    if (commit.length > 0) {
      commit.forEach(write)
      git('add', '-A')
      git('commit', '-qm', 'branch')
    }
    writeFileSync(join(dir, 'e2e/base.spec.ts'), '// edited\n')
    write('staged.spec.ts')
    git('add', 'e2e/staged.spec.ts')
    write('untracked.spec.ts')
    return fn((...args) => selectWith(args, { cwd: dir, env }).playwright)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const UNCOMMITTED = ['e2e/base.spec.ts', 'e2e/staged.spec.ts', 'e2e/untracked.spec.ts']

void test('--range alone reads only the commits in the range', () =>
  withBranch(['committed.spec.ts'], (run) => {
    assert.deepEqual(run('--range', 'origin/main...HEAD'), ['e2e/committed.spec.ts'])
  }))

void test('--worktree alone reads only uncommitted work', () =>
  withBranch(['committed.spec.ts'], (run) => {
    assert.deepEqual(run('--worktree'), UNCOMMITTED)
  }))

void test('--worktree with --range reads both, in either order', () =>
  withBranch(['committed.spec.ts'], (run) => {
    const both = ['e2e/base.spec.ts', 'e2e/committed.spec.ts', ...UNCOMMITTED.slice(1)]
    assert.deepEqual(run('--worktree', '--range', 'origin/main...HEAD'), both)
    assert.deepEqual(run('--range', 'origin/main...HEAD', '--worktree'), both)
  }))

void test('--worktree with --range before the first commit reads the working tree', () =>
  withBranch([], (run) => {
    assert.deepEqual(run('--worktree', '--range', 'origin/main...HEAD'), UNCOMMITTED)
  }))

// `--run` runs the Playwright pick through `npx`; `--run-bridge` builds the bridge bin first
// (`scripts/e2e-bridge.sh`). Stand-ins for `npx`, `cargo` and the externalBin placeholder record
// their arguments, port, bridge and directory.
function runWith(paths, { flag = '--run', npxStatus = 0, cargoStatus = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'e2e-related-run-'))
  try {
    const log = join(root, 'npx.log')
    const standIn = (name, body) =>
      writeFileSync(join(root, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
    standIn(
      'npx',
      `echo "$PW_PORT \${AGARIC_E2E_BRIDGE:+bridge=$AGARIC_E2E_BRIDGE }$*" >> "${log}"\nexit ${npxStatus}`,
    )
    standIn('cargo', `echo "$PWD: cargo $*" >> "${log}"\nexit ${cargoStatus}`)
    standIn(
      'node',
      `if [ "$1" = scripts/prepare-external-bins.mjs ]; then echo "$PWD: node $*" >> "${log}"; exit 0; fi\nexec "${process.execPath}" "$@"`,
    )
    const res = spawnSync('bash', [SCRIPT, '--stdin', flag], {
      input: paths.join('\n'),
      cwd: ROOT,
      env: { ...process.env, PATH: `${root}:${process.env['PATH']}`, PW_PORT: '' },
      encoding: 'utf8',
    })
    let calls = []
    try {
      calls = readFileSync(log, 'utf8').trim().split('\n')
    } catch {
      // never invoked
    }
    return { status: res.status, out: res.stdout, calls }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const SOME_SPECS = readdirSync(join(ROOT, 'e2e'))
  .filter((f) => f.endsWith('.spec.ts'))
  .toSorted()
  .map((f) => `e2e/${f}`)

void test('--run runs a small Playwright selection on its own port and passes failure through', () => {
  const ok = runWith([SOME_SPECS[0]])
  assert.equal(ok.status, 0, ok.out)
  assert.equal(ok.calls.length, 1)
  assert.match(
    ok.calls[0],
    new RegExp(`^\\d+ playwright test --trace off --pass-with-no-tests ${SOME_SPECS[0]}$`),
  )

  const red = runWith([SOME_SPECS[0]], { npxStatus: 3 })
  assert.equal(red.status, 3, red.out)
})

void test('--run leaves a whole lane, a selection over the cap, and nothing to CI without running', () => {
  const whole = runWith(['e2e/helpers.ts'])
  const over = runWith(SOME_SPECS.slice(0, 7))
  const nothing = runWith(['docs/BUILD.md'])
  for (const r of [whole, over, nothing]) {
    assert.equal(r.status, 0, r.out)
    assert.deepEqual(r.calls, [])
  }
  assert.match(whole.out, /CI runs the whole lane/)
  assert.match(over.out, /CI runs the whole lane \(7 Playwright specs selected/)
  assert.match(nothing.out, /Playwright: nothing to run/)
})

const BRIDGED = LISTED[0]

void test('a picked spec REAL_BACKEND_SPECS lists also gets the bridge command', () => {
  const unlisted = SOME_SPECS.find((spec) => !LISTED.includes(spec))
  assert.ok(BRIDGED !== undefined && unlisted !== undefined)
  assert.deepEqual(bridgePick([BRIDGED, unlisted]), [BRIDGED])
})

void test('--run-bridge builds the bridge bin, runs a small bridge pick on it, and stops at a failure', () => {
  const ok = runWith([BRIDGED], { flag: '--run-bridge' })
  assert.equal(ok.status, 0, ok.out)
  assert.deepEqual(ok.calls.slice(0, 2), [
    `${ROOT}: node scripts/prepare-external-bins.mjs --placeholder-only`,
    `${ROOT}/src-tauri: cargo build -p agaric-diagnostics --features bridge --bin bridge`,
  ])
  assert.match(
    ok.calls[2] ?? '',
    new RegExp(`^\\d+ bridge=${ROOT}/src-tauri/target/debug/bridge playwright test ${BRIDGED}$`),
  )
  assert.equal(ok.calls.length, 3)

  const red = runWith([BRIDGED], { flag: '--run-bridge', npxStatus: 3 })
  assert.equal(red.status, 3, red.out)
  // A failed build leaves the previous binary in place: running on it would test old code.
  const broken = runWith([BRIDGED], { flag: '--run-bridge', cargoStatus: 101 })
  assert.equal(broken.status, 101, broken.out)
  assert.equal(broken.calls.length, 2)
})

void test('--run-bridge leaves a whole lane, a pick over the cap, and nothing to CI without building', () => {
  const whole = runWith(['src-tauri/Cargo.toml'], { flag: '--run-bridge' })
  const over = runWith(LISTED.slice(0, 7), { flag: '--run-bridge' })
  const nothing = runWith(['docs/BUILD.md'], { flag: '--run-bridge' })
  for (const r of [whole, over, nothing]) {
    assert.equal(r.status, 0, r.out)
    assert.deepEqual(r.calls, [])
  }
  assert.match(whole.out, /CI runs the whole lane \(Bridge: the selection is the whole lane\)/)
  assert.match(over.out, /CI runs the whole lane \(7 Bridge specs selected/)
  assert.match(nothing.out, /Bridge: nothing to run/)
})
