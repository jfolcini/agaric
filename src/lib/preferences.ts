/**
 * preferences.ts — the typed, central registry of localStorage-backed app
 * preferences.
 *
 * ## Contract: per-device, non-synced
 *
 * Every preference registered here is **device-local only**. These values
 * live in `localStorage` and deliberately **never sync between devices** — no
 * IPC, no block property, no server round-trip. A user's sort choice
 * on their laptop is independent of the same choice on their desktop, and a
 * fresh install starts from `defaultValue`. This is by design (mirrors
 * `tag-colors.ts`): these are chrome/ergonomics knobs,
 * not document data, so cross-device drift is acceptable and expected.
 *
 * ## Scope
 *
 * - `scope: 'device'` — one value per device. The localStorage key is the
 *   `key` verbatim.
 * - `scope: 'space'` — one value per (device, space). The effective key is
 *   `${key}:${spaceId}`; callers must pass the active `spaceId`.
 * - `scope: 'page'` — one value per (device, page). Same key computation as
 *   `'space'` (`${key}:${pageKey}`) but keyed by a page root id instead of a
 *   space id — e.g. per-page collapsed-block state (`PREFERENCES.blockCollapse`).
 *   This is a distinct axis from device/sync scope (see module docstring,
 *   "Adding a preference"): it documents WHICH runtime id partitions the
 *   value, not whether it syncs.
 *
 * `readPreference`/`writePreference`/`hasPreference`/`removePreference` all
 * take the same optional second argument (a `spaceId` for `'space'`, a
 * `pageKey` for `'page'`, ignored for `'device'`) — one accessor family
 * covers both keyed axes, so a new per-space or per-page preference never
 * needs a parallel "family" API.
 *

 * ## Storage format (no envelope)
 *
 * Values are stored in the **same bare format the key already used** — no
 * version wrapper, no JSON envelope around the payload. This keeps every
 * existing user's stored data working with zero forced migration. `version`
 * is *contract metadata* (documentation of the current shape), NOT a stored
 * field. When you genuinely change a key's on-disk shape, bump `version` and
 * supply a `migrate` transform.
 *
 * ## Migration (opt-in, migrate-on-read)
 *
 * `migrate(rawStored)` runs on read, BEFORE `parse`, and transforms a legacy
 * raw string into the current raw form (or returns `null` to discard it and
 * fall back to `defaultValue`). This mirrors the migrate-on-read model in
 * `tag-colors.ts` (`migrateTagColors`). The migrated value is re-persisted in
 * the current format on the next write (the mount-effect in
 * `useLocalStoragePreference` handles this for the hook path).
 *
 * ## Change notification
 *
 * `writePreference` / `removePreference` broadcast every successful write
 * via `broadcastPreferenceChange` (a synthetic `StorageEvent` — the
 * app-wide same-tab convention; other windows receive the native event).
 * `useLocalStoragePreference` — and therefore `usePreference` — subscribes
 * per key, so every mounted hook instance re-reads after ANY registry
 * write, whether it came from another hook instance or a non-hook lib
 * writer (e.g. `saved-pages-views.ts`). Pre-existing raw `storage` listeners
 * (`keyboard-config`, `HelpTab`, `useQuickCaptureShortcut`) keep working
 * unchanged and gain same-tab coverage.
 *
 * ## Failure discipline
 *
 * The pure helpers (`readPreference` / `writePreference`) and the
 * `usePreference` hook share the same defensive posture as
 * `useLocalStoragePreference`:
 *   1. SSR / no `window` → return `defaultValue`, no storage access.
 *   2. Read throws (private mode, locked-down webview) → `defaultValue` + warn.
 *   3. `migrate`/`parse` throws or yields invalid data → `defaultValue`
 *      (silent — invalid stored data is expected after a format change).
 *   4. Write throws (quota, private mode) → swallow + warn.
 *
 * `readPreference` never hands back a *shared reference* to `defaultValue`
 * on the "nothing stored" branch — several migrated call sites (starred
 * pages, tag colors, recent-searches/-commands, block-collapse ids) read a
 * fresh array/object and mutate it in place (`pages.push(id)`) before
 * writing it back, exactly like the pre-registry code (which always parsed
 * a fresh value out of `JSON.parse`). Returning `defaultValue` by reference
 * would let that in-place mutation corrupt the shared default for every
 * future "key absent" read across every caller of that `PreferenceDefinition`
 * — `cloneDefault` (shallow; every default here is a flat array or a flat
 * string-keyed record) keeps the "always a fresh value" contract for the
 * default branch too.
 *
 * `hasPreference` answers "is there ANY stored value" (including one that
 * fails to `parse`) — distinct from `readPreference(def) !== def.defaultValue`,
 * which can't tell "never stored" apart from "stored, and happens to equal
 * the default" (e.g. an explicitly-persisted empty array). `useBlockCollapse`
 * needs exactly this: a page that scoped-wrote an empty collapsed-ids list
 * (everything expanded) must not fall through to the legacy global key, so it
 * checks `hasPreference` rather than comparing the read value to `[]`.
 *
 * `removePreference` clears a stored value outright (vs. writing the
 * default) — used where "never configured" is a distinct, meaningful state
 * from "explicitly reset" (e.g. `clearPathHistory`, `resetOnboarding`).
 *
 * ## Adding a preference
 *
 * New localStorage-backed preferences MUST be registered here as a
 * `PreferenceDefinition` and consumed via `usePreference` /
 * `readPreference` / `writePreference` so all app preferences stay
 * discoverable in one place, with a single naming/versioning/migration
 * contract. Keep the existing `key` string verbatim when migrating an
 * ad-hoc preference into the registry — do NOT re-key it, or you orphan every
 * existing user's stored value.
 */

import type { ScrollPlace } from '@/editor/page-mode/page-mode-switch'
import type { FilterPrimitive, PageBuffer } from '@/lib/bindings'
import {
  DEFAULT_LOCAL_GRAPH_HOPS,
  LOCAL_GRAPH_HOP_OPTIONS,
  type LocalGraphHops,
} from '@/lib/graph-neighborhood'
import { isLanguagePreference, type LanguagePreference } from '@/lib/i18n/locales'
import {
  broadcastPreferenceChange,
  useLocalStoragePreference,
} from '@/lib/local-storage-preference'
import { logger } from '@/lib/logger'

export interface PreferenceDefinition<T> {
  /** The localStorage key base. Kept verbatim — never re-keyed. */
  key: string
  /**
   * `'device'` → the effective key is `key` as-is. `'space'` / `'page'` →
   * the effective key is `${key}:${keyArg}` (a `spaceId` or `pageKey`
   * respectively) and callers must supply that second argument. See the
   * module docstring's "Scope" section.
   */
  scope: 'device' | 'space' | 'page'
  /**
   * Contract metadata describing the current on-disk shape. NOT a stored
   * envelope. Bump this (and add a `migrate`) when the raw format changes.
   */
  version: number
  /** Returned whenever nothing valid is stored. */
  defaultValue: T
  /** Parse the raw stored string into a value. Throws on invalid input. */
  parse: (raw: string) => T
  /** Serialize a value back to its raw stored string. */
  serialize: (value: T) => string
  /**
   * Migrate-on-read (optional): transform a legacy raw string into the
   * current raw form, or return `null` to discard it (→ `defaultValue`).
   * Runs BEFORE `parse`. Mirrors the `tag-colors.ts` migration model.
   */
  migrate?: (rawStored: string) => string | null
}

/**
 * Compute the effective localStorage key for a definition.
 *
 * - `device` scope: `def.key` verbatim (`keyArg` is ignored).
 * - `space` / `page` scope: `${def.key}:${keyArg}`. If a keyed definition is
 *   used without a `keyArg`, we take the safe route — warn and fall back to
 *   the bare `def.key` rather than throwing into a render/click path.
 */
export function effectiveKey<T>(def: PreferenceDefinition<T>, keyArg?: string): string {
  if (def.scope === 'device') return def.key
  if (keyArg === undefined || keyArg === '') {
    const argName = def.scope === 'space' ? 'spaceId' : 'pageKey'
    logger.warn(
      `preference:${def.key}`,
      `${def.scope === 'space' ? 'Space' : 'Page'}-scoped preference used without a ${argName}; falling back to bare key`,
      { key: def.key },
    )
    return def.key
  }
  return `${def.key}:${keyArg}`
}

/**
 * Shallow-clone a default value before handing it back to a caller. See the
 * module docstring's "Failure discipline" section for why — array/object
 * defaults are single literals shared across every "key absent" read, and
 * several migrated call sites mutate the returned value in place before
 * writing it back. Shallow is sufficient: every default in this module is a
 * flat array or a flat string-keyed record.
 */
function cloneDefault<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as T
  if (value !== null && typeof value === 'object') return { ...(value as object) } as T
  return value
}

/**
 * Read a preference value directly (non-hook). SSR-safe; applies `migrate`
 * before `parse`; falls back to `def.defaultValue` on any failure.
 */
export function readPreference<T>(def: PreferenceDefinition<T>, keyArg?: string): T {
  if (typeof window === 'undefined') return cloneDefault(def.defaultValue)
  const key = effectiveKey(def, keyArg)
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return cloneDefault(def.defaultValue)
    try {
      const migrated = def.migrate ? def.migrate(raw) : raw
      // migrate → null means "discard the legacy value".
      if (migrated === null) return cloneDefault(def.defaultValue)
      return def.parse(migrated)
    } catch {
      // Invalid / undecodable stored data — fall back silently. Expected on
      // the first read after a format change (see module docstring).
      return cloneDefault(def.defaultValue)
    }
  } catch (err) {
    logger.warn(`preference:${def.key}`, 'Failed to read localStorage preference', { key }, err)
    return cloneDefault(def.defaultValue)
  }
}

