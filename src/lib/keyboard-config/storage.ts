/**
 * LocalStorage-backed persistence for keyboard shortcut overrides.
 * Reads/writes the `agaric-keyboard-shortcuts` JSON map, merges it with the
 * defaults from `./catalog`, and reports conflicts within a category.
 */

import { DEFAULT_SHORTCUTS, type ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { normalizeBinding } from '@/lib/keyboard-config/parse'
import { logger } from '@/lib/logger'
import { isMac } from '@/lib/platform'

const STORAGE_KEY = 'agaric-keyboard-shortcuts'

// Module-level overrides cache. `getCustomOverrides` sits on
// the hot path of `matchesShortcutBinding`, which the always-on keydown
// listeners call ~10-20× per keystroke; without caching every keydown
// would re-run `JSON.parse` on the same blob that many times.
//
// The cache holds the PARSED object keyed on the raw string, so repeated calls
// against an unchanged blob skip the parse, and it is invalidated explicitly
// on the settings-changed signals so the cache is dropped the instant a
// rebinding is saved, rather than relying solely on the raw string differing:
//
//   - Same-tab writes go through this module (`setCustomShortcut` /
//     `resetShortcut` / `resetAllShortcuts`), which call `invalidateCache`.
//   - Cross-tab writes — and the synthetic same-tab `storage` events the
//     Settings/quick-capture hooks already dispatch — hit the `storage`
//     listener below.
//
// We keep reading the (cheap) raw string and comparing it as the correctness
// backstop: a direct `localStorage.setItem`/`clear()` that bypasses the
// module (out-of-band writes, and the storage-spy idiom used throughout the
// test suite) is still honoured even without an explicit invalidation. The
// per-call `JSON.parse` — the cost the issue flags — happens only when the
// blob actually changes.
let cachedRaw: string | null = null
let cachedOverrides: Record<string, string> = {}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate a parsed overrides blob: the previous `JSON.parse(raw) as
 * Record<string, string>` was a bare type assertion — a hand-edited devtools
 * value, a stale entry from an older schema, or a future migration could
 * hand a non-string `keys` value straight to `normalizeBinding` /
 * `s.keys.split(' / ')` elsewhere in this module. Rejects a non-object
 * payload outright and drops any per-id entry whose value isn't a string,
 * logging the drop count (mirrors `src/lib/filters/validate.ts`'s
 * drop-and-log discipline). A non-object payload is the MOST severe form of
 * corruption (every entry is unrecoverable, not just some), so it logs too
 * — silently returning `{}` there would make the worst case the quietest
 * one.
 *
 * `changed` tells the caller whether the sanitized result differs from what
 * was actually parsed — i.e. whether writing it back would change what's on
 * disk. See `getCustomOverrides` for what it does with that.
 */
function sanitizeOverrides(parsed: unknown): {
  overrides: Record<string, string>
  changed: boolean
} {
  if (!isPlainRecord(parsed)) {
    logger.warn('KeyboardConfig', 'Discarded non-object persisted shortcut overrides blob', {
      key: STORAGE_KEY,
    })
    return { overrides: {}, changed: true }
  }
  const result: Record<string, string> = {}
  let droppedCount = 0
  for (const [id, keys] of Object.entries(parsed)) {
    if (typeof keys === 'string') result[id] = keys
    else droppedCount++
  }
  if (droppedCount > 0) {
    logger.warn('KeyboardConfig', 'Dropped invalid persisted shortcut overrides', {
      key: STORAGE_KEY,
      droppedCount,
    })
  }
  return { overrides: result, changed: droppedCount > 0 }
}

function invalidateCache(): void {
  // Force the next `getCustomOverrides` to re-parse even if the raw string
  // happens to compare equal (it won't, for a real write — but an explicit
  // drop keeps the contract obvious and survives any future caller that
  // mutates in place).
  cachedRaw = null
}

// Cross-tab + synthetic same-tab writes. Other surfaces in the app
// (`useQuickCaptureShortcut`, `useWeekStart`, the Settings tabs) already
// dispatch `storage` events for same-tab listeners, so this single listener
// covers both real cross-tab writes and any synthetic same-tab signal. Only
// invalidate when our key (or a full clear, `e.key === null`) changed.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) invalidateCache()
  })
}

