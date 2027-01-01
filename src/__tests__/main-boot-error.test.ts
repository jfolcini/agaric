/**
 * Tests for #2924: `main()` in `src/main.tsx` previously had no error catch.
 * A rejection anywhere before `createRoot(...).render(...)` — an
 * observability init failure, a mock-setup import failure, a missing
 * `#root` — aborted the bootstrap silently, leaving a permanent blank
 * window (React never mounts, so the root `ErrorBoundary` never exists to
 * catch anything, and the `unhandledrejection` listener only logs).
 *
 * Two behaviours are covered here, each in its own module instance (fresh
 * `vi.resetModules()` + dynamic `import('@/main')`, since `main.tsx` runs
 * its bootstrap as a side effect of being imported):
 *
 *  1. An `initFrontendObservability()` rejection must NOT prevent render —
 *     it's caught at the call site and logged via `logger.warn`, and
 *     `createRoot(...).render(...)` still runs.
 *  2. Any other pre-mount failure (simulated here via a missing `#root`,
 *     which makes `main()` throw synchronously inside the async function)
 *     must be caught by the `main().catch(...)` wired at the bottom of the
 *     module and rendered as a minimal, dependency-free static fallback
 *     screen with a reload affordance — mirroring `ErrorBoundary`'s wording.
 */

import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const loggerMock = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}

/**
 * `main()` runs as an import side effect, so these three cases used to poll the
 * DOM for its result under a 15 s `vi.waitFor` budget. That poll flaked on
 * loaded CI shards and reported `expected null not to be null` — the shape of a
 * timeout that names nothing. `main.tsx` now exports the promise it already
 * built, so a case awaits the boot rather than guessing how long it takes, and
 * a boot that genuinely hangs fails on the hang instead of on an empty DOM.
 */
async function bootAndSettle(): Promise<void> {
  await (
    await import('@/main')
  ).bootstrap
}

const prefetchIntegrationsMock = vi.fn(async () => {})
const renderMock = vi.fn()
const createRootMock = vi.fn(() => ({ render: renderMock, unmount: vi.fn() }))

/**
 * `setupMock` is a PARAMETER rather than a second `vi.doMock` at the call site,
 * because two registrations for one module id do not reliably resolve to the
 * later one: the throwing case used to call this and then re-mock
 * `@/lib/tauri-mock`, and roughly one run in five got the benign `vi.fn()`
 * instead — `main()` then completed and mounted, and the case failed on
 * `createRoot` having been called. `afterEach` unmocks only
 * `@/lib/observability`, so the registration also outlives the test that made
 * it. One registration per test removes both.
 */
function mockCommonDeps(setupMock: () => void = vi.fn()) {
  vi.doMock('@/lib/logger', () => ({
    logger: loggerMock,
    setLogLevel: vi.fn(),
  }))

  vi.doMock('react-dom/client', () => ({
    createRoot: createRootMock,
    default: { createRoot: createRootMock },
  }))

  vi.doMock('@/App.tsx', () => ({ App: () => null }))

  vi.doMock('@/components/common/ErrorBoundary', () => ({
    ErrorBoundary: ({ children }: { children: ReactNode }) => children,
  }))

  vi.doMock('@/hooks/usePrimaryFocus', () => ({
    PrimaryFocusProvider: ({ children }: { children: ReactNode }) => children,
    usePrimaryFocus: () => ({ register: vi.fn(), focus: vi.fn() }),
  }))

  vi.doMock('@/hooks/useIssueStatus', () => ({ prefetchIntegrations: prefetchIntegrationsMock }))

  vi.doMock('@/lib/tauri-mock', () => ({ setupMock }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  loggerMock.debug.mockClear()
  loggerMock.info.mockClear()
  loggerMock.warn.mockClear()
  loggerMock.error.mockClear()
  createRootMock.mockClear()
  renderMock.mockClear()
  prefetchIntegrationsMock.mockClear()
  ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  }
})

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('@/lib/observability')
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
})

describe('main.tsx — observability init failure does not block render', () => {
  it('logs a warning and still mounts the app when initFrontendObservability() rejects', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    mockCommonDeps()
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockRejectedValue(new Error('chunk load failed')),
    }))

    await bootAndSettle()

    expect(renderMock).toHaveBeenCalledTimes(1)
    expect(createRootMock).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      'main',
      expect.stringContaining('observability'),
      undefined,
      expect.any(Error),
    )
    // The fatal fallback screen must NOT have been injected — the app
    // rendered normally (via the mocked createRoot/render above).
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('main.tsx — the backend log sink is wired at boot', () => {
  it('registers logFrontend as the transport sink', async () => {
    // The wiring used to be an import-time side effect inside the wrapper
    // layer #2927 deleted. Nothing imports that layer now, so `bootstrap`
    // calls `setLogBackendSink` itself — and if that call goes away, every
    // frontend warn/error stops reaching the Rust log file with no other
    // symptom. This case is the only thing that would notice.
    document.body.innerHTML = '<div id="root"></div>'
    mockCommonDeps()
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockResolvedValue(undefined),
    }))

    await bootAndSettle()

    // Same module registry as the `import('@/main')` above (`vi.resetModules()`
    // runs in `afterEach`), so these are the instances `main.tsx` itself used.
    const { getLogBackendSink } = await import('@/lib/logger-transport')
    const { logFrontend } = await import('@/lib/ipc-helpers')
    expect(getLogBackendSink()).toBe(logFrontend)
  })
})