/**
 * Write a preference value directly (non-hook). SSR-safe; swallows and warns
 * on any storage failure (quota, private mode, locked-down webview). On
 * success, broadcasts the change (see module docstring, "Change
 * notification") so every mounted `usePreference` /
 * `useLocalStoragePreference` instance for the key re-reads.
 */
export function writePreference<T>(def: PreferenceDefinition<T>, value: T, keyArg?: string): void {
  if (typeof window === 'undefined') return
  const key = effectiveKey(def, keyArg)
  try {
    const newValue = def.serialize(value)
    let oldValue: string | null = null
    try {
      oldValue = localStorage.getItem(key)
    } catch {
      // Reading the previous value is best-effort broadcast metadata.
    }
    localStorage.setItem(key, newValue)
    broadcastPreferenceChange(key, oldValue, newValue)
  } catch (err) {
    logger.warn(`preference:${def.key}`, 'Failed to write localStorage preference', { key }, err)
  }
}

/**
 * True when the key has ANY stored value (including one that fails to
 * `parse`). Distinct from `readPreference(def) !== def.defaultValue` — a
 * caller that needs to tell "never stored" apart from "stored, and happens
 * to equal the default" (e.g. an explicitly-persisted empty array) should
 * use this instead. SSR-safe; a read throw degrades to `false` (+ warn)
 * rather than propagating.
 */
export function hasPreference<T>(def: PreferenceDefinition<T>, keyArg?: string): boolean {
  if (typeof window === 'undefined') return false
  const key = effectiveKey(def, keyArg)
  try {
    return localStorage.getItem(key) !== null
  } catch (err) {
    logger.warn(`preference:${def.key}`, 'Failed to read localStorage preference', { key }, err)
    return false
  }
}

/**
 * Remove a preference's stored value outright (as opposed to writing
 * `defaultValue` back). SSR-safe; swallows and warns on any storage failure.
 */
export function removePreference<T>(def: PreferenceDefinition<T>, keyArg?: string): void {
  if (typeof window === 'undefined') return
  const key = effectiveKey(def, keyArg)
  try {
    let oldValue: string | null = null
    try {
      oldValue = localStorage.getItem(key)
    } catch {
      // Reading the previous value is best-effort broadcast metadata.
    }
    localStorage.removeItem(key)
    broadcastPreferenceChange(key, oldValue, null)
  } catch (err) {
    logger.warn(`preference:${def.key}`, 'Failed to remove localStorage preference', { key }, err)
  }
}

/**
 * React hook binding a `PreferenceDefinition` to state. Delegates all the
 * SSR-guard / try-catch / persistence machinery to `useLocalStoragePreference`
 * — this wrapper only resolves the effective key, applies `migrate` on the
 * initial read (by composing it ahead of `def.parse`), and labels logs.
 */
export function usePreference<T>(
  def: PreferenceDefinition<T>,
  keyArg?: string,
): [T, (value: T | ((prev: T) => T)) => void] {
  const key = effectiveKey(def, keyArg)
  // `useLocalStoragePreference` invokes `parse` whenever the raw stored
  // string changes (initial read + every broadcast re-read), so composing
  // `migrate` ahead of it applies the legacy → current transform on every
  // read of a legacy raw value. A `null` from `migrate` (discard) is
  // surfaced as a throw so the shared hook's parse-failure path resets to
  // `defaultValue`.
  const parse = (raw: string): T => {
    const migrated = def.migrate ? def.migrate(raw) : raw
    if (migrated === null) throw new Error('preference migrate: discarded legacy value')
    return def.parse(migrated)
  }
  // `cloneDefault` — see the module docstring's "Failure discipline" section:
  // `useLocalStoragePreference` captures this value on first render and
  // hands it back by reference on "key absent", same hazard as
  // `readPreference`'s default branch.
  return useLocalStoragePreference<T>(key, cloneDefault(def.defaultValue), {
    parse,
    serialize: def.serialize,
    source: `preference:${def.key}`,
  })
}

// ── Concrete definitions ───────────────────────────────────────────────────
//
// The `SortOption` domain type is DEFINED here (not in the hook) and
// re-exported by `usePageBrowserSort` for its public API. The hook imports the
// preference *value* from this module, so if this module imported the type back
// from the hook — even type-only — the import-cycle guard
// (`scripts/check-import-cycles.mjs`, which counts `import type` edges) would
// flag a cycle. Owning the type here keeps every edge pointing one way:
// hooks → preferences.

/** Pages view sort option. `recent` is "Last opened" (`last-opened` on the wire). */
export type SortOption =
  | 'alphabetical'
  | 'recent'
  | 'created'
  | 'recently-modified'
  | 'most-linked'
  | 'most-content'

const ALL_SORTS: ReadonlyArray<SortOption> = [
  'alphabetical',
  'recent',
  'created',
  'recently-modified',
  'most-linked',
  'most-content',
]

/**
 * A stored sort as an option. The retired `default` (id ASC) reads as
 * `created`, so neither the preference nor a saved view holding it is reset
 * or dropped. `undefined` for anything else unknown.
 */
export function readSort(raw: unknown): SortOption | undefined {
  if (raw === 'default') return 'created'
  return (ALL_SORTS as readonly unknown[]).includes(raw) ? (raw as SortOption) : undefined
}

/**
 * Allowlist guard for the `page-browser-sort` value. The legacy storage
 * format is the bare option string (e.g. `alphabetical`), not JSON — so we
 * parse/serialize the bare value and throw on anything outside the allowlist
 * so unknown/future values reset to the default.
 */
function parseSort(raw: string): SortOption {
  const sort = readSort(raw)
  if (sort === undefined) throw new Error(`invalid sort option: ${raw}`)
  return sort
}

/** Identity serializer for the bare-string preferences. */
function identity<T extends string>(value: T): string {
  return value
}

/** Week start day: 0 = Sunday, 1 = Monday (the default). */
export type WeekStartDay = 0 | 1

/**
 * `week-start-preference` — first day of the week for calendar/agenda views
 * (`src/hooks/useWeekStart.ts`). Bare-string format (`'0'` / `'1'`).
 * Legacy contract (pre-registry `useWeekStart`): the literal `'0'` means
 * Sunday, ANY other stored value — including garbage — means Monday, so
 * `parse` never throws.
 */
const WEEK_START_PREFERENCE: PreferenceDefinition<WeekStartDay> = {
  key: 'week-start-preference',
  scope: 'device',
  version: 1,
  defaultValue: 1,
  parse: (raw) => (raw === '0' ? 0 : 1),
  serialize: (value) => String(value),
}

/**
 * Non-hook getter for use in pure functions (`date-utils.ts`). Runs during
 * calendar/agenda render, so it must never throw — `readPreference`
 * degrades to the Monday default on any storage failure.
 *
 * Moved down from `@/hooks/useWeekStart` (which re-exports it
 * unchanged): it is a plain function, not a hook, so it belongs alongside
 * `WEEK_START_PREFERENCE` in `lib/` rather than in a `hooks/`-tier module,
 * letting `date-utils.ts` (a `lib/`-tier module) read it without importing
 * `hooks/`, which the lib-layering guard forbids.
 */
export function getWeekStartDay(): WeekStartDay {
  return readPreference(WEEK_START_PREFERENCE)
}

/**
 * Allowed journal-title display formats (`useJournalDateFormat`).
 *
 * - `'locale'` is a sentinel for the app's pre-existing localized rendering
 *   (`formatDateDisplay`, e.g. "Mon, Jun 17 2026"). It is the DEFAULT.
 * - The remaining entries are date-fns format token strings (the same dialect
 *   already used across `date-utils.ts`). `'yyyy-MM-dd'` reproduces the canonical
 *   stored ISO shape, so formatting under it is an identity transform.
 */
export const JOURNAL_DATE_FORMATS = [
  'locale',
  'yyyy-MM-dd',
  'MMMM d, yyyy',
  'dd/MM/yyyy',
  'EEE, MMM d',
] as const

export type JournalDateFormat = (typeof JOURNAL_DATE_FORMATS)[number]

/** Default: the existing localized rendering, so nothing changes for existing users. */
export const DEFAULT_JOURNAL_DATE_FORMAT: JournalDateFormat = 'locale'

/**
 * `journal-date-format` — the *display* format of journal page titles
 * (`src/hooks/useJournalDateFormat.ts`). Bare-string format validated
 * against the {@link JOURNAL_DATE_FORMATS} allowlist; unknown values reset
 * to the localized default.
 */
const JOURNAL_DATE_FORMAT_PREFERENCE: PreferenceDefinition<JournalDateFormat> = {
  key: 'journal-date-format',
  scope: 'device',
  version: 1,
  defaultValue: DEFAULT_JOURNAL_DATE_FORMAT,
  parse: (raw) => {
    if ((JOURNAL_DATE_FORMATS as readonly string[]).includes(raw)) return raw as JournalDateFormat
    throw new Error(`invalid journal date format: ${raw}`)
  },
  serialize: identity,
}

/**
 * `page-browser-sort` — the Pages view sort option. Device-scoped, bare-string
 * format (no JSON envelope), matching the pre-registry on-disk shape.
 */
const SORT_PREFERENCE: PreferenceDefinition<SortOption> = {
  key: 'page-browser-sort',
  scope: 'device',
  version: 1,
  defaultValue: 'alphabetical',
  parse: parseSort,
  serialize: identity,
}

