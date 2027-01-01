import { cleanup, configure } from '@testing-library/react'
import type * as React from 'react'
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest'
import * as matchers from 'vitest-axe/matchers'
import '@testing-library/jest-dom/vitest'
import 'vitest-axe/extend-expect'
import type { StateCreator } from 'zustand'

import { takeUnstubbedInvokes } from '@/__tests__/helpers/invoke'
import {
  beginOnceResidueTest,
  installOnceResidueTracking,
  onceLeakMessage,
  restoreMockImplementations,
  takeOnceLeaks,
} from '@/__tests__/helpers/once-residue'
import { prototypeLeakMessage, snapshotPrototypes } from '@/__tests__/helpers/prototype-residue'
import { _resetRetainedTextForTest } from '@/hooks/useRetainedText'
import { __resetAnnouncerForTests } from '@/lib/announcer'
import { _resetGraphStructureEventsForTest } from '@/lib/graph-structure-events'
import '@/lib/i18n'
import { setLogLevel } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

expect.extend(matchers)

// Instrument `vi.fn`/`vi.spyOn` BEFORE anything creates a mock, so the
// once-queue ledger covers the shared `invoke` mock created by the
// `vi.mock('@tauri-apps/api/core', …)` factory further down. `vi.mock` CALLS
// are hoisted above this line, but their factories run lazily at the mocked
// module's first import — which is after this setup file's body — so the
// wrapping is in place by then.
installOnceResidueTracking()

// Fail the test if it called a Tauri command nobody stubbed.
//
// The strict base implementation of the `invoke` mock (installed further
// down) already rejects, but a rejection alone is not reliably loud: plenty
// of call sites are fire-and-forget, or `.catch` into a logger/toast/error
// boundary, so the test would still pass while exercising a path nobody
// modelled. Recording the command and asserting here makes it fail by name.
//
// REGISTRATION ORDER IS LOAD-BEARING, and this block must stay the FIRST
// `afterEach` registered in this file. Vitest's default `sequence.hooks:
// 'stack'` runs a suite's `afterEach` hooks in REVERSE registration order,
// and a hook that THROWS aborts the rest of the chain — every hook that
// would have run after it is skipped. Registering first therefore means
// running last, which is the only position from which this throw cannot
// pre-empt another teardown: not RTL `cleanup()` (a skipped `cleanup()`
// leaks the rendered tree into the next test), and not the query-cache clear.
beforeEach(() => {
  // Drop anything recorded outside a test body (module-scope work at import
  // time) so it isn't blamed on the first test to run.
  takeUnstubbedInvokes()
})
afterEach(() => {
  const unstubbed = takeUnstubbedInvokes()
  if (unstubbed.length > 0) {
    throw new Error(
      `This test called ${unstubbed.length === 1 ? 'a Tauri command' : 'Tauri commands'} ` +
        `with no mock registered: ${unstubbed.map((c) => `"${c}"`).join(', ')}.\n` +
        'An unstubbed command used to resolve `undefined`, which `unwrap()` reports ' +
        'as SUCCESS (#3225) — so the test was exercising an unmodelled path. Stub each ' +
        'command explicitly; use `mockInvokeCommands` (src/__tests__/helpers/invoke.ts) ' +
        'to key stubs on the command name instead of call position.',
    )
  }
})

// Fail a test that consumes a `*Once` value queued (and never used)
// by an EARLIER test, naming the line that queued it.
//
// `vi.clearAllMocks()` does not drain the once-queue (see
// `@/__tests__/helpers/once-residue` for the mechanism and the two incidents
// this comes from), so an unconsumed once-value is handed to whichever test in
// this file calls the mock next — ahead of both the base implementation and
// that test's own queued values. Without this the failure surfaces as an
// unrelated `waitFor` timeout or a nonsense assertion.
//
// The guard fires on actual cross-test consumption rather than on residue
// existing at teardown. Residue alone is not a defect: a regression test in
// `BlockPropertyEditor.test.tsx` leaves residue on purpose
// to prove its `beforeEach` `mockReset()` drains it, and a residue-at-teardown
// check fails exactly that kind of already-correct code.
//
// REGISTRATION ORDER: this sits immediately after the strict-IPC block above,
// so it runs immediately BEFORE it (`sequence.hooks: 'stack'` reverses
// `afterEach` order) and therefore still runs AFTER RTL `cleanup()` — a throw
// here cannot leak a rendered tree into the next test. It does pre-empt the
// strict-IPC assertion for a test that also leaked; that is the intended
// precedence, because a cross-test leak is the more misleading of the two.
//
// It does NOT, however, run before the Radix a11y guard below: that one is
// registered THIRD, so under 'stack' its `afterEach` runs BEFORE this one's.
// A test that both renders an undescribed Radix surface and leaks a once-value
// throws there first, which aborts the chain and skips the `afterEach` below
// — so this hook's own drain never runs for that test, and the leaked entry
// sits in the module-level array waiting for whichever test calls the mock
// next. Draining it here, in `beforeEach`, closes that hole exactly like the
// strict-IPC and Radix guards close theirs: a leak orphaned by an aborted
// chain is dropped silently (its test already failed via the other guard)
// instead of being blamed on the following test — which would reproduce, in
// this guard, the very misattribution it exists to fix.
beforeEach(() => {
  takeOnceLeaks()
  beginOnceResidueTest()
  restoreMockImplementations()
})
afterEach(() => {
  const found = takeOnceLeaks()
  if (found.length > 0) throw new Error(onceLeakMessage(found))
})