describe('main.tsx — the integrations list loads at boot', () => {
  it('asks for it once, before the app mounts', async () => {
    // Links read the list from the cache and never fetch it, so without this
    // call no link shows a status until Settings is opened.
    document.body.innerHTML = '<div id="root"></div>'
    mockCommonDeps()
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockResolvedValue(undefined),
    }))

    await bootAndSettle()

    expect(prefetchIntegrationsMock).toHaveBeenCalledTimes(1)
    expect(prefetchIntegrationsMock.mock.invocationCallOrder[0]).toBeLessThan(
      renderMock.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    )
  })
})

describe('main.tsx — theme, look and typefaces before the first render (#7594)', () => {
  const boot = (load: (font: string) => Promise<unknown>) => {
    document.body.innerHTML = '<div id="root"></div>'
    localStorage.setItem('theme-preference', 'dark')
    localStorage.setItem('agaric:look', 'spore')
    localStorage.setItem('agaric:note-font', 'hyperlegible')
    localStorage.setItem('agaric:code-font', '{"face":"other","name":"Hack"}')
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true })
    mockCommonDeps()
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockResolvedValue(undefined),
    }))
    return bootAndSettle()
  }

  afterEach(() => {
    localStorage.clear()
    Reflect.deleteProperty(document, 'fonts')
    const root = document.documentElement
    root.removeAttribute('class')
    root.removeAttribute('data-look')
    root.removeAttribute('data-note-font')
    root.style.removeProperty('--code-font')
  })

  it('has them on the page, and the typeface loaded, when React first renders', async () => {
    let loaded = false
    const atRender: unknown[] = []
    renderMock.mockImplementationOnce(() => {
      const { className, dataset, style } = document.documentElement
      const code = style.getPropertyValue('--code-font')
      atRender.push(className, dataset['look'], dataset['noteFont'], code, loaded)
    })
    await boot(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      loaded = true
    })
    expect(atRender).toEqual([
      'dark',
      'spore',
      'hyperlegible',
      '"Hack", var(--font-system-mono)',
      true,
    ])
  })

  it('loads the typefaces of the titles and of the notes', async () => {
    const root = document.documentElement
    root.style.setProperty('--font-title', 'Bricolage')
    root.style.setProperty('--font-note', 'Hyperlegible')
    const load = vi.fn(async (_font: string): Promise<unknown> => [])
    await boot(load)
    root.removeAttribute('style')
    expect(load).toHaveBeenCalledExactlyOnceWith('1rem Bricolage, Hyperlegible')
  })

  it('mounts the app all the same when the typeface does not load', async () => {
    await boot(() => Promise.reject(new Error('no such file')))
    expect(renderMock).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      'main',
      expect.stringContaining('typeface'),
      expect.anything(),
      expect.any(Error),
    )
  })
})

describe('main.tsx — pre-mount failure renders a static fallback screen', () => {
  it('injects a fallback screen with a reload button when #root is missing', async () => {
    // No `#root` in the DOM — `main()` throws synchronously with
    // 'Root element not found' before `createRoot` is ever reached.
    mockCommonDeps()
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockResolvedValue(undefined),
    }))

    await bootAndSettle()

    expect(createRootMock).not.toHaveBeenCalled()
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Root element not found')

    const reloadButton = document.querySelector('button')
    expect(reloadButton).not.toBeNull()
    expect(reloadButton?.textContent).toBe('Reload')

    expect(loggerMock.error).toHaveBeenCalledWith(
      'main',
      'Fatal error before the app could render',
      expect.objectContaining({ stack: expect.any(String) }),
    )
  })

  it('shows an AppError rejection\'s own message, not "[object Object]"', async () => {
    // A rejected Tauri IPC call throws a bare `AppError` object, not an
    // `Error`. `String(err)` renders one as the literal text "[object
    // Object]", which tells the user nothing on the one screen they get.
    // `ErrorBoundary` reads `.message` off whatever it is handed; the fatal
    // boot screen has to agree with it.
    document.body.innerHTML = '<div id="root"></div>'
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    const appError: unknown = { kind: 'Internal', message: 'boot ipc failed' }
    mockCommonDeps(() => {
      throw appError
    })
    vi.doMock('@/lib/observability', () => ({
      initFrontendObservability: vi.fn().mockResolvedValue(undefined),
    }))

    await bootAndSettle()

    expect(createRootMock).not.toHaveBeenCalled()
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).not.toContain('[object Object]')
    expect(alert?.textContent).toContain('boot ipc failed')
  })
})