// ── JSON helpers for entries whose wire format is a plain
// `JSON.stringify`/`JSON.parse` round-trip. ─────────────────────────────
const jsonSerialize = <T>(value: T): string => JSON.stringify(value)

/**
 * Parse a persisted `string[]`, dropping any non-array stored value
 * and any non-string entry rather than casting `JSON.parse`'s `unknown`
 * result straight to `string[]`. Mirrors the sibling `PATH_HISTORY_PREFERENCE`
 * / `RECENT_SEARCHES_PREFERENCE` parsers below.
 */
function parseStringArray(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  return parsed.filter((item): item is string => typeof item === 'string')
}

/**
 * `agaric-gesture-coachmark-seen` — the two gestures a phone teaches once were
 * dismissed (`src/lib/gesture-coachmark.ts`). Legacy format: presence of
 * ANY value means "seen" (always written as the literal string `'true'`,
 * but the original reader was `!!raw`).
 */
const GESTURE_COACHMARK_SEEN_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-gesture-coachmark-seen',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: () => true,
  serialize: () => 'true',
}

/**
 * `agaric:keep-running-explained` — the first hidden window has had its
 * notification (`src/hooks/useTray.ts`).
 */
const KEEP_RUNNING_EXPLAINED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:keep-running-explained',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: (value) => String(value),
}

/**
 * `agaric-onboarding-done` — first-run welcome modal dismissed
 * (`src/lib/onboarding.ts`). Same presence-means-seen legacy format as
 * `gestureCoachmarkSeen`.
 */
const ONBOARDING_DONE_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-onboarding-done',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: () => true,
  serialize: () => 'true',
}

/**
 * `agaric:default-space` — the space this device opens in on launch.
 * Empty on disk = Last used: launch keeps the space the device was on. Read by
 * `useSpaceStore`'s first reconcile; reset to Last used once the space is gone.
 */
const DEFAULT_SPACE_PREFERENCE: PreferenceDefinition<string | null> = {
  key: 'agaric:default-space',
  scope: 'device',
  version: 1,
  defaultValue: null,
  parse: (raw) => (raw === '' ? null : raw),
  serialize: (value) => value ?? '',
}

/**
 * `agaric:space-text-journal-templates-deleted` — this device has deleted the
 * retired per-space `journal_template` values (`deleteSpaceTextJournalTemplates`
 * in `src/lib/template-utils.ts`).
 */
const SPACE_TEXT_JOURNAL_TEMPLATES_DELETED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:space-text-journal-templates-deleted',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: (value) => String(value),
}

/**
 * `agaric:debug` — debug mode: error surfaces append the raw error
 * code (`formatErrorForDisplay`). Stored in the zustand `persist` envelope it
 * was first written in, so an existing setting keeps working.
 */
const DEBUG_MODE_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:debug',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    const state: unknown =
      parsed !== null && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)['state']
        : undefined
    const debugMode: unknown =
      state !== null && typeof state === 'object'
        ? (state as Record<string, unknown>)['debugMode']
        : undefined
    if (typeof debugMode !== 'boolean') throw new Error('debug mode: not a boolean')
    return debugMode
  },
  serialize: (debugMode) => JSON.stringify({ state: { debugMode }, version: 1 }),
}

/** `tag-colors` — tag id -> CSS color/accent-token map (`src/lib/tag-colors.ts`). */
const TAG_COLORS_PREFERENCE: PreferenceDefinition<Record<string, string>> = {
  key: 'tag-colors',
  scope: 'device',
  version: 1,
  defaultValue: {} as Record<string, string>,
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const result: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') result[k] = v
    }
    return result
  },
  serialize: jsonSerialize<Record<string, string>>,
}

/**
 * `pinned_search_scope` — pinned default segment for the mobile search sheet
 * (`src/lib/pinned-search-scope.ts`). Empty string on disk = "no pin".
 */
const PINNED_SEARCH_SCOPE_PREFERENCE: PreferenceDefinition<'in-page' | 'all-pages' | null> = {
  key: 'pinned_search_scope',
  scope: 'device',
  version: 1,
  defaultValue: null,
  parse: (raw) => {
    if (raw === 'in-page' || raw === 'all-pages') return raw
    throw new Error(`invalid pinned search scope: ${raw}`)
  },
  serialize: (value) => value ?? '',
}

/**
 * `agaric-emoji-picker-enabled` — inline `:` emoji picker enabled
 * (`src/lib/editor-preferences.ts`). Default true (absent/corrupt -> on).
 * Legacy semantics: anything other than a JSON-encoded `false` counts as
 * enabled.
 */
const EMOJI_PICKER_ENABLED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-emoji-picker-enabled',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * `sidebar-bookmarks-collapsed` — the sidebar Bookmarks section's disclosure
 * state. Device-scoped: the bookmarks themselves are per-space (they
 * are the pinned entries of `recent-pages`), but "keep this section open" is
 * view chrome for this client. Default false (expanded), so the section is
 * discoverable on first upgrade.
 */
const BOOKMARKS_COLLAPSED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'sidebar-bookmarks-collapsed',
  scope: 'device',
  version: 1,
  defaultValue: false,
  // `jsonSerialize` writes the bare `true` / `false` literal, so the raw
  // comparison is the whole validation — anything else on disk reads as the
  // expanded default (no unchecked `JSON.parse(...) as T`).
  parse: (raw) => raw === 'true',
  serialize: jsonSerialize<boolean>,
}

/**
 * `tag-fields-collapsed` — the disclosure state of a tag page's *Fields and
 * bulk edit*, one for every tag. Default true: it holds the tag's settings,
 * below what the tag is on.
 */
const TAG_FIELDS_COLLAPSED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'tag-fields-collapsed',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * `agaric-tab-indents-blocks` — Tab/Shift+Tab indents blocks
 * (`src/lib/editor-preferences.ts`). Default true.
 */
const TAB_INDENTS_BLOCKS_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-tab-indents-blocks',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * `agaric-reveal-markdown-syntax` — show the Markdown markers of the inline
 * mark the caret is in or touching (`src/editor/extensions/markdown-reveal.ts`).
 * Default true, as Obsidian's Live Preview; a stored `false` keeps it off.
 */
const REVEAL_MARKDOWN_SYNTAX_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-reveal-markdown-syntax',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * `journal-stream-hide-empty-days` — the journal stream lists only today and
 * the days that have a journal page. Default false: every day shows.
 */
const STREAM_HIDE_EMPTY_DAYS_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'journal-stream-hide-empty-days',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: jsonSerialize<boolean>,
}

/**
 * `journal-stream-day-headers` — each day of the journal stream opens with a
 * title-sized header and a separator under it. Default false: the compact
 * date row.
 */
const STREAM_DAY_HEADERS_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'journal-stream-day-headers',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: jsonSerialize<boolean>,
}

/**
 * `link-preview-hover-fetch` — hovering or Tab-focusing an external link may
 * fetch that link's metadata from the host the note names
 * (`src/hooks/useLinkPreview.ts`). Default true. Off leaves the cache read in
 * place, so previews already stored still show.
 */
const LINK_PREVIEW_HOVER_FETCH_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'link-preview-hover-fetch',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * `sync-internet-facing-bind-ack` — the sync bind address the user has
 * acknowledged as expected. Empty string on disk = nothing
 * acknowledged.
 *
 * The value is the **address**, not a boolean, and that is the whole point:
 * the notice returns by itself when the device binds a *different* public
 * address (new network, DHCP change, moved onto a cloud host), which is
 * exactly when it has something new to say. The port is left out of the key:
 * it says nothing about where the device sits on the network.
 *
 * `scope: 'device'` because what is being acknowledged is this machine's
 * position on the network, which no space or document has any bearing on.
 *
 * Stored bare (not JSON-wrapped), matching `pinned_search_scope`.
 */
const INTERNET_FACING_BIND_ACK_PREFERENCE: PreferenceDefinition<string> = {
  key: 'sync-internet-facing-bind-ack',
  scope: 'device',
  version: 1,
  defaultValue: '',
  parse: (raw) => raw,
  serialize: (value) => value,
}

/**
 * `starred-pages` — the device's bookmark list from before bookmarks became a
 * page property; `migrateDeviceBookmarks` (`src/lib/starred-pages.ts`)
 * moves it once and removes it.
 */
const STARRED_PAGES_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'starred-pages',
  scope: 'device',
  version: 1,
  defaultValue: [] as string[],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  },
  serialize: jsonSerialize<string[]>,
}

/**
 * A Pages-view saved view as this device stored it before saved views became
 * pages. Only `migrateDeviceSavedViews`
 * (`src/lib/saved-views.ts`) reads it.
 */
interface DeviceSavedPagesView {
  id: string
  name: string
  createdAt: string
  sort: SortOption
  filters: FilterPrimitive[]
}

/** The only envelope version `PREFERENCES.savedPagesViews` was written with; the migration reads no other. */
export const SAVED_PAGES_VIEWS_SCHEMA_VERSION = 1

/** Parsed shape of the `agaric:pages:savedViews:v1` payload. */
export interface SavedPagesViewsPayload {
  schemaVersion: number
  views: DeviceSavedPagesView[]
}

const EMPTY_SAVED_PAGES_VIEWS_PAYLOAD: SavedPagesViewsPayload = {
  schemaVersion: SAVED_PAGES_VIEWS_SCHEMA_VERSION,
  views: [],
}

