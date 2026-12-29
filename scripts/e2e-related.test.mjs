import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseSync } from 'vite'

import { initScratchRepo, scrubbedGitEnv } from './lib/git-scratch-guard.mjs'

// `scripts/e2e-related.sh` picks the Playwright specs a `src/` change can affect
// from `e2e/coverage-map.json`, and everything else by area tag, so an untagged
// spec is one no such change selects. Every top-level test or describe title
// ends with its `@area` tags, in both lanes; Playwright reads title tags as
// native tags (`--grep @editor`). A node:test file so `lint`, which every
// non-docs PR runs, runs it on a spec-only change.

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

// Paths the committed map cannot hold, so the real specs' tags decide.
const UNMAPPED = {
  editor: 'src/editor/not-in-the-coverage-map.ts',
  search: 'src/components/SearchNotInTheCoverageMap.tsx',
  noArea: 'src/components/ui/not-in-the-coverage-map.tsx',
}

void test('a src/editor/ file the map lacks selects exactly the editor specs of both lanes', () => {
  const editor = { playwright: tagged('e2e', 'editor'), wdio: tagged('e2e-tauri', 'editor') }
  assert.ok(editor.playwright.length > 0 && editor.wdio.length > 0)
  assert.deepEqual(select([UNMAPPED.editor]), editor)
})

// A scratch repo with its own specs and coverage map; beta is on the bridge lane.
const MAPPED_SPECS = {
  'e2e/alpha.spec.ts': '@graph',
  'e2e/beta.spec.ts': '@editor',
  'e2e/gamma.spec.ts': '@editor',
  'e2e-tauri/editor.e2e.ts': '@editor',
  'e2e-tauri/graph.e2e.ts': '@graph',
}
const MAP = {
  specs: ['e2e/alpha.spec.ts', 'e2e/beta.spec.ts', 'e2e/gamma.spec.ts', 'e2e/gone.spec.ts'],
  files: {
    'src/editor/only-alpha.ts': '0',
    'src/editor/alpha-and-beta.ts': '0-1',
    'src/editor/beta-and-gone.ts': '1 3',
    'src/app.tsx': '0-3',
  },
}