// A key that moved a list's cursor leaves it painted until the next pointer press, and what the
// next test's first arrow key does depends on it (`showListCursor`).
beforeEach(() => {
  document.documentElement.removeAttribute('data-list-cursor')
})

// Quiet the app logger in tests. It defaults to `debug` under
// `import.meta.env.DEV` (which vitest sets), so every `logger.debug`/`info`
// call leaked structured output into the test console — ~900 lines per run,
// drowning real failures. Pin it to `warn`: this removes the debug/info spam
// while preserving `warn`/`error`, which several suites legitimately assert on
// (e.g. markdown-serializer's "emits logger.warn on unknown node"). Tests that
// exercise debug/info logging (logger.test.ts) set their own level per-test,
// and module state is isolated per test file, so this default does not leak.
setLogLevel('warn')

// The a11y convention across the suite runs `axe(container)` inside a
// `waitFor(async …)` block. `axe` is CPU-heavy, and the pre-push gate
// (`scripts/verify-ci-equivalent.sh`) runs vitest *concurrently*
// with `cargo nextest`, which saturates every core. Under that starvation a
// single `axe` pass can exceed Testing Library's default 1000ms `waitFor`
// timeout, so the audit times out before completing even once — a pure
// scheduling flake, not a real violation. Raise the async-util timeout to
// give those passes head-room. It only affects how long a *failing* wait
// retries; a passing `waitFor` still resolves as soon as its callback does,
// so the green path is no slower.
configure({ asyncUtilTimeout: 8000 })

// Disarm the module-level graph-structure counter between tests: its 150 ms
// trailing debounce lets a bump armed by one test's last click settle inside
// the NEXT test and refetch its errored query into a skeleton. On ENTRY,
// like the two guards above: a throwing teardown hook aborts
// the rest of the `afterEach` chain, so resetting on the way out is a reset a
// failing test can skip.
beforeEach(() => {
  _resetGraphStructureEventsForTest()
  _resetRetainedTextForTest()
})

// A block whose save a test failed stays unsaved for the session, and the next
// test's save of it would send that one's base. Imported on demand: the module
// reaches the generated bindings, which need the `@tauri-apps/api/core` mock
// set up below.
// The rows a test pressed would stand still in the next one, on the same terms.
beforeEach(async () => {
  const { _resetUnsavedEditsForTest } = await import('@/lib/unsaved-edits')
  _resetUnsavedEditsForTest()
  const { releaseRows } = await import('@/hooks/pressed-rows')
  releaseRows()
})

// Every test starts on the stores as they were created and on empty storage. What one test
// left in them made the next one pass or fail by the order they ran in.
const storeResets = vi.hoisted(() => new Set<() => void>())
vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>()
  // The resolve store writes to its maps in place, so also to those of its initial state.
  const copyMaps = (state: unknown) =>
    Object.fromEntries(
      Object.entries(state as object).map(([key, value]) => [
        key,
        value instanceof Map ? new Map(value) : value instanceof Set ? new Set(value) : value,
      ]),
    )
  const track = (initializer: StateCreator<unknown>) => {
    const store = actual.create(initializer)
    const created = copyMaps(store.getInitialState())
    storeResets.add(() => store.setState(copyMaps(created), true))
    return store
  }
  // `create<T>()(initializer)` is the form TypeScript asks for with a middleware.
  const create = (initializer?: StateCreator<unknown>) =>
    initializer === undefined ? track : track(initializer)
  return { ...actual, create }
})
beforeEach(() => {
  for (const reset of storeResets) reset()
  // oxlint-disable-next-line eslint/no-restricted-properties -- a test may have stored any key
  localStorage.clear()
  sessionStorage.clear()
})