/** Light structural check — a full `FilterPrimitive` discriminant match isn't worth duplicating here. */
export function isFilterPrimitiveLike(value: unknown): value is FilterPrimitive {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as Record<string, unknown>)['type'] === 'string'
  )
}

/** A stored view with its sort read by {@link readSort}; `undefined` when malformed. */
function readSavedPagesView(value: unknown): DeviceSavedPagesView | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  const sort = readSort(v['sort'])
  if (
    sort === undefined ||
    typeof v['id'] !== 'string' ||
    v['id'] === '' ||
    typeof v['name'] !== 'string' ||
    typeof v['createdAt'] !== 'string' ||
    !Array.isArray(v['filters']) ||
    !v['filters'].every(isFilterPrimitiveLike)
  ) {
    return undefined
  }
  return { ...(value as DeviceSavedPagesView), sort }
}

/**
 * Parse the `agaric:pages:savedViews:v1` payload. An unknown/future
 * `schemaVersion` — or a payload that isn't a JSON object at all — reads as
 * the empty envelope, so the migration moves nothing and leaves the key alone.
 */
function parseSavedPagesViewsPayload(raw: string): SavedPagesViewsPayload {
  const parsed: unknown = JSON.parse(raw)
  if (parsed === null || typeof parsed !== 'object') return { ...EMPTY_SAVED_PAGES_VIEWS_PAYLOAD }
  const p = parsed as Record<string, unknown>
  if (p['schemaVersion'] !== SAVED_PAGES_VIEWS_SCHEMA_VERSION) {
    return { ...EMPTY_SAVED_PAGES_VIEWS_PAYLOAD }
  }
  const views = Array.isArray(p['views'])
    ? p['views'].flatMap((view: unknown) => readSavedPagesView(view) ?? [])
    : []
  return { schemaVersion: SAVED_PAGES_VIEWS_SCHEMA_VERSION, views }
}

/**
 * `agaric:pages:savedViews:v1` — this device's Pages-view saved views from
 * before they became pages; `migrateDeviceSavedViews` moves them once
 * and removes the key.
 */
const SAVED_PAGES_VIEWS_PREFERENCE: PreferenceDefinition<SavedPagesViewsPayload> = {
  key: 'agaric:pages:savedViews:v1',
  scope: 'device',
  version: 1,
  defaultValue: EMPTY_SAVED_PAGES_VIEWS_PAYLOAD,
  parse: parseSavedPagesViewsPayload,
  serialize: (value) => JSON.stringify(value),
}

/**
 * An Advanced Query saved view as this device stored it before saved views
 * became pages. `spec` is the JSON of a `SavedQuerySpec`.
 */
interface DeviceSavedQueryView {
  id: string
  name: string
  spec: string
}

function isSavedQueryView(value: unknown): value is DeviceSavedQueryView {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v['id'] === 'string' &&
    v['id'] !== '' &&
    typeof v['name'] === 'string' &&
    typeof v['spec'] === 'string'
  )
}

/**
 * `agaric:advancedQuery:savedViews:<spaceId>` — this device's Advanced Query
 * saved views of one space from before they became pages;
 * `migrateDeviceSavedViews` moves them once and removes the key.
 */
const SAVED_QUERY_VIEWS_PREFERENCE: PreferenceDefinition<DeviceSavedQueryView[]> = {
  key: 'agaric:advancedQuery:savedViews',
  scope: 'space',
  version: 1,
  defaultValue: [] as DeviceSavedQueryView[],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSavedQueryView)
  },
  serialize: jsonSerialize<DeviceSavedQueryView[]>,
}

/**
 * `agaric:quickCaptureShortcut` — user-configured global-shortcut
 * accelerator (`src/lib/quick-capture-shortcut.ts`). Empty string sentinel =
 * "not set".
 */
const QUICK_CAPTURE_SHORTCUT_PREFERENCE: PreferenceDefinition<string> = {
  key: 'agaric:quickCaptureShortcut',
  scope: 'device',
  version: 1,
  defaultValue: '',
  parse: (raw) => raw,
  serialize: (value) => value,
}

/**
 * `sidebar_width` — sidebar drag-resize width in px
 * (`src/components/ui/sidebar/use-sidebar-state.ts`). `-1` sentinel = "not
 * stored" (distinct from a genuine below-minimum value).
 */
const SIDEBAR_WIDTH_PREFERENCE: PreferenceDefinition<number> = {
  key: 'sidebar_width',
  scope: 'device',
  version: 1,
  defaultValue: -1,
  parse: (raw) => {
    const n = Number(raw)
    if (!Number.isFinite(n)) throw new Error('not a number')
    return n
  },
  serialize: (value) => String(value),
}

/** The side pane's share of the row it splits with the view, in percent (`SidePane.tsx`). */
const SIDE_PANE_SHARE_PREFERENCE: PreferenceDefinition<number> = {
  key: 'agaric:sidePaneShare',
  scope: 'device',
  version: 1,
  defaultValue: 35,
  parse: (raw) => {
    const n = Number(raw)
    if (!(n > 0 && n < 100)) throw new Error('not a share')
    return n
  },
  serialize: String,
}

/** Where the open view was when the app was last hidden (`src/hooks/useScrollRestore.ts`). */
export interface LastPlace {
  viewKey: string
  place: ScrollPlace | null
  top: number
}

function isPlaceIn(value: unknown, idKey: 'blockId' | 'id'): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const { top, [idKey]: id } = value as Record<string, unknown>
  return typeof top === 'number' && (typeof id === 'string' || (idKey === 'blockId' && id === null))
}

function isLastPlace(value: unknown): value is LastPlace {
  if (typeof value !== 'object' || value === null) return false
  const { viewKey, place, top } = value as Record<string, unknown>
  return (
    typeof viewKey === 'string' &&
    typeof top === 'number' &&
    (place === null ||
      (isPlaceIn(place, 'blockId') &&
        (place['day'] === undefined || isPlaceIn(place['day'], 'id'))))
  )
}

const LAST_PLACE_PREFERENCE: PreferenceDefinition<LastPlace | null> = {
  key: 'agaric:lastPlace',
  scope: 'device',
  version: 1,
  defaultValue: null,
  parse: (raw) => {
    const last: unknown = JSON.parse(raw)
    if (!isLastPlace(last)) throw new Error('no place')
    return last
  },
  serialize: jsonSerialize<LastPlace | null>,
}

/**
 * `agaric:sidebarOpen` — whether the desktop sidebar is expanded rather than
 * folded to its icon rail (`src/components/ui/sidebar/use-sidebar-state.ts`).
 */
const SIDEBAR_OPEN_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:sidebarOpen',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * Animation-speed choices for the global motion knob
 * (`src/hooks/useMotionPreference.ts`, surfaced in AppearanceTab).
 *
 * - `'system'` — DEFAULT. Write no inline `--motion-scale`; the CSS
 *   `prefers-reduced-motion` media query governs (full motion normally, none
 *   when the OS asks for reduced motion). Nothing changes for existing users.
 * - `'full'` — force full-speed motion (scale 1), overriding the OS flag.
 * - `'fast'` — half-duration motion (scale 0.5) for a snappier feel.
 * - `'off'` — instant, no motion (scale 0 + `data-motion='off'`).
 */
export type MotionPreference = 'system' | 'full' | 'fast' | 'off'

const ALL_MOTION_PREFERENCES: ReadonlyArray<MotionPreference> = ['system', 'full', 'fast', 'off']

/**
 * `agaric-motion` — global animation-speed knob
 * (`src/hooks/useMotionPreference.ts`). Device-scoped bare-string value
 * validated against the allowlist; unknown values reset to `'system'`.
 */
const MOTION_PREFERENCE: PreferenceDefinition<MotionPreference> = {
  key: 'agaric-motion',
  scope: 'device',
  version: 1,
  defaultValue: 'system',
  parse: (raw) => {
    if ((ALL_MOTION_PREFERENCES as readonly string[]).includes(raw)) return raw as MotionPreference
    throw new Error(`invalid motion preference: ${raw}`)
  },
  serialize: identity,
}

/**
 * Resolve whether motion should be suppressed right now, for the JS-driven
 * animations the `prefers-reduced-motion` CSS rules cannot reach (d3
 * transitions, rAF loops, `scrollIntoView({ behavior: 'smooth' })`, dnd-kit
 * drop animations). Those sites read this instead of `matchMedia` directly so
 * the app's own knob is not invisible to them: `'off'` means no
 * motion even when the OS never asked, `'full'` means motion even when it
 * did, and `'system'` / `'fast'` defer to the OS query.
 *
 * Read at call time, never cached, so an OS or preference change mid-session
 * takes effect immediately. Degrades to `false` without `matchMedia`.
 */
