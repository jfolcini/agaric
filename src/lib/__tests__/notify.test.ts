import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as clipboard from '@/lib/clipboard'
import { t, type UiCopy } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'

// `notify.retry` is the standardised "error + Retry action" helper
// (ui-improvements 2026-05-16 batch). The global Sonner mock from
// `src/test-setup.ts` makes `toast.error` a vi-mock; these tests
// assert the helper routes through it with the dedup-friendly `id`
// default and the action shape every call site can rely on.

const SYNC_FAILED = 'Sync failed' as UiCopy
const SAVE_FAILED = 'Save failed' as UiCopy
const DELETED = 'Deleted' as UiCopy

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('notify.retry', () => {
  it('forwards to toast.error with the supplied message + default Retry label + auto-dedup id', () => {
    const onRetry = vi.fn()

    notify.retry(SYNC_FAILED, onRetry)

    expect(toast.error).toHaveBeenCalledTimes(1)
    const call = vi.mocked(toast.error).mock.calls[0]
    const msg = call?.[0]
    const opts = call?.[1] as Record<string, unknown> | undefined
    expect(msg).toBe('Sync failed')
    expect(opts?.['id']).toBe('retry')
    const action = opts?.['action'] as { label?: string; onClick?: () => void } | undefined
    // The fallback label routes through the i18n catalog, not a
    // hardcoded English literal.
    expect(action?.label).toBe(t('action.retry'))

    // The forwarded onClick wraps the supplied callback.
    expect(typeof action?.onClick).toBe('function')
    action?.onClick?.()
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('honours an explicit id override (caller scopes dedup more narrowly)', () => {
    notify.retry(SYNC_FAILED, vi.fn(), { id: 'sync-error' })
    const opts = vi.mocked(toast.error).mock.calls[0]?.[1] as Record<string, unknown>
    expect(opts['id']).toBe('sync-error')
  })

  it('honours an explicit action.label override (i18n callers wrap with t())', () => {
    notify.retry(SYNC_FAILED, vi.fn(), { action: { label: 'Volver a intentar' } })
    const opts = vi.mocked(toast.error).mock.calls[0]?.[1] as Record<string, unknown>
    const action = opts['action'] as { label?: string }
    expect(action.label).toBe('Volver a intentar')
  })

  it('coerces an Error argument by routing through notify.error (uses .message)', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = new Error('network unreachable')

    notify.retry(err, vi.fn())

    const call = vi.mocked(toast.error).mock.calls[0]
    expect(call?.[0]).toBe('network unreachable')
    // notifyError logs the original Error so a debugger can stack-trace.
    expect(consoleSpy).toHaveBeenCalledWith(err)
  })
})

describe('notify.undo', () => {
  it('stays long enough to read what went and to reach Undo', () => {
    const onUndo = vi.fn()
    notify.undo(DELETED, onUndo)
    expect(vi.mocked(toast)).toHaveBeenCalledExactlyOnceWith('Deleted', {
      duration: 8000,
      action: { label: t('action.undo'), onClick: onUndo },
    })
  })
})

// Dedup via sonner's `id` field. Sonner natively collapses identical
// `id`s into a single toast — our wrapper's contract is just to forward
// the opts unchanged. These tests pin that contract: an explicit `id`
// reaches `toast.error` / `toast.warning`, and two calls with the same
// id are still both forwarded (the dedup happens inside sonner, not in
// our wrapper, so a per-call mock spy sees both).
describe('notify dedup (id forwarding)', () => {
  it('forwards an explicit id to toast.error for recurring-error categories', () => {
    notify.error(SYNC_FAILED, { id: 'sync-error' })

    expect(toast.error).toHaveBeenCalledTimes(1)
    const opts = vi.mocked(toast.error).mock.calls[0]?.[1] as Record<string, unknown> | undefined
    expect(opts?.['id']).toBe('sync-error')
  })

  it('does not synthesise an id when the caller omits one (user-action toasts stack)', () => {
    notify.error(SAVE_FAILED)

    const call = vi.mocked(toast.error).mock.calls[0]
    // No opts arg forwarded → caller-controlled, dedup opt-in.
    expect(call?.[1]).toBeUndefined()
  })

  it('forwards the same id on repeat calls (sonner does the dedup, not our wrapper)', () => {
    notify.error(SYNC_FAILED, { id: 'sync-error' })
    notify.error(SYNC_FAILED, { id: 'sync-error' })

    // Both calls reach toast.error — sonner is responsible for
    // collapsing them in the rendered toast list, not us.
    expect(toast.error).toHaveBeenCalledTimes(2)
    const opts1 = vi.mocked(toast.error).mock.calls[0]?.[1] as Record<string, unknown>
    const opts2 = vi.mocked(toast.error).mock.calls[1]?.[1] as Record<string, unknown>
    expect(opts1['id']).toBe('sync-error')
    expect(opts2['id']).toBe('sync-error')
  })

  it('forwards an explicit id to toast.warning (e.g. dependency-warning, repeats per toggle)', () => {
    notify.warning('blocked_by unresolved', { id: 'dependency-warning' })

    expect(toast.warning).toHaveBeenCalledTimes(1)
    const opts = vi.mocked(toast.warning).mock.calls[0]?.[1] as Record<string, unknown> | undefined
    expect(opts?.['id']).toBe('dependency-warning')
  })
})

// The notify chokepoint runs structured Error / IPC AppError values
// through the debug-aware formatter, so every error toast honours the
// debug-mode toggle without per-call-site changes. Plain strings are
// untouched (covered above).
describe('notify.error debug-mode formatting (#1987)', () => {
  afterEach(() => {
    removePreference(PREFERENCES.debugMode)
  })

  it('shows a cleaned IPC AppError message and hides the kind when debug is off', () => {
    notify.error({ kind: 'validation', message: 'Validation error: pairing.no_active_session' })

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe('pairing.no_active_session')
  })

  it('appends the kind code to an IPC AppError when debug is on', () => {
    writePreference(PREFERENCES.debugMode, true)
    notify.error({ kind: 'validation', message: 'Validation error: pairing.no_active_session' })

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      'pairing.no_active_session · code: validation',
    )
  })

  it('offers the code the log names under Copy details', async () => {
    const writeText = vi.spyOn(clipboard, 'writeText').mockResolvedValue()
    const message = 'Internal error: an internal error occurred (err: 7F3A2)'

    notify.error({ kind: 'internal', message })

    const [text, opts] = vi.mocked(toast.error).mock.calls[0] ?? []
    expect(text).toBe('Something went wrong.')
    const action = opts?.action as { label: string; onClick: () => void }
    expect(action.label).toBe(t('error.copyDetails'))
    action.onClick()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(message)
    writeText.mockRestore()
  })

  it('keeps the action a caller gives such an error', () => {
    const action = { label: 'Retry', onClick: vi.fn() }

    notify.error({ kind: 'internal', message: 'failed (err: 7F3A2)' }, { action })

    expect(vi.mocked(toast.error).mock.calls[0]?.[1]?.action).toBe(action)
  })
})

// `notify.error` takes the error or translated copy, never a message
// string. The bridge's uncoded validation message keeps the `Validation error: `
// prefix the mock leaves out; through the formatter both lanes read the same.
describe('notify.error takes the error, not its message (#7341)', () => {
  it('translates a coded validation error by its code', () => {
    notify.error({ kind: 'validation', code: 'InvalidRegex', message: 'regex parse error: (' })

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(t('errorCode.invalidRegex'))
  })

  it("shows an uncoded validation error without the bridge's prefix, as on the mock", () => {
    notify.error({ kind: 'validation', message: 'Validation error: title must not be empty' })
    notify.error({ kind: 'validation', message: 'title must not be empty' })

    const shown = vi.mocked(toast.error).mock.calls.map((call) => call[0])
    expect(shown).toEqual(['title must not be empty', 'title must not be empty'])
  })

  it('refuses a raw message string at the type level', () => {
    const err = new Error('Validation error: title must not be empty')
    // @ts-expect-error a caught error's message is not copy
    notify.error(err.message)
    // @ts-expect-error nor is String(err)
    notify.retry(String(err), vi.fn())
    notify.error(err)

    expect(vi.mocked(toast.error).mock.calls.at(-1)?.[0]).toBe('title must not be empty')
  })
})
