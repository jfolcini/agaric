#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────
// IPC error-path coverage check.
//
// Per AGENTS.md § Testing, every component that calls Tauri `invoke` must
// have at least one error-path test (mocked rejection). Without this,
// a component that swallows IPC failures (silent `.catch`, missing
// toast, broken aria-live region) ships an unverified failure path
// that only surfaces in production.
//
// ─── Scope ──────────────────────────────────────────────────────────
//
// Walks `src/components/**/*.tsx` recursively. Subdirectory
// components (`src/components/agent-access/`, `src/components/journal/`,
// `src/components/block-tree/`, `src/components/backlink-filter/`,
// Future `src/components/settings/`) are now in scope
// alongside top-level files.
//
// `src/components/ui/` (Radix-wrapped primitives) is excluded because
// none of those components call `invoke` directly — they're stateless
// presentational wrappers. The recursive walk applies a callsIpc()
// filter, so any `ui/` file that DID start calling IPC would still get
// flagged.
//
// Test-file resolution for a component at `src/components/<sub>/Foo.tsx`:
//   1. `src/components/<sub>/__tests__/Foo.test.tsx`  (sibling test dir)
//   2. `src/components/__tests__/Foo.test.tsx`        (top-level fallback)
//   3. If neither exists, the component is a VIOLATION (#1270) — an
//      IPC-calling component with no test file at all is exactly the
//      most-at-risk case (a brand-new component that swallows IPC
//      failures with zero coverage). Previously this case landed in a
//      silent `skippedNoTest` bucket that did NOT fail the hook and was
//      hidden unless `CHECK_IPC_VERBOSE=1` was set, inverting the
//      guard's intent: the severe case sailed through while only the
//      milder "test exists but is incomplete" case was caught.
//
//      The legitimate "covered by a parent component's test file"
//      pattern (e.g. a subdirectory component exercised through its
//      parent's test, different basename → neither lookup hits) is
//      still supported, but ONLY via an explicit `NO_TEST_ALLOWLIST`
//      entry with a justification (see below). A bare missing test
//      file is no longer silently excused.
//
// Hooks/stores are still out of scope — this hook only catches direct
// IPC callers in the component layer (the most-trafficked surface for
// -class regressions where a missing error toast leaks past
// review).
//
// ─── Detection ──────────────────────────────────────────────────────
//
// A component is considered to call IPC if its source contains any of:
//   - `from '@/lib/ipc-helpers'` (or double-quoted equivalent), AND the
//     import is NOT `import type` (i.e. brings in a runtime function) —
//     the hand-written IPC floor (`createBlock`, `searchBlocks`,
//     `importMarkdown`, `readAttachment`, the trash drains, …). This is the
//     successor to the hand-written wrapper layer #2927 deleted, and it is
//     the arm that keeps this guard from selecting nothing once that layer
//     is gone;
//   - `import { commands } from '@/lib/bindings'` — the generated binding
//     surface every migrated call site uses;
//   - `from '@/lib/platform/<domain>'` — the plugin-shim layer split out
//     of the IPC wrappers in #3202. These wrappers (autostart,
//     global-shortcut, deep-link, window, notifications) do exactly the
//     rejecting async plugin round-trips this guard exists for, so a
//     component calling them needs the same error-path coverage. The bare
//     `@/lib/platform` barrel is deliberately NOT matched — it exports only
//     synchronous capability detection (`isMac`, `isAndroid`,
//     `isMobilePlatform`), which cannot reject;
//   - `import { invoke } from '@tauri-apps/api/core'` — direct IPC
//     bypass of the typed binding surface.
//
// Components that only `import { listen } from '@tauri-apps/api/event'`
// are NOT in scope: `listen` is a one-way event subscription, not an
// `invoke` call. The IPC-rejection class of bug doesn't apply.
//
// ─── Pattern check ──────────────────────────────────────────────────
//
// The corresponding test file at
// `src/components/__tests__/<basename>.test.tsx` must contain at least
// one of:
//
//   1. `mockRejectedValueOnce`            — direct rejection via vi.fn
//   2. `mockRejectedValue(`               — same, sticky form
//   3. `Promise.reject`                   — manual rejection construct
//   4. `throw new Error`                  — common inside async
//                                           `mockImplementation` blocks
//                                           (e.g. BugReportDialog.test)
//
// `throw new Error` is the most permissive of the four; in practice
// every test file that uses it does so inside an async mock to
// simulate IPC failure. The cost of a false-positive (a test that
// throws for unrelated reasons but lacks a real rejection mock) is
// vanishingly low — those tests are already exercising error
// handling in some form.
//
// ─── Triage on first activation ────────────────────────────────────
//
// First run surfaced 2 real violations (LinkEditPopover, WelcomeModal)
// and 0 false positives. Both were fixed in-session by adding minimal
// error-path tests (rejected metadata prefetch / rejected createBlock).
// 6 components were already green via existing rejection coverage.
//
// Usage: node scripts/check-ipc-error-path.mjs
// Exit:  0 = clean, 1 = at least one violation, 2 = repo layout failure.
// ─────────────────────────────────────────────────────────────────────

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const COMPONENTS_DIR = path.join(ROOT, 'src/components')
const TESTS_DIR = path.join(ROOT, 'src/components/__tests__')

