import assert from 'node:assert/strict'
import test from 'node:test'

import { configuredLints, oxlintUnused, parseLintHelp, rustUnused } from './lint-catalog.mjs'

// Every `test()` below is `void`-ed: node:test's returned promise fulfils even
// when the test fails, so there is nothing for a caller to await or catch.

const rule = (scope, value) => ({
  scope,
  value,
  category: 'pedantic',
  type_aware: false,
  fix: 'none',
})

void test('an oxlint rule on at the root or in any override is not on offer', () => {
  const available = [
    rule('eslint', 'eqeqeq'),
    rule('eslint', 'no-console'),
    rule('typescript', 'require-await'),
    rule('typescript', 'no-explicit-any'),
    rule('vitest', 'no-focused-tests'),
  ]
  const config = {
    plugins: ['typescript'],
    rules: { eqeqeq: 'deny' },
    overrides: [
      { files: ['src/**'], rules: { 'no-console': 'deny', 'typescript/require-await': 'deny' } },
    ],
  }
  assert.deepEqual(
    oxlintUnused(available, config).map((r) => [r.scope, r.value, r.pluginOn]),
    [
      ['typescript', 'no-explicit-any', true],
      ['vitest', 'no-focused-tests', false],
    ],
  )
})

const HELP = `
Lint checks provided by rustc:

                         name  default  meaning
             unused-qualifications  allow    detects unnecessarily qualified names
                    unsafe-code  allow    usage of \`unsafe\` code

Lint groups provided by rustc:

                         name  sub-lints
                       unused  unused-qualifications

Lint checks loaded by this crate:

                clippy::unwrap-used  allow    using \`.unwrap()\`
                 clippy::doc-markdown  allow    missing backticks in docs
                clippy::string-slice  allow    slicing a string
                   clippy::needless-return  warn     a return the block could end with

Lint groups loaded by this crate:

                      clippy::pedantic  clippy::doc-markdown
                   clippy::restriction  clippy::unwrap-used, clippy::string-slice
`

void test('lint help parses into lints with their levels and groups with their members', () => {
  const { lints, groups } = parseLintHelp(HELP)
  assert.deepEqual(
    lints.map((l) => `${l.name}:${l.level}`),
    [
      'unused-qualifications:allow',
      'unsafe-code:allow',
      'clippy::unwrap-used:allow',
      'clippy::doc-markdown:allow',
      'clippy::string-slice:allow',
      'clippy::needless-return:warn',
    ],
  )
  assert.deepEqual(groups.get('clippy::restriction'), [
    'clippy::unwrap-used',
    'clippy::string-slice',
  ])
  assert.deepEqual(groups.get('unused'), ['unused-qualifications'])
})

void test('a lint set in any [lints] table, by name or by its group, is not on offer', () => {
  const workspace =
    '[workspace.lints.rust]\nunsafe_code = "deny"\n\n[workspace.lints.clippy]\nstring_slice = "deny"\n\n[features]\nfoo = []\n'
  const member = '[lints.clippy]\npedantic = { level = "warn", priority = -1 }\n'
  const configured = configuredLints([workspace, member])
  assert.deepEqual(
    [...configured].toSorted((a, b) => a.localeCompare(b)),
    ['clippy::pedantic', 'clippy::string-slice', 'unsafe-code'],
  )
  assert.deepEqual(
    rustUnused(parseLintHelp(HELP), configured).map((l) => `${l.group}:${l.name}`),
    ['unused:unused-qualifications', 'clippy::restriction:clippy::unwrap-used'],
  )
})