export function shouldReduceMotion(): boolean {
  const motion = readPreference(MOTION_PREFERENCE)
  if (motion === 'off') return true
  if (motion === 'full') return false
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Tooltip hover-open delay choices for the global tooltip-latency knob
 * (`src/hooks/useTooltipDelay.ts`, surfaced in AppearanceTab).
 *
 * - `'default'` — DEFAULT. Resolves to the pre-existing `300` ms baseline
 *   (`src/main.tsx`), so nothing changes for existing users.
 * - `'fast'` — `150` ms, a snappier dwell.
 * - `'instant'` — `0` ms, no hover dwell at all.
 *
 * Sets the app-level `TooltipProvider` delay, which every tooltip inherits.
 */
export type TooltipDelay = 'instant' | 'fast' | 'default'

const ALL_TOOLTIP_DELAYS: ReadonlyArray<TooltipDelay> = ['instant', 'fast', 'default']

/**
 * `agaric-tooltip-delay` — global tooltip hover-open delay knob
 * (`src/hooks/useTooltipDelay.ts`). Device-scoped bare-string value
 * validated against the allowlist; unknown values reset to `'default'`.
 */
const TOOLTIP_DELAY_PREFERENCE: PreferenceDefinition<TooltipDelay> = {
  key: 'agaric-tooltip-delay',
  scope: 'device',
  version: 1,
  defaultValue: 'default',
  parse: (raw) => {
    if ((ALL_TOOLTIP_DELAYS as readonly string[]).includes(raw)) return raw as TooltipDelay
    throw new Error(`invalid tooltip delay: ${raw}`)
  },
  serialize: identity,
}

/**
 * `agaric-language` — the UI language (`src/hooks/useLanguage.ts`).
 * Device-scoped: a language is a property of the person reading this
 * screen, not of the notes, so it is deliberately NOT written to SQLite and
 * never crosses the sync wire — the same phone and laptop can run different
 * languages against the same data.
 *
 * Bare-string value validated against the `locales.ts` allowlist; anything
 * else (a hand-edited value, or a locale a future build dropped) resets to
 * the default.
 *
 * The default is `'system'`: every shipped catalog is complete
 * (`locale-catalogs.test.ts`), so a user whose device is set to Spanish gets
 * a Spanish UI without opening Settings, and `<html lang>` tells the truth.
 */
const LANGUAGE_PREFERENCE: PreferenceDefinition<LanguagePreference> = {
  key: 'agaric-language',
  scope: 'device',
  version: 1,
  defaultValue: 'system',
  parse: (raw) => {
    if (isLanguagePreference(raw)) return raw
    throw new Error(`invalid language: ${raw}`)
  },
  serialize: identity,
}

/** The looks (`LOOKS`, `src/lib/looks.ts`), in the order Settings shows them. */
export const LOOK_NAMES = ['plain', 'spore', 'fly-agaric', 'foxfire'] as const

export type Look = (typeof LOOK_NAMES)[number]

/** What is stored: `default` only before a device's first start with looks (`applyStoredTheme`). */
export type LookPreference = 'default' | Look

/** `agaric:look` — device-scoped bare-string look; `default` as `agaric:note-font`'s is. */
const LOOK_PREFERENCE: PreferenceDefinition<LookPreference> = {
  key: 'agaric:look',
  scope: 'device',
  version: 1,
  defaultValue: 'default',
  parse: oneOf(['default', ...LOOK_NAMES]),
  serialize: identity,
}

/**
 * `agaric:last-light-theme`, `agaric:last-dark-theme` — device-scoped: the themes
 * *Toggle theme* goes between (`cycleThemePreference`, `src/hooks/useTheme.ts`).
 */
const LAST_LIGHT_THEME_PREFERENCE: PreferenceDefinition<'light' | 'solarized-light'> = {
  key: 'agaric:last-light-theme',
  scope: 'device',
  version: 1,
  defaultValue: 'light',
  parse: oneOf(['light', 'solarized-light']),
  serialize: identity,
}
const LAST_DARK_THEME_PREFERENCE: PreferenceDefinition<
  'dark' | 'solarized-dark' | 'dracula' | 'one-dark-pro'
> = {
  key: 'agaric:last-dark-theme',
  scope: 'device',
  version: 1,
  defaultValue: 'dark',
  parse: oneOf(['dark', 'solarized-dark', 'dracula', 'one-dark-pro']),
  serialize: identity,
}

/** Note typefaces to pick (`src/hooks/useNoteFont.ts`); `default`, the look's, until one is picked. */
export const NOTE_FONTS = ['default', 'inter', 'literata', 'hyperlegible', 'system'] as const

export type NoteFont = (typeof NOTE_FONTS)[number]

/**
 * `agaric:note-font` — device-scoped bare-string note typeface. The default is not
 * named after its face: a mounted preference is written back to storage, and
 * naming it would record a pick nobody made.
 */
const NOTE_FONT_PREFERENCE: PreferenceDefinition<NoteFont> = {
  key: 'agaric:note-font',
  scope: 'device',
  version: 1,
  defaultValue: 'default',
  parse: (raw) => {
    const font = NOTE_FONTS.find((f) => f === raw)
    if (font === undefined) throw new Error(`invalid note font: ${raw}`)
    return font
  },
  serialize: identity,
}

/** Code typefaces to pick (`src/hooks/useCodeFont.ts`); `default`, the system's, until one is picked. */
const CODE_FONT_FACES = ['default', 'jetbrains-mono', 'other'] as const

export interface CodeFont {
  face: (typeof CODE_FONT_FACES)[number]
  /** The font typed for `other`, kept while another face is picked. */
  name: string
}

/** `agaric:code-font` — device-scoped: a font is installed on one device, not on all. */
const CODE_FONT_PREFERENCE: PreferenceDefinition<CodeFont> = {
  key: 'agaric:code-font',
  scope: 'device',
  version: 1,
  defaultValue: { face: 'default', name: '' },
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    const { face: storedFace, name } = (
      typeof parsed === 'object' && parsed !== null ? parsed : {}
    ) as { face?: unknown; name?: unknown }
    const face = CODE_FONT_FACES.find((f) => f === storedFace)
    if (face === undefined || typeof name !== 'string') throw new Error(`invalid code font: ${raw}`)
    return { face, name }
  },
  serialize: jsonSerialize<CodeFont>,
}

/** Accents to pick (`src/hooks/useAccent.ts`): the theme's own, the active space's, or a colour. */
export const ACCENTS = [
  'default',
  'space',
  'accent-emerald',
  'accent-blue',
  'accent-violet',
  'accent-amber',
  'accent-rose',
  'accent-slate',
  'accent-orange',
] as const

export type Accent = (typeof ACCENTS)[number]

/** `agaric:accent` — device-scoped bare-string accent; `default` until one is picked. */
const ACCENT_PREFERENCE: PreferenceDefinition<Accent> = {
  key: 'agaric:accent',
  scope: 'device',
  version: 1,
  defaultValue: 'default',
  parse: (raw) => {
    const accent = ACCENTS.find((a) => a === raw)
    if (accent === undefined) throw new Error(`invalid accent: ${raw}`)
    return accent
  },
  serialize: identity,
}

/** Block-text font-size choices (`src/hooks/useFontSize.ts`). */
export type FontSize = 'small' | 'medium' | 'large'

/** `agaric-font-size` — device-scoped bare-string block text font size. */
const FONT_SIZE_PREFERENCE: PreferenceDefinition<FontSize> = {
  key: 'agaric-font-size',
  scope: 'device',
  version: 1,
  defaultValue: 'medium',
  parse: (raw) => {
    if (raw === 'small' || raw === 'medium' || raw === 'large') return raw
    throw new Error(`invalid font size: ${raw}`)
  },
  serialize: (value) => value,
}

/**
 * `agaric-custom-css` — the user stylesheet, written into one
 * `<style>` after the app's own by `useCustomCss`. Per device, never synced.
 */
const CUSTOM_CSS_PREFERENCE: PreferenceDefinition<string> = {
  key: 'agaric-custom-css',
  scope: 'device',
  version: 1,
  defaultValue: '',
  parse: (raw) => raw,
  serialize: (value) => value,
}

/** `agaric-custom-css-enabled` — the user stylesheet's off switch, read before it is applied. */
const CUSTOM_CSS_ENABLED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric-custom-css-enabled',
  scope: 'device',
  version: 1,
  defaultValue: true,
  parse: (raw) => raw !== 'false',
  serialize: jsonSerialize<boolean>,
}

/**
 * Interface zoom factors (`src/hooks/useInterfaceZoom.ts`): Chrome's
 * page-zoom steps, capped at the largest that keeps the default window
 * (`tauri.conf.json`) at least as wide as the narrowest layout
 * `e2e/mobile-overflow.spec.ts` sweeps. `e2e/interface-zoom.spec.ts` lays
 * every view out at the default window over the cap.
 */
export const INTERFACE_ZOOM_LEVELS = [
  0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5,
] as const

export type InterfaceZoom = (typeof INTERFACE_ZOOM_LEVELS)[number]

function isInterfaceZoom(value: number): value is InterfaceZoom {
  return (INTERFACE_ZOOM_LEVELS as readonly number[]).includes(value)
}

/** `agaric-interface-zoom` — device-scoped webview zoom factor, a bare number string. */
const INTERFACE_ZOOM_PREFERENCE: PreferenceDefinition<InterfaceZoom> = {
  key: 'agaric-interface-zoom',
  scope: 'device',
  version: 1,
  defaultValue: 1,
  parse: (raw) => {
    const n = Number(raw)
    if (isInterfaceZoom(n)) return n
    throw new Error(`invalid interface zoom: ${raw}`)
  },
  serialize: (value) => String(value),
}

/**
 * `agaric:last-update-check` — ISO timestamp of the last successful update
 * check (`src/hooks/useUpdateCheck.ts`). `null` = never checked.
 */
const LAST_UPDATE_CHECK_PREFERENCE: PreferenceDefinition<string | null> = {
  key: 'agaric:last-update-check',
  scope: 'device',
  version: 1,
  defaultValue: null,
  parse: (raw) => raw,
  serialize: (value) => value ?? '',
}