// RTL auto-cleanup relies on a global `afterEach`, which isn't available
// without vitest globals. Register it explicitly.
afterEach(() => {
  cleanup()
  // Drain the announcer queue after unmount: a queued message re-arms a real
  // timer that, firing after the file's environment is torn down, throws
  // `document is not defined` as an unhandled error.
  __resetAnnouncerForTests()
  // The read-path TanStack Query client is a module-level singleton
  // shared process-wide (see `src/lib/query-client.ts`), so its cache would
  // otherwise leak across tests: a query cached in one test would resolve
  // instantly (no mocked-IPC call, no `loading` phase) in the next. Cleared
  // after `cleanup()`, never before: a still-mounted observer rebuilds the
  // query it is subscribed to, and the next test with the same key renders
  // that leftover page instead of its own fetch.
  queryClient.clear()
})

// No page has an icon unless a suite gives it one: every row that names a page reads the space's
// icons, and a suite about such rows is not about them. A suite that is sets these defaults to {}.
// The key is spelled out: importing `page-icons` here loads the IPC modules before their mocks.
queryClient.setQueryDefaults(['pageIcons'], { initialData: new Map() })

// Defensive cleanup for `window.visualViewport`. jsdom does not provide this
// API (it stays `undefined`), but several positioning tests redefine it as a
// plain `{ height, width }` object — without an `addEventListener` method —
// and were not restoring it. Floating-UI's `autoUpdate` (used internally by
// every Radix Popover/Tooltip via `@radix-ui/react-popper`) calls
// `getOverflowAncestors(...)` which concatenates `win.visualViewport` into
// the ancestor list and then iterates with `.addEventListener('scroll', …)`.
// Once a test left a polluted mock behind, every subsequent Tooltip mount in
// the same worker process threw `TypeError: ancestor.addEventListener is not
// a function` from a `useLayoutEffect`, which interrupted the user-event
// click sequence and caused intermittent JournalPage / SearchPanel flakes
// under full-suite load. Restoring the property after every test prevents
// this whole class of cross-test pollution.
afterEach(() => {
  if ('visualViewport' in window) {
    try {
      // Reset to the jsdom default (the property does not exist by default,
      // so deleting is the correct restoration).
      delete (window as { visualViewport?: unknown }).visualViewport
    } catch {
      // If the property was defined as non-configurable by a test, fall back
      // to overwriting it with `undefined` so floating-ui's `win.visualViewport
      // || []` short-circuits to an empty array.
      try {
        Object.defineProperty(window, 'visualViewport', {
          value: undefined,
          writable: true,
          configurable: true,
        })
      } catch {
        // Best-effort — if we can't restore, the next test will at least see
        // a deterministic value rather than a leaked mock.
      }
    }
  }
})

// jsdom stubs — APIs missing from jsdom that Radix UI and shadcn/ui components need.
// Constructors take and ignore the same callback their real counterparts do, so
// CodeQL doesn't flag production callers as passing superfluous arguments
// (`js/superfluous-trailing-arguments` would fire on `new ResizeObserver(cb)`
// when the mock's constructor declared zero parameters).
if (globalThis.ResizeObserver === undefined) {
  globalThis.ResizeObserver = class ResizeObserver {
    constructor(_callback: ResizeObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver
}

if (globalThis.IntersectionObserver === undefined) {
  globalThis.IntersectionObserver = class IntersectionObserver {
    readonly root = null
    readonly rootMargin = '0px'
    readonly thresholds: readonly number[] = [0]
    constructor(_callback: IntersectionObserverCallback, _options?: IntersectionObserverInit) {}
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  } as unknown as typeof globalThis.IntersectionObserver
}

// pdfjs-dist requires DOMMatrix which jsdom doesn't provide
if (globalThis.DOMMatrix === undefined) {
  globalThis.DOMMatrix = class DOMMatrix {
    m11 = 1
    m12 = 0
    m13 = 0
    m14 = 0
    m21 = 0
    m22 = 1
    m23 = 0
    m24 = 0
    m31 = 0
    m32 = 0
    m33 = 1
    m34 = 0
    m41 = 0
    m42 = 0
    m43 = 0
    m44 = 1
    a = 1
    b = 0
    c = 0
    d = 1
    e = 0
    f = 0
    is2D = true
    isIdentity = true
    inverse() {
      return new DOMMatrix()
    }
    multiply() {
      return new DOMMatrix()
    }
    translate() {
      return new DOMMatrix()
    }
    scale() {
      return new DOMMatrix()
    }
    rotate() {
      return new DOMMatrix()
    }
    transformPoint() {
      return { x: 0, y: 0, z: 0, w: 1 }
    }
    toFloat32Array() {
      return new Float32Array(16)
    }
    toFloat64Array() {
      return new Float64Array(16)
    }
  } as unknown as typeof globalThis.DOMMatrix
}

// Element.scrollIntoView, Element.getClientRects and document.elementsFromPoint are not implemented in jsdom.
// Components (EditableBlock, ProseMirror) call these via requestAnimationFrame;
// stub them so unhandled exceptions don't leak into unrelated test suites.
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {}
}
if (typeof document.elementsFromPoint !== 'function') {
  document.elementsFromPoint = () => []
}
if (typeof Element.prototype.getClientRects !== 'function') {
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList
}
if (typeof Range.prototype.getClientRects !== 'function') {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
}
if (typeof Range.prototype.getBoundingClientRect !== 'function') {
  Range.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    }) as DOMRect
}