export function getCustomOverrides(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      cachedRaw = null
      cachedOverrides = {}
      return cachedOverrides
    }
    if (raw === cachedRaw) return cachedOverrides
    const parsed: unknown = JSON.parse(raw)
    const { overrides, changed } = sanitizeOverrides(parsed)
    // Same re-warn loop as GraphFilterBar's persisted filters: without a
    // write-back, a corrupt blob would
    // re-log its drop warning on every cache invalidation (every `storage`
    // event / settings save) forever, since nothing else in this module
    // ever re-persists a cleaned value — unlike GraphFilterBar, whose
    // *component* write-effect naturally re-persists a PARTIAL drop's
    // survivors on the next `filters` change (so its heal only has to cover
    // the TOTAL-corruption case the write-effect can't reach).
    // `getCustomOverrides` is a pure read path with no such downstream
    // write, so a partial drop here would otherwise sit and re-warn exactly
    // like a total one — heal both.
    //
    // Data-safety (mirrors GraphFilterBar's heal): this can only ever
    // discard entries `sanitizeOverrides` already refuses to use — it
    // changes nothing about what THIS version does with the blob, only
    // whether a downgrade to an older/different version could still
    // recover the raw, unsanitized bytes from disk. Narrow, downgrade-only
    // tradeoff; same one `readPersistedFilters` in GraphFilterBar.tsx makes.
    let persistedRaw = raw
    if (changed) {
      const healed = JSON.stringify(overrides)
      try {
        localStorage.setItem(STORAGE_KEY, healed)
        persistedRaw = healed
      } catch (err) {
        logger.warn(
          'KeyboardConfig',
          'Failed to persist healed shortcut overrides',
          { key: STORAGE_KEY },
          err,
        )
      }
    }
    cachedRaw = persistedRaw
    cachedOverrides = overrides
    return overrides
  } catch (e) {
    logger.warn('KeyboardConfig', 'failed to load custom shortcut overrides', undefined, e)
    cachedRaw = null
    cachedOverrides = {}
    return cachedOverrides
  }
}

function defaultKeys({ keys, macKeys }: ShortcutBinding): string {
  return isMac() ? (macKeys ?? keys) : keys
}

/** The keys of a shortcut as they are set now, or `''` when it has none. */
export function getShortcutKeys(id: string): string {
  const def = DEFAULT_SHORTCUTS.find((s) => s.id === id)
  return getCustomOverrides()[id] ?? (def ? defaultKeys(def) : '')
}

/**
 * Convert a human-readable display binding ("Ctrl + Shift + Arrow Up") to the
 * canonical `aria-keyshortcuts` token form ("Control+Shift+ArrowUp") so
 * assistive tech announces the binding (tooltips don't fire on touch). Modifier
 * aliases are normalised to the ARIA names; non-modifier keys have their internal
 * whitespace stripped ("Arrow Up" → "ArrowUp") and arrow glyphs are expanded to
 * their UI Events key names ("←" → "ArrowLeft"). Slash-separated alternatives
 * become the space-separated shortcut list that
 * `aria-keyshortcuts` expects. Returns `''` for an empty/unknown binding so
 * callers can omit the attribute.
 */
export function toAriaKeyshortcuts(displayKeys: string): string {
  if (!displayKeys) return ''
  return displayKeys
    .split(' / ')
    .map((shortcut) =>
      shortcut
        .split('+')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .map((part) => {
          switch (part) {
            case 'Ctrl':
            case 'Control': {
              return 'Control'
            }
            case 'Cmd':
            case 'Command':
            case '⌘': {
              return 'Meta'
            }
            case 'Opt':
            case 'Option':
            case 'Alt': {
              return 'Alt'
            }
            case '←': {
              return 'ArrowLeft'
            }
            case '→': {
              return 'ArrowRight'
            }
            case '↑': {
              return 'ArrowUp'
            }
            case '↓': {
              return 'ArrowDown'
            }
            default: {
              return part.replace(/\s+/g, '')
            }
          }
        })
        .join('+'),
    )
    .join(' ')
}

export function getCurrentShortcuts(): (ShortcutBinding & { isCustom: boolean })[] {
  const overrides = getCustomOverrides()
  return DEFAULT_SHORTCUTS.map((s) => ({
    ...s,
    keys: overrides[s.id] ?? defaultKeys(s),
    isCustom: s.id in overrides,
  }))
}