/**
 * Discrete state of the most recent app-update check, surfaced persistently on
 * the Settings → Help "Updates" card. `useUpdateCheck` owns the
 * transitions; the card only reads them.
 *
 * - `'idle'` — no check has run yet this install (the default).
 * - `'checking'` — a check round-trip is in flight (transient; never persisted).
 * - `'up-to-date'` — the last check succeeded and found no newer release.
 * - `'available'` — the last check found a newer release (`availableVersion`).
 * - `'error'` — the last check FAILED; `error` carries the message instead of
 *   swallowing it (the whole point of the persisted status — a silent boot
 *   failure now leaves a visible trace).
 */
export type UpdateCheckStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'error'

/**
 * The persisted, user-visible outcome of the last update check. Only
 * `status` is guaranteed; the rest are best-effort context populated when
 * known. Stored as a JSON envelope under `agaric:update-status`.
 */
export interface UpdateStatusValue {
  status: UpdateCheckStatus
  /** Currently-running app version (from `getVersion()` / the updater result), when known. */
  currentVersion?: string | undefined
  /** The newer version offered by the updater — set only when `status === 'available'`. */
  availableVersion?: string | undefined
  /** ISO timestamp of the last check that got an answer. */
  lastCheckedAt?: string | undefined
}

/** Neutral pre-first-check status. */
export const DEFAULT_UPDATE_STATUS: UpdateStatusValue = { status: 'idle' }

const UPDATE_CHECK_STATUSES: ReadonlyArray<UpdateCheckStatus> = [
  'idle',
  'checking',
  'up-to-date',
  'available',
  'error',
]

/**
 * `agaric:update-status` — the last update-check outcome shown on the Help
 * card (`src/hooks/useUpdateCheck.ts`). Distinct from
 * `lastUpdateCheck` (a bare success-only ISO timestamp that drives the 24 h
 * debounce): this JSON envelope captures the full display state, INCLUDING
 * failures, so the card never silently shows nothing. A malformed/unknown
 * payload resets to `DEFAULT_UPDATE_STATUS`.
 */
const UPDATE_STATUS_PREFERENCE: PreferenceDefinition<UpdateStatusValue> = {
  key: 'agaric:update-status',
  scope: 'device',
  version: 1,
  defaultValue: DEFAULT_UPDATE_STATUS,
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return { ...DEFAULT_UPDATE_STATUS }
    const p = parsed as Record<string, unknown>
    const status = p['status']
    if (
      typeof status !== 'string' ||
      !(UPDATE_CHECK_STATUSES as readonly string[]).includes(status)
    ) {
      return { ...DEFAULT_UPDATE_STATUS }
    }
    const result: UpdateStatusValue = { status: status as UpdateCheckStatus }
    if (typeof p['currentVersion'] === 'string') result.currentVersion = p['currentVersion']
    if (typeof p['availableVersion'] === 'string') result.availableVersion = p['availableVersion']
    if (typeof p['lastCheckedAt'] === 'string') result.lastCheckedAt = p['lastCheckedAt']
    return result
  },
  serialize: (value) => JSON.stringify(value),
}

/**
 * `agaric-settings-active-tab` — Settings panel's active tab
 * (`src/lib/url-state.ts`). Validated against `SettingsTab` by
 * `SettingsView` (this module deliberately stays feature-agnostic). Empty
 * string sentinel = "not stored".
 */
const SETTINGS_ACTIVE_TAB_PREFERENCE: PreferenceDefinition<string> = {
  key: 'agaric-settings-active-tab',
  scope: 'device',
  version: 1,
  defaultValue: '',
  parse: (raw) => raw,
  serialize: (value) => value,
}

/**
 * `collapsed_ids` — legacy GLOBAL collapsed-block-id list
 * (`src/components/block-tree/use-block-collapse.ts`). Read-only migration fallback; never
 * written again. Distinct effective key from `blockCollapse` below despite
 * the same base `key` — this one is `device`-scoped (bare key), the other
 * `page`-scoped (`collapsed_ids:<pageKey>`).
 */
const BLOCK_COLLAPSE_LEGACY_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'collapsed_ids',
  scope: 'device',
  version: 1,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
}

/**
 * `agaric:pathHistory:v1:<spaceId>` — per-space MRU of `path:`/`not-path:`
 * globs (`src/lib/path-history.ts`). Space-keyed: pass the space id as the
 * second argument to `readPreference`/`writePreference`/`removePreference`.
 */
const PATH_HISTORY_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'agaric:pathHistory:v1',
  scope: 'space',
  version: 1,
  defaultValue: [] as string[],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  },
  serialize: jsonSerialize<string[]>,
}

/**
 * `agaric:meeting-template:<spaceId>` — the template the *New meeting* dialog
 * last made a meeting from in that space, on this device. Empty means
 * none.
 */
const MEETING_TEMPLATE_PREFERENCE: PreferenceDefinition<string> = {
  key: 'agaric:meeting-template',
  scope: 'space',
  version: 1,
  defaultValue: '',
  parse: (raw) => raw,
  serialize: (value) => value,
}

/**
 * `agaric:pages-folded:<spaceId>` — the folders the user folded in the Pages
 * view, by path (`Projects/Work`).
 */
const PAGES_FOLDED_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'agaric:pages-folded',
  scope: 'space',
  version: 1,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
}

/** The graph's local mode and its hop depth. */
export interface LocalGraphPreference {
  active: boolean
  hops: LocalGraphHops
}

/**
 * `agaric:graph-local:<spaceId>` — the graph's local mode and depth, kept per
 * space beside its filters (`agaric:graph-filters:<spaceId>`) so the graph
 * reopens in the mode it was left in.
 */
const GRAPH_LOCAL_PREFERENCE: PreferenceDefinition<LocalGraphPreference> = {
  key: 'agaric:graph-local',
  scope: 'space',
  version: 1,
  defaultValue: { active: false, hops: DEFAULT_LOCAL_GRAPH_HOPS },
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    const { active, hops: storedHops } = (
      typeof parsed === 'object' && parsed !== null ? parsed : {}
    ) as { active?: unknown; hops?: unknown }
    const hops = LOCAL_GRAPH_HOP_OPTIONS.find((option) => option === storedHops)
    if (typeof active !== 'boolean' || hops === undefined) {
      throw new Error('invalid local-graph preference')
    }
    return { active, hops }
  },
  serialize: jsonSerialize<LocalGraphPreference>,
}

/**
 * `recent_searches:<spaceId>` — per-space MRU of recent search terms
 * (`src/stores/recent-searches.ts`). Space-keyed.
 */
const RECENT_SEARCHES_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'recent_searches',
  scope: 'space',
  version: 1,
  defaultValue: [] as string[],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
  },
  serialize: jsonSerialize<string[]>,
}

/** A recently-run command entry (`src/stores/recent-commands.ts`). */
export interface RecentCommand {
  /** Stable command id (e.g. `go-settings`, `search-everywhere`). */
  id: string
  /** ISO timestamp of the most recent run. */
  runAt: string
}

function parseRecentCommands(raw: string): RecentCommand[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  return parsed.filter(
    (item): item is RecentCommand =>
      item !== null &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>)['id'] === 'string' &&
      typeof (item as Record<string, unknown>)['runAt'] === 'string',
  )
}

/**
 * `recent_commands:<spaceId>` — per-space MRU of recently-run command-palette
 * ids (`src/stores/recent-commands.ts`). Space-keyed.
 */
const RECENT_COMMANDS_PALETTE_PREFERENCE: PreferenceDefinition<RecentCommand[]> = {
  key: 'recent_commands',
  scope: 'space',
  version: 1,
  defaultValue: [] as RecentCommand[],
  parse: parseRecentCommands,
  serialize: jsonSerialize<RecentCommand[]>,
}

/**
 * `recent_slash:<spaceId>` — the slash menu reuses `recent-commands.ts`
 * under its own namespace (distinct key prefix) so palette and slash command
 * ids never collide. Same shape/cap/move-to-top semantics as
 * `recentCommandsPalette`.
 */
const RECENT_COMMANDS_SLASH_PREFERENCE: PreferenceDefinition<RecentCommand[]> = {
  key: 'recent_slash',
  scope: 'space',
  version: 1,
  defaultValue: [] as RecentCommand[],
  parse: parseRecentCommands,
  serialize: jsonSerialize<RecentCommand[]>,
}

/**
 * `collapsed_ids:<pageKey>` — collapsed block ids, keyed by page root id
 * (`src/components/block-tree/use-block-collapse.ts`). Page-keyed (not space-keyed) —
 * see `blockCollapseLegacy` above for the legacy global fallback.
 */
const BLOCK_COLLAPSE_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'collapsed_ids',
  scope: 'page',
  version: 1,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
}

/**
 * `embed_collapsed:<hostPageKey>` — the HOST BLOCK ids whose `{{embed …}}`
 * containers are collapsed to their header strip.
 *
 * Shaped exactly like `blockCollapse` above — one entry per page holding a
 * list of ids — and for the same two reasons. **Prunability:** a
 * boolean-per-embed (`embed_collapsed:embed:<hostBlockId>`) would leave one
 * localStorage key per embedded block behind forever, with nothing able to
 * sweep them; a per-page list PERMITS pruning against the ids the page still
 * holds, which is precisely what `useBlockCollapse` does with its own list.
 * That sweep is NOT implemented here, though: unlike `useBlockCollapse`
 * (which prunes its own set against its own live `blocks` prop on every
 * write), `EmbedContainer`'s collapse toggle has no cheap access to "every
 * id the host page currently holds" at write time, so a collapsed-then-
 * deleted host block id is left behind in `embed_collapsed:<hostPageKey>`
 * indefinitely. The shape does not forbid adding that sweep later; it just
 * doesn't have one yet.
 * **Validation:** the list shape reuses {@link parseStringArray},
 * which drops a non-array stored value and every non-string entry instead of
 * asserting `JSON.parse`'s result into shape — a stale entry from an older
 * schema or a hand-edited devtools value cannot reach a consumer typed
 * `string[]`.
 *
 * Deliberately its OWN definition rather than `blockCollapse` with a
 * different `keyArg`. Writing into the SOURCE page's `collapsed_ids` would
 * mean collapsing an embed silently rewrites the source page's saved layout
 * for every other view of it; writing into the HOST page's `collapsed_ids`
 * would collide with the host outline's own collapsed block ids. A separate
 * key under a separate name can do neither.
 */