/** @param {string[]} paths @param {{ map?: string | null, flags?: string[] }} [opts] */
function withMap(paths, { map = JSON.stringify(MAP), flags = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'e2e-related-map-'))
  try {
    const dir = join(root, 'repo')
    const env = scrubbedGitEnv(root)
    initScratchRepo(dir, env)
    mkdirSync(join(dir, 'e2e'))
    mkdirSync(join(dir, 'e2e-tauri'))
    for (const [file, tag] of Object.entries(MAPPED_SPECS)) {
      const lane = file === 'e2e/beta.spec.ts' ? '// @real-backend\n' : ''
      writeFileSync(join(dir, file), `${lane}test('it works ${tag}', () => {})\n`)
    }
    if (map !== null) writeFileSync(join(dir, 'e2e/coverage-map.json'), map)
    const res = spawnSync('bash', [SCRIPT, '--stdin', ...flags], {
      input: paths.join('\n'),
      cwd: dir,
      env,
      encoding: 'utf8',
    })
    return {
      status: res.status,
      stderr: res.stderr,
      out: res.stdout,
      playwright: laneSpecs(res.stdout, 'npx playwright test'),
      bridge: laneSpecs(res.stdout, 'just e2e-bridge'),
      wdio: laneSpecs(res.stdout, 'npm run test:e2e-tauri'),
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

void test('a src/ file in the map picks the specs that run it, whatever their tags', () => {
  const picked = withMap(['src/editor/only-alpha.ts'])
  assert.equal(picked.status, 0, picked.stderr)
  assert.deepEqual(picked.playwright, ['e2e/alpha.spec.ts'])
  assert.match(picked.out, /^Playwright: 1 spec\(s\), running a changed file$/m)
  // The WebdriverIO lane has no map: the path's area still picks there.
  assert.deepEqual(picked.wdio, ['e2e-tauri/editor.e2e.ts'])
})

void test('the picks of several mapped files, a changed spec and an unmapped file add up', () => {
  const picked = withMap([
    'src/editor/only-alpha.ts',
    'src/editor/beta-and-gone.ts',
    'e2e/gamma.spec.ts',
  ])
  assert.deepEqual(picked.playwright, [
    'e2e/alpha.spec.ts',
    'e2e/beta.spec.ts',
    'e2e/gamma.spec.ts',
  ])
  assert.match(picked.out, /^Playwright: 3 spec\(s\), changed, or running a changed file$/m)

  const withTags = withMap(['src/editor/only-alpha.ts', 'src/graph/new.ts'])
  assert.deepEqual(withTags.playwright, ['e2e/alpha.spec.ts'])
  const editorToo = withMap(['src/editor/only-alpha.ts', 'src/editor/new.ts'])
  assert.deepEqual(editorToo.playwright, [
    'e2e/alpha.spec.ts',
    'e2e/beta.spec.ts',
    'e2e/gamma.spec.ts',
  ])
  assert.match(
    editorToo.out,
    /^Playwright: 3 spec\(s\), running a changed file, or tagged @editor$/m,
  )
})

void test('a mapped spec that no longer exists is not picked', () => {
  assert.deepEqual(withMap(['src/editor/beta-and-gone.ts']).playwright, ['e2e/beta.spec.ts'])
})

void test('a file every mapped spec runs picks the whole Playwright and Bridge lanes', () => {
  const picked = withMap(['src/app.tsx'])
  assert.equal(picked.playwright, 'ALL')
  assert.equal(picked.bridge, 'ALL')
  assert.match(picked.out, /^Playwright: src\/app\.tsx \(every spec runs it\) changed/m)
})

void test('a src/ file the map lacks is picked by its area, or whole with none', () => {
  assert.deepEqual(withMap(['src/graph/new.ts']).playwright, ['e2e/alpha.spec.ts'])
  const noArea = withMap(['src/lib/new.ts'])
  assert.equal(noArea.playwright, 'ALL')
  assert.match(noArea.out, /src\/lib\/new\.ts \(not in the coverage map, no area\) changed/)
})

void test('the Bridge pick is the listed specs among those that run the file', () => {
  assert.deepEqual(withMap(['src/editor/alpha-and-beta.ts']).bridge, ['e2e/beta.spec.ts'])
  assert.deepEqual(withMap(['src/editor/only-alpha.ts']).bridge, [])
})

const PR_TIER = { flags: ['--pr-tier'] }

void test('--pr-tier adds the specs tagged with the areas of a file the map holds', () => {
  const local = withMap(['src/editor/only-alpha.ts'])
  assert.deepEqual(local.playwright, ['e2e/alpha.spec.ts'])
  const pr = withMap(['src/editor/only-alpha.ts'], PR_TIER)
  assert.equal(pr.status, 0, pr.stderr)
  // alpha runs the file; beta and gamma are tagged @editor.
  assert.deepEqual(pr.playwright, ['e2e/alpha.spec.ts', 'e2e/beta.spec.ts', 'e2e/gamma.spec.ts'])
  assert.deepEqual(pr.bridge, ['e2e/beta.spec.ts'])
})

void test('--pr-tier picks a spec the map does not hold whatever its tags', () => {
  // gamma is on disk and not in this map, as if added after it was built.
  const map = JSON.stringify({
    specs: ['e2e/alpha.spec.ts', 'e2e/beta.spec.ts'],
    files: { 'src/lib/x.ts': '0', 'src/lib/y.ts': '1' },
  })
  // No area in the path, so only the map and the unknown spec can pick.
  assert.deepEqual(withMap(['src/lib/x.ts'], { map }).playwright, ['e2e/alpha.spec.ts'])
  assert.deepEqual(withMap(['src/lib/x.ts'], { map, ...PR_TIER }).playwright, [
    'e2e/alpha.spec.ts',
    'e2e/gamma.spec.ts',
  ])
})

void test('--pr-tier keeps the whole-lane and nothing-to-run verdicts', () => {
  assert.equal(withMap(['src/app.tsx'], PR_TIER).playwright, 'ALL')
  assert.deepEqual(withMap(['docs/BUILD.md'], PR_TIER).playwright, [])
  assert.deepEqual(withMap(['src-tauri/src/lib.rs'], PR_TIER).playwright, [])
})

void test('a missing or unreadable map fails instead of picking nothing', () => {
  for (const map of [null, '{ not json', JSON.stringify({ ...MAP, files: { 'src/a.ts': 'x' } })]) {
    const res = withMap(['src/a.ts'], { map })
    assert.equal(res.status, 2, res.out)
    assert.match(res.stderr, /could not read e2e\/coverage-map\.json/)
  }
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

// A UI path the map lacks picks the mock pick's listed specs, tagged @search.
void test('a Rust change picks the bridge specs a UI change of its areas picks', () => {
  assert.equal(listedOut.status, 0, listedOut.stderr)
  const rust = bridgePick(['src-tauri/agaric-store/src/fts/mod.rs'])
  assert.ok(Array.isArray(rust) && rust.length > 0, String(rust))
  assert.deepEqual(rust, bridgePick([UNMAPPED.search]))
})

// A migration reshapes what every command reads; a path with no area could reach any of them.
for (const path of [
  'src-tauri/migrations/0015_page_aliases.sql',
  'src-tauri/Cargo.toml',
  'e2e/helpers.ts',
  'e2e/helpers/editor.ts',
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
  { path: 'e2e/helpers/editor.ts', playwright: 'ALL', wdio: [] },
  { path: 'src/lib/tauri-mock/seed.ts', playwright: 'ALL', wdio: [] },
  { path: 'e2e-tauri/helpers.ts', playwright: [], wdio: 'ALL' },
  { path: UNMAPPED.noArea, playwright: 'ALL', wdio: 'ALL' },
  { path: 'src-tauri/tauri.conf.json', playwright: 'ALL', wdio: 'ALL' },
  { path: 'tsconfig.app.json', playwright: 'ALL', wdio: 'ALL' },
]) {
  void test(`${path} runs whole lanes`, () => {
    assert.deepEqual(select([path]), { playwright, wdio })
  })
}

void test('a changed spec runs alone, and a deleted spec, a doc or the coverage map runs nothing', () => {
  const paths = [
    'e2e/smoke.spec.ts',
    'e2e/gone.spec.ts',
    'e2e-tauri/gone.e2e.ts',
    'docs/BUILD.md',
    'e2e/coverage-map.json',
  ]
  assert.deepEqual(select(paths), { playwright: ['e2e/smoke.spec.ts'], wdio: [] })
})

// `mcp-settings-channel.e2e.ts` reads the tones.
void test('a smoke-lane fixture runs the whole WebdriverIO lane', () => {
  assert.deepEqual(select(['e2e-tauri/fixtures/tone.mp3']), { playwright: [], wdio: 'ALL' })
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
function runWith(paths, { flag = '--run', npxStatus = 0, cargoStatus = 0, env = {} } = {}) {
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
      env: {
        ...process.env,
        PATH: `${root}:${process.env['PATH']}`,
        PW_PORT: '',
        E2E_DEFER_TO_CI: '',
        ...env,
      },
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

void test('--run runs a pick of any size, after saying how long its tests take', () => {
  const many = SOME_SPECS.slice(0, 40)
  const res = runWith(many)
  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls.length, 1)
  assert.ok(res.calls[0].endsWith(`--pass-with-no-tests ${many.join(' ')}`), res.calls[0])
  assert.match(
    res.out,
    /^running 40 Playwright spec\(s\), about \d+ test minute\(s\) split over the workers on port \d+: /m,
  )
})

void test('--run leaves a whole lane and nothing to CI without running', () => {
  const whole = runWith(['e2e/helpers.ts'])
  const nothing = runWith(['docs/BUILD.md'])
  for (const r of [whole, nothing]) {
    assert.equal(r.status, 0, r.out)
    assert.deepEqual(r.calls, [])
  }
  assert.match(whole.out, /CI runs the whole lane \(Playwright: the selection is the whole lane\)/)
  assert.match(nothing.out, /Playwright: nothing to run/)
})

void test('E2E_DEFER_TO_CI leaves a pick to CI, saying its size, in both lanes', () => {
  const env = { E2E_DEFER_TO_CI: '1' }
  const mock = runWith([SOME_SPECS[0]], { env })
  const bridge = runWith([BRIDGED], { flag: '--run-bridge', env })
  for (const r of [mock, bridge]) {
    assert.equal(r.status, 0, r.out)
    assert.deepEqual(r.calls, [])
  }
  assert.match(
    mock.out,
    /^left to CI, which runs the whole lane \(E2E_DEFER_TO_CI is set\): 1 Playwright spec\(s\), about \d+ test minute/m,
  )
  assert.match(bridge.out, /^left to CI, .*: 1 Bridge spec\(s\)$/m)
})

const BRIDGED = LISTED[0]

void test('a picked @real-backend spec also gets the bridge command', () => {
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

void test('--run-bridge runs a pick of any size', () => {
  const many = LISTED.slice(0, 40)
  const res = runWith(many, { flag: '--run-bridge' })
  assert.equal(res.status, 0, res.out)
  assert.ok(res.calls[2]?.endsWith(`playwright test ${many.join(' ')}`), res.calls[2])
  assert.match(res.out, /^running 40 Bridge spec\(s\) on port \d+: /m)
})

void test('--run-bridge leaves a whole lane and nothing to CI without building', () => {
  const whole = runWith(['src-tauri/Cargo.toml'], { flag: '--run-bridge' })
  const nothing = runWith(['docs/BUILD.md'], { flag: '--run-bridge' })
  for (const r of [whole, nothing]) {
    assert.equal(r.status, 0, r.out)
    assert.deepEqual(r.calls, [])
  }
  assert.match(whole.out, /CI runs the whole lane \(Bridge: the selection is the whole lane\)/)
  assert.match(nothing.out, /Bridge: nothing to run/)
})