// ─── No-test allowlist (#1270) ──────────────────────────────────────
//
// An IPC-calling component with NO resolvable test file is a violation
// (see the header). The ONLY sanctioned exception is a component whose
// IPC error path is genuinely exercised through a DIFFERENT test file
// (a parent component's test, a different basename → neither sibling
// nor top-level lookup hits). Each such case must be listed here with
// a justification so the gap is explicit and reviewable rather than
// silently swallowed.
//
// Keys are paths relative to the repo root (POSIX separators). The
// value is a human justification — keep it specific (which test file
// covers the rejection, which IPC call). An entry whose component no
// longer calls IPC, or no longer exists, is itself flagged as stale so
// the allowlist can't rot into a permanent free pass.
//
// This is INTENTIONALLY empty: the five components that previously sat
// in the silent skip bucket (ActivityFeed, HistoryRestoreDialog,
// HistoryRevertDialog, TagsModeBody, AutostartRow) were given real
// error-path tests in the #1270 PR rather than allowlisted.
const NO_TEST_ALLOWLIST = Object.freeze({
  // 'src/components/<sub>/Foo.tsx': 'Rejection of bar() exercised via Baz.test.tsx',
  'src/components/PageBrowser/add-filter/editors.tsx':
    'Internal editor sub-components of AddFilterPopover, only ever mounted through it. The single IPC call (listAllPagesInSpace in LinkTargetEditor) and its picker are driven via AddFilterPopover.test.tsx (relational-facets suite, #1478). Pure extraction in #1648 — no new IPC surface, the parent suite is the integration point.',
  'src/components/backlink-filter/AddFilterRow.tsx':
    'Only mounted through BacklinkFilterBuilder. Its one IPC call (listTagsByPrefix on open, #5445) is rejected in BacklinkFilterBuilder.test.tsx, which asserts the references.loadTagsFailed toast.',
  'src/components/agent-access/CreateAgentDialog.tsx':
    'Only mounted through AgentList. Its one IPC call (createMcpAgent, #5667) is rejected in AgentList.test.tsx, which asserts the inline alert, the log and the toast.',
  'src/components/properties/CopyDefinitionToSpace.tsx':
    "Only mounted through PropertyDefinitionsList. Its one IPC call (createPropertyDef into another space, #5841) is rejected in PropertyDefinitionsList.test.tsx, which asserts the backend's reason reaches the toast.",
  'src/components/settings/IntegrationsTab/GitHubCard.tsx':
    "Only mounted through IntegrationsTab. Its IPC calls (setIntegration, removeIntegration) are rejected in IntegrationsTab.test.tsx, which asserts the backend's reason beside the token form, and the toast with the dialog kept open.",
  'src/components/settings/IntegrationsTab/GitLabCard.tsx':
    "Only mounted through IntegrationsTab. Its IPC calls (setIntegration, removeIntegration) are rejected in IntegrationsTab.test.tsx, which asserts the backend's reason beside the Add server form, and the toast with the dialog kept open.",
})

if (!fs.existsSync(COMPONENTS_DIR) || !fs.existsSync(TESTS_DIR)) {
  console.error(`ERROR: expected directory not found (repo layout changed?)`)
  console.error(`  components: ${COMPONENTS_DIR}`)
  console.error(`  tests:      ${TESTS_DIR}`)
  process.exit(2)
}

// ─── helpers ────────────────────────────────────────────────────────

/**
 * Walk `src/components/**` recursively for `*.tsx` files
 * (excluding `*.test.tsx`, `__tests__/`, and the `ui/` subdir which
 * holds stateless Radix primitives that never call `invoke`). Helper
 * modules with `.helpers.tsx` or pure-`.ts` siblings are out of
 * scope (they don't render UI and their IPC calls are tested at the
 * consumer level).
 */
function listAllComponents(componentsDir = COMPONENTS_DIR) {
  const out = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'ui') continue
        visit(full)
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.tsx') &&
        !entry.name.endsWith('.test.tsx')
      ) {
        out.push(full)
      }
    }
  }
  visit(componentsDir)
  return out
}