const EMBED_COLLAPSE_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'embed_collapsed',
  scope: 'page',
  version: 1,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
}

/**
 * `query_collapsed:<pageKey>` — the ids of the blocks whose `{{query …}}` results are
 * folded, one entry per page as `embedCollapse` is and for its reasons.
 */
const QUERY_COLLAPSE_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'query_collapsed',
  scope: 'page',
  version: 1,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
}

/**
 * Marks an entry of `image_collapsed` as a digest rather than a raw `src`.
 * `migrate` below needs to tell the two apart, and it cannot do that by shape:
 * a relative src like `logo` is indistinguishable from bare base36.
 */
const IMAGE_COLLAPSE_DIGEST_PREFIX = 'd:'

/**
 * 53-bit non-cryptographic string digest (cyrb53). Sync, because the collapse
 * key is derived during render; `crypto.subtle.digest` is async and the
 * platform offers no synchronous hash.
 */
function cyrb53(str: string): number {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/**
 * The `image_collapsed` entry standing for one image `src`.
 *
 * A digest and not the `src` itself because `isValidImageSrc` accepts `data:`,
 * so a pasted screenshot is a multi-megabyte src; storing it verbatim exhausted
 * the ~5 MB origin quota and — because `writePreference` swallows
 * `QuotaExceededError` — silently stopped EVERY preference in the app from
 * persisting. Digesting unconditionally rather than only long srcs:
 * one format is one code path, and no src is short enough to be worth a branch.
 */
export function imageCollapseKey(src: string): string {
  return `${IMAGE_COLLAPSE_DIGEST_PREFIX}${cyrb53(src).toString(36)}`
}

/**
 * `image_collapsed` — one `imageCollapseKey` per inline `![alt](url)` image the
 * reader has folded down to a chip (`src/components/rendering/CollapsibleImage.tsx`).
 *
 * Keyed by `src` and NOT page-scoped, unlike `blockCollapse` / `embedCollapse`
 * above: the two surfaces that draw one image — the roving editor's node view on
 * the focused block and the static renderer everywhere else (invariant 4) — must
 * agree, and `src` is the only identifier both hold. Collapse is a view
 * preference, so the document is never touched and markdown export is unchanged.
 *
 * The trade `embedCollapse` documents applies here too, and the same way round:
 * a list PERMITS pruning where a key-per-image would not, and no sweep exists
 * yet — a src that stops appearing in any block is left in the list.
 *
 * v1 (shipped in 0.10.0) stored raw srcs. They are dropped rather than
 * digested: keeping them would carry the megabytes this key exists to stop
 * storing, and the cost of dropping one is that an image renders expanded once.
 */
const IMAGE_COLLAPSE_PREFERENCE: PreferenceDefinition<string[]> = {
  key: 'image_collapsed',
  scope: 'device',
  version: 2,
  defaultValue: [] as string[],
  parse: parseStringArray,
  serialize: jsonSerialize<string[]>,
  migrate: (raw) =>
    jsonSerialize(parseStringArray(raw).filter((s) => s.startsWith(IMAGE_COLLAPSE_DIGEST_PREFIX))),
}

/**
 * Drop the v1 raw-src entries of `image_collapsed` from storage.
 *
 * `migrate` prunes them on READ, but nothing persists that until something
 * writes the key back, and the only writer is a mounted `CollapsibleImage`.
 * Until then the megabytes are still occupying the origin's quota,
 * which is the state where every OTHER preference in the app silently fails
 * to persist — so an upgraded user keeps that failure until they happen to
 * open a page that renders an image. Called once from `main.tsx`.
 *
 * Only touches a key that already exists: a vault that never folded an image
 * owes no `image_collapsed` row and should not be given an empty one.
 */
export function pruneImageCollapse(): void {
  if (!hasPreference(IMAGE_COLLAPSE_PREFERENCE)) return
  writePreference(IMAGE_COLLAPSE_PREFERENCE, readPreference(IMAGE_COLLAPSE_PREFERENCE))
}

type PageSourceDraft =
  /**
   * The text, in the Document dialect, and the id each of its lines
   * Carries, and the buffer the edit started from.
   */
  | { dialect: 'document'; base: PageBuffer; text: string; lineIds: Array<string | null> }
  /** A draft an earlier version wrote, which this one shows only to copy from. */
  | { base: string; text: string; lineIds: null }

function isLineIds(value: unknown): value is Array<string | null> {
  return Array.isArray(value) && value.every((id) => id === null || typeof id === 'string')
}

function isPageBuffer(value: unknown): value is PageBuffer {
  return (
    typeof value === 'object' &&
    value !== null &&
    'source' in value &&
    typeof value.source === 'string' &&
    'text' in value &&
    typeof value.text === 'string' &&
    'line_ids' in value &&
    isLineIds(value.line_ids)
  )
}

function parsePageSourceDraft(raw: string): PageSourceDraft {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed === 'object' && parsed !== null && 'base' in parsed && 'text' in parsed) {
    const { base, text } = parsed
    const lineIds = 'lineIds' in parsed ? parsed.lineIds : null
    const document = 'dialect' in parsed && parsed.dialect === 'document'
    if (typeof text === 'string') {
      if (lineIds === null && typeof base === 'string') return { base, text, lineIds }
      if (document && isLineIds(lineIds) && isPageBuffer(base)) {
        return { dialect: 'document', base, text, lineIds }
      }
    }
  }
  throw new Error('invalid page source draft')
}

/**
 * A draft with line ids but no dialect was written in the Source dialect, whose
 * plain line is a bullet's text: read as a Document buffer, a save of it would
 * restyle its blocks. It becomes a draft of an earlier version, its text shown
 * to copy from.
 */
function migratePageSourceDraft(raw: string): string {
  const parsed: unknown = JSON.parse(raw)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    'dialect' in parsed ||
    !('base' in parsed && isPageBuffer(parsed.base)) ||
    !('text' in parsed && typeof parsed.text === 'string') ||
    !('lineIds' in parsed && isLineIds(parsed.lineIds))
  ) {
    return raw
  }
  return JSON.stringify({ base: parsed.base.source, text: parsed.text, lineIds: null })
}

/**
 * `agaric-page-source-draft:<pageId>` — source mode's unsaved buffer, the id
 * each of its lines carries, and the buffer it was loaded from
 * (`src/components/pages/PageSourceEditor.tsx`), so a save of a restored draft
 * still catches what changed since, and the conflict dialog lists it. Page-keyed;
 * `null` when there is none.
 */
const PAGE_SOURCE_DRAFT_PREFERENCE: PreferenceDefinition<PageSourceDraft | null> = {
  key: 'agaric-page-source-draft',
  scope: 'page',
  version: 3,
  defaultValue: null,
  parse: parsePageSourceDraft,
  serialize: jsonSerialize<PageSourceDraft | null>,
  migrate: migratePageSourceDraft,
}

/** How a page is edited: one block at a time, or the whole page as one document. */
export type EditMode = 'blocks' | 'page'

/**
 * `agaric-edit-mode` — Settings › Editor › *Edit pages as*: the mode pages open
 * in on this device. A page header's switch changes only the page on
 * screen. The journal's week and stream views always edit blocks. Default
 * `blocks`; anything else on disk reads as it.
 */
const EDIT_MODE_PREFERENCE: PreferenceDefinition<EditMode> = {
  key: 'agaric-edit-mode',
  scope: 'device',
  version: 1,
  defaultValue: 'blocks',
  parse: (raw) => (raw === 'page' ? 'page' : 'blocks'),
  serialize: identity,
}

/** What the app shows when it starts. */
export const STARTUP_VIEWS = ['last', 'today', 'stream', 'agenda'] as const

export type StartupView = (typeof STARTUP_VIEWS)[number]

/**
 * `agaric:startup-view` — Settings › General › *View at startup*: `last`
 * restores the view, page and journal date the app was closed on; the others
 * open the journal on today in that mode. Unknown values read as `last`.
 */
const STARTUP_VIEW_PREFERENCE: PreferenceDefinition<StartupView> = {
  key: 'agaric:startup-view',
  scope: 'device',
  version: 1,
  defaultValue: 'last',
  parse: (raw) =>
    (STARTUP_VIEWS as readonly string[]).includes(raw) ? (raw as StartupView) : 'last',
  serialize: identity,
}

/**
 * `agaric:agenda:oldDefaultDropped` — set once the Agenda's stored grouping and
 * sorting were checked for the default they had until #7603
 * (`useAgendaPreferences`): a later choice of that pair is a choice.
 */
const AGENDA_OLD_DEFAULT_DROPPED_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:agenda:oldDefaultDropped',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: String,
}

// Defined here and re-exported by `agenda-sort`, as `SortOption` is by its hook.
export type AgendaSortBy = 'date' | 'priority' | 'state' | 'page'
export type AgendaGroupBy = AgendaSortBy | 'none'

