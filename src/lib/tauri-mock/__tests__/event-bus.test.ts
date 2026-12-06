/**
 * #2683 — the mock event bus.
 *
 * Before this fix, `setupMock()` called `mockIPC(cb)` with no options, so
 * `plugin:event|listen` / `|unlisten` / `|emit` fell through to `dispatch()`'s
 * stub `PLUGIN_HANDLERS` entries (`handlers.ts`), which return an id / `null`
 * and never retain or invoke a `listen()` callback. No spec could ever
 * receive a backend-emitted Tauri event.
 *
 * `setupMock()` now passes `{ shouldMockEvents: true }`, which activates
 * `@tauri-apps/api/mocks`' own built-in event-plugin handling: `listen()`
 * callbacks are retained in a real Map keyed by event name, and `emit()`
 * delivers to them. This file exercises that wiring end-to-end through the
 * REAL `@tauri-apps/api/event` module (not a hand-mocked `listen()`), plus
 * the `window.__emitMockEvent` test-facing hook `setupMock()` now exposes.
 *
 * Deliberately does NOT mock `@tauri-apps/api/mocks` (unlike
 * `tauri-mock.test.ts`, which replaces `mockIPC` wholesale to capture the
 * raw dispatch handler) — the whole point here is to prove the REAL
 * `mockIPC(..., { shouldMockEvents: true })` event plumbing works.
 */

import { emit, listen } from '@tauri-apps/api/event'
import { clearMocks } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dispatch } from '../handlers'
import { SEED_IDS, setupMock } from '../index'

interface MockEventWindow {
  __emitMockEvent?: (event: string, payload?: unknown) => Promise<void>
}

beforeEach(() => {
  setupMock()
})

afterEach(() => {
  clearMocks()
})

describe('mock event bus (#2683)', () => {
  it('delivers an emitted event to a registered listen() callback', async () => {
    const handler = vi.fn()
    const unlisten = await listen('sync:complete', handler)

    await emit('sync:complete', { type: 'complete', ops_received: 3 })

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({
      event: 'sync:complete',
      id: expect.any(Number),
      payload: { type: 'complete', ops_received: 3 },
    })

    unlisten()
  })

  it('does not deliver to a listener for a different event name', async () => {
    const handler = vi.fn()
    await listen('sync:complete', handler)

    await emit('sync:error', { type: 'error', message: 'boom' })

    expect(handler).not.toHaveBeenCalled()
  })

  it('delivers to multiple listeners registered for the same event', async () => {
    const first = vi.fn()
    const second = vi.fn()
    await listen('mcp:activity', first)
    await listen('mcp:activity', second)

    await emit('mcp:activity', { toolName: 'append_block' })

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('stops delivering after unlisten()', async () => {
    const handler = vi.fn()
    const unlisten = await listen('sync:complete', handler)
    unlisten()

    await emit('sync:complete', { type: 'complete' })

    expect(handler).not.toHaveBeenCalled()
  })

  it('window.__emitMockEvent delivers to a listen() callback (test-facing hook)', async () => {
    const w = window as unknown as MockEventWindow
    expect(typeof w.__emitMockEvent).toBe('function')

    const handler = vi.fn()
    const unlisten = await listen('deep-link', handler)

    await w.__emitMockEvent?.('deep-link', { urls: ['agaric://page/abc123'] })

    expect(handler).toHaveBeenCalledWith({
      event: 'deep-link',
      id: expect.any(Number),
      payload: { urls: ['agaric://page/abc123'] },
    })

    unlisten()
  })

  it('carries what a mock command emits to a listen() callback (#6054)', async () => {
    const handler = vi.fn()
    const unlisten = await listen('block:properties-changed', handler)

    dispatch('set_priority', { blockId: SEED_IDS.BLOCK_GS_1, level: '1' })

    expect(handler).toHaveBeenCalledWith({
      event: 'block:properties-changed',
      id: expect.any(Number),
      payload: { block_id: SEED_IDS.BLOCK_GS_1, changed_keys: ['priority'] },
    })

    unlisten()
  })

  describe("the change feed's event (#6545)", () => {
    type Invoke = (cmd: string, args?: unknown) => Promise<unknown>
    const ipc = (cmd: string, args?: unknown): Promise<unknown> =>
      (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }).__TAURI_INTERNALS__.invoke(
        cmd,
        args,
      )
    const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

    it('follows the writes answered in one task with one event naming every domain', async () => {
      const handler = vi.fn()
      const unlisten = await listen('blocks:changed', handler)

      await ipc('set_priority', { blockId: SEED_IDS.BLOCK_GS_1, level: '1' })
      await ipc('set_priority', { blockId: SEED_IDS.BLOCK_GS_1, level: '2' })
      expect(handler).not.toHaveBeenCalled()
      await nextTask()

      expect(handler).toHaveBeenCalledTimes(1)
      expect(handler).toHaveBeenCalledWith({
        event: 'blocks:changed',
        id: expect.any(Number),
        payload: {
          changed_page_ids: [],
          local_ops_appended: true,
          domains: null,
          local_command: true,
        },
      })

      unlisten()
    })

    it('sends none after a read, a write that changes no note, a plugin call or a refused write', async () => {
      const handler = vi.fn()
      const unlisten = await listen('blocks:changed', handler)

      await ipc('get_block', { blockId: SEED_IDS.BLOCK_GS_1 })
      await ipc('record_page_open', { pageId: SEED_IDS.PAGE_GETTING_STARTED })
      await ipc('fetch_issue_statuses', { urls: ['https://github.com/agaric-demo/notes/issues/1'] })
      await ipc('plugin:clipboard-manager|write_text', { text: 'copied' })
      await expect(ipc('set_priority', { blockId: 'NO_SUCH_BLOCK', level: '1' })).rejects.toThrow()
      await nextTask()

      expect(handler).not.toHaveBeenCalled()

      unlisten()
    })
  })
})