/**
 * Resolve the candidate test file for a component, preferring a
 * Sibling `__tests__/` (split convention) and falling
 * back to the top-level `src/components/__tests__/`. Returns `null`
 * if neither exists.
 */
function resolveTestPath(componentPath, testsDir = TESTS_DIR) {
  const baseName = path.basename(componentPath, '.tsx')
  const siblingDir = path.join(path.dirname(componentPath), '__tests__')
  const siblingTest = path.join(siblingDir, `${baseName}.test.tsx`)
  if (fs.existsSync(siblingTest)) return siblingTest
  const topLevelTest = path.join(testsDir, `${baseName}.test.tsx`)
  if (fs.existsSync(topLevelTest)) return topLevelTest
  return null
}

/**
 * True if the source file imports a runtime value from `@/lib/ipc-helpers`,
 * `@/lib/bindings`' `commands`, a `@/lib/platform/<domain>` shim, or
 * directly from `@tauri-apps/api/core`. Type-only imports are excluded (they
 * don't generate any `invoke` call site).
 */
function callsIpc(src) {
  // Strip type-only imports (`import type { ... } from '...'`) so a
  // file that only pulls in TS types from these modules doesn't get
  // flagged. We only care about value imports.
  const withoutTypeImports = src.replace(
    /^\s*import\s+type\s+\{[^}]*\}\s+from\s+['"][^'"]+['"]\s*;?\s*$/gm,
    '',
  )

  // Match `from '@/lib/ipc-helpers'` — the IPC floor (#2927):
  // `createBlock`, `searchBlocks`, `searchBlocksPartitioned`, `logFrontend`,
  // `readAttachment`, `startSync`, `importMarkdown`,
  // `restoreAllDeletedInSpace` / `purgeAllDeletedInSpace` all reject exactly
  // like the wrapper layer they replaced, and need the same error-path
  // coverage.
  if (/from\s+['"]@\/lib\/ipc-helpers['"]/.test(withoutTypeImports)) return true

  // Match a plugin-shim submodule import (`from '@/lib/platform/<domain>'`),
  // the layer split out of the IPC wrappers in #3202.
  // The `/<domain>` segment is REQUIRED so the bare `@/lib/platform` barrel
  // — synchronous capability detection that cannot reject — is not matched.
  if (/from\s+['"]@\/lib\/platform\/[\w-]+['"]/.test(withoutTypeImports)) return true

  // Match a runtime `commands` import from the generated tauri-specta
  // bindings (`import { commands } from '@/lib/bindings'`). #2927 moved
  // callers off the hand-written wrappers onto `commands.*` on the typed
  // bindings — those are `invoke` call sites exactly like the wrapper layer,
  // so a component using them needs the same error-path coverage. Type-only imports from bindings bring
  // in no runtime value and are excluded two ways: full-line `import type
  // { … }` is stripped above, and inline-type imports (`import { type
  // Block } from '@/lib/bindings'`) never carry a bare `commands`
  // specifier, so neither matches here. `events` (a one-way event
  // subscription surface, like `listen`) is deliberately not matched.
  if (
    /import\s+\{[^}]*\bcommands\b[^}]*\}\s+from\s+['"]@\/lib\/bindings['"]/.test(withoutTypeImports)
  ) {
    return true
  }

  // Match direct `invoke` import from the Tauri core module. `listen`
  // from `@tauri-apps/api/event` is deliberately not matched — it's
  // a one-way event subscription, not an IPC `invoke` call.
  if (/import\s+\{[^}]*\binvoke\b[^}]*\}\s+from\s+['"]@tauri-apps\/api\/core['"]/.test(src)) {
    return true
  }

  return false
}

/**
 * True if the test file contains any of the four allowed
 * rejection-coverage patterns. See the header for rationale on
 * the `throw new Error` permissive case.
 */
function hasRejectionCoverage(testSrc) {
  if (testSrc.includes('mockRejectedValueOnce')) return true
  if (/mockRejectedValue\(/.test(testSrc)) return true
  if (testSrc.includes('Promise.reject')) return true
  if (/throw new Error/.test(testSrc)) return true
  return false
}

// ─── analysis ───────────────────────────────────────────────────────

/**
 * Analyze IPC-calling components under `componentsDir` against the
 * given test dirs/allowlist. Pure(-ish) over the filesystem, so it can
 * be driven against an arbitrary fixture tree without touching the real
 * repo. Returns `{ violations, missingTest, staleAllowlist, checked }`.
 *
 * - `violations`    — test file exists but lacks a rejection pattern.
 * - `missingTest`   — IPC component with NO test file and NOT
 *                     allowlisted (#1270: the case that used to pass
 *                     silently; now a hard failure).
 * - `staleAllowlist` — allowlist entry whose component no longer calls
 *                     IPC (or no longer exists) — a dead free pass.
 * - `checked`       — components with valid rejection coverage.
 */
function analyze({ root, componentsDir, testsDir, allowlist }) {
  const violations = []
  const missingTest = []
  const checked = []
  const seenAllowlistKeys = new Set()

  for (const componentPath of listAllComponents(componentsDir)) {
    const src = fs.readFileSync(componentPath, 'utf8')
    if (!callsIpc(src)) continue

    const rel = toPosix(path.relative(root, componentPath))
    const testPath = resolveTestPath(componentPath, testsDir)

    if (testPath === null) {
      if (Object.hasOwn(allowlist, rel)) {
        // Explicitly excused: covered through a different test file.
        seenAllowlistKeys.add(rel)
        continue
      }
      // #1270: IPC-calling component with no test file at all and no
      // allowlist entry — the most-at-risk case. Hard failure.
      missingTest.push(rel)
      continue
    }

    const testSrc = fs.readFileSync(testPath, 'utf8')
    if (!hasRejectionCoverage(testSrc)) {
      violations.push({ component: rel, test: toPosix(path.relative(root, testPath)) })
    } else {
      checked.push(toPosix(path.relative(componentsDir, componentPath)))
    }
  }

  // Any allowlist key we never matched (component gone or no longer
  // calls IPC) is a stale free pass — flag it so the list self-prunes.
  const staleAllowlist = Object.keys(allowlist).filter((k) => !seenAllowlistKeys.has(k))

  return { violations, missingTest, staleAllowlist, checked }
}

function toPosix(p) {
  return p.split(path.sep).join('/')
}

// ─── main ───────────────────────────────────────────────────────────

runGuard()

function runGuard() {
  const { violations, missingTest, staleAllowlist, checked } = analyze({
    root: ROOT,
    componentsDir: COMPONENTS_DIR,
    testsDir: TESTS_DIR,
    allowlist: NO_TEST_ALLOWLIST,
  })

  let failed = false

  if (violations.length > 0) {
    failed = true
    console.error('ERROR: components calling Tauri invoke lack error-path test coverage:')
    for (const v of violations) {
      console.error(`  ${v.component}`)
      console.error(`    → ${v.test} has no mockRejected*/Promise.reject/throw-new-Error pattern`)
    }
  }

  if (missingTest.length > 0) {
    failed = true
    console.error('ERROR: components calling Tauri invoke have NO error-path test file (#1270):')
    for (const c of missingTest) console.error(`  ${c}`)
    console.error('')
    console.error('A brand-new IPC-calling component with zero tests is the highest-risk case:')
    console.error('it can swallow IPC failures (silent .catch, missing toast) entirely unseen.')
    console.error('Add a sibling/top-level test that mocks the IPC call to reject and asserts the')
    console.error('error path fires. If the rejection is genuinely covered through a DIFFERENT')
    console.error('test file (a parent component), add an explicit NO_TEST_ALLOWLIST entry with a')
    console.error('justification in scripts/check-ipc-error-path.mjs — do not leave it untested.')
  }

  if (staleAllowlist.length > 0) {
    failed = true
    console.error('ERROR: stale NO_TEST_ALLOWLIST entries (component gone / no longer calls IPC):')
    for (const k of staleAllowlist) console.error(`  ${k}`)
    console.error('Remove these entries from scripts/check-ipc-error-path.mjs.')
  }

  if (violations.length > 0) {
    console.error('')
    console.error('Per AGENTS.md § Testing, every component that calls Tauri invoke must have at')
    console.error('least one error-path test. Add a test that mocks the relevant IPC call to')
    console.error('reject, renders the component, and asserts the error path fires (toast,')
    console.error('banner, aria-live region — whatever the component does on failure). Use')
    console.error('one of these patterns:')
    console.error('  - vi.mocked(invoke).mockRejectedValueOnce(new Error(...))')
    console.error('  - mockedWrapper.mockRejectedValueOnce(new Error(...))')
    console.error('  - mockedInvoke.mockImplementation(async (cmd) => { throw ... })')
  }

  if (failed) process.exit(1)

  const allowlisted = Object.keys(NO_TEST_ALLOWLIST).length
  console.log(
    `OK: ${checked.length} component(s) with IPC use have rejection coverage${
      allowlisted > 0 ? ` (${allowlisted} covered via allowlisted parent test)` : ''
    }`,
  )
}