if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

// Shared mock for @tauri-apps/api/core — all component & store tests need this.
// Individual tests can override via vi.mocked(invoke).mockResolvedValueOnce(...)
//
// A minimal `Channel<T>` stub is exported alongside `invoke` because
// `startSync` in `src/lib/ipc-helpers.ts` constructs a `new Channel(...)`.
// Without a stub, every test that imports that module trips
// vitest's "no Channel export on mock" guard at import time. The stub
// supports the `onmessage` setter and the `(payload) => void` callable shape
// used by `tauri-specta`'s generated bindings; tests that need to assert on
// channel deliveries can construct one and call `channel.onmessage(payload)`
// directly.
class MockChannel<T> {
  onmessage?: (msg: T) => void
  send(msg: T): void {
    if (this.onmessage) this.onmessage(msg)
  }
}
//
// The mock's BASE implementation is deliberately strict: a command
// no test stubbed rejects (and is recorded, see the `afterEach` above) rather
// than resolving `undefined`. `typedError` in the generated bindings turns any
// resolved value into `{ status: 'ok', data }`, so a plain `vi.fn()` default
// would make a missing mock read as "the command succeeded with no payload",
// the quietest possible failure. Stubbing (`mockResolvedValue`, `mockResolvedValueOnce`,
// `mockImplementation`, `mockInvokeCommands`) replaces this base
// implementation, so a command that legitimately returns nothing still works
// once it is stubbed explicitly.
//
// The factory is async so it can `await import` the helper: `vi.mock` calls
// are hoisted above the file's imports, and a lazily-awaited import inside
// the factory is the supported way to reach module code from one.
vi.mock('@tauri-apps/api/core', async () => {
  const { ignoreUnsetOptions, strictInvokeFallback } = await import('@/__tests__/helpers/invoke')
  return {
    invoke: ignoreUnsetOptions(vi.fn(strictInvokeFallback)),
    Channel: MockChannel,
    // `useAndroidBackButton` imports `addPluginListener` (Android
    // back-button plugin event). The hook never calls it under tests (the
    // Android + `__TAURI_INTERNALS__` guards bail first), but the named
    // export must exist on the shared mock or vitest's missing-export
    // guard trips at import time for every test that renders App.
    addPluginListener: vi.fn().mockResolvedValue({ unregister: vi.fn() }),
  }
})

// Shared mock for `@tauri-apps/plugin-clipboard-manager` — `src/lib/clipboard.ts`
// dynamically imports this; without a global mock, jsdom-running tests would
// load the real plugin and try to talk IPC. Tests that need to assert on
// clipboard interactions either mock `@/lib/clipboard` directly per-file or
// override `vi.mocked(writeText)` from this module.
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

// Shared mock for `sonner` — consolidates the `toast` + `Toaster` stubs used
// by ~55 component/hook tests. Per-file `vi.mock('sonner', ...)` overrides
// still work for tests that need custom capture variables.
// See src/__tests__/mocks/sonner.ts for the mock implementation.
vi.mock('sonner', async () => await import('@/__tests__/mocks/sonner'))

