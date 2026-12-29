/**
 * `notify` — single chokepoint for user-facing toast notifications.
 *
 * One place to change the underlying provider, enforce i18n on the message
 * string, or dedup repeated errors, instead of every consumer calling `toast`
 * from `sonner` directly.
 *
 * The wrapper is intentionally a thin pass-through to sonner's API. Each
 * method's signature mirrors sonner's, and the underlying sonner mock in
 * `src/__tests__/mocks/sonner.ts` keeps observing every call because the
 * wrapper forwards args with the same arity — `opts` is spread, never
 * explicitly passed as `undefined`.
 *
 * When to raise a toast, and what it says: docs/ux/patterns.md, Toasts. A toast
 * that can recur (a file read back, a report from another device) passes a
 * fixed `id` per source, so a burst updates one toast in place.
 *
 * Future cross-cutting concerns (i18n fallback, provider swap, durations)
 * land here in one place. oxlint's `no-restricted-imports` bans `sonner`
 * outside this file, the `Toaster` UI primitive and tests.
 */

import type { ExternalToast } from 'sonner'
import { toast } from 'sonner'

import { writeText } from '@/lib/clipboard'
import { type ErrorOrCopy, formatErrorForDisplay, hasCorrelationId } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

/** Message accepted by `notify` family methods. Strings only (i18n callers must call `t()` first). */
type NotifyMessage = string | number

/** Rest-arg shape that forwards `opts` only when the caller actually supplied it. */
type OptionalOpts = [ExternalToast?]

/**
 * `notify.error(t('…'))` shows the copy; `notify.error(err)` shows the error
 * through {@link formatErrorForDisplay}, so the debug-mode toggle is honoured at
 * this single chokepoint. An `Error` is also logged via `console.error`
 * for the devtools. An error whose cause only the log holds offers its code
 * under *Copy details*, unless the caller gives the toast another action.
 *
 * Dedup: pass `{ id: 'category-id' }` to collapse rapid identical
 * errors from a recurring source (sync loops, IPC failures, auto-
 * refreshing panels) into a single visible toast. Sonner natively
 * dedupes by `id` — two `toast.error(msg, { id: 'sync-error' })` calls
 * in a row update the existing toast in place. Do NOT pass an `id`
 * for one-shot user-action errors (save-failed, delete-failed) — those
 * should stack so the user sees each distinct failure. See
 * `notify.retry` below for the action-bearing variant with the same
 * dedup contract.
 */
function notifyError<E>(errorOrCopy: ErrorOrCopy<E>, ...rest: OptionalOpts): string | number {
  if (errorOrCopy instanceof Error) console.error(errorOrCopy)
  if (hasCorrelationId(errorOrCopy)) {
    const { message } = errorOrCopy
    const action = { label: t('error.copyDetails'), onClick: () => void copyDetails(message) }
    return toast.error(formatErrorForDisplay(errorOrCopy), { action, ...rest[0] })
  }
  return toast.error(formatErrorForDisplay(errorOrCopy), ...rest)
}

async function copyDetails(message: string): Promise<void> {
  try {
    await writeText(message)
  } catch (err) {
    logger.warn('notify', 'copying the error details failed', undefined, err)
  }
}

/** Default callable: `notify('plain message', opts?)` mirrors `toast('plain message', opts?)`. */
function notifyDefault(message: NotifyMessage, ...rest: OptionalOpts): string | number {
  return toast(String(message), ...rest)
}

/**
 * `notify.retry(message, onRetry, opts?)` — standard helper for the
 * "error with a Retry action" pattern (sync loops, network blips,
 * upload retries). Wraps `notify.error` with an `action` shaped the
 * same way across every call site:
 *
 *   notify.retry(t('device.syncFailed'), () => syncNow())
 *   notify.retry(err, () => syncNow(), { id: 'sync-retry' })
 *
 * The `id` is auto-set to `'retry'` when the caller omits one so
 * repeated identical errors collapse into a single toast (sonner
 * dedupes by `id`). Pass an explicit `id` to scope dedup more
 * narrowly (e.g., one per failing endpoint).
 *
 * `label` defaults to `t('action.retry')` (evaluated per call, not at
 * module load); pass `opts.action.label` to override with a more
 * specific i18n string.
 */
