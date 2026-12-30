/**
 * Browser mock for Tauri IPC — enables the frontend to render in Chrome
 * without the Tauri backend. Used for visual development/debugging only.
 *
 * Activated automatically when `window.__TAURI_INTERNALS__` is absent
 * (i.e., running in a regular browser instead of the Tauri webview).
 *
 * This barrel is the public surface. Internal modules:
 *   - `seed.ts`      — shared state, seed data, helpers
 *   - `handlers.ts`  — per-command dispatch map
 *   - `injection.ts` — error and latency injection for E2E tests
 *   - `change-feed.ts` — the `blocks:changed` the backend sends after local writes
 *   - `bridge.ts`    — the real backend in the mock's place
 */

import { emit } from '@tauri-apps/api/event'
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'

import { logger } from '@/lib/logger'
import { bridgeUrl, setupBridge } from '@/lib/tauri-mock/bridge'
import { afterCommand } from '@/lib/tauri-mock/change-feed'
import { setEventSink } from '@/lib/tauri-mock/events'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { answerMockPairing } from '@/lib/tauri-mock/handlers/sync'
import {
  clearMockErrors,
  getInjectedError,
  getMockLatency,
  injectMockError,
  setMockLatency,
} from '@/lib/tauri-mock/injection'
import { addMockAgendaItems, addMockQuarantinedSlot, seedBlocks } from '@/lib/tauri-mock/seed'
import { writesSettled } from '@/lib/unanswered-writes'

// ---------------------------------------------------------------------------
// Public re-exports
// ---------------------------------------------------------------------------

export { clearMockErrors, injectMockError, setMockLatency } from '@/lib/tauri-mock/injection'
export { SEED_IDS } from '@/lib/tauri-mock/seed'

/** Reset mock state — clears and re-seeds the in-memory store. Useful for tests. */
export function resetMock(): void {
  clearMockErrors()
  setMockLatency(0)
  seedBlocks()
}

function answer(cmd: string, args: unknown): unknown {
  // Error injection — E2E tests can force any command to fail
  const injectedError = getInjectedError(cmd)
  if (injectedError !== undefined) {
    // String injections throw a plain Error (non-IPC-shaped failure);
    // structured AppError injections are thrown raw, mirroring a real
    // Tauri command rejection.
    if (typeof injectedError === 'string') throw new Error(injectedError)
    // Deliberately the raw `{ kind, message, code? }` wire object, exactly
    // as Tauri rejects (now a typed AppError, so no lint suppression needed).
    throw injectedError
  }
  const response = dispatch(cmd, args)
  afterCommand(cmd)
  return response
}

export function setupMock(): void {
  // A Playwright run on the real backend names its bridge; the
  // commands go there, and nothing below is installed.
  const bridge = bridgeUrl()
  if (bridge !== undefined) {
    setupBridge(bridge)
    return
  }

  // Fake the window label so getCurrent() works
  mockWindows('main')

  // Populate seed data for browser preview
  seedBlocks()

  mockIPC(
    (cmd, args) => {
      const latency = getMockLatency()
      if (latency === 0) return answer(cmd, args)
      return new Promise((resolve) => setTimeout(resolve, latency)).then(() => answer(cmd, args))
    },
    // `shouldMockEvents` turns on `@tauri-apps/api/mocks`' own
    // `plugin:event|listen` / `|unlisten` / `|emit` handling: `listen()`
    // callbacks are retained in a real Map keyed by event name and an
    // `emit()` call actually invokes them with the `{event, payload}` shape
    // `@tauri-apps/api/event`'s `listen()` hands to callers. Without this,
    // those three commands fell through to `dispatch()`'s stub handlers
    // (`handlers.ts` PLUGIN_HANDLERS), which return an id / null and never
    // deliver anything — every backend-event-driven flow (sync toasts,
    // deep-link routing, MCP activity feed, property-changed reactions) was
    // structurally untestable in e2e.
    //
    // `plugin:event|emit_to` is ALSO intercepted once `shouldMockEvents` is
    // on — `@tauri-apps/api/mocks`' internal `isEventPluginInvoke()` matches
    // on the whole `plugin:event|` prefix, so `emit_to` never reaches this
    // callback (and therefore never reaches `dispatch()`'s stub either); its
    // internal switch has no `emit_to` case, so the call silently resolves
    // to `undefined` instead of `dispatch()`'s `null`. Verified empirically
    // (a `cb` passed here is never invoked for `emit_to` when
    // `shouldMockEvents: true`). Harmless today because no production code
    // calls `emitTo()` (grepped `src/`), but `handlers.ts`'s
    // `'plugin:event|emit_to': returnNull` entry is dead in this runtime
    // path regardless — same as `listen` / `unlisten` / `emit` — see the
    // comment on `PLUGIN_HANDLERS` there.
    { shouldMockEvents: true },
  )

  // A command's events reach the app's `listen()` callbacks by the same
  // `plugin:event|emit` path as `__emitMockEvent` below.
  setEventSink((event, payload) => {
    emit(event, payload).catch((err: unknown) => {
      logger.warn('tauri-mock', 'failed to emit a mock event', { event }, err)
    })
  })

  const w = window as unknown as Record<string, unknown>

  // Expose a way for E2E tests to fire a backend event. Goes
  // through the REAL `@tauri-apps/api/event` `emit()`, so it exercises the
  // exact `plugin:event|emit` invoke path production code's `listen()`
  // callbacks are registered against (see the `shouldMockEvents` mockIPC
  // option above) rather than reaching into mock internals. Any listener
  // registered via `listen(event, handler)` — `useSyncEvents`,
  // `useDeepLinkRouter`, `useBlockPropertyEvents`, `useMcpActivityFeed`,
  // etc. — receives `{ event, payload }`, matching what a real Tauri
  // backend event delivers. The bridge defines it too.
  w['__emitMockEvent'] = (event: string, payload?: unknown): Promise<void> => emit(event, payload)
  // Resolves once every write so far, one queued behind another too, has had its
  // `blocks:changed` sent: the mock's change feed sends it on the next task. The
  // bridge defines it too.
  w['__settleBackend'] = async (): Promise<void> => {
    await writesSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  // The rest are the mock's alone; the bridge has none of them.
  w['__injectMockError'] = injectMockError
  w['__clearMockErrors'] = clearMockErrors
  w['__setMockLatency'] = setMockLatency
  w['__answerMockPairing'] = answerMockPairing

  // Expose bulk agenda-item seeding to E2E tests (virtualization spec).
  w['__addMockAgendaItems'] = addMockAgendaItems

  // Seed a quarantined sync delta; no command creates one.
  w['__addMockQuarantinedSlot'] = addMockQuarantinedSlot
}