// Every `axe` import gets the `aria-hidden-focus` rule off: the focus-guard
// sentinels Radix overlays render (`<span data-radix-focus-guard tabindex=0
// aria-hidden>`) trip it under happy-dom, though no user can reach them. A test
// that wants the rule passes `rules: { 'aria-hidden-focus': { enabled: true } }`.
vi.mock('vitest-axe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vitest-axe')>()
  return {
    ...actual,
    axe: actual.configureAxe({ rules: { 'aria-hidden-focus': { enabled: false } } }),
  }
})

// Shared tooltip provider for tests. Production mounts ONE app-level
// `<TooltipProvider>` in `src/main.tsx`; the per-surface and IconButton-embedded
// providers were removed. Component tests, however, render individual surfaces
// (and the IconButton primitive) in isolation via bare `render(...)`, so they no
// longer have a provider ancestor — Radix's `Tooltip` throws
// "`Tooltip` must be used within `TooltipProvider`" without one.
//
// Rather than edit ~100 test files (or re-add providers to production
// components), supply the provider once here at the shared test-render layer:
// wrap the real `Tooltip` so every test tree gets a `TooltipProvider` ancestor.
// Everything else (Tooltip/Trigger/Content/Provider) stays the real
// implementation via `importActual`, and a `delayDuration` on an inner
// `<Tooltip>` still overrides the wrapper (Radix Tooltip.Root reads its own
// delay first), so override-preservation tests remain meaningful.
vi.mock('@/components/ui/tooltip', async () => {
  const actual =
    await vi.importActual<typeof import('@/components/ui/tooltip')>('@/components/ui/tooltip')
  const { createElement } = await import('react')
  const ActualTooltip = actual.Tooltip
  const TooltipWithProvider = (props: React.ComponentProps<typeof actual.Tooltip>) =>
    // `children` is passed as the third `createElement` arg (not a prop) so the
    // `react/no-children-prop` lint stays happy; the prop-object cast satisfies
    // `TooltipProviderProps` (which types `children` as required) under
    // exactOptionalPropertyTypes.
    createElement(
      actual.TooltipProvider,
      { delayDuration: 0 } as React.ComponentProps<typeof actual.TooltipProvider>,
      createElement(ActualTooltip, props),
    )
  TooltipWithProvider.displayName = actual.Tooltip.displayName
  return { ...actual, Tooltip: TooltipWithProvider }
})

// happy-dom and jsdom pass for WebKitGTK by their user agent, so every editor would end with the
// line of spaces meant for its accessibility tree, and a test that reads a row's or a card's text
// while it is edited would read them too.
vi.mock('@/editor/extensions/spare-text', async () => {
  const { Extension } = await import('@tiptap/core')
  return { SpareText: Extension.create({ name: 'spareText' }) }
})

// Shared mock for `@/components/ui/select` — Radix Select does not work in
// jsdom (no layout engine), so component tests mock it with a native
// `<select>` tree. Consolidates ~17 per-file duplicates of the same mock.
// Per-file overrides still work for tests that need custom behavior (e.g.
// GraphView.test.tsx hardcodes a data-testid).
// See src/__tests__/mocks/ui-select.tsx for the mock implementation.
vi.mock('@/components/ui/select', async () => await import('@/__tests__/mocks/ui-select'))

// Stub HTMLCanvasElement.getContext to return null in every environment, as
// happy-dom (the default) already does. Without it, the files that opt into
// jsdom would draw through `@napi-rs/canvas`, which jsdom loads whenever it
// resolves and pdfjs-dist installs as an optional dependency. The tests check
// component behavior, not pixels.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext
}

// Taken after the stubs above, so they are the baseline. `afterAll`, not
// `afterEach`: `onTestFinished` restores run after a file's `afterEach` hooks.
const restorePrototypes = snapshotPrototypes({
  'Node.prototype': Node.prototype,
  'Element.prototype': Element.prototype,
  'HTMLElement.prototype': HTMLElement.prototype,
  'Range.prototype': Range.prototype,
})
// user-event's `setup()` swaps in its own `focus` and `blur` and never swaps
// them back. They are restored like the rest (the next `setup()` patches
// again), but no test is at fault for them.
const USER_EVENT_PATCH = new Set([
  'HTMLElement.prototype.focus',
  'HTMLElement.prototype.blur',
  'HTMLElement.prototype.Symbol(patched focus/blur methods)',
])
afterAll(() => {
  const leaked = restorePrototypes().filter((name) => !USER_EVENT_PATCH.has(name))
  if (leaked.length > 0) throw new Error(prototypeLeakMessage(leaked))
})