export function setCustomShortcut(id: string, keys: string): void {
  // Clone — `getCustomOverrides` may return the shared cache object.
  const overrides = { ...getCustomOverrides() }
  // Normalise user-typed formats (`Ctrl+E`, `Cmd + K`, `Mod-K`…)
  // to the canonical `'Ctrl + Shift + E'` form before persisting, so the
  // saved binding is always something the matcher honours.
  const normalized = normalizeBinding(keys)
  const def = DEFAULT_SHORTCUTS.find((s) => s.id === id)
  if (def && normalizeBinding(defaultKeys(def)) === normalized) {
    delete overrides[id]
  } else {
    overrides[id] = normalized
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
    // Same-tab writes do not self-invalidate via a raw re-read, so the writer
    // must drop the cache itself. Only invalidate after the
    // write actually landed; a throwing `setItem` leaves storage (and thus
    // the cache) unchanged.
    invalidateCache()
  } catch {
    logger.warn('KeyboardConfig', 'failed to save keyboard shortcut override')
  }
}

export function resetShortcut(id: string): void {
  // Clone — `getCustomOverrides` may return the shared cache object.
  const overrides = { ...getCustomOverrides() }
  delete overrides[id]
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
    invalidateCache()
  } catch {
    logger.warn('KeyboardConfig', 'failed to reset keyboard shortcut')
  }
}

export function resetAllShortcuts(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
    invalidateCache()
  } catch {
    logger.warn('KeyboardConfig', 'failed to reset all keyboard shortcuts')
  }
}

/** The chords of a binding: none for an action that has no key. The matcher takes `⌃` for `⌘`. */
function chordsOf({ keys }: ShortcutBinding): string[] {
  return keys === '' ? [] : keys.replaceAll('Control + ', 'Ctrl + ').split(' / ')
}

/**
 * Categories whose bindings are dispatched by document/window-level
 * keydown listeners that coexist on ordinary views
 * (`useAppKeyboardShortcuts`'s listeners, `useUndoShortcuts`, and
 * `PageHeader`'s document-level `exportPageMarkdown` listener — mounted
 * whenever a page is open, regardless of focus). Two bindings in
 * DIFFERENT categories of this set still race for the same keystroke, so
 * `findConflicts` must compare them cross-category — the
 * per-category grouping below only covers surfaces whose listeners are
 * scoped to a focused element (editor, lists, graph) and therefore can't
 * co-fire across categories.
 */
const GLOBAL_LISTENER_CATEGORIES: ReadonlySet<string> = new Set([
  'keyboard.category.global',
  'keyboard.category.journal',
  'keyboard.category.pageEditor',
  'keyboard.category.spaces',
  'keyboard.category.tabs',
  'keyboard.category.undoRedo',
])

/** Sections of Settings › Keyboard whose bindings all answer in the block being edited. */
const EDITOR_CATEGORIES: ReadonlySet<string> = new Set([
  'keyboard.category.navigation',
  'keyboard.category.editing',
  'keyboard.category.blockTree',
  'keyboard.category.editorFormatting',
])

/** The bindings a chord is shared with: a section, or all of the editor's. */
function conflictGroup({ category }: ShortcutBinding): string {
  return EDITOR_CATEGORIES.has(category) ? 'editor' : category
}

interface ChordBucket {
  chord: string
  bindings: ShortcutBinding[]
}