function notifyRetry<E>(
  errorOrCopy: ErrorOrCopy<E>,
  onRetry: () => void,
  opts?: Omit<ExternalToast, 'action'> & { action?: { label?: string } },
): string | number {
  const { action: actionOverride, id, ...rest } = opts ?? {}
  const label = actionOverride?.label ?? t('action.retry')
  return methods.error(errorOrCopy, {
    id: id ?? 'retry',
    action: { label, onClick: onRetry },
    ...rest,
  })
}

/** How long a message with *Undo* stays: time to read what went, and to reach the button. */
const UNDO_DURATION_MS = 8000

/**
 * `notify.undo(message, onUndo, opts?)` — every message that offers to take its change back.
 * Its text names the one thing changed, or counts several. For a change the undo store knows,
 * raise it through `offerUndo` (`@/hooks/undo-message`), whose message goes once it is undone.
 */
function notifyUndo(
  message: NotifyMessage,
  onUndo: () => void,
  { kind, ...opts }: UndoMessageOptions = {},
): string | number {
  const say = kind === undefined ? toast : toast[kind]
  const action = { label: t('action.undo'), onClick: onUndo }
  return say(String(message), { duration: UNDO_DURATION_MS, action, ...opts })
}

export interface UndoMessageOptions extends Omit<ExternalToast, 'action'> {
  /** A plain message without one. */
  kind?: 'success' | 'warning' | 'error'
}

interface NotifyMethods {
  success: (message: NotifyMessage, ...rest: OptionalOpts) => string | number
  error: typeof notifyError
  warning: (message: NotifyMessage, ...rest: OptionalOpts) => string | number
  info: (message: NotifyMessage, ...rest: OptionalOpts) => string | number
  message: (message: NotifyMessage, ...rest: OptionalOpts) => string | number
  loading: (message: NotifyMessage, ...rest: OptionalOpts) => string | number
  promise: typeof toast.promise
  custom: typeof toast.custom
  dismiss: typeof toast.dismiss
  /**
   * Convenience for the "error + Retry action" pattern. See `notifyRetry`
   * above for the full contract; opt out of auto-dedup by passing an
   * explicit `id`.
   */
  retry: typeof notifyRetry
  /** A message with an *Undo* button. See `notifyUndo` above. */
  undo: typeof notifyUndo
}

// Lazy delegates for `promise` / `custom` / `dismiss` — per-test
// `vi.mock('sonner', ...)` overrides don't always include these
// methods, and capturing `.bind(toast)` at module load fails with
// "Cannot read properties of undefined". The lazy form reads from the
// live `toast` import every call, so partial mocks are tolerated.
//
// Deduplication note: sonner natively dedupes by the `id` field on
// `ExternalToast`. To collapse repeated errors (e.g., sync-loop noise)
// pass a stable `id` in the opts: `notify.error(t('device.syncFailed'), { id:
// 'sync-error' })`. The `notify.retry(...)` helper below auto-sets a
// generic `id` so the common retry pattern dedupes by default.
const methods: NotifyMethods = {
  success: (message, ...rest) => toast.success(String(message), ...rest),
  error: notifyError,
  warning: (message, ...rest) => toast.warning(String(message), ...rest),
  info: (message, ...rest) => toast.info(String(message), ...rest),
  message: (message, ...rest) => toast.message(String(message), ...rest),
  loading: (message, ...rest) => toast.loading(String(message), ...rest),
  promise: (...args) => toast.promise(...args),
  custom: (...args) => toast.custom(...args),
  dismiss: (...args) => toast.dismiss(...args),
  retry: notifyRetry,
  undo: notifyUndo,
}

/**
 * Single import surface for toast notifications. Callable for the bare
 * `notify('text')` form; carries typed methods for the variant family.
 */
export const notify: typeof notifyDefault & NotifyMethods = Object.assign(notifyDefault, methods)
