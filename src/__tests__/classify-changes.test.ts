import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// @ts-expect-error — no type declarations for the .mjs helper.
import * as scratchGit from '../../scripts/lib/git-scratch-guard.mjs'

// `scripts/classify-changes.sh` decides which CI lanes a PR skips, and
// `validate-all` trusts it to say when a skip is allowed: a wrong `false`
// lets a change merge with its suite never run.
const SCRIPT = join(__dirname, '../../scripts/classify-changes.sh')

function parse(stdout: string): Record<string, string> {
  return Object.fromEntries(
    stdout
      .trim()
      .split('\n')
      .map((line) => {
        const eq = line.indexOf('=')
        return [line.slice(0, eq), line.slice(eq + 1)]
      }),
  )
}

function classify(paths: string[], cwd?: string): Record<string, string> {
  const res = spawnSync('bash', [SCRIPT, '--stdin'], {
    input: paths.join('\n'),
    encoding: 'utf8',
    ...(cwd === undefined ? {} : { cwd }),
  })
  expect(res.status, res.stderr).toBe(0)
  return parse(res.stdout)
}

// A changed spec is listed only while it is on disk (a deleted spec cannot
// fail), so these run in a tree holding exactly `onDisk`.
function classifyWith(
  onDisk: string[],
  paths: string[],
  contents: Record<string, string> = {},
): Record<string, string> {
  const root = mkdtempSync(join(tmpdir(), 'classify-specs-'))
  try {
    for (const file of [...onDisk, ...Object.keys(contents)]) {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), contents[file] ?? '')
    }
    return classify(paths, root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function classifyEvent(cwd: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const res = spawnSync('bash', [SCRIPT], { cwd, env, encoding: 'utf8' })
  expect(res.status, res.stderr).toBe(0)
  return parse(res.stdout)
}

const FULL_SET = {
  docs_only: 'false',
  docs: 'true',
  frontend: 'true',
  backend: 'true',
  rust_tests: 'true',
  ci: 'true',
  desktop: 'true',
  android: 'true',
  vitest: 'true',
  vitest_e2e_tauri: 'false',
  playwright: 'true',
  playwright_specs: '',
  playwright_shards: '[1, 2, 3]',
  bridge: 'true',
  bridge_specs: '',
  bridge_shards: '[1, 2, 3, 4, 5, 6]',
  real_backend: 'true',
  real_backend_specs: '',
  rust_build: 'true',
}

const DOCS_ONLY = {
  docs_only: 'true',
  docs: 'true',
  frontend: 'false',
  backend: 'false',
  rust_tests: 'false',
  ci: 'false',
  desktop: 'false',
  android: 'false',
  vitest: 'false',
  vitest_e2e_tauri: 'false',
  playwright: 'false',
  playwright_specs: '',
  playwright_shards: '[1, 2, 3]',
  bridge: 'false',
  bridge_specs: '',
  bridge_shards: '[1, 2, 3, 4, 5, 6]',
  real_backend: 'false',
  real_backend_specs: '',
  rust_build: 'false',
}

const CI_ONLY = { ...DOCS_ONLY, docs_only: 'false', docs: 'false', ci: 'true' }

// Backend paths only `lint` reads: its Rust half runs, nothing else does.
const LINT_ONLY_RUST = {
  backend: 'true',
  rust_tests: 'false',
  rust_build: 'false',
  desktop: 'false',
  android: 'false',
  real_backend: 'false',
  vitest: 'false',
  playwright: 'false',
}

describe('classify-changes.sh', () => {
  it('a docs-only diff runs no suite', () => {
    expect(classify(['docs/session-log/session-1.md', 'README.md'])).toEqual(DOCS_ONLY)
  })

  it('a docs path sets only docs, wherever it lives', () => {
    expect(
      classify([
        'src-tauri/tests/AGENTS.md',
        'src-tauri/migrations/AGENTS.md',
        'src/stores/AGENTS.md',
        'e2e-tauri/AGENTS.md',
        '.claude/skills/batch-issues/SKILL.md',
      ]),
    ).toEqual(DOCS_ONLY)
  })

  it('a docs path next to a real change adds nothing to it', () => {
    const out = classify([
      'src-tauri/tests/AGENTS.md',
      'src/stores/AGENTS.md',
      '.claude/skills/batch-issues/SKILL.md',
      '.github/workflows/dco.yml',
    ])
    expect(out).toMatchObject({
      docs_only: 'false',
      docs: 'true',
      frontend: 'false',
      backend: 'false',
      ci: 'true',
      desktop: 'false',
      android: 'false',
      vitest: 'false',
      playwright: 'false',
      real_backend: 'false',
    })
  })

  it('real-backend specs alone run only those specs, and neither vitest nor Playwright', () => {
    const out = classifyWith(
      ['e2e-tauri/history.e2e.ts', 'e2e-tauri/smoke.e2e.ts'],
      ['docs/session-log/session-2.md', 'e2e-tauri/history.e2e.ts', 'e2e-tauri/smoke.e2e.ts'],
    )
    expect(out).toMatchObject({
      docs_only: 'false',
      frontend: 'true',
      vitest: 'false',
      vitest_e2e_tauri: 'false',
      playwright: 'false',
      real_backend: 'true',
      real_backend_specs: 'e2e-tauri/history.e2e.ts e2e-tauri/smoke.e2e.ts',
    })
  })

  it('a deleted real-backend spec is not passed, and alone runs nothing', () => {
    const paths = ['e2e-tauri/gone.e2e.ts', 'e2e-tauri/smoke.e2e.ts']
    expect(classifyWith(['e2e-tauri/smoke.e2e.ts'], paths)).toMatchObject({
      real_backend: 'true',
      real_backend_specs: 'e2e-tauri/smoke.e2e.ts',
    })
    expect(classifyWith([], ['e2e-tauri/gone.e2e.ts'])).toMatchObject({
      vitest: 'false',
      playwright: 'false',
      real_backend: 'false',
      real_backend_specs: '',
    })
  })

  it('an e2e-tauri helper runs its vitest files alone and every real-backend spec', () => {
    const out = classifyWith(
      ['e2e-tauri/escape-property-line.e2e.ts'],
      ['e2e-tauri/escape-property-line.e2e.ts', 'e2e-tauri/helpers.ts'],
    )
    expect(out).toMatchObject({
      vitest: 'false',
      vitest_e2e_tauri: 'true',
      playwright: 'false',
      real_backend: 'true',
      real_backend_specs: '',
    })
  })

  it('an e2e-tauri vitest file runs those vitest files alone', () => {
    expect(classify(['e2e-tauri/helpers.test.ts'])).toMatchObject({
      vitest: 'false',
      vitest_e2e_tauri: 'true',
      playwright: 'false',
      real_backend: 'false',
    })
  })

  it('e2e-tauri plus any app path runs both browser suites whole, and only the changed smoke spec', () => {
    const out = classifyWith(
      ['e2e-tauri/history.e2e.ts'],
      ['e2e-tauri/history.e2e.ts', 'e2e-tauri/helpers.test.ts', 'src/lib/date-utils.ts'],
    )
    expect(out).toMatchObject({
      vitest: 'true',
      vitest_e2e_tauri: 'false',
      playwright: 'true',
      playwright_specs: '',
      real_backend: 'true',
      real_backend_specs: 'e2e-tauri/history.e2e.ts',
    })
  })

  it('a vitest test file runs the whole vitest suite and nothing else', () => {
    const out = classify([
      'src/lib/__tests__/date-utils.test.ts',
      'src/components/__tests__/BlockTree.test.tsx',
      'src/lib/search-query/parse.spec.ts',
      'docs/session-log/session-4.md',
    ])
    expect(out).toMatchObject({
      frontend: 'true',
      vitest: 'true',
      vitest_e2e_tauri: 'false',
      playwright: 'false',
      real_backend: 'false',
      desktop: 'false',
    })
  })

  it.each([
    'src/lib/tauri-mock/handlers/search.ts',
    'src/lib/tauri-mock/__tests__/conformance-fuzz-bridge.ts',
  ])('the mock %s runs the Rust tests, whose conformance fuzz drives it', (path) => {
    expect(classify([path])).toMatchObject({ rust_tests: 'true' })
  })

  it.each([
    [
      'docs/TROUBLESHOOTING.md',
      'a Rust test checks the anchor the startup-failure dialog links to',
    ],
    ['src/lib/bindings.ts', '`ts_bindings_up_to_date` diffs it'],
  ])('%s runs the Rust tests: %s', (path) => {
    expect(classify([path])).toMatchObject({ docs_only: 'false', rust_tests: 'true' })
  })

  it.each(['src/test-setup.ts', 'src/lib/tauri-mock/__tests__/conformance-coverage.test.ts'])(
    'shared test infrastructure %s runs every mock-backed lane whole, and no smoke lane',
    (path) => {
      expect(classify([path])).toMatchObject({
        vitest: 'true',
        playwright: 'true',
        playwright_specs: '',
        real_backend: 'false',
      })
    },
  )

  it.each(['vitest.config.ts', 'playwright.config.ts', 'wdio.conf.ts'])(
    'the test runner config %s runs vitest and Playwright whole',
    (path) => {
      expect(classify([path])).toMatchObject({
        vitest: 'true',
        playwright: 'true',
        playwright_specs: '',
      })
    },
  )

  it('Playwright specs alone run only those specs, and no vitest', () => {
    const specs = ['e2e/app-chrome.spec.ts', 'e2e/deep-link.spec.ts']
    expect(classifyWith(specs, [...specs, 'docs/x.md'])).toMatchObject({
      vitest: 'false',
      vitest_e2e_tauri: 'false',
      playwright: 'true',
      playwright_specs: 'e2e/app-chrome.spec.ts e2e/deep-link.spec.ts',
      real_backend: 'false',
    })
  })

  describe('the bridge lane', () => {
    const onBridge = (...specs: string[]) =>
      Object.fromEntries(specs.map((spec) => [`e2e/${spec}`, '// @real-backend\n']))
    const specs = ['e2e/listed.spec.ts', 'e2e/unlisted.spec.ts']

    it('skips a change to specs with no @real-backend line', () => {
      const out = classifyWith(specs, ['e2e/unlisted.spec.ts'], onBridge('listed.spec.ts'))
      expect(out).toMatchObject({ playwright: 'true', bridge: 'false' })
    })

    it('runs on a change to a @real-backend spec', () => {
      const out = classifyWith(specs, specs, onBridge('listed.spec.ts'))
      expect(out).toMatchObject({ playwright: 'true', bridge: 'true' })
    })

    it('deals a pick over its share of the shards the whole lane has', () => {
      const listed = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((name) => `${name}.spec.ts`)
      const picked = listed.slice(0, 4).map((name) => `e2e/${name}`)
      expect(classifyWith(picked, picked, onBridge(...listed))).toMatchObject({
        bridge_specs: picked.join(' '),
        bridge_shards: '[1, 2, 3]',
      })
    })

    it('runs when no spec has the line (fail-closed)', () => {
      const out = classifyWith(specs, ['e2e/unlisted.spec.ts'])
      expect(out['bridge']).toBe('true')
    })

    it('runs on a Rust change and on the Playwright lane run whole', () => {
      expect(classify(['src-tauri/src/lib.rs'])).toMatchObject({
        rust_build: 'true',
        bridge: 'true',
      })
      expect(classify(['src/lib/tauri-mock/seed.ts'])['bridge']).toBe('true')
    })

    // The bridge bin and `mcp-tests` compile no test target: a Rust test-only change runs
    // the Rust suites alone.
    it.each([
      'src-tauri/tests/commands/block_cmd_tests.rs',
      'src-tauri/agaric-sync/src/sync_daemon/tests.rs',
    ])('skips the Rust test-only %s, which the Rust suites still run', (path) => {
      expect(classify([path])).toMatchObject({
        rust_tests: 'true',
        rust_build: 'false',
        bridge: 'false',
        real_backend: 'false',
      })
    })

    // The mock runs the Rust conformance fuzz, and reaches the bridge through Playwright.
    it('runs on a mock change through the Playwright lane, building no Rust', () => {
      expect(classify(['src/lib/tauri-mock/bridge.ts'])).toMatchObject({
        rust_tests: 'true',
        rust_build: 'false',
        playwright: 'true',
        bridge: 'true',
      })
    })
  })

  it('a deleted Playwright spec is not passed, and alone runs nothing', () => {
    const paths = ['e2e/gone.spec.ts', 'e2e/app-chrome.spec.ts']
    expect(classifyWith(['e2e/app-chrome.spec.ts'], paths)['playwright_specs']).toBe(
      'e2e/app-chrome.spec.ts',
    )
    expect(classifyWith([], ['e2e/gone.spec.ts'])).toMatchObject({
      vitest: 'false',
      playwright: 'false',
      playwright_specs: '',
    })
  })

  it('the coverage map runs no suite, and the shard times still run Playwright', () => {
    expect(classify(['e2e/coverage-map.json'])).toMatchObject({
      frontend: 'true',
      vitest: 'false',
      playwright: 'false',
      bridge: 'false',
    })
    expect(classify(['e2e/spec-durations.json'])['playwright']).toBe('true')
  })

  it('a Playwright spec named outside plain path characters runs every shard', () => {
    const spec = 'e2e/foo[1].spec.ts'
    expect(classifyWith([spec], [spec])).toMatchObject({ playwright: 'true', playwright_specs: '' })
  })

  it('a real-backend spec named outside plain path characters runs every spec', () => {
    const spec = 'e2e-tauri/foo bar.e2e.ts'
    expect(classifyWith([spec], [spec])).toMatchObject({
      real_backend: 'true',
      real_backend_specs: '',
    })
  })

  it('tauri.conf.json, which a Playwright spec reads, runs every shard', () => {
    expect(classify(['src-tauri/tauri.conf.json'])).toMatchObject({
      playwright: 'true',
      playwright_specs: '',
    })
  })

  it.each(['e2e/helpers.ts', 'e2e/helpers/editor.ts'])(
    '%s, a Playwright helper, runs every shard, and still no vitest',
    (helper) => {
      const out = classifyWith(['e2e/app-chrome.spec.ts'], ['e2e/app-chrome.spec.ts', helper])
      expect(out).toMatchObject({ vitest: 'false', playwright: 'true', playwright_specs: '' })
    },
  )

  it('a Playwright spec next to a vitest test file runs vitest whole and that spec', () => {
    const out = classifyWith(
      ['e2e/app-chrome.spec.ts'],
      ['e2e/app-chrome.spec.ts', 'src/lib/__tests__/date-utils.test.ts'],
    )
    expect(out).toMatchObject({
      vitest: 'true',
      playwright: 'true',
      playwright_specs: 'e2e/app-chrome.spec.ts',
    })
  })

  it('a long list of changed specs is still a list, with no cap', () => {
    const specs = Array.from({ length: 21 }, (_, i) => `e2e/s${i}.spec.ts`)
    expect(classifyWith(specs, specs)['playwright_specs']).toBe(specs.join(' '))
  })

  // The PR tier of #7340: a UI path runs the specs `e2e-related.sh --pr-tier`
  // picks for it. Each case runs in a scratch repository with its own specs,
  // some of them on the bridge lane, and coverage map, since the pick reads both.
  describe('the e2e pick for a UI path', () => {
    const SPECS = {
      'e2e/alpha.spec.ts': '@graph',
      'e2e/beta.spec.ts': '@editor',
      'e2e/gamma.spec.ts': '@graph',
      'e2e/new.spec.ts': '@sync',
    }
    const BRIDGED = new Set(['e2e/beta.spec.ts', 'e2e/gamma.spec.ts'])
    const MAP = {
      specs: ['e2e/alpha.spec.ts', 'e2e/beta.spec.ts', 'e2e/gamma.spec.ts'],
      files: {
        'src/components/OnlyAlpha.tsx': '0',
        'src/editor/only-alpha.ts': '0',
        'src/App.tsx': '0-2',
      },
    }

    // `stub.legs` replaces what `playwright-shard.mjs --legs` does, through a
    // `node` ahead of the real one on PATH.
    function pick(
      paths: string[],
      map: string | null = JSON.stringify(MAP),
      specs: Record<string, string> = SPECS,
      stub: { legs?: string } = {},
    ) {
      const root = mkdtempSync(join(tmpdir(), 'classify-pick-'))
      try {
        const dir = join(root, 'repo')
        const env = scratchGit.scrubbedGitEnv(root)
        return scratchGit.withScrubbedProcessEnv(root, () => {
          scratchGit.initScratchRepo(dir, env)
          mkdirSync(join(dir, 'e2e'))
          mkdirSync(join(dir, 'e2e-tauri'))
          for (const [file, tag] of Object.entries(specs)) {
            const lane = BRIDGED.has(file) ? '// @real-backend\n' : ''
            writeFileSync(join(dir, file), `${lane}test('it works ${tag}', () => {})\n`)
          }
          writeFileSync(join(dir, 'e2e-tauri/editor.e2e.ts'), "it('works @editor', () => {})\n")
          if (map !== null) writeFileSync(join(dir, 'e2e/coverage-map.json'), map)
          let path = process.env['PATH'] ?? ''
          if (stub.legs !== undefined) {
            writeFileSync(
              join(root, 'node'),
              `#!/usr/bin/env bash\nif [ "$2" = --legs ]; then ${stub.legs}; exit; fi\nexec "${process.execPath}" "$@"\n`,
              { mode: 0o755 },
            )
            path = `${root}:${path}`
          }
          const res = spawnSync('bash', [SCRIPT, '--stdin'], {
            input: paths.join('\n'),
            cwd: dir,
            env: { ...env, PATH: path },
            encoding: 'utf8',
          })
          expect(res.status, res.stderr).toBe(0)
          return { ...parse(res.stdout), log: res.stderr }
        })
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }

    const WHOLE = {
      playwright: 'true',
      playwright_specs: '',
      playwright_shards: '[1, 2, 3]',
      bridge: 'true',
      bridge_specs: '',
      bridge_shards: '[1, 2, 3, 4, 5, 6]',
    }

    it('runs the specs that execute the file and the ones the map does not hold, on one shard', () => {
      // No area in the path: alpha by the map, `new` because the map lacks it.
      const out = pick(['src/components/OnlyAlpha.tsx'])
      expect(out).toMatchObject({
        vitest: 'true',
        playwright: 'true',
        playwright_specs: 'e2e/alpha.spec.ts e2e/new.spec.ts',
        playwright_shards: '[1]',
        // Neither picked spec has a `// @real-backend` line.
        bridge: 'false',
        bridge_specs: '',
      })
    })

    it("adds the specs tagged with the path's areas, and the bridge runs the listed ones", () => {
      const out = pick(['src/editor/only-alpha.ts'])
      expect(out).toMatchObject({
        playwright_specs: 'e2e/alpha.spec.ts e2e/beta.spec.ts e2e/new.spec.ts',
        bridge: 'true',
        bridge_specs: 'e2e/beta.spec.ts',
        bridge_shards: '[1]',
      })
    })

    it('adds the changed specs to the pick', () => {
      const out = pick(['src/components/OnlyAlpha.tsx', 'e2e/gamma.spec.ts'])
      expect(out['playwright_specs']).toBe('e2e/alpha.spec.ts e2e/gamma.spec.ts e2e/new.spec.ts')
      expect(out['bridge_specs']).toBe('e2e/gamma.spec.ts')
    })

    it('logs the specs the pick leaves out', () => {
      expect(pick(['src/components/OnlyAlpha.tsx']).log).toContain(
        'Playwright pick: 2 spec(s) on shards [1]. Skipped: e2e/beta.spec.ts e2e/gamma.spec.ts',
      )
    })

    it('runs both lanes whole for a file every spec runs', () => {
      expect(pick(['src/App.tsx'])).toMatchObject(WHOLE)
    })

    it('runs both lanes whole for a file the map lacks with no area', () => {
      expect(pick(['src/lib/unmapped.ts'])).toMatchObject(WHOLE)
    })

    it('picks a file the map lacks by its areas', () => {
      expect(pick(['src/editor/unmapped.ts'])['playwright_specs']).toBe(
        'e2e/beta.spec.ts e2e/new.spec.ts',
      )
    })

    it('runs both lanes whole when the map is missing or unreadable', () => {
      for (const map of [null, '{ not json']) {
        const out = pick(['src/components/OnlyAlpha.tsx'], map)
        expect(out).toMatchObject(WHOLE)
        expect(out.log).toContain('e2e-related.sh failed')
      }
    })

    it('runs the Playwright lane whole when a path beside the UI file needs it whole', () => {
      for (const other of ['package-lock.json', 'src/lib/tauri-mock/seed.ts', 'e2e/helpers.ts']) {
        expect(pick(['src/components/OnlyAlpha.tsx', other]), other).toMatchObject(WHOLE)
      }
    })

    // Module-level data the map cannot see, read by every area: the accessible
    // names specs select by, and the chords they press.
    it('runs both lanes whole for a string table or the shortcut catalog, whatever area its path names', () => {
      expect(pick(['src/lib/i18n/editor.ts'])).toMatchObject(WHOLE)
      expect(pick(['src/lib/keyboard-config/catalog.ts'])).toMatchObject(WHOLE)
      expect(pick(['src/lib/keyboard-config.ts'])).toMatchObject(WHOLE)
      expect(pick(['src/components/OnlyAlpha.tsx', 'src/lib/i18n/de/editor.ts'])).toMatchObject(
        WHOLE,
      )
    })

    it('runs the lane whole when the shards for a pick cannot be worked out', () => {
      const out = pick(['src/components/OnlyAlpha.tsx'], JSON.stringify(MAP), SPECS, {
        legs: 'exit 1',
      })
      expect(out).toMatchObject({ ...WHOLE, bridge: 'true' })
      expect(
        pick(['src/components/OnlyAlpha.tsx'], JSON.stringify(MAP), SPECS, { legs: 'echo 0' }),
      ).toMatchObject(WHOLE)
    })

    it('keeps the whole bridge lane for a Rust path beside the UI file', () => {
      expect(pick(['src/components/OnlyAlpha.tsx', 'src-tauri/src/lib.rs'])).toMatchObject({
        playwright_specs: 'e2e/alpha.spec.ts e2e/new.spec.ts',
        bridge: 'true',
        bridge_specs: '',
        bridge_shards: '[1, 2, 3, 4, 5, 6]',
      })
    })

    // The list reaches Playwright as regexes: `[1]` would match another file.
    it('runs the lane whole for a spec the pick names outside plain path characters', () => {
      const odd = { 'e2e/a[1].spec.ts': '@graph', 'e2e/beta.spec.ts': '@editor' }
      const map = JSON.stringify({
        specs: ['e2e/a[1].spec.ts', 'e2e/beta.spec.ts'],
        files: { 'src/components/Odd.tsx': '0', 'src/components/Plain.tsx': '1' },
      })
      expect(pick(['src/components/Plain.tsx'], map, odd)['playwright_specs']).toBe(
        'e2e/beta.spec.ts',
      )
      expect(pick(['src/components/Odd.tsx'], map, odd)).toMatchObject(WHOLE)
    })
  })

  it('an unclassifiable path next to specs runs every lane whole', () => {
    const out = classifyWith(
      ['e2e/app-chrome.spec.ts', 'e2e-tauri/smoke.e2e.ts'],
      ['e2e/app-chrome.spec.ts', 'e2e-tauri/smoke.e2e.ts', 'rust-toolchain.toml'],
    )
    expect(out).toMatchObject({
      vitest: 'true',
      vitest_e2e_tauri: 'false',
      playwright: 'true',
      playwright_specs: '',
      real_backend: 'true',
      real_backend_specs: '',
    })
  })

  it('Rust-test-only files skip both bundle builds and the real lane, not the Rust suites', () => {
    const out = classify([
      'docs/session-log/session-3.md',
      'src-tauri/src/mcp/tools_ro/tests.rs',
      'src-tauri/tests/commands/block_cmd_tests.rs',
      'src-tauri/agaric-engine/tests/reverse_tests.rs',
      'src-tauri/agaric-sync/src/dag_tests/mod.rs',
      'src-tauri/agaric-store/src/op_log/tests/append.rs',
      'src-tauri/agaric-sync/src/sync_files_tests.rs',
    ])
    expect(out).toMatchObject({
      backend: 'true',
      rust_tests: 'true',
      desktop: 'false',
      android: 'false',
      real_backend: 'false',
      vitest: 'false',
      vitest_e2e_tauri: 'false',
      playwright: 'false',
    })
  })

  it.each([
    'src-tauri/.config/nextest.toml',
    'src-tauri/agaric-engine/src/snapshots/agaric_engine__import__tests__corpus_agaric_export.snap',
    'src-tauri/proptest-regressions/dag/proptest_b2.txt',
    'src-tauri/agaric-sync/proptest-regressions/sync_protocol/protocol_proptest.txt',
  ])('Rust test data %s runs the Rust suites and no build', (path) => {
    expect(classify([path])).toMatchObject({
      backend: 'true',
      rust_tests: 'true',
      desktop: 'false',
      android: 'false',
      real_backend: 'false',
    })
  })

  // `mcp-tests` runs its stub smoke under nextest's `ci` profile.
  it('the nextest config runs mcp-tests', () => {
    expect(classify(['src-tauri/.config/nextest.toml'])['rust_build']).toBe('true')
  })

  it.each([
    'src-tauri/benches/interactive_slo.rs',
    'src-tauri/benches/groups/history_bench.rs',
    'src-tauri/fuzz/fuzz_targets/fts_strip.rs',
    'src-tauri/fuzz/Cargo.toml',
    'src-tauri/clippy.toml',
    'src-tauri/deny.toml',
    'src-tauri/osv-scanner.toml',
    'src-tauri/dynamic-sql-baseline.txt',
    'src-tauri/migrations-test-coverage-baseline.txt',
    'src-tauri/table-ownership-baseline.txt',
    'src-tauri/unsafe-allowlist.txt',
    'src-tauri/.env.example',
    'src-tauri/.cargo/mutants.toml',
    'scripts/check-unsafe-allowlist.sh',
    'scripts/clippy-sqlx-check.sh',
    '.github/actions/sqlx-offline-check/action.yml',
  ])('%s is read only by lint: no Rust suite, build or real lane', (path) => {
    expect(classify([path])).toMatchObject(LINT_ONLY_RUST)
  })

  // `vite.config.ts` imports it, and Playwright's web server serves that build.
  it('the vendor chunk groups the Vite build reads run the Playwright lane', () => {
    expect(classify(['scripts/vendor-chunk-groups.ts'])).toMatchObject({
      playwright: 'true',
      playwright_specs: '',
    })
  })

  // Only the vitest tests read these scripts; no spec does.
  it.each([
    'scripts/check-store-layering.mjs',
    'scripts/run-mutation.mjs',
    'scripts/release.sh',
    'scripts/bump-version.sh',
    'scripts/real-backend-specs.sh',
    'scripts/lib/js-scanner.mjs',
    'scripts/lib/error-message.mjs',
    'scripts/lib/guard-file-source.mjs',
    'scripts/lib/git-scratch-guard.mjs',
    'scripts/lib/git-scratch-guard.sh',
  ])('%s runs vitest and no Playwright', (path) => {
    expect(classify([path])).toMatchObject({
      ci: 'true',
      vitest: 'true',
      playwright: 'false',
      bridge: 'false',
    })
  })

  // `conformance-coverage.test.ts` parses the first two, `backend-caps.test.ts` the next two,
  // and `property-save-utils-rust-parity.test.ts` `op.rs`; the bridge bin compiles them all.
  it.each([
    'src-tauri/src/commands/blocks/queries.rs',
    'src-tauri/src/commands/pages/metadata.rs',
    'src-tauri/src/commands/history.rs',
    'src-tauri/agaric-store/src/pagination/mod.rs',
    'src-tauri/agaric-store/src/op.rs',
  ])('%s, which a vitest test parses, runs vitest and the bridge, not Playwright', (path) => {
    expect(classify([path])).toMatchObject({
      frontend: 'true',
      vitest: 'true',
      playwright: 'false',
      rust_build: 'true',
      bridge: 'true',
    })
  })

  // `markdown-serializer.property.test.ts` round-trips the corpus; two waivers in
  // `conformance-coverage.test.ts` cite the Rust test, which must name their commands.
  it.each([
    'src-tauri/agaric-engine/tests/markdown-corpus/github-readme.txt',
    'src-tauri/tests/commands/sync_cmd_tests.rs',
  ])(
    '%s, test-only and read by a vitest test, runs vitest and the Rust suites, and no build',
    (path) => {
      expect(classify([path])).toMatchObject({
        frontend: 'true',
        vitest: 'true',
        playwright: 'false',
        rust_tests: 'true',
        rust_build: 'false',
      })
    },
  )

  it('docs/features/appearance.md, whose token list a vitest test checks, runs vitest alone', () => {
    expect(classify(['docs/features/appearance.md'])).toEqual({
      ...DOCS_ONLY,
      docs_only: 'false',
      frontend: 'true',
      vitest: 'true',
    })
  })

  // Read by vitest, the Rust conformance tests and four Playwright specs; the binary never
  // reads a fixture.
  it('a conformance fixture runs vitest, the Rust suites and Playwright, not the smoke lane', () => {
    expect(classify(['conformance/fixtures/create_block.json'])).toMatchObject({
      frontend: 'true',
      backend: 'true',
      rust_tests: 'true',
      rust_build: 'false',
      vitest: 'true',
      playwright: 'true',
      bridge: 'true',
      real_backend: 'false',
      desktop: 'false',
      android: 'false',
    })
  })

  // The classifier picks a PR's e2e specs with these, and this file is what tests that.
  it.each([
    'scripts/e2e-related.sh',
    'scripts/e2e-coverage-map.mjs',
    'scripts/playwright-shard.mjs',
    'scripts/classify-changes.sh',
    'scripts/lib/e2e-areas.sh',
  ])('%s, which the classifier picks specs with, runs vitest and the Playwright lane', (path) => {
    expect(classify([path])).toMatchObject({
      ci: 'true',
      vitest: 'true',
      playwright: 'true',
      playwright_specs: '',
    })
  })

  it('a lint-only path next to a build path runs the Rust suites and both builds', () => {
    expect(
      classify([
        'src-tauri/benches/interactive_slo.rs',
        'src-tauri/build.rs',
        'src-tauri/deny.toml',
      ]),
    ).toMatchObject({
      backend: 'true',
      rust_tests: 'true',
      desktop: 'true',
      android: 'true',
      real_backend: 'true',
    })
  })

  it('the rest of src-tauri/.cargo/ is not lint-only: a config.toml there sets every build', () => {
    expect(classify(['src-tauri/.cargo/config.toml'])).toMatchObject({
      backend: 'true',
      rust_tests: 'true',
      desktop: 'true',
    })
  })

  it.each(['justfile', '.editorconfig', '.vscode/extensions.json'])(
    '%s alone is ci: no suite',
    (path) => {
      expect(classify([path])).toEqual(CI_ONLY)
    },
  )

  // Only the mutation lanes read it, through scripts: no validate lane parses it.
  it('mutation-accepted.tsv alone is ci: no suite', () => {
    expect(classify(['mutation-accepted.tsv'])).toEqual(CI_ONLY)
  })

  // Read only by `lint`'s hooks and node tests, or by the release and publish workflows.
  it.each([
    '.nsprc',
    'osv-scanner.toml',
    '.oxlintrc.json',
    '.oxfmtrc.json',
    '_typos.toml',
    'components.json',
    'packaging/snap/snapcraft.yaml',
    'packaging/appimagehub/screenshots/journal.png',
  ])('%s alone is ci: no suite', (path) => {
    expect(classify([path])).toEqual(CI_ONLY)
  })

  // `scripts/fix-appimage-icons.sh` copies it into the AppImage.
  it('the AppImage metainfo is ci and builds the Linux bundle', () => {
    expect(classify(['packaging/appimagehub/io.github.jfolcini.Agaric.appdata.xml'])).toEqual({
      ...CI_ONLY,
      desktop: 'true',
    })
  })

  // Vitest tests read them; no spec, build or Rust suite does.
  it.each(['stryker.config.mjs', 'stryker.modules.mjs', 'stryker.vitest.config.mjs'])(
    '%s runs vitest alone',
    (path) => {
      expect(classify([path])).toEqual({
        ...DOCS_ONLY,
        docs_only: 'false',
        docs: 'false',
        frontend: 'true',
        vitest: 'true',
      })
    },
  )

  // The generated Android project is read by `android-build` alone.
  it.each([
    'src-tauri/gen/android/gradle/verification-metadata.xml',
    'src-tauri/gen/android/app/build.gradle.kts',
  ])('%s builds the APK and runs no Rust suite', (path) => {
    expect(classify([path])).toEqual({ ...CI_ONLY, android: 'true' })
  })

  it('justfile next to a manifest keeps the manifest backend', () => {
    expect(classify(['justfile', 'src-tauri/Cargo.toml'])).toMatchObject({
      backend: 'true',
      rust_tests: 'true',
      ci: 'true',
      desktop: 'true',
      android: 'true',
    })
  })

  // `.gitattributes` sets eol on the shell scripts; `.gitignore` decides which files Tailwind's
  // source scan and knip read, and `lint` runs knip only for `frontend`.
  it.each(['.gitattributes', '.gitignore'])(
    '%s steers tools in more than one lane, so it runs the full set',
    (path) => {
      expect(classify([path])).toMatchObject({
        frontend: 'true',
        backend: 'true',
        rust_tests: 'true',
        vitest: 'true',
        playwright: 'true',
        real_backend: 'true',
      })
    },
  )

  // A lane's own definition is a change to that lane: #6373 and #6375 edited cargo-tests'
  // command and cache key and merged with cargo-tests never run.
  it.each([
    '.github/workflows/_validate.yml',
    '.github/actions/toolchain/action.yml',
    '.github/actions/setup-node/action.yml',
  ])('%s runs every _validate.yml lane whole', (path) => {
    expect(classify([path])).toMatchObject({
      frontend: 'true',
      backend: 'true',
      rust_tests: 'true',
      rust_build: 'true',
      ci: 'true',
      vitest: 'true',
      playwright: 'true',
      playwright_specs: '',
    })
  })

  it.each(['.github/actions/playwright-setup/action.yml', 'scripts/install-chromium.sh'])(
    '%s runs every Playwright shard',
    (path) => {
      expect(classify([path])).toMatchObject({
        vitest: 'false',
        playwright: 'true',
        playwright_specs: '',
      })
    },
  )

  it('an edit inside the test module of a production file is a production change', () => {
    // #5655's shape: `session_supervisor.rs` is classified by file, not hunk.
    const out = classify([
      'src-tauri/agaric-sync/src/sync_daemon/session_supervisor.rs',
      'src-tauri/src/mcp/tools_ro/tests.rs',
    ])
    expect(out).toMatchObject({ rust_tests: 'true', real_backend: 'true' })
  })

  // On a PR the two bundle builds run for what can break a bundle or a cross-compile without
  // breaking a suite; `main` builds both on every run.
  it.each([
    'src-tauri/src/lib.rs',
    'src-tauri/src/commands/blocks/crud.rs',
    'src-tauri/agaric-sync/src/sync_daemon/session_supervisor.rs',
    'src-tauri/agaric-store/src/db/mod.rs',
  ])('%s is ordinary Rust source: the suites run, neither bundle build', (path) => {
    expect(classify([path])).toMatchObject({
      rust_tests: 'true',
      desktop: 'false',
      android: 'false',
    })
  })

  it.each([
    'src-tauri/Cargo.toml',
    'src-tauri/Cargo.lock',
    'src-tauri/tauri.conf.json',
    'src-tauri/build.rs',
    'src-tauri/capabilities/desktop.json',
    'src-tauri/icons/icon.png',
    'src-tauri/scripts/appimage-xdg-open.sh',
    '.cargo/config.toml.example',
    'scripts/fix-appimage-icons.sh',
    'scripts/in-jammy.sh',
    'scripts/prepare-external-bins.mjs',
    'package.json',
    'package-lock.json',
    '.github/workflows/ci.yml',
    '.github/actions/toolchain/action.yml',
  ])('%s is a dependency or bundle path: the Linux bundle builds', (path) => {
    expect(classify([path])).toMatchObject({ desktop: 'true' })
  })

  it.each([
    'src-tauri/gen/android/app/build.gradle.kts',
    'src-tauri/tauri.android.conf.json',
    'src-tauri/Cargo.lock',
    'src-tauri/agaric-sync/Cargo.toml',
    'src-tauri/capabilities/mobile.json',
    'src-tauri/src/android_jni.rs',
    'src-tauri/agaric-sync/src/android_context.rs',
    'src-tauri/agaric-sync/src/sync_daemon/android_multicast.rs',
    'src-tauri/agaric-sync/src/sync_daemon/android_network_block.rs',
    'scripts/patch-android-build.sh',
    'scripts/install-android-sdk.sh',
    'pins.txt',
    'package-lock.json',
  ])('%s is a dependency, Android-package or Android-only path: the APK builds', (path) => {
    expect(classify([path])).toMatchObject({ android: 'true' })
  })

  it('an Android-only Rust file builds the APK, not the Linux bundle', () => {
    expect(classify(['src-tauri/src/android_jni.rs'])).toMatchObject({
      desktop: 'false',
      android: 'true',
    })
  })

  it('an unclassifiable path runs the full set', () => {
    expect(classify(['rust-toolchain.toml'])).toMatchObject({
      frontend: 'true',
      backend: 'true',
      rust_tests: 'true',
      rust_build: 'true',
      ci: 'true',
      vitest: 'true',
      playwright: 'true',
      real_backend: 'true',
    })
  })

  // One path per class of `real_backend_re`, each a failure only the binary shows.
  it.each([
    'src-tauri/capabilities/desktop.json',
    'src-tauri/tauri.conf.json',
    'src-tauri/build.rs',
    'src-tauri/Cargo.toml',
    'src-tauri/Cargo.lock',
    'package.json',
    'package-lock.json',
    'src-tauri/agaric-sync/src/sync_daemon/mod.rs',
    'src-tauri/agaric-sync/src/transport/identity.rs',
    'src-tauri/src/sync_host.rs',
    'src-tauri/src/sync_event_sinks.rs',
    'src-tauri/src/commands/sync_cmds.rs',
    'src-tauri/diagnostics/src/bin/e2e_sync_peer.rs',
    'src-tauri/src/linux_session.rs',
    'src-tauri/src/linux_fonts.rs',
    'src-tauri/diagnostics/src/bin/e2e_session_portal.rs',
    'src-tauri/src/mcp/server.rs',
    'src-tauri/src/bin/agaric-mcp.rs',
    'src-tauri/src/commands/mcp.rs',
    'src-tauri/src/commands/mcp_agents.rs',
    'src-tauri/src/mirror/mod.rs',
    'src-tauri/src/commands/mirror.rs',
    'src-tauri/src/lib.rs',
    'src-tauri/src/background_jobs.rs',
    'src-tauri/src/boot_failure.rs',
    'src-tauri/src/boot_vault.rs',
    'src-tauri/src/cache_gating.rs',
    'src-tauri/src/command_list.rs',
    'src-tauri/src/logging.rs',
    'src-tauri/src/wiring.rs',
    'src-tauri/src/main.rs',
    'src-tauri/src/app_paths.rs',
    'src-tauri/src/main_thread.rs',
    'src-tauri/src/db/recovery/engine.rs',
    'src-tauri/src/db/snapshot_restore.rs',
    'src-tauri/src/db/daily_snapshot.rs',
    'src-tauri/src/commands/recovery.rs',
    'src-tauri/src/commands/daily_snapshot.rs',
    'src-tauri/agaric-sync/src/recovery/draft_recovery.rs',
    'src-tauri/src/maintenance.rs',
    'src-tauri/src/reminders.rs',
    'src-tauri/src/commands/notifier.rs',
    'src-tauri/src/appimage_integration.rs',
    'src-tauri/scripts/appimage-xdg-open.sh',
    'src/components/attachments/voice-recorder.ts',
    'src/components/attachments/voice-capture-worklet.ts',
    'src/components/attachments/voice-recording.ts',
    'src/components/attachments/ogg-opus.ts',
    'src/components/peers/QrScanner.tsx',
    'wdio.conf.ts',
    'e2e-tauri/helpers.ts',
    '.github/workflows/e2e-tauri-weekly.yml',
  ])('%s runs the smoke lane, every spec', (path) => {
    expect(classify([path])).toMatchObject({ real_backend: 'true', real_backend_specs: '' })
  })

  // cd393f311 renamed the recording card's summary test id; `mcp-settings-channel.e2e.ts` drives
  // that card and went red only on a later PR that happened to run the lane.
  it("a UI change runs the smoke specs tagged with its areas (cd393f311's paths)", () => {
    const out = classify([
      'docs/FEATURE-MAP.md',
      'e2e/attachments.spec.ts',
      'e2e/meeting-attachments.spec.ts',
      'src/components/RichContentRenderer.tsx',
      'src/components/RichContentRenderer/marks/text.tsx',
      'src/components/__tests__/RichContentRenderer.test.tsx',
      'src/components/attachments/AttachmentAudio.tsx',
      'src/components/attachments/AttachmentRenderer.tsx',
      'src/components/attachments/RecordingCard.tsx',
      'src/components/attachments/TranscriptAttachment.tsx',
      'src/components/attachments/__tests__/RecordingCard.test.tsx',
      'src/components/attachments/recording-section.tsx',
      'src/components/attachments/transcript.ts',
      'src/components/ui/slider.tsx',
      'src/editor/extensions/external-link.ts',
      'src/editor/heading-anchor.ts',
      'src/index.css',
      'src/lib/attachment-utils.ts',
      'src/lib/i18n/editor.ts',
    ])
    expect(out).toMatchObject({
      real_backend: 'true',
      real_backend_specs: expect.stringMatching(
        /(^| )e2e-tauri\/mcp-settings-channel\.e2e\.ts( |$)/,
      ) as unknown,
    })
  })

  describe('the smoke specs a UI path drives', () => {
    const specs = {
      'e2e-tauri/attach.e2e.ts': "describe('records a voice note @attachments', () => {})\n",
      'e2e-tauri/pair.e2e.ts': "describe('pairs two devices @sync', () => {})\n",
    }
    const card = 'src/components/attachments/RecordingCard.tsx'

    it('runs the specs tagged with its areas, beside a changed spec and once each', () => {
      expect(classifyWith([], [card, 'e2e-tauri/pair.e2e.ts'], specs)).toMatchObject({
        real_backend: 'true',
        real_backend_specs: 'e2e-tauri/attach.e2e.ts e2e-tauri/pair.e2e.ts',
      })
      expect(classifyWith([], [card, 'e2e-tauri/attach.e2e.ts'], specs)).toMatchObject({
        real_backend: 'true',
        real_backend_specs: 'e2e-tauri/attach.e2e.ts',
      })
    })

    // No area: the nightly and tag runs cover it. The mock and test helpers are not in the binary.
    it.each([
      'src/App.tsx',
      'src/components/attachments/__tests__/fixtures.ts',
      'src/lib/tauri-mock/handlers/attachments.ts',
    ])('%s runs none', (path) => {
      expect(classifyWith([], [path], specs)).toMatchObject({ real_backend: 'false' })
    })

    it('runs every spec when the tags cannot be read (fail-closed)', () => {
      expect(classifyWith([], [card])).toMatchObject({
        real_backend: 'true',
        real_backend_specs: '',
      })
    })
  })

  // The bridge lane runs these per PR; the smoke lane, nightly and on tags.
  it.each([
    'src/App.tsx',
    'index.html',
    'vite.config.ts',
    'tsconfig.app.json',
    'public/sw.js',
    'src-tauri/src/commands/blocks/crud.rs',
    'src-tauri/agaric-store/src/fts/mod.rs',
    'src-tauri/agaric-engine/src/materializer/consumer.rs',
    'src-tauri/src/headless.rs',
  ])('%s does not run the smoke lane', (path) => {
    expect(classify([path])).toMatchObject({ real_backend: 'false', bridge: 'true' })
  })

  it.each([
    'e2e/helpers.ts',
    'scripts/check-bundle-budget.mjs',
    '.github/actions/toolchain/action.yml',
    'vitest.config.ts',
    'prek.toml',
  ])('%s is not, though the lane can break on it', (path) => {
    expect(classify([path])['real_backend']).toBe('false')
  })

  it('an empty diff runs the full set', () => {
    expect(classify([])).toEqual(FULL_SET)
  })

  describe('from a git diff', () => {
    function withRepo(fn: (dir: string, env: NodeJS.ProcessEnv, base: string) => void) {
      const root = mkdtempSync(join(tmpdir(), 'classify-changes-'))
      try {
        const dir = join(root, 'repo')
        const env = scratchGit.scrubbedGitEnv(root)
        // The pre-push hook exports GIT_DIR, and initScratchRepo refuses a
        // fixture the process environment would still reach.
        scratchGit.withScrubbedProcessEnv(root, () => {
          const git = scratchGit.initScratchRepo(dir, env)
          mkdirSync(join(dir, 'src'), { recursive: true })
          writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1\n')
          git('add', '-A')
          git('commit', '-qm', 'base')
          fn(dir, env, git('rev-parse', 'HEAD').trim())
        })
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }

    it('an unreachable base runs the full set', () => {
      withRepo((dir, env) => {
        const out = classifyEvent(dir, {
          ...env,
          EVENT_NAME: 'pull_request',
          PR_BASE_SHA: 'f'.repeat(40),
          PR_HEAD_SHA: 'HEAD',
        })
        expect(out).toEqual(FULL_SET)
      })
    })

    it('a head the repo cannot resolve runs the full set', () => {
      withRepo((dir, env, base) => {
        const out = classifyEvent(dir, {
          ...env,
          EVENT_NAME: 'pull_request',
          PR_BASE_SHA: base,
          PR_HEAD_SHA: 'e'.repeat(40),
        })
        expect(out).toEqual(FULL_SET)
      })
    })

    it('a missing base (schedule, dispatch, a new branch) runs the full set', () => {
      withRepo((dir, env) => {
        expect(classifyEvent(dir, { ...env, EVENT_NAME: 'schedule' })).toEqual(FULL_SET)
      })
    })

    describe('an npm manifest change on a PR', () => {
      const manifest = (dompurify: string, tauri: string) =>
        `${JSON.stringify({ dependencies: { '@tauri-apps/api': tauri, dompurify } }, null, 2)}\n`
      // The smoke lane stays on: it runs WebdriverIO, whose npm dependencies share the lockfile.
      const BUNDLES_OFF = { desktop: 'false', android: 'false', real_backend: 'true' }
      const BUNDLES_ON = { desktop: 'true', android: 'true', real_backend: 'true' }

      function prAfter(
        files: Record<string, string>,
        check: (out: Record<string, string>) => void,
      ) {
        withRepo((dir, env) => {
          const git = (...args: string[]) =>
            spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' }).stdout
          for (const name of ['package.json', 'package-lock.json']) {
            writeFileSync(join(dir, name), manifest('3.0.0', '2.12.0'))
          }
          git('add', '-A')
          git('commit', '-qm', 'manifests')
          const base = git('rev-parse', 'HEAD').trim()
          for (const [name, body] of Object.entries(files)) {
            mkdirSync(join(dir, name, '..'), { recursive: true })
            writeFileSync(join(dir, name), body)
          }
          git('add', '-A')
          git('commit', '-qm', 'bump')
          check(
            classifyEvent(dir, {
              ...env,
              EVENT_NAME: 'pull_request',
              PR_BASE_SHA: base,
              PR_HEAD_SHA: 'HEAD',
            }),
          )
        })
      }

      it('that moves no @tauri-apps package builds no bundle, and still runs the smoke lane', () => {
        const bumped = manifest('3.1.0', '2.12.0')
        prAfter({ 'package.json': bumped, 'package-lock.json': bumped }, (out) => {
          expect(out).toMatchObject({
            ...BUNDLES_OFF,
            frontend: 'true',
            vitest: 'true',
            playwright: 'true',
          })
        })
      })

      it('that moves an @tauri-apps package, in either file, builds both bundles', () => {
        prAfter({ 'package-lock.json': manifest('3.0.0', '2.13.0') }, (out) => {
          expect(out).toMatchObject(BUNDLES_ON)
        })
      })

      it('next to a bundle path still builds both bundles', () => {
        prAfter(
          { 'package.json': manifest('3.1.0', '2.12.0'), 'src-tauri/tauri.conf.json': '{}\n' },
          (out) => {
            expect(out).toMatchObject(BUNDLES_ON)
          },
        )
      })
    })

    it('a rename out of src/ into docs/ is not docs-only', () => {
      withRepo((dir, env, base) => {
        const git = (...args: string[]) =>
          spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' }).stdout
        mkdirSync(join(dir, 'docs'), { recursive: true })
        git('mv', 'src/a.ts', 'docs/a.md')
        git('commit', '-qm', 'move')
        const out = classifyEvent(dir, {
          ...env,
          EVENT_NAME: 'pull_request',
          PR_BASE_SHA: base,
          PR_HEAD_SHA: 'HEAD',
        })
        expect(out).toMatchObject({ docs_only: 'false', frontend: 'true', vitest: 'true' })
      })
    })
  })
})