export function findConflicts(
  current: ShortcutBinding[] = getCurrentShortcuts(),
): Array<{ ids: string[]; keys: string; category: string }> {
  // Group by exact (keys, group, condition) triple. A missing condition is
  // treated as a wildcard sentinel — wildcards fire unconditionally and so
  // conflict with every other binding on the same (keys, group) pair.
  // Buckets are per CHORD, not per `keys` string, so a rebind onto
  // one alternative of `'Ctrl + Y / Ctrl + Shift + Z'` co-buckets with it.
  const byTriple = new Map<string, ChordBucket>()
  // Also index by (chord, group) so we can surface wildcard cross-conflicts
  // (shortcuts with disjoint, defined conditions never fire together
  // and must not be flagged).
  const byKeyGroup = new Map<string, ChordBucket>()
  for (const s of current) {
    const condition = s.condition ?? '__wildcard__'
    const group = conflictGroup(s)
    for (const chord of chordsOf(s)) {
      const triple = byTriple.get(`${chord}|${group}|${condition}`) ?? { chord, bindings: [] }
      triple.bindings.push(s)
      byTriple.set(`${chord}|${group}|${condition}`, triple)
      const kc = byKeyGroup.get(`${chord}|${group}`) ?? { chord, bindings: [] }
      kc.bindings.push(s)
      byKeyGroup.set(`${chord}|${group}`, kc)
    }
  }
  const conflicts: Array<{ ids: string[]; keys: string; category: string }> = []
  // Two bindings sharing several chords co-bucket once per chord; report them once.
  const seen = new Set<string>()
  const push = (ids: string[], keys: string, category: string): void => {
    const key = ids.toSorted().join('|')
    if (seen.has(key)) return
    seen.add(key)
    conflicts.push({ ids, keys, category })
  }
  // Pass 1: exact-triple duplicates. Two bindings sharing chord+group+condition
  // (or both lacking a condition — wildcard×wildcard) always conflict.
  for (const { chord, bindings } of byTriple.values()) {
    if (bindings.length > 1) {
      push(
        bindings.map((s) => s.id),
        chord,
        bindings[0]?.category ?? '',
      )
    }
  }
  // Pass 2: wildcard×conditioned cross-conflicts. A wildcard binding fires
  // unconditionally, so it collides with every conditioned binding on the
  // same (chord, group). Pair each wildcard with each conditioned binding;
  // wildcard×wildcard pairs are already covered by Pass 1.
  for (const { chord, bindings } of byKeyGroup.values()) {
    const wildcards = bindings.filter((s) => s.condition === undefined)
    const conditioned = bindings.filter((s) => s.condition !== undefined)
    if (wildcards.length > 0 && conditioned.length > 0) {
      for (const w of wildcards) {
        for (const c of conditioned) {
          push([w.id, c.id], chord, w.category)
        }
      }
    }
  }
  // Pass 3: cross-category collisions between always-on listeners.
  conflicts.push(...findAlwaysOnCrossCategoryConflicts(current))
  return conflicts
}

/**
 * Pass 3: the `GLOBAL_LISTENER_CATEGORIES` listeners (global /
 * journal / page-editor / spaces / tabs / undo-redo) all see the same
 * document/window keystrokes, so two bindings on the same chord in two
 * DIFFERENT categories of that set race each other — the per-group
 * grouping in passes 1/2 never compares them. Alternatives
 * (`'Ctrl + Y / Ctrl + Shift + Z'`) are split so a single shared chord
 * Counts. The condition rule carries over: two bindings whose
 * conditions are BOTH defined and differ are assumed disjoint and not
 * flagged.
 */
function findAlwaysOnCrossCategoryConflicts(
  current: ShortcutBinding[],
): Array<{ ids: string[]; keys: string; category: string }> {
  const byChord = new Map<string, ShortcutBinding[]>()
  for (const s of current) {
    // A binding races the always-on listeners when its category is in
    // the global set OR when it is an individually-flagged document-level
    // listener (e.g. Escape `zoomOut`/`clearSelection`/`listClearSelection`)
    // sitting inside an otherwise focus-scoped category. Focus-scoped entries
    // (suggestion-popup keymap, editor chords) lack the flag and stay out, so
    // they aren't over-reported.
    if (!GLOBAL_LISTENER_CATEGORIES.has(s.category) && !s.documentLevel) continue
    for (const chord of chordsOf(s)) {
      const arr = byChord.get(chord) ?? []
      arr.push(s)
      byChord.set(chord, arr)
    }
  }
  const conflicts: Array<{ ids: string[]; keys: string; category: string }> = []
  const seenPairs = new Set<string>()
  for (const [chord, arr] of byChord.entries()) {
    for (const [i, a] of arr.entries()) {
      for (const b of arr.slice(i + 1)) {
        if (conflictGroup(a) === conflictGroup(b)) continue // passes 1/2 own a group
        const conditionsDisjoint =
          a.condition !== undefined && b.condition !== undefined && a.condition !== b.condition
        if (conditionsDisjoint) continue
        const pairKey = [a.id, b.id].toSorted().join('|')
        if (seenPairs.has(pairKey)) continue
        seenPairs.add(pairKey)
        conflicts.push({ ids: [a.id, b.id], keys: chord, category: a.category })
      }
    }
  }
  return conflicts
}
