/**
 * `formatErrorForDisplay` — the single place that turns an arbitrary
 * caught value into the string shown on a user-facing error surface
 * (toast or inline banner), honouring the debug-mode toggle.
 *
 * Behaviour:
 * - **Translated copy passes through untouched**: a caller's `t('…')` renders
 *   verbatim regardless of debug mode. Any other string is refused by the
 *   type ({@link ErrorOrCopy}); one thrown at runtime renders verbatim.
 * - **A coded validation error, or a sanitized internal error, renders its
 *   translated sentence** ({@link translatedErrorSentence}), because the
 *   backend writes its messages in English. The `(err: <id>)` correlation code
 *   `sanitize_internal_error` embeds stays in the backend's message, which the
 *   toast's *Copy details* copies and which names the line in the daily log.
 * - **Every other error renders its own message**, with the cosmetic Rust
 *   `Xxx error:` display prefix stripped: it explains this one failure in a
 *   way no generic sentence could.
 * - **Debug mode on** appends the machine details: the backend's raw message
 *   after a translated sentence, then the structured `kind` (and validation
 *   `code`), e.g. `· code: invalid_operation`.
 *
 * This is intentionally the only formatter: routing the `notify`
 * chokepoint and the inline banners through it is what makes "every error
 * surface respects the toggle" true by construction rather than by
 * per-call-site discipline.
 */

import { isAppError, isValidation, type TypedAppError, type ValidationCode } from '@/lib/app-error'
import { t, type UiCopy } from '@/lib/i18n'
import { PREFERENCES, readPreference } from '@/lib/preferences'

/**
 * The i18n key of the sentence each validation code renders as, or `null` to
 * keep the backend's message. `tsc` fails here when the backend adds a code.
 */
export const VALIDATION_CODE_KEYS: Record<ValidationCode, string | null> = {
  InvalidGlob: 'errorCode.invalidGlob',
  InvalidRegex: 'errorCode.invalidRegex',
  InvalidDateFilter: 'errorCode.invalidDateFilter',
  InvalidFilter: 'pageBrowser.filter.invalidFilter',
  RequiresRefresh: 'errorCode.requiresRefresh',
  PageNotInSpace: 'error.pageNotInCurrentSpace',
  InvalidRepeatRule: 'errorCode.invalidRepeatRule',
  // Only the English message names the clashing title, which a batch move,
  // restore or revert needs; translating it needs the title
  // as structured data from the backend.
  DuplicatePageTitle: null,
  DuplicatePageAlias: 'pageHeader.aliasTaken',
  InvalidAgentName: 'agentAccess.agents.invalidName',
  DuplicateAgentName: 'errorCode.duplicateAgentName',
  BuiltinPropertyLocked: 'errorCode.builtinPropertyLocked',
  UnacknowledgedPropertyLoss: 'errorCode.unacknowledgedPropertyLoss',
  TagNameWhitespace: 'tags.nameHasWhitespace',
  ReservedTagPageTitle: 'tags.pageTitleReserved',
  TagPageTitleTaken: 'tags.pageTitleTaken',
  MoveUnderItself: 'errorCode.moveUnderItself',
  MoveTooDeep: 'errorCode.moveTooDeep',
  AlreadyReversed: 'errorCode.alreadyReversed',
  MirrorFolderNotEmpty: 'errorCode.mirrorFolderNotEmpty',
  MirrorFolderOtherDevice: 'errorCode.mirrorFolderOtherDevice',
  MirrorFolderHoldsData: 'errorCode.mirrorFolderHoldsData',
  BatchTooLarge: 'errorCode.batchTooLarge',
}

/** Whether the backend hid the cause and wrote it to its log under a code (`sanitize_internal_error`). */
export function hasCorrelationId(err: unknown): err is TypedAppError {
  return isAppError(err) && err.kind === 'internal' && /\(err: \w+\)$/.test(err.message)
}

/**
 * The translated sentence for a backend error, or `null` when it has none
 * and its own message is what to show.
 */