const AGENDA_GROUP_BYS: readonly AgendaGroupBy[] = ['date', 'priority', 'state', 'page', 'none']
const AGENDA_SORT_BYS: readonly AgendaSortBy[] = ['date', 'priority', 'state', 'page']

function oneOf<T extends string>(values: readonly T[]): (raw: string) => T {
  return (raw) => {
    const value = values.find((v) => v === raw)
    if (value === undefined) throw new Error(`not one of ${values.join(', ')}: ${raw}`)
    return value
  }
}

/** `agaric:agenda:groupBy` — what heads the Agenda's groups. */
const AGENDA_GROUP_BY_PREFERENCE: PreferenceDefinition<AgendaGroupBy> = {
  key: 'agaric:agenda:groupBy',
  scope: 'device',
  version: 1,
  defaultValue: 'date',
  parse: oneOf(AGENDA_GROUP_BYS),
  serialize: identity,
}

/** `agaric:agenda:sortBy` — the order inside a group. */
const AGENDA_SORT_BY_PREFERENCE: PreferenceDefinition<AgendaSortBy> = {
  key: 'agaric:agenda:sortBy',
  scope: 'device',
  version: 1,
  defaultValue: 'priority',
  parse: oneOf(AGENDA_SORT_BYS),
  serialize: identity,
}

export type TagSort = 'name' | 'use'
const TAG_SORTS: readonly TagSort[] = ['name', 'use']

/** `agaric:tags:sort` — the order of the Tags view. */
const TAG_SORT_PREFERENCE: PreferenceDefinition<TagSort> = {
  key: 'agaric:tags:sort',
  scope: 'device',
  version: 1,
  defaultValue: 'name',
  parse: oneOf(TAG_SORTS),
  serialize: identity,
}

/**
 * `agaric:pdf:pages` — the page each PDF was left at, by attachment id, the last read last
 * (`src/lib/pdf-last-page.ts`, which bounds it).
 */
const PDF_PAGES_PREFERENCE: PreferenceDefinition<ReadonlyArray<readonly [string, number]>> = {
  key: 'agaric:pdf:pages',
  scope: 'device',
  version: 1,
  defaultValue: [],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is [string, number] =>
        Array.isArray(entry) && typeof entry[0] === 'string' && Number.isInteger(entry[1]),
    )
  },
  serialize: jsonSerialize,
}

/**
 * `agaric:pictures:sizes` — the width and height of each attached picture, in px, by attachment id
 * (`src/lib/picture-sizes.ts`, which bounds it).
 */
const PICTURE_SIZES_PREFERENCE: PreferenceDefinition<
  ReadonlyArray<readonly [string, number, number]>
> = {
  key: 'agaric:pictures:sizes',
  scope: 'device',
  version: 1,
  defaultValue: [],
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is [string, number, number] =>
        Array.isArray(entry) &&
        typeof entry[0] === 'string' &&
        Number.isInteger(entry[1]) &&
        Number.isInteger(entry[2]),
    )
  },
  serialize: jsonSerialize,
}

/** `agaric:pdf:darkPages` — whether the PDF reader shows its pages light on dark in a dark theme. */
const PDF_DARK_PAGES_PREFERENCE: PreferenceDefinition<boolean> = {
  key: 'agaric:pdf:darkPages',
  scope: 'device',
  version: 1,
  defaultValue: false,
  parse: (raw) => raw === 'true',
  serialize: String,
}

/**
 * Text typed in a window and not sent yet. It outlives the window and the app,
 * until it is sent or the window is left with *Cancel*.
 */
function textDraft(key: string): PreferenceDefinition<string> {
  return {
    key,
    scope: 'device',
    version: 1,
    defaultValue: '',
    parse: (raw) => raw,
    serialize: identity,
  }
}

/**
 * Central registry of every localStorage-backed app preference. New keys go
 * here (see module docstring) so preferences stay discoverable in one place.
 */
export const PREFERENCES = {
  sort: SORT_PREFERENCE,
  weekStart: WEEK_START_PREFERENCE,
  journalDateFormat: JOURNAL_DATE_FORMAT_PREFERENCE,
  gestureCoachmarkSeen: GESTURE_COACHMARK_SEEN_PREFERENCE,
  keepRunningExplained: KEEP_RUNNING_EXPLAINED_PREFERENCE,
  onboardingDone: ONBOARDING_DONE_PREFERENCE,
  defaultSpace: DEFAULT_SPACE_PREFERENCE,
  spaceTextJournalTemplatesDeleted: SPACE_TEXT_JOURNAL_TEMPLATES_DELETED_PREFERENCE,
  debugMode: DEBUG_MODE_PREFERENCE,
  tagColors: TAG_COLORS_PREFERENCE,
  tagSort: TAG_SORT_PREFERENCE,
  pinnedSearchScope: PINNED_SEARCH_SCOPE_PREFERENCE,
  emojiPickerEnabled: EMOJI_PICKER_ENABLED_PREFERENCE,
  bookmarksCollapsed: BOOKMARKS_COLLAPSED_PREFERENCE,
  tagFieldsCollapsed: TAG_FIELDS_COLLAPSED_PREFERENCE,
  tabIndentsBlocks: TAB_INDENTS_BLOCKS_PREFERENCE,
  revealMarkdownSyntax: REVEAL_MARKDOWN_SYNTAX_PREFERENCE,
  linkPreviewHoverFetch: LINK_PREVIEW_HOVER_FETCH_PREFERENCE,
  streamHideEmptyDays: STREAM_HIDE_EMPTY_DAYS_PREFERENCE,
  streamDayHeaders: STREAM_DAY_HEADERS_PREFERENCE,
  internetFacingBindAck: INTERNET_FACING_BIND_ACK_PREFERENCE,
  starredPages: STARRED_PAGES_PREFERENCE,
  savedPagesViews: SAVED_PAGES_VIEWS_PREFERENCE,
  savedQueryViews: SAVED_QUERY_VIEWS_PREFERENCE,
  quickCaptureShortcut: QUICK_CAPTURE_SHORTCUT_PREFERENCE,
  sidebarWidth: SIDEBAR_WIDTH_PREFERENCE,
  sidebarOpen: SIDEBAR_OPEN_PREFERENCE,
  lastPlace: LAST_PLACE_PREFERENCE,
  sidePaneShare: SIDE_PANE_SHARE_PREFERENCE,
  motion: MOTION_PREFERENCE,
  tooltipDelay: TOOLTIP_DELAY_PREFERENCE,
  language: LANGUAGE_PREFERENCE,
  look: LOOK_PREFERENCE,
  lastLightTheme: LAST_LIGHT_THEME_PREFERENCE,
  lastDarkTheme: LAST_DARK_THEME_PREFERENCE,
  noteFont: NOTE_FONT_PREFERENCE,
  codeFont: CODE_FONT_PREFERENCE,
  accent: ACCENT_PREFERENCE,
  fontSize: FONT_SIZE_PREFERENCE,
  customCss: CUSTOM_CSS_PREFERENCE,
  customCssEnabled: CUSTOM_CSS_ENABLED_PREFERENCE,
  interfaceZoom: INTERFACE_ZOOM_PREFERENCE,
  lastUpdateCheck: LAST_UPDATE_CHECK_PREFERENCE,
  updateStatus: UPDATE_STATUS_PREFERENCE,
  settingsActiveTab: SETTINGS_ACTIVE_TAB_PREFERENCE,
  blockCollapseLegacy: BLOCK_COLLAPSE_LEGACY_PREFERENCE,
  pathHistory: PATH_HISTORY_PREFERENCE,
  meetingTemplate: MEETING_TEMPLATE_PREFERENCE,
  pagesFolded: PAGES_FOLDED_PREFERENCE,
  graphLocal: GRAPH_LOCAL_PREFERENCE,
  recentSearches: RECENT_SEARCHES_PREFERENCE,
  recentCommandsPalette: RECENT_COMMANDS_PALETTE_PREFERENCE,
  recentCommandsSlash: RECENT_COMMANDS_SLASH_PREFERENCE,
  blockCollapse: BLOCK_COLLAPSE_PREFERENCE,
  embedCollapse: EMBED_COLLAPSE_PREFERENCE,
  queryCollapse: QUERY_COLLAPSE_PREFERENCE,
  imageCollapse: IMAGE_COLLAPSE_PREFERENCE,
  pageSourceDraft: PAGE_SOURCE_DRAFT_PREFERENCE,
  editMode: EDIT_MODE_PREFERENCE,
  startupView: STARTUP_VIEW_PREFERENCE,
  pdfPages: PDF_PAGES_PREFERENCE,
  pdfDarkPages: PDF_DARK_PAGES_PREFERENCE,
  pictureSizes: PICTURE_SIZES_PREFERENCE,
  agendaGroupBy: AGENDA_GROUP_BY_PREFERENCE,
  agendaSortBy: AGENDA_SORT_BY_PREFERENCE,
  agendaOldDefaultDropped: AGENDA_OLD_DEFAULT_DROPPED_PREFERENCE,
  quickCaptureDraft: textDraft('agaric:draft:quick-capture'),
  newPageDraft: textDraft('agaric:draft:new-page'),
  bugReportTitleDraft: textDraft('agaric:draft:bug-report-title'),
  bugReportDescriptionDraft: textDraft('agaric:draft:bug-report-description'),
  crashReportTitleDraft: textDraft('agaric:draft:crash-report-title'),
  crashReportDescriptionDraft: textDraft('agaric:draft:crash-report-description'),
} as const