function translatedErrorSentence(err: unknown): string | null {
  if (!isAppError(err)) return null
  if (err.code != null) {
    const key = VALIDATION_CODE_KEYS[err.code]
    return key === null ? null : t(key)
  }
  return hasCorrelationId(err) ? t('error.internal') : null
}

/**
 * Leading `AppError` Display prefixes (mirrors the `#[error("… : {0}")]`
 * attributes in `src-tauri/agaric-core/src/error.rs`). Stripped for readability; the
 * informative remainder — including any embedded validation code or
 * `(err: <id>)` suffix — is kept.
 */
const ERROR_PREFIXES: readonly string[] = [
  'Database error: ',
  'Migration error: ',
  'IO error: ',
  'JSON error: ',
  'ULID error: ',
  'Invalid operation: ',
  'Channel error: ',
  'Internal error: ',
  'Snapshot error: ',
  'Validation error: ',
  'Not found: ',
  'Conflict: ',
]

function stripErrorPrefix(message: string): string {
  for (const prefix of ERROR_PREFIXES) {
    if (message.startsWith(prefix)) return message.slice(prefix.length)
  }
  return message
}

/**
 * Translated copy (`t('…')`), or a caught error. Any other string is a type
 * error: a raw `err.message` skips the translation of a coded error and keeps
 * the bridge's `Validation error: ` prefix the mock leaves out, and
 * `String(err)` reads "[object Object]" for an IPC `AppError`.
 */
export type ErrorOrCopy<E> = E & (Extract<E, string | number> extends UiCopy ? unknown : UiCopy)

export interface FormatErrorOptions {
  /**
   * Override the debug flag (tests, or callers that already read it).
   * Defaults to the stored `PREFERENCES.debugMode` value.
   */
  debug?: boolean
  /**
   * Shown when `err` is not a recognisable error — a thrown non-`Error`
   * value such as `undefined`, `null`, or a bare object. Lets a call site
   * keep its context-specific copy (`'Failed to rename'`) instead of
   * surfacing a useless `String(err)` like `"undefined"` /
   * `"[object Object]"`. Ignored for strings/numbers (rendered verbatim)
   * and for real `Error` / IPC `AppError` values (which carry a message).
   */
  fallback?: UiCopy
}

export function formatErrorForDisplay<E>(
  err: ErrorOrCopy<E>,
  opts: FormatErrorOptions = {},
): UiCopy {
  // The one place a backend or runtime message becomes copy.
  return formatError(err, opts) as UiCopy
}

function formatError(err: unknown, opts: FormatErrorOptions): string {
  // Pre-built human strings/numbers render verbatim.
  if (typeof err === 'string' || typeof err === 'number') return String(err)

  let kind: string | undefined
  let message: string
  if (isAppError(err)) {
    // Coded validation errors carry a structured sub-kind; in debug
    // mode surface it alongside the kind (`code: validation/InvalidRegex`).
    kind = err.code != null ? `${err.kind}/${err.code}` : err.kind
    message = err.message
  } else if (err instanceof Error) {
    message = err.message
  } else {
    // Unrecognised throw (bare object, null, undefined): prefer the
    // caller's fallback over a useless String(err).
    return opts.fallback ?? String(err)
  }

  const debug = opts.debug ?? readPreference(PREFERENCES.debugMode)
  const base = stripErrorPrefix(message)
  const sentence = translatedErrorSentence(err)
  if (sentence !== null) return debug ? `${sentence} · ${base} · code: ${kind}` : sentence
  if (!debug || !kind) return base
  return `${base} · code: ${kind}`
}

/**
 * The backend's own words for a refusal because a live page or tag of the
 * space already holds the name (`DuplicatePageTitle`), or `null` for any other
 * failure. The refusal names the title and is fixed by renaming one of the
 * two, so it is shown as written; every other failure keeps its caller's copy.
 */
export function takenNameReason(err: unknown): UiCopy | null {
  return isValidation(err) && err.code === 'DuplicatePageTitle' ? formatErrorForDisplay(err) : null
}
