import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '@/lib/i18n'
import {
  configKeyToTipTap,
  DEFAULT_SHORTCUTS,
  findConflicts,
  getCurrentShortcuts,
  getCustomOverrides,
  getShortcutKeys,
  matchesShortcutBinding,
  normalizeBinding,
  resetAllShortcuts,
  resetShortcut,
  setCustomShortcut,
  tipTapShortcutMap,
  toAriaKeyshortcuts,
  turnIntoChord,
  validateBindingInput,
} from '@/lib/keyboard-config'
import { isTabKey } from '@/lib/keyboard-config/keys'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { logger } from '@/lib/logger'

const mockedLogger = vi.mocked(logger)

const STORAGE_KEY = 'agaric-keyboard-shortcuts'

beforeEach(() => {
  localStorage.clear()
  // As in another window's clear: the module keeps what it last read.
  window.dispatchEvent(new StorageEvent('storage'))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('keyboard-config', () => {
  /** Actions with no default key, for a user to set one: `Ctrl+Shift+←/→` selects words. */
  const KEYLESS = new Set(['indentBlock', 'dedentBlock', 'setDueDate'])

  it('an action without a key is on no chord and conflicts with nothing, until one is set', () => {
    expect(DEFAULT_SHORTCUTS.filter((s) => s.keys === '').map((s) => s.id)).toEqual([...KEYLESS])
    expect(findConflicts().filter((c) => c.ids.some((id) => KEYLESS.has(id)))).toEqual([])

    setCustomShortcut('indentBlock', 'Ctrl + Alt + J')
    expect(getShortcutKeys('indentBlock')).toBe('Ctrl + Alt + J')
    resetShortcut('indentBlock')
    expect(getShortcutKeys('indentBlock')).toBe('')
  })

  it('DEFAULT_SHORTCUTS has entries', () => {
    expect(DEFAULT_SHORTCUTS.length).toBeGreaterThan(0)
    // Verify every entry has required fields with the expected shape
    for (const s of DEFAULT_SHORTCUTS) {
      // ids are camelCase identifiers (e.g. 'prevBlock', 'priority1')
      expect(s.id).toMatch(/^[a-z][a-zA-Z0-9]*$/)
      // keys are human-readable bindings (e.g. 'Ctrl + Shift + E', 'Escape')
      if (!KEYLESS.has(s.id)) expect(s.keys).toMatch(/\S/)
      // category is always under the 'keyboard.category.' namespace
      expect(s.category).toMatch(/^keyboard\.category\./)
      // description is a dotted i18n key; most start with 'keyboard.', a few
      // (graph zoom shortcuts) live under 'graph.' — both are valid namespaces.
      expect(s.description).toMatch(/^[a-z][a-zA-Z0-9]*\.[a-zA-Z][a-zA-Z0-9]*$/)
    }
  })

  it('DEFAULT_SHORTCUTS has unique ids', () => {
    const ids = DEFAULT_SHORTCUTS.map((s) => s.id)
    const uniqueIds = new Set(ids)
    expect(uniqueIds.size).toBe(ids.length)
  })

  it('DEFAULT_SHORTCUTS includes exportPageMarkdown with correct defaults', () => {
    const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'exportPageMarkdown')
    expect(shortcut).toBeDefined()
    expect(shortcut?.keys).toBe('Ctrl + Shift + E')
    // Handler is page-editor-scoped, not global
    expect(shortcut?.category).toBe('keyboard.category.pageEditor')
    expect(shortcut?.description).toBe('keyboard.exportPageMarkdown')
    expect(shortcut?.condition).toBe('keyboard.condition.inPageEditor')
  })

  it('DEFAULT_SHORTCUTS includes zoomOut under blockTree', () => {
    const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'zoomOut')
    expect(shortcut).toBeDefined()
    expect(shortcut?.keys).toBe('Escape')
    expect(shortcut?.category).toBe('keyboard.category.blockTree')
    expect(shortcut?.description).toBe('keyboard.zoomOut')
    expect(shortcut?.condition).toBe('keyboard.condition.whenZoomed')
  })

  it('matchesShortcutBinding resolves Escape to zoomOut', () => {
    expect(
      matchesShortcutBinding(
        { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: 'Escape' },
        'zoomOut',
      ),
    ).toBe(true)
    // Escape with modifiers must NOT match
    expect(
      matchesShortcutBinding(
        { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'Escape' },
        'zoomOut',
      ),
    ).toBe(false)
  })

  it('getCustomOverrides returns empty when nothing stored', () => {
    expect(getCustomOverrides()).toEqual({})
  })

  it('getCustomOverrides returns parsed JSON', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ prevBlock: 'Ctrl + P' }))
    expect(getCustomOverrides()).toEqual({ prevBlock: 'Ctrl + P' })
  })

  it('getCustomOverrides returns empty on invalid JSON', () => {
    localStorage.setItem(STORAGE_KEY, 'not json{{{')
    expect(getCustomOverrides()).toEqual({})
  })

  // The previous reader was `JSON.parse(raw) as Record<string,
  // string>`, a bare type assertion. A non-string `keys` value would flow
  // straight into `normalizeBinding`/`s.keys.split(' / ')` elsewhere in this
  // module. Pin the actual drop, not just "no crash".
  it('getCustomOverrides drops entries whose value is not a string, keeping the valid siblings, and logs the drop count', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ prevBlock: 'Ctrl + P', nextBlock: 42, indentBlock: null }),
    )
    expect(getCustomOverrides()).toEqual({ prevBlock: 'Ctrl + P' })
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'KeyboardConfig',
      'Dropped invalid persisted shortcut overrides',
      { key: STORAGE_KEY, droppedCount: 2 },
    )
  })

  it('getCustomOverrides returns empty (not a crash) for a non-object stored value', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['prevBlock', 'Ctrl + P']))
    expect(getCustomOverrides()).toEqual({})
  })

  // PR #3913 review note 3 — a non-object blob is the MOST severe form of
  // corruption (every entry unrecoverable, not just some); it must not be
  // the quietest case. Pin the actual warning, not just "no crash".
  it('getCustomOverrides logs a warning when the stored value is a non-object (worst-case corruption)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['prevBlock', 'Ctrl + P']))
    expect(getCustomOverrides()).toEqual({})
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'KeyboardConfig',
      'Discarded non-object persisted shortcut overrides blob',
      { key: STORAGE_KEY },
    )
  })

  // PR #3913 review note 4 — the same re-warn loop #3889 fixed for
  // GraphFilterBar's persisted filters, now in this module: without a
  // write-back, a corrupt blob would re-log its drop warning on every cache
  // invalidation (every `storage` event / settings save) forever, since
  // nothing else here ever re-persists a cleaned value. Assert the actual
  // heal — the corrupt raw blob is overwritten with the sanitized one in
  // place — and that a later cache invalidation against the now-clean value
  // does not warn again.
  it('getCustomOverrides writes the sanitized blob back to storage so a partial drop does not re-warn on the next cache invalidation', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ prevBlock: 'Ctrl + P', nextBlock: 42 }))
    expect(getCustomOverrides()).toEqual({ prevBlock: 'Ctrl + P' })
    // The heal itself: storage now holds the sanitized blob, not the
    // original corrupt one.
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')).toEqual({
      prevBlock: 'Ctrl + P',
    })

    mockedLogger.warn.mockClear()
    // A cross-tab / synthetic storage event invalidates the cache; the
    // re-read hits the now-healed (clean) blob and must not warn again.
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }))
    expect(getCustomOverrides()).toEqual({ prevBlock: 'Ctrl + P' })
    expect(mockedLogger.warn).not.toHaveBeenCalled()
  })

  // PR #3913 review note 4 — same heal, total-corruption case: a non-object
  // blob heals to `{}` so it too stops re-warning on the next invalidation.
  it('getCustomOverrides writes back {} for a non-object blob so a later cache invalidation does not re-warn', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['prevBlock', 'Ctrl + P']))
    expect(getCustomOverrides()).toEqual({})
    expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({}))

    mockedLogger.warn.mockClear()
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }))
    expect(getCustomOverrides()).toEqual({})
    expect(mockedLogger.warn).not.toHaveBeenCalled()
  })

  // PR #3913 review note 1 (mirrored at this module's own heal site) — a
  // throwing write-back must be caught, logged distinctly from a read
  // failure, and must not prevent the already-sanitized value from being
  // returned for this call.
  it('a failed heal write-back is caught, logged, and still returns the sanitized overrides', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ prevBlock: 'Ctrl + P', nextBlock: 42 }))
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded')
    })
    try {
      expect(getCustomOverrides()).toEqual({ prevBlock: 'Ctrl + P' })
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        'KeyboardConfig',
        'Failed to persist healed shortcut overrides',
        { key: STORAGE_KEY },
        expect.any(Error),
      )
    } finally {
      setItem.mockRestore()
    }
  })

  it('setCustomShortcut stores override', () => {
    setCustomShortcut('prevBlock', 'Ctrl + P')
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(stored).toEqual({ prevBlock: 'Ctrl + P' })
  })

  it('setCustomShortcut removes override when set to default', () => {
    // First set a custom override
    setCustomShortcut('prevBlock', 'Ctrl + P')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ prevBlock: 'Ctrl + P' })

    // Now set it back to the default
    const defaultKeys = DEFAULT_SHORTCUTS.find((s) => s.id === 'prevBlock')?.keys ?? ''
    setCustomShortcut('prevBlock', defaultKeys)
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(stored.prevBlock).toBeUndefined()
  })

  it('getShortcutKeys returns default when no override', () => {
    const defaultKeys = DEFAULT_SHORTCUTS.find((s) => s.id === 'prevBlock')?.keys
    expect(getShortcutKeys('prevBlock')).toBe(defaultKeys)
  })

  it('getShortcutKeys returns override when set', () => {
    setCustomShortcut('prevBlock', 'Ctrl + P')
    expect(getShortcutKeys('prevBlock')).toBe('Ctrl + P')
  })

  it('getShortcutKeys returns empty string for unknown id', () => {
    expect(getShortcutKeys('nonexistent')).toBe('')
  })

  describe('toAriaKeyshortcuts (#216 C2)', () => {
    it('normalises modifiers and strips key whitespace to canonical tokens', () => {
      expect(toAriaKeyshortcuts('Ctrl + E')).toBe('Control+E')
      expect(toAriaKeyshortcuts('Ctrl + Shift + S')).toBe('Control+Shift+S')
      expect(toAriaKeyshortcuts('Ctrl + Shift + Arrow Up')).toBe('Control+Shift+ArrowUp')
      expect(toAriaKeyshortcuts('Alt + ←')).toBe('Alt+ArrowLeft')
      expect(toAriaKeyshortcuts('Alt + →')).toBe('Alt+ArrowRight')
    })

    it('maps Cmd/⌘ → Meta and Opt/Option → Alt', () => {
      expect(toAriaKeyshortcuts('Cmd + B')).toBe('Meta+B')
      expect(toAriaKeyshortcuts('⌘ + K')).toBe('Meta+K')
      expect(toAriaKeyshortcuts('Opt + Enter')).toBe('Alt+Enter')
    })

    it('maps slash-separated alternatives to an ARIA shortcut list', () => {
      expect(toAriaKeyshortcuts('Ctrl + U / Ctrl + Shift + U')).toBe('Control+U Control+Shift+U')
    })

    it('returns empty string for an empty binding', () => {
      expect(toAriaKeyshortcuts('')).toBe('')
    })
  })

  it('getCurrentShortcuts returns all shortcuts with isCustom=false by default', () => {
    const current = getCurrentShortcuts()
    expect(current.length).toBe(DEFAULT_SHORTCUTS.length)
    for (const s of current) {
      expect(s.isCustom).toBe(false)
    }
  })

  it('getCurrentShortcuts marks custom as isCustom=true', () => {
    setCustomShortcut('prevBlock', 'Ctrl + P')
    const current = getCurrentShortcuts()
    const prev = current.find((s) => s.id === 'prevBlock')
    expect(prev?.isCustom).toBe(true)
    expect(prev?.keys).toBe('Ctrl + P')

    // Non-customized should remain false
    const next = current.find((s) => s.id === 'nextBlock')
    expect(next?.isCustom).toBe(false)
  })

  it('resetShortcut removes single override', () => {
    setCustomShortcut('prevBlock', 'Ctrl + P')
    setCustomShortcut('nextBlock', 'Ctrl + N')

    resetShortcut('prevBlock')

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(stored.prevBlock).toBeUndefined()
    expect(stored.nextBlock).toBe('Ctrl + N')
  })

  it('resetAllShortcuts clears localStorage', () => {
    setCustomShortcut('prevBlock', 'Ctrl + P')
    setCustomShortcut('nextBlock', 'Ctrl + N')

    resetAllShortcuts()

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('resetAllShortcuts is safe as no-op when localStorage is empty', () => {
    // Ensure no custom overrides exist
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()

    // Should not throw and should return gracefully
    expect(() => resetAllShortcuts()).not.toThrow()

    // localStorage remains empty
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    // Shortcuts still return defaults
    expect(getCustomOverrides()).toEqual({})
  })

  it('findConflicts does NOT flag Backspace defaults with different conditions', () => {
    // Backspace appears twice in editing (deleteBlock & mergeWithPrevious) with
    // Different conditions (onEmptyBlock vs atStartOfBlock). Per,
    // findConflicts now respects the `condition` field, so these are NOT
    // conflicts — they fire under disjoint editor states.
    const conflicts = findConflicts()
    expect(conflicts).toHaveLength(0)
  })

  it('findConflicts does NOT flag prevBlock/nextBlock when rebound to the same keys (different conditions)', () => {
    // prevBlock fires only at the start of a block; nextBlock fires only at the
    // end. They have different defined conditions, so even when bound to the
    // Same key they cannot fire together — expects no conflict here.
    const nextDefault = DEFAULT_SHORTCUTS.find((s) => s.id === 'nextBlock')
    setCustomShortcut('prevBlock', nextDefault?.keys ?? '')

    const conflicts = findConflicts()
    const navConflict = conflicts.find(
      (c) => c.ids.includes('prevBlock') && c.ids.includes('nextBlock'),
    )
    expect(navConflict).toBeUndefined()
  })

  it('findConflicts detects actual conflict when custom shortcut duplicates another (both unconditional)', () => {
    // saveBlock and moveBlockUp both have NO condition, so they are wildcards
    // and fire unconditionally on the same (keys, category). Setting saveBlock
    // to moveBlockUp's default keys should surface a real conflict.
    const moveDefault = DEFAULT_SHORTCUTS.find((s) => s.id === 'moveBlockUp')
    setCustomShortcut('saveBlock', moveDefault?.keys ?? '')

    const conflicts = findConflicts()
    const editingConflict = conflicts.find(
      (c) => c.ids.includes('saveBlock') && c.ids.includes('moveBlockUp'),
    )
    expect(editingConflict).toBeDefined()
    expect(editingConflict?.keys).toBe(moveDefault?.keys)
    expect(editingConflict?.category).toBe('keyboard.category.editing')
  })

  it('findConflicts flags two wildcard shortcuts on same (keys, category) —  Pass 1', () => {
    // indentBlock and dedentBlock both have NO condition. Bind them to the
    // same brand-new key combo: wildcard×wildcard → conflict.
    setCustomShortcut('indentBlock', 'Ctrl + Alt + W')
    setCustomShortcut('dedentBlock', 'Ctrl + Alt + W')

    const conflicts = findConflicts()
    const c = conflicts.find((x) => x.ids.includes('indentBlock') && x.ids.includes('dedentBlock'))
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + Alt + W')
    expect(c?.category).toBe('keyboard.category.editing')
  })

  it('findConflicts flags wildcard×conditioned cross-conflict on same (keys, category) —  Pass 2', () => {
    // indentBlock has no condition (wildcard); mergeWithPrevious has condition
    // `atStartOfBlock`. Rebinding indentBlock to 'Backspace' puts a wildcard
    // alongside a conditioned binding on the same (keys, category) — wildcard
    // fires unconditionally, so it collides with the conditioned binding.
    setCustomShortcut('indentBlock', 'Backspace')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('indentBlock') && x.ids.includes('mergeWithPrevious'),
    )
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Backspace')
    expect(c?.category).toBe('keyboard.category.editing')
  })

  it('findConflicts does NOT flag two conditioned shortcuts with different conditions on same (keys, category) — ', () => {
    // deleteBlock (onEmptyBlock) and mergeWithPrevious (atStartOfBlock) share
    // keys+category but have disjoint defined conditions. They never fire
    // together, so they must NOT be reported as a conflict.
    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('deleteBlock') && x.ids.includes('mergeWithPrevious'),
    )
    expect(c).toBeUndefined()
  })

  it.each([
    ['indentBlock', 'turnIntoBlock', 'keyboard.category.editing'],
    ['indentBlock', 'inlineCode', 'keyboard.category.editing'],
    ['duplicateBlock', 'strikethrough', 'keyboard.category.blockTree'],
  ])(
    'findConflicts flags %s on the keys of %s, another section of the editor',
    (id, other, category) => {
      const keys = getShortcutKeys(other)
      setCustomShortcut(id, keys)

      expect(findConflicts().filter((c) => c.ids.includes(id))).toEqual([
        { ids: [id, other], keys, category },
      ])
    },
  )

  // ── #754 Pass 3: cross-category conflicts between always-on listeners ──

  it('findConflicts flags a cross-category collision between two always-on listeners (#754)', () => {
    // goToToday (journal listener) rebound onto paletteOpen's chord
    // (global listener). Both listeners run on every keystroke, so the
    // two bindings race — previously unflagged because the grouping was
    // (keys, category).
    setCustomShortcut('goToToday', 'Ctrl + K')

    const conflicts = findConflicts()
    const c = conflicts.find((x) => x.ids.includes('goToToday') && x.ids.includes('paletteOpen'))
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + K')
  })

  it('findConflicts flags a same-category rebind onto one alternative of a multi-chord binding (#3288)', () => {
    // undoLastPageOp and redoLastUndoneOp share category and condition;
    // rebinding undo onto redo's second alternative must co-bucket on that chord.
    setCustomShortcut('undoLastPageOp', 'Ctrl + Shift + Z')

    const conflicts = findConflicts()
    const c = conflicts.filter(
      (x) => x.ids.includes('undoLastPageOp') && x.ids.includes('redoLastUndoneOp'),
    )
    expect(c).toHaveLength(1)
    expect(c[0]?.keys).toBe('Ctrl + Shift + Z')
    expect(c[0]?.category).toBe('keyboard.category.undoRedo')
  })

  it('findConflicts reports two bindings sharing every alternative once (#3288)', () => {
    setCustomShortcut('undoLastPageOp', 'Ctrl + Y / Ctrl + Shift + Z')

    const c = findConflicts().filter(
      (x) => x.ids.includes('undoLastPageOp') && x.ids.includes('redoLastUndoneOp'),
    )
    expect(c).toHaveLength(1)
  })

  it('findConflicts pass 3 matches individual chord alternatives (#754)', () => {
    // createNewPage (global, wildcard) rebound to ONE alternative of
    // redoLastUndoneOp's 'Ctrl + Y / Ctrl + Shift + Z' (undoRedo,
    // conditioned). Wildcard × conditioned across always-on categories
    // → flagged, keyed on the shared chord.
    setCustomShortcut('createNewPage', 'Ctrl + Shift + Z')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('createNewPage') && x.ids.includes('redoLastUndoneOp'),
    )
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + Shift + Z')
  })

  it('findConflicts pass 3 does NOT flag disjoint defined conditions across categories (#754)', () => {
    // findInPageNext (global, condition findInPageOpen) rebound onto
    // closeActiveTab's chord (tabs, condition desktopOnly). Both
    // conditions are defined and differ → assumed disjoint, not flagged
    // (rule carried over to pass 3).
    setCustomShortcut('findInPageNext', 'Ctrl + W')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('findInPageNext') && x.ids.includes('closeActiveTab'),
    )
    expect(c).toBeUndefined()
  })

  it('findConflicts pass 3 ignores editor-scoped categories (documented benign default pairs)', () => {
    // runLastCommand (global) and collapseExpand (editing) share
    // 'Ctrl + .' by design — the editing listener only fires with a
    // focused block, exactly when runLastCommand bails. Editor-scoped
    // categories are outside the always-on set, so the pair stays
    // unflagged (and the defaults stay conflict-free, asserted above).
    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('runLastCommand') && x.ids.includes('collapseExpand'),
    )
    expect(c).toBeUndefined()
  })

  it('findConflicts pass 3 covers the page-editor document listener (#754)', () => {
    // PageHeader installs a document-level keydown for exportPageMarkdown
    // whenever a page is open — it races the always-on listeners exactly
    // like the global/journal/spaces/tabs/undoRedo set. createNewPage
    // (global, wildcard) rebound onto its chord must be flagged.
    setCustomShortcut('createNewPage', 'Ctrl + Shift + E')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('createNewPage') && x.ids.includes('exportPageMarkdown'),
    )
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + Shift + E')
  })

  // ── #1592: document-level listeners in focus-scoped categories ──────
  // blockTree/blockSelection/listSelection hold a handful of entries whose
  // handlers are document/window-level keydown listeners firing with NO
  // focus (zoomOut / clearSelection / listClearSelection — all Escape).
  // They co-fire with the always-on listeners, so findConflicts must now
  // include them in the cross-category pass via the `documentLevel` flag.

  it('findConflicts flags a documentLevel entry rebound onto a global wildcard chord (#1592)', () => {
    // clearSelection (blockSelection, documentLevel, condition withSelection)
    // rebound onto paletteOpen's chord (global, wildcard). The wildcard fires
    // unconditionally, so it races the document-level Escape listener — before
    // #1592 blockSelection was excluded from the cross-category pass and this
    // went unflagged.
    setCustomShortcut('clearSelection', 'Ctrl + K')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('clearSelection') && x.ids.includes('paletteOpen'),
    )
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + K')
  })

  it('findConflicts flags closeOverlays colliding cross-category with a wildcard always-on listener (#1592)', () => {
    // closeOverlays carries a defined condition (whenOverlayOpen), so it only
    // collides with a binding whose condition is undefined (a wildcard always-on
    // listener). Rebind closeOverlays (global) and goToToday (journal, wildcard)
    // onto the same fresh chord with no default owner: goToToday fires
    // unconditionally and races closeOverlays' window-level Escape handler, so
    // the cross-category pass must flag exactly this pair.
    setCustomShortcut('closeOverlays', 'Ctrl + Alt + Q') // conditioned global listener
    setCustomShortcut('goToToday', 'Ctrl + Alt + Q') // journal wildcard listener

    const conflicts = findConflicts()
    const c = conflicts.find((x) => x.ids.includes('closeOverlays') && x.ids.includes('goToToday'))
    expect(c).toBeDefined()
    expect(c?.keys).toBe('Ctrl + Alt + Q')
  })

  it('findConflicts does NOT over-report a focus-scoped suggestionPopup binding (#1592)', () => {
    // suggestionClose (suggestionPopup, Escape) is handled inside TipTap's
    // suggestion keymap — it only fires when the editor is focused AND a popup
    // is open, so it physically cannot collide with a document-level listener.
    // It is intentionally NOT flagged `documentLevel`; rebinding a global
    // wildcard onto its (default Escape) chord must not pair the two.
    setCustomShortcut('paletteOpen', 'Escape')

    const conflicts = findConflicts()
    const c = conflicts.find(
      (x) => x.ids.includes('suggestionClose') && x.ids.includes('paletteOpen'),
    )
    expect(c).toBeUndefined()
  })

  // ── #1576: editor built-in chords (Bold Ctrl+B / Italic Ctrl+I) ────────
  // TipTap StarterKit owns Ctrl+B (Bold) and Ctrl+I (Italic). They now have
  // `rebindable: false` reservation entries (editorFormatting, condition
  // inEditor, documentLevel) so they are known-as-taken to conflict detection
  // and the Settings "is this chord free?" check — previously they were
  // invisible and Settings advertised the chords as free.
  describe('editor built-in Bold/Italic reservations (#1576)', () => {
    it('bold/italic exist as documentation-only editorFormatting entries', () => {
      const bold = DEFAULT_SHORTCUTS.find((s) => s.id === 'bold')
      const italic = DEFAULT_SHORTCUTS.find((s) => s.id === 'italic')
      expect(bold).toBeDefined()
      expect(bold?.keys).toBe('Ctrl + B')
      expect(bold?.category).toBe('keyboard.category.editorFormatting')
      expect(bold?.condition).toBe('keyboard.condition.inEditor')
      expect(bold?.rebindable).toBe(false)
      expect(bold?.documentLevel).toBe(true)
      expect(italic).toBeDefined()
      expect(italic?.keys).toBe('Ctrl + I')
      expect(italic?.category).toBe('keyboard.category.editorFormatting')
      expect(italic?.condition).toBe('keyboard.condition.inEditor')
      expect(italic?.rebindable).toBe(false)
      expect(italic?.documentLevel).toBe(true)
    })

    it('the default catalog stays conflict-free with Bold/Italic added', () => {
      // toggleSidebar (global, Ctrl+B) carries the disjoint `outsideEditor`
      // condition (its window listener bails while editing), so the default
      // Ctrl+B pair never co-fires and must not be flagged.
      expect(findConflicts()).toHaveLength(0)
    })

    it('rebinding a global action onto Ctrl+B now reports a conflict with Bold', () => {
      // paletteOpen (global, wildcard) rebound onto Ctrl+B fires
      // unconditionally — including while the editor is focused, where it races
      // TipTap's Bold keymap. The cross-category pass must surface the pair.
      setCustomShortcut('paletteOpen', 'Ctrl + B')

      const c = findConflicts().find((x) => x.ids.includes('paletteOpen') && x.ids.includes('bold'))
      expect(c).toBeDefined()
      expect(c?.keys).toBe('Ctrl + B')
    })

    it('rebinding a global action onto Ctrl+I now reports a conflict with Italic', () => {
      setCustomShortcut('paletteOpen', 'Ctrl + I')

      const c = findConflicts().find(
        (x) => x.ids.includes('paletteOpen') && x.ids.includes('italic'),
      )
      expect(c).toBeDefined()
      expect(c?.keys).toBe('Ctrl + I')
    })

    it('does NOT spuriously flag toggleSidebar (editor-aware) rebound onto Ctrl+I', () => {
      // The issue's second example. toggleSidebar's handler bails while editing
      // (modelled as the `outsideEditor` condition), and Italic only fires
      // inside the editor (`inEditor`) — the two conditions are disjoint, so
      // they genuinely never co-fire and Pass 3 must not flag the pair. The
      // reservation still makes Ctrl+I visible: a *wildcard* global rebound onto
      // it IS flagged (see the paletteOpen test above).
      setCustomShortcut('toggleSidebar', 'Ctrl + I')

      const c = findConflicts().find(
        (x) => x.ids.includes('toggleSidebar') && x.ids.includes('italic'),
      )
      expect(c).toBeUndefined()
    })

    it('does NOT over-report a genuinely free control chord rebound onto a global action', () => {
      // A fresh chord owned by nothing must stay conflict-free — guard against
      // the reservation entries widening Pass 3 into false positives.
      setCustomShortcut('paletteOpen', 'Ctrl + Alt + B')

      const conflicts = findConflicts()
      expect(conflicts.filter((c) => c.keys === 'Ctrl + Alt + B')).toHaveLength(0)
      // And the Bold/Italic reservations themselves are not dragged in.
      expect(conflicts.some((c) => c.ids.includes('bold') || c.ids.includes('italic'))).toBe(false)
    })
  })

  it('findConflicts leaves the default catalog Escape chain unflagged (#1592)', () => {
    // The layered document-level Escape listeners (closeOverlays / zoomOut /
    // clearSelection / listClearSelection) coexist by design under disjoint
    // runtime guards (whenOverlayOpen / whenZoomed / withSelection /
    // hasSelection). Their conditions are all defined and differ → the
    // conditions-disjoint rule suppresses them. No Escape pair among the
    // defaults may be reported.
    const escapePairs = findConflicts().filter((c) => c.keys === 'Escape')
    expect(escapePairs).toHaveLength(0)
  })

  // ── #754: getCustomOverrides parse cache ────────────────────────────

  it('getCustomOverrides parses the blob once across repeated calls (#754 cache)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ indentBlock: 'Ctrl + Alt + P' }))
    const parseSpy = vi.spyOn(JSON, 'parse')

    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + P' })
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + P' })
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + P' })

    expect(parseSpy).toHaveBeenCalledTimes(1)
    parseSpy.mockRestore()
  })

  it('getCustomOverrides cache self-invalidates on a direct localStorage write (#754)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ indentBlock: 'Ctrl + Alt + 1' }))
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + 1' })

    // Bypass setCustomShortcut entirely — e.g. another tab's write. The
    // raw-string compare backstop picks it up even without an event.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dedentBlock: 'Ctrl + Alt + 2' }))
    expect(getCustomOverrides()).toEqual({ dedentBlock: 'Ctrl + Alt + 2' })
  })

  it('getCustomOverrides serves the parsed cache without re-parsing per call (#754/#789)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ indentBlock: 'Ctrl + Alt + P' }))
    const parseSpy = vi.spyOn(JSON, 'parse')

    // Hammer the getter; the blob never changes between calls.
    getCustomOverrides()
    getCustomOverrides()
    getCustomOverrides()
    getCustomOverrides()

    // The expensive per-call cost the issue flags (JSON.parse) runs ONCE.
    expect(parseSpy).toHaveBeenCalledTimes(1)
    parseSpy.mockRestore()
  })

  it('matchesShortcutBinding does not JSON.parse the overrides per keystroke (#789)', () => {
    setCustomShortcut('showShortcuts', 'Ctrl + /')
    const e = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, key: '/' }
    // Warm the cache once (the write above invalidated it).
    matchesShortcutBinding(e, 'showShortcuts')
    // Now simulate a keystroke fanning out across several always-on
    // listeners (each calls matchesShortcutBinding ~once) and assert the
    // overrides blob is not re-parsed across the whole fan-out.
    const parseSpy = vi.spyOn(JSON, 'parse')
    for (let i = 0; i < 10; i++) matchesShortcutBinding(e, 'showShortcuts')
    expect(parseSpy).not.toHaveBeenCalled()
    parseSpy.mockRestore()
  })

  it('cache invalidates on the storage event (cross-tab / synthetic same-tab write) (#789)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ indentBlock: 'Ctrl + Alt + 1' }))
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }))
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + 1' })

    // Another tab writes; the storage event invalidates our in-memory cache.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dedentBlock: 'Ctrl + Alt + 2' }))
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }))
    expect(getCustomOverrides()).toEqual({ dedentBlock: 'Ctrl + Alt + 2' })
  })

  it('cache invalidates immediately on a same-tab setCustomShortcut write (#789)', () => {
    expect(getCustomOverrides()).toEqual({})
    setCustomShortcut('indentBlock', 'Ctrl + Alt + 9')
    // No storage event needed — the writer drops the cache itself.
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + 9' })
  })

  it('a failed setCustomShortcut write does not corrupt the cached overrides (#754)', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ indentBlock: 'Ctrl + Alt + 3' }))
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + 3' })

    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded')
    })
    try {
      setCustomShortcut('dedentBlock', 'Ctrl + Alt + 4')
    } finally {
      setItem.mockRestore()
    }

    // The write never landed; the cached view must still mirror storage.
    expect(getCustomOverrides()).toEqual({ indentBlock: 'Ctrl + Alt + 3' })
  })

  it('findConflicts detects conflict when two shortcuts are both set to the same custom key', () => {
    // Set two editing shortcuts to the same brand-new key combo
    setCustomShortcut('indentBlock', 'Ctrl + Shift + X')
    setCustomShortcut('dedentBlock', 'Ctrl + Shift + X')

    const conflicts = findConflicts()
    const editingConflict = conflicts.find(
      (c) => c.ids.includes('indentBlock') && c.ids.includes('dedentBlock'),
    )
    expect(editingConflict).toBeDefined()
    expect(editingConflict?.keys).toBe('Ctrl + Shift + X')
    expect(editingConflict?.category).toBe('keyboard.category.editing')
  })

  it('handles localStorage.setItem throwing (setCustomShortcut)', () => {
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded')
    })

    try {
      // Should not throw
      expect(() => setCustomShortcut('prevBlock', 'Ctrl + P')).not.toThrow()
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        'KeyboardConfig',
        'failed to save keyboard shortcut override',
      )
    } finally {
      setItem.mockRestore()
    }
  })

  it('handles localStorage.setItem throwing (resetShortcut)', () => {
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded')
    })

    try {
      expect(() => resetShortcut('prevBlock')).not.toThrow()
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        'KeyboardConfig',
        'failed to reset keyboard shortcut',
      )
    } finally {
      setItem.mockRestore()
    }
  })

  it('handles localStorage.removeItem throwing (resetAllShortcuts)', () => {
    const removeItem = vi.spyOn(window.localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })

    try {
      expect(() => resetAllShortcuts()).not.toThrow()
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        'KeyboardConfig',
        'failed to reset all keyboard shortcuts',
      )
    } finally {
      removeItem.mockRestore()
    }
  })

  describe('Block Tree shortcuts', () => {
    const blockTreeIds = [
      'openDatePicker',
      'openPropertiesDrawer',
      'heading1',
      'heading2',
      'heading3',
      'heading4',
      'heading5',
      'heading6',
    ]

    it('all 8 block tree shortcuts exist in DEFAULT_SHORTCUTS', () => {
      for (const id of blockTreeIds) {
        const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === id)
        expect(shortcut, `shortcut "${id}" should exist`).toBeDefined()
        expect(shortcut?.category).toBe('keyboard.category.blockTree')
      }
    })

    it('openDatePicker defaults to Ctrl + Shift + D', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'openDatePicker')
      expect(s?.keys).toBe('Ctrl + Shift + D')
    })

    it('openPropertiesDrawer defaults to Ctrl + Shift + P', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'openPropertiesDrawer')
      expect(s?.keys).toBe('Ctrl + Shift + P')
    })

    // Heading1-6 used to default to Ctrl+1-Ctrl+6, colliding with
    // switchSpace1-switchSpace6 (see below); moved to Ctrl+Alt+1-Ctrl+Alt+6
    // so a block-focused Ctrl+1 no longer silently mutates the block.
    it('heading1-6 default to Ctrl + Alt + 1 through Ctrl + Alt + 6', () => {
      for (let level = 1; level <= 6; level++) {
        const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === `heading${level}`)
        expect(s?.keys).toBe(`Ctrl + Alt + ${level}`)
      }
    })
  })

  // The duplicate-block + turn-into-block bindings, the
  // final two sub-items of the editor audit. Pin their default chords and prove
  // those chords are collision-free against every other catalog entry.
  describe('Duplicate / Turn into block shortcuts (#976 items 13/14)', () => {
    it('duplicateBlock defaults to Ctrl + Shift + J under blockTree', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'duplicateBlock')
      expect(s).toBeDefined()
      expect(s?.keys).toBe('Ctrl + Shift + J')
      expect(s?.category).toBe('keyboard.category.blockTree')
      expect(s?.description).toBe('keyboard.duplicateBlock')
    })

    it('turnIntoBlock defaults to Ctrl + Shift + L under blockTree', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'turnIntoBlock')
      expect(s).toBeDefined()
      expect(s?.keys).toBe('Ctrl + Shift + L')
      expect(s?.category).toBe('keyboard.category.blockTree')
      expect(s?.description).toBe('keyboard.turnIntoBlock')
    })

    it('the two new chords collide with NO other default binding', () => {
      // A chord collides only when ANOTHER entry lists the exact same `keys`
      // string. Each new chord must be unique across the whole catalog (the
      // issue calls a collision a real bug). `Ctrl + Shift + D` (openDatePicker),
      // `Alt + T` (goToToday) and `Ctrl + T` (openInNewTab) are the near-misses
      // the issue warned about — assert we did not land on any of them.
      for (const id of ['duplicateBlock', 'turnIntoBlock']) {
        const chord = DEFAULT_SHORTCUTS.find((s) => s.id === id)?.keys
        const owners = DEFAULT_SHORTCUTS.filter((s) => s.keys === chord).map((s) => s.id)
        expect(owners, `"${chord}" is bound by ${owners.join(', ')}`).toEqual([id])
      }
    })

    it('findConflicts reports no conflict for the default catalog (incl. the new bindings)', () => {
      expect(findConflicts()).toHaveLength(0)
    })

    it('matchesShortcutBinding resolves the new chords (both Ctrl and Meta)', () => {
      for (const opts of [
        { ctrlKey: true, shiftKey: true },
        { metaKey: true, shiftKey: true },
      ]) {
        expect(
          matchesShortcutBinding(
            { altKey: false, ctrlKey: false, metaKey: false, ...opts, key: 'j' },
            'duplicateBlock',
          ),
        ).toBe(true)
        expect(
          matchesShortcutBinding(
            { altKey: false, ctrlKey: false, metaKey: false, ...opts, key: 'l' },
            'turnIntoBlock',
          ),
        ).toBe(true)
      }
      // The taken near-miss chords must NOT resolve to the new ids.
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'd' },
          'duplicateBlock',
        ),
      ).toBe(false)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 't' },
          'turnIntoBlock',
        ),
      ).toBe(false)
    })
  })

  describe('Tab bar shortcut — closeTabOnFocus', () => {
    it('closeTabOnFocus exists in DEFAULT_SHORTCUTS', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'closeTabOnFocus')
      expect(shortcut).toBeDefined()
    })

    it('closeTabOnFocus has correct category', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'closeTabOnFocus')
      expect(shortcut?.category).toBe('keyboard.category.tabs')
    })

    it('closeTabOnFocus has correct default keys', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'closeTabOnFocus')
      expect(shortcut?.keys).toBe('Delete / Backspace')
    })

    it('closeTabOnFocus has correct description and condition', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'closeTabOnFocus')
      expect(shortcut?.description).toBe('keyboard.closeTabOnFocus')
      expect(shortcut?.condition).toBe('keyboard.condition.tabFocused')
    })
  })

  describe('Journal shortcut — createJournalBlock', () => {
    it('createJournalBlock exists in DEFAULT_SHORTCUTS', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'createJournalBlock')
      expect(shortcut).toBeDefined()
    })

    it('createJournalBlock has correct category', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'createJournalBlock')
      expect(shortcut?.category).toBe('keyboard.category.journal')
    })

    it('createJournalBlock has correct default keys', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'createJournalBlock')
      expect(shortcut?.keys).toBe('Enter / n')
    })

    it('createJournalBlock has correct description and condition', () => {
      const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === 'createJournalBlock')
      expect(shortcut?.description).toBe('keyboard.createJournalBlock')
      expect(shortcut?.condition).toBe('keyboard.condition.emptyDaily')
    })
  })

  describe('List Selection shortcuts', () => {
    const listSelectionIds = ['listToggleSelection', 'listSelectAll', 'listClearSelection']

    it('all 3 list selection shortcuts exist in DEFAULT_SHORTCUTS', () => {
      for (const id of listSelectionIds) {
        const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === id)
        expect(shortcut, `shortcut "${id}" should exist`).toBeDefined()
        expect(shortcut?.category).toBe('keyboard.category.listSelection')
      }
    })

    it('listToggleSelection defaults to Space', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'listToggleSelection')
      expect(s?.keys).toBe('Space')
      expect(s?.description).toBe('keyboard.listToggleSelection')
      expect(s?.condition).toBe('keyboard.condition.listItemFocused')
    })

    it('listSelectAll defaults to Ctrl + A', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'listSelectAll')
      expect(s?.keys).toBe('Ctrl + A')
      expect(s?.description).toBe('keyboard.listSelectAll')
    })

    it('listClearSelection defaults to Escape', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'listClearSelection')
      expect(s?.keys).toBe('Escape')
      expect(s?.description).toBe('keyboard.listClearSelection')
      expect(s?.condition).toBe('keyboard.condition.hasSelection')
    })

    it('old hist* selection IDs no longer exist', () => {
      expect(DEFAULT_SHORTCUTS.find((s) => s.id === 'histToggleSelection')).toBeUndefined()
      expect(DEFAULT_SHORTCUTS.find((s) => s.id === 'histSelectAll')).toBeUndefined()
      expect(DEFAULT_SHORTCUTS.find((s) => s.id === 'histClearSelection')).toBeUndefined()
    })
  })

  describe('matchesShortcutBinding', () => {
    function fakeEvent(
      key: string,
      opts: Partial<{
        ctrlKey: boolean
        metaKey: boolean
        shiftKey: boolean
        altKey: boolean
      }> = {},
    ): Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'> {
      return {
        key,
        ctrlKey: opts.ctrlKey ?? false,
        metaKey: opts.metaKey ?? false,
        shiftKey: opts.shiftKey ?? false,
        altKey: opts.altKey ?? false,
      }
    }

    it('matches Ctrl+Shift+D for openDatePicker', () => {
      expect(
        matchesShortcutBinding(fakeEvent('D', { ctrlKey: true, shiftKey: true }), 'openDatePicker'),
      ).toBe(true)
      expect(
        matchesShortcutBinding(fakeEvent('d', { ctrlKey: true, shiftKey: true }), 'openDatePicker'),
      ).toBe(true)
    })

    it('matches Meta+Shift+D for openDatePicker (macOS)', () => {
      expect(
        matchesShortcutBinding(fakeEvent('D', { metaKey: true, shiftKey: true }), 'openDatePicker'),
      ).toBe(true)
    })

    it('does not match Ctrl+D (missing Shift) for openDatePicker', () => {
      expect(matchesShortcutBinding(fakeEvent('D', { ctrlKey: true }), 'openDatePicker')).toBe(
        false,
      )
    })

    it('matches Ctrl+Alt+1 through Ctrl+Alt+6 for heading shortcuts', () => {
      for (let level = 1; level <= 6; level++) {
        expect(
          matchesShortcutBinding(
            fakeEvent(String(level), { ctrlKey: true, altKey: true }),
            `heading${level}`,
          ),
        ).toBe(true)
      }
    })

    // The bare Ctrl+1 chord (no Alt) used to also match heading1,
    // colliding with switchSpace1; it must no longer match now that
    // heading1 lives on Ctrl+Alt+1.
    it('does not match the bare Ctrl+1 (no Alt) for heading1', () => {
      expect(matchesShortcutBinding(fakeEvent('1', { ctrlKey: true }), 'heading1')).toBe(false)
    })

    it('does not match Ctrl+Shift+1 for heading1 (shift not in binding)', () => {
      expect(
        matchesShortcutBinding(fakeEvent('1', { ctrlKey: true, shiftKey: true }), 'heading1'),
      ).toBe(false)
    })

    it('turnIntoChord reads each block type’s chord, a rebind included, and null for another key', () => {
      for (const level of [1, 2, 3, 4, 5, 6]) {
        expect(turnIntoChord(fakeEvent(String(level), { ctrlKey: true, altKey: true }))).toBe(
          `h${level}`,
        )
      }
      expect(turnIntoChord(fakeEvent('0', { ctrlKey: true, altKey: true }))).toBe('paragraph')
      // AltGr+0 types a brace on a German keyboard.
      const brace = { ...fakeEvent('}', { ctrlKey: true, altKey: true }), code: 'Digit0' }
      expect(turnIntoChord(brace)).toBeNull()
      expect(turnIntoChord(fakeEvent('8', { ctrlKey: true, shiftKey: true }))).toBe('bullet-list')
      expect(turnIntoChord(fakeEvent('7', { ctrlKey: true, shiftKey: true }))).toBe('numbered-list')
      expect(turnIntoChord(fakeEvent('1', { ctrlKey: true }))).toBeNull()
      setCustomShortcut('heading4', 'Ctrl + Shift + H')
      expect(turnIntoChord(fakeEvent('h', { ctrlKey: true, shiftKey: true }))).toBe('h4')
      expect(turnIntoChord(fakeEvent('4', { ctrlKey: true, altKey: true }))).toBeNull()
    })

    it('returns false for non-matching event', () => {
      expect(matchesShortcutBinding(fakeEvent('x', { ctrlKey: true }), 'openDatePicker')).toBe(
        false,
      )
    })

    it('returns false for unknown shortcut id', () => {
      expect(
        matchesShortcutBinding(fakeEvent('D', { ctrlKey: true, shiftKey: true }), 'nonexistent'),
      ).toBe(false)
    })

    it('matches Ctrl+Shift+P for openPropertiesDrawer', () => {
      expect(
        matchesShortcutBinding(
          fakeEvent('p', { ctrlKey: true, shiftKey: true }),
          'openPropertiesDrawer',
        ),
      ).toBe(true)
    })

    it('respects custom overrides', () => {
      setCustomShortcut('openDatePicker', 'Ctrl + Shift + X')
      expect(
        matchesShortcutBinding(fakeEvent('x', { ctrlKey: true, shiftKey: true }), 'openDatePicker'),
      ).toBe(true)
      expect(
        matchesShortcutBinding(fakeEvent('d', { ctrlKey: true, shiftKey: true }), 'openDatePicker'),
      ).toBe(false)
    })

    it('matches Space key for listToggleSelection', () => {
      expect(matchesShortcutBinding(fakeEvent(' '), 'listToggleSelection')).toBe(true)
    })

    it('does not match Space with modifiers for listToggleSelection', () => {
      expect(matchesShortcutBinding(fakeEvent(' ', { ctrlKey: true }), 'listToggleSelection')).toBe(
        false,
      )
    })

    it('matches Ctrl+A for listSelectAll', () => {
      expect(matchesShortcutBinding(fakeEvent('a', { ctrlKey: true }), 'listSelectAll')).toBe(true)
    })

    it('matches Escape for listClearSelection', () => {
      expect(matchesShortcutBinding(fakeEvent('Escape'), 'listClearSelection')).toBe(true)
    })

    it('does not match Escape with modifiers for listClearSelection', () => {
      expect(
        matchesShortcutBinding(fakeEvent('Escape', { ctrlKey: true }), 'listClearSelection'),
      ).toBe(false)
    })
  })

  describe('Editor Formatting shortcuts', () => {
    const editorFormattingIds = [
      'inlineCode',
      'strikethrough',
      'highlight',
      'codeBlock',
      'priority1',
      'priority2',
      'priority3',
      'linkPopover',
      'backspaceChip',
    ]

    it('all 9 editor formatting shortcuts exist in DEFAULT_SHORTCUTS', () => {
      for (const id of editorFormattingIds) {
        const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === id)
        expect(shortcut, `shortcut "${id}" should exist`).toBeDefined()
        expect(shortcut?.category).toBe('keyboard.category.editorFormatting')
      }
    })

    it('inlineCode defaults to Ctrl + Shift + K, leaving Ctrl + E to togglePageMode', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'inlineCode')
      expect(s?.keys).toBe('Ctrl + Shift + K')
    })

    it('strikethrough defaults to Ctrl + Shift + S (#211)', () => {
      // Rebound from the low-mnemonic `Ctrl+Shift+X` to
      // `Ctrl+Shift+S`.
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'strikethrough')
      expect(s?.keys).toBe('Ctrl + Shift + S')
    })

    it('highlight defaults to Ctrl + Shift + H', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'highlight')
      expect(s?.keys).toBe('Ctrl + Shift + H')
    })

    it('codeBlock defaults to Ctrl + Shift + C', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'codeBlock')
      expect(s?.keys).toBe('Ctrl + Shift + C')
    })

    it('priority1 defaults to Ctrl + Shift + 1', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'priority1')
      expect(s?.keys).toBe('Ctrl + Shift + 1')
    })

    it('priority2 defaults to Ctrl + Shift + 2', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'priority2')
      expect(s?.keys).toBe('Ctrl + Shift + 2')
    })

    it('priority3 defaults to Ctrl + Shift + 3', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'priority3')
      expect(s?.keys).toBe('Ctrl + Shift + 3')
    })

    it('linkPopover defaults to Ctrl + K', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'linkPopover')
      expect(s?.keys).toBe('Ctrl + K')
    })

    it('backspaceChip defaults to Backspace with afterChip condition', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'backspaceChip')
      expect(s?.keys).toBe('Backspace')
      expect(s?.condition).toBe('keyboard.condition.afterChip')
    })
  })

  describe('Suggestion Popup shortcuts', () => {
    const suggestionIds = ['suggestionClose', 'suggestionPassSpace', 'suggestionAutocomplete']

    it('all 3 suggestion popup shortcuts exist in DEFAULT_SHORTCUTS', () => {
      for (const id of suggestionIds) {
        const shortcut = DEFAULT_SHORTCUTS.find((s) => s.id === id)
        expect(shortcut, `shortcut "${id}" should exist`).toBeDefined()
        expect(shortcut?.category).toBe('keyboard.category.suggestionPopup')
        expect(shortcut?.condition).toBe('keyboard.condition.popupOpen')
      }
    })

    it('suggestionClose defaults to Escape', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'suggestionClose')
      expect(s?.keys).toBe('Escape')
    })

    it('suggestionPassSpace defaults to Space', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'suggestionPassSpace')
      expect(s?.keys).toBe('Space')
    })

    it('suggestionAutocomplete defaults to Tab', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'suggestionAutocomplete')
      expect(s?.keys).toBe('Tab')
    })
  })

  describe('configKeyToTipTap', () => {
    it('converts Ctrl + E to Mod-e', () => {
      expect(configKeyToTipTap('Ctrl + E')).toBe('Mod-e')
    })

    it('converts Ctrl + Shift + S to Mod-Shift-s', () => {
      expect(configKeyToTipTap('Ctrl + Shift + S')).toBe('Mod-Shift-s')
    })

    it('converts Ctrl + K to Mod-k', () => {
      expect(configKeyToTipTap('Ctrl + K')).toBe('Mod-k')
    })

    it('converts Ctrl + Shift + H to Mod-Shift-h', () => {
      expect(configKeyToTipTap('Ctrl + Shift + H')).toBe('Mod-Shift-h')
    })

    it('converts Ctrl + Shift + C to Mod-Shift-c', () => {
      expect(configKeyToTipTap('Ctrl + Shift + C')).toBe('Mod-Shift-c')
    })

    it('converts Ctrl + Shift + 1 to Mod-Shift-1', () => {
      expect(configKeyToTipTap('Ctrl + Shift + 1')).toBe('Mod-Shift-1')
    })

    it('converts single key Backspace to backspace', () => {
      expect(configKeyToTipTap('Backspace')).toBe('backspace')
    })

    it('converts Alt + T to Alt-t', () => {
      expect(configKeyToTipTap('Alt + T')).toBe('Alt-t')
    })
  })

  // `tipTapShortcutMap` expands ` / ` alternatives into one
  // TipTap keymap entry per alternative. Before this, a rebinding with
  // alternatives was fed straight into `configKeyToTipTap` as a single
  // computed object key, producing a malformed token TipTap never fires.
  describe('tipTapShortcutMap (#789)', () => {
    it('maps a single-chord binding to one keymap entry (default underline = Ctrl+U)', () => {
      const handler = vi.fn()
      const map = tipTapShortcutMap('underline', handler)
      expect(Object.keys(map)).toEqual(['Mod-u'])
      expect(map['Mod-u']).toBe(handler)
    })

    it('expands a ` / ` alternatives rebind into one keymap entry per chord', () => {
      setCustomShortcut('underline', 'Ctrl + U / Ctrl + Shift + U')
      const handler = vi.fn()
      const map = tipTapShortcutMap('underline', handler)
      expect(Object.keys(map).toSorted()).toEqual(['Mod-Shift-u', 'Mod-u'])
      // Every expanded entry routes to the same handler.
      expect(map['Mod-u']).toBe(handler)
      expect(map['Mod-Shift-u']).toBe(handler)
    })

    it('does not emit a malformed combined key for an alternatives binding', () => {
      setCustomShortcut('underline', 'Ctrl + U / Ctrl + Shift + U')
      const map = tipTapShortcutMap('underline', vi.fn())
      // The pre-#789 bug produced a single key containing the `/` separator.
      expect(Object.keys(map).some((k) => k.includes('/'))).toBe(false)
      expect(Object.keys(map)).not.toContain('Mod-u-/-mod-shift-u')
    })

    it('skips empty alternatives rather than mapping the handler under ``', () => {
      // A malformed override with a stray separator must not bind `''`.
      setCustomShortcut('underline', 'Ctrl + U')
      // Force a raw blank-alternative blob past the normaliser via storage;
      // the raw-string compare picks the out-of-band write up on next read.
      localStorage.setItem(
        'agaric-keyboard-shortcuts',
        JSON.stringify({ underline: 'Ctrl + U /  ' }),
      )
      const map = tipTapShortcutMap('underline', vi.fn())
      expect(Object.keys(map)).toEqual(['Mod-u'])
      expect(map['']).toBeUndefined()
    })
  })

  // ── graph zoom + arrow normalization + ` / ` alternatives ──

  describe('Graph zoom shortcuts', () => {
    it('graphZoomIn exists with `+ / =` default in global category', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'graphZoomIn')
      expect(s).toBeDefined()
      expect(s?.keys).toBe('+ / =')
      expect(s?.category).toBe('keyboard.category.global')
      expect(s?.description).toBe('graph.zoomIn')
    })

    it('graphZoomOut exists with `-` default in global category', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'graphZoomOut')
      expect(s).toBeDefined()
      expect(s?.keys).toBe('-')
      expect(s?.category).toBe('keyboard.category.global')
      expect(s?.description).toBe('graph.zoomOut')
    })

    it('graphZoomReset exists with `0` default in global category', () => {
      const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'graphZoomReset')
      expect(s).toBeDefined()
      expect(s?.keys).toBe('0')
      expect(s?.category).toBe('keyboard.category.global')
      expect(s?.description).toBe('graph.zoomReset')
    })

    it('graphZoomIn matches both `+` and `=` via alternative splitting', () => {
      // `+` — typical US layout produces `e.key === '+'` with Shift pressed
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, key: '+' },
          'graphZoomIn',
        ),
      ).toBe(true)
      // `+` — some layouts produce `+` without shift
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '+' },
          'graphZoomIn',
        ),
      ).toBe(true)
      // `=` — unshifted on US layout
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '=' },
          'graphZoomIn',
        ),
      ).toBe(true)
    })

    it('graphZoomOut matches `-`', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '-' },
          'graphZoomOut',
        ),
      ).toBe(true)
    })

    it('graphZoomReset matches `0` only without Ctrl', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '0' },
          'graphZoomReset',
        ),
      ).toBe(true)
      // Ctrl+0 is NOT graphZoomReset (different binding)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: '0' },
          'graphZoomReset',
        ),
      ).toBe(false)
    })

    it('graphZoomIn does not match arbitrary keys', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: 'x' },
          'graphZoomIn',
        ),
      ).toBe(false)
    })

    it('rebinding graphZoomIn to Ctrl+Shift+Z takes effect', () => {
      setCustomShortcut('graphZoomIn', 'Ctrl + Shift + Z')
      // New binding fires
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'z' },
          'graphZoomIn',
        ),
      ).toBe(true)
      // Old defaults do NOT fire after rebind
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '+' },
          'graphZoomIn',
        ),
      ).toBe(false)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '=' },
          'graphZoomIn',
        ),
      ).toBe(false)
    })
  })

  // Post-review: narrow the isSymbolKey whitelist to only +?@= so that
  // rebinding to non-Shift-produced symbols (e.g. [, ], ;, ') keeps strict
  // Shift matching.
  describe('Symbol-key shift relaxation is narrow', () => {
    it('`[` binding requires exact shift state (no shift)', () => {
      setCustomShortcut('graphZoomIn', '[')
      // Without shift matches
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '[' },
          'graphZoomIn',
        ),
      ).toBe(true)
      // With shift does NOT match (key would be `{` on US anyway, but guard
      // against a layout where Shift+[ still yields `[`).
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, key: '[' },
          'graphZoomIn',
        ),
      ).toBe(false)
    })

    it('`]` binding requires exact shift state (no shift)', () => {
      setCustomShortcut('graphZoomIn', ']')
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: ']' },
          'graphZoomIn',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, key: ']' },
          'graphZoomIn',
        ),
      ).toBe(false)
    })

    it('`@` binding IS shift-relaxed (Shift+2 → `@` on US layout)', () => {
      setCustomShortcut('graphZoomIn', '@')
      // Shift-produced @ must match
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, key: '@' },
          'graphZoomIn',
        ),
      ).toBe(true)
      // AltGr-produced @ (on DE keyboard, no Shift) must also match
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '@' },
          'graphZoomIn',
        ),
      ).toBe(true)
    })

    it('`?` binding IS shift-relaxed (Shift+/ → `?` on US layout)', () => {
      setCustomShortcut('graphZoomIn', '?')
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, key: '?' },
          'graphZoomIn',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: '?' },
          'graphZoomIn',
        ),
      ).toBe(true)
    })
  })

  describe('Arrow key normalization', () => {
    it('`Alt + ←` matches ArrowLeft with altKey', () => {
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 'ArrowLeft' },
          'prevDayWeekMonth',
        ),
      ).toBe(true)
    })

    it('`Alt + →` matches ArrowRight with altKey', () => {
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 'ArrowRight' },
          'nextDayWeekMonth',
        ),
      ).toBe(true)
    })

    it('ArrowLeft without altKey does NOT match prevDayWeekMonth', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: 'ArrowLeft' },
          'prevDayWeekMonth',
        ),
      ).toBe(false)
    })

    it('`Alt + T` matches both `t` and `T` for goToToday', () => {
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 't' },
          'goToToday',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 'T' },
          'goToToday',
        ),
      ).toBe(true)
    })
  })

  describe('Global shortcut rebinding', () => {
    it('rebinding focusSearch to Ctrl+Shift+Q fires on new binding and not on old', () => {
      // The default focusSearch binding is now Ctrl+Shift+F.
      // (Ctrl+F was reclaimed for the in-page find toolbar.)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'f' },
          'focusSearch',
        ),
      ).toBe(true)

      setCustomShortcut('focusSearch', 'Ctrl + Shift + Q')

      // New binding fires
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'q' },
          'focusSearch',
        ),
      ).toBe(true)
      // Old Ctrl+Shift+F does NOT fire after rebind
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'f' },
          'focusSearch',
        ),
      ).toBe(false)
    })

    it('rebinding createNewPage to Ctrl+Alt+M fires on new binding and not on old', () => {
      setCustomShortcut('createNewPage', 'Ctrl + Alt + M')
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, key: 'm' },
          'createNewPage',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'n' },
          'createNewPage',
        ),
      ).toBe(false)
    })
  })

  describe('Tab shortcut bindings', () => {
    it('Ctrl+Tab matches nextTab', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'Tab' },
          'nextTab',
        ),
      ).toBe(true)
    })

    it('Ctrl+Shift+Tab matches previousTab', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'Tab' },
          'previousTab',
        ),
      ).toBe(true)
    })

    it('Ctrl+Tab does NOT match previousTab (shift not pressed)', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'Tab' },
          'previousTab',
        ),
      ).toBe(false)
    })

    it('Ctrl+Shift+Tab as WebKitGTK reports it (key Unidentified, code Tab) matches previousTab', () => {
      expect(
        matchesShortcutBinding(
          {
            altKey: false,
            ctrlKey: true,
            metaKey: false,
            shiftKey: true,
            key: 'Unidentified',
            code: 'Tab',
          },
          'previousTab',
        ),
      ).toBe(true)
    })

    it('Ctrl+Shift+Tab does NOT match nextTab (more specific binding)', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'Tab' },
          'nextTab',
        ),
      ).toBe(false)
    })

    it('Ctrl+T matches openInNewTab', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 't' },
          'openInNewTab',
        ),
      ).toBe(true)
    })

    it('Ctrl+W matches closeActiveTab', () => {
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'w' },
          'closeActiveTab',
        ),
      ).toBe(true)
    })

    it('rebinding openInNewTab to Ctrl+Alt+T fires on new binding and not on old', () => {
      setCustomShortcut('openInNewTab', 'Ctrl + Alt + T')
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, key: 't' },
          'openInNewTab',
        ),
      ).toBe(true)
      // Old plain Ctrl+T no longer fires
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 't' },
          'openInNewTab',
        ),
      ).toBe(false)
    })
  })

  describe('Journal shortcut rebinding', () => {
    it('rebinding prevDayWeekMonth to Ctrl+PageUp fires on new and not old', () => {
      // Default Alt+← fires
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 'ArrowLeft' },
          'prevDayWeekMonth',
        ),
      ).toBe(true)

      setCustomShortcut('prevDayWeekMonth', 'Ctrl + PageUp')

      // New binding fires
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'PageUp' },
          'prevDayWeekMonth',
        ),
      ).toBe(true)
      // Old Alt+← does not fire
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 'ArrowLeft' },
          'prevDayWeekMonth',
        ),
      ).toBe(false)
    })

    it('rebinding goToToday to Ctrl+Home fires on new and not on Alt+T', () => {
      setCustomShortcut('goToToday', 'Ctrl + Home')
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'Home' },
          'goToToday',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: 't' },
          'goToToday',
        ),
      ).toBe(false)
    })
  })

  describe('` / ` alternative splitting', () => {
    it('custom `/` alternatives match either side', () => {
      setCustomShortcut('focusSearch', 'Ctrl + F / Ctrl + Shift + F')
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'f' },
          'focusSearch',
        ),
      ).toBe(true)
      expect(
        matchesShortcutBinding(
          { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true, key: 'f' },
          'focusSearch',
        ),
      ).toBe(true)
    })
  })

  // ── #723 — validator/matcher tokenizer unification ──────────────────────

  describe('#723 — user-typed override formats are normalised and honoured', () => {
    function ev(
      key: string,
      opts: Partial<{
        ctrlKey: boolean
        metaKey: boolean
        shiftKey: boolean
        altKey: boolean
      }> = {},
    ): Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'> {
      return {
        key,
        ctrlKey: opts.ctrlKey ?? false,
        metaKey: opts.metaKey ?? false,
        shiftKey: opts.shiftKey ?? false,
        altKey: opts.altKey ?? false,
      }
    }

    it('setCustomShortcut normalises unspaced "Ctrl+E" to canonical form and the matcher honours it', () => {
      setCustomShortcut('focusSearch', 'Ctrl+E')
      expect(getCustomOverrides()['focusSearch']).toBe('Ctrl + E')
      expect(matchesShortcutBinding(ev('e', { ctrlKey: true }), 'focusSearch')).toBe(true)
      // The old default must no longer fire.
      expect(
        matchesShortcutBinding(ev('f', { ctrlKey: true, shiftKey: true }), 'focusSearch'),
      ).toBe(false)
    })

    it('setting the default chord in a non-canonical format removes the override', () => {
      // inlineCode default is `Ctrl + Shift + K`; typing it as `Ctrl+Shift+K` must be
      // recognised as the default, not stored as a phantom customisation.
      setCustomShortcut('inlineCode', 'Ctrl+Shift+K')
      expect(getCustomOverrides()['inlineCode']).toBeUndefined()
      expect(matchesShortcutBinding(ev('k', { ctrlKey: true, shiftKey: true }), 'inlineCode')).toBe(
        true,
      )
    })

    it.each([
      ['Cmd + K', 'Ctrl + K', 'k'],
      ['Command + K', 'Ctrl + K', 'k'],
      ['Control + E', 'Ctrl + E', 'e'],
      ['Mod + K', 'Ctrl + K', 'k'],
    ])('modifier alias %s normalises to %s and fires', (typed, stored, key) => {
      setCustomShortcut('focusSearch', typed)
      expect(getCustomOverrides()['focusSearch']).toBe(stored)
      expect(matchesShortcutBinding(ev(key, { ctrlKey: true }), 'focusSearch')).toBe(true)
      expect(matchesShortcutBinding(ev(key, { metaKey: true }), 'focusSearch')).toBe(true)
    })

    it('"Meta + K" requires the modifier — plain K must NOT fire (inverted semantics fixed)', () => {
      setCustomShortcut('focusSearch', 'Meta + K')
      expect(getCustomOverrides()['focusSearch']).toBe('Ctrl + K')
      expect(matchesShortcutBinding(ev('k'), 'focusSearch')).toBe(false)
      expect(matchesShortcutBinding(ev('k', { metaKey: true }), 'focusSearch')).toBe(true)
      expect(matchesShortcutBinding(ev('k', { ctrlKey: true }), 'focusSearch')).toBe(true)
    })

    it('separator variants "Ctrl-Shift-E" and "Ctrl Shift E" normalise identically', () => {
      setCustomShortcut('focusSearch', 'Ctrl-Shift-E')
      expect(getCustomOverrides()['focusSearch']).toBe('Ctrl + Shift + E')
      setCustomShortcut('focusSearch', 'Ctrl Shift E')
      expect(getCustomOverrides()['focusSearch']).toBe('Ctrl + Shift + E')
      expect(
        matchesShortcutBinding(ev('E', { ctrlKey: true, shiftKey: true }), 'focusSearch'),
      ).toBe(true)
    })

    it('legacy non-canonical overrides already saved in localStorage are honoured', () => {
      // Saved by a pre-#723 build: the validator accepted these formats but
      // the old matcher could not parse them (dead bindings). The unified
      // parser must bring them back to life without a migration.
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ focusSearch: 'Ctrl+G', paletteOpen: 'Cmd + L' }),
      )
      expect(matchesShortcutBinding(ev('g', { ctrlKey: true }), 'focusSearch')).toBe(true)
      expect(matchesShortcutBinding(ev('l', { metaKey: true }), 'paletteOpen')).toBe(true)
    })

    it('a key that is literally `+` or `-` still round-trips', () => {
      setCustomShortcut('graphZoomIn', 'Ctrl + +')
      expect(getCustomOverrides()['graphZoomIn']).toBe('Ctrl + +')
      expect(
        matchesShortcutBinding(ev('+', { ctrlKey: true, shiftKey: true }), 'graphZoomIn'),
      ).toBe(true)
      setCustomShortcut('graphZoomOut', 'Ctrl--')
      expect(getCustomOverrides()['graphZoomOut']).toBe('Ctrl + -')
      expect(matchesShortcutBinding(ev('-', { ctrlKey: true }), 'graphZoomOut')).toBe(true)
    })

    it.each([
      // The mac modifier glyphs macOS menus show (⌃⇧⌘⌥) — users copy
      // these into the Settings input, so every one must parse as a
      // modifier instead of being silently saved as a dead key token.
      ['⌘ + K', 'Ctrl + K', 'k', { ctrlKey: true }],
      ['⌘K', 'Ctrl + K', 'k', { metaKey: true }],
      ['⌃ + B', 'Ctrl + B', 'b', { ctrlKey: true }],
      ['⌥ + E', 'Alt + E', 'e', { altKey: true }],
      ['⇧ + F3', 'Shift + F3', 'F3', { shiftKey: true }],
      ['⇧⌘K', 'Ctrl + Shift + K', 'k', { ctrlKey: true, shiftKey: true }],
    ] as const)('mac modifier glyph %s normalises to %s and fires', (typed, stored, key, mods) => {
      setCustomShortcut('focusSearch', typed)
      expect(getCustomOverrides()['focusSearch']).toBe(stored)
      expect(matchesShortcutBinding(ev(key, mods), 'focusSearch')).toBe(true)
    })

    it('a bare modifier glyph is rejected as modifier-only, not saved as a key', () => {
      expect(validateBindingInput('⇧')).toBe('modifierOnly')
      expect(validateBindingInput('⌘ + ')).toBe('modifierOnly')
    })

    it('normalisation is a no-op for every catalog default (no phantom overrides)', () => {
      for (const s of DEFAULT_SHORTCUTS) {
        setCustomShortcut(s.id, s.keys)
        expect(
          getCustomOverrides()[s.id],
          `default keys for "${s.id}" must round-trip without creating an override`,
        ).toBeUndefined()
      }
    })

    it('normalizeBinding preserves ` / ` alternatives', () => {
      expect(normalizeBinding('Ctrl+F / Cmd + Shift + F')).toBe('Ctrl + F / Ctrl + Shift + F')
    })

    describe('validateBindingInput (shared with the Settings tab)', () => {
      it('takes empty input, which is no key', () => {
        expect(validateBindingInput('')).toBeNull()
        expect(validateBindingInput('   ')).toBeNull()
      })

      it('rejects modifier-only input in any accepted format', () => {
        expect(validateBindingInput('Ctrl + Shift')).toBe('modifierOnly')
        expect(validateBindingInput('Ctrl+Shift')).toBe('modifierOnly')
        expect(validateBindingInput('Ctrl')).toBe('modifierOnly')
        expect(validateBindingInput('Cmd')).toBe('modifierOnly')
        expect(validateBindingInput('Ctrl +')).toBe('modifierOnly')
      })

      it('accepts everything the matcher can honour', () => {
        expect(validateBindingInput('Ctrl + E')).toBeNull()
        expect(validateBindingInput('Ctrl+E')).toBeNull()
        expect(validateBindingInput('Mod + K')).toBeNull()
        expect(validateBindingInput('?')).toBeNull()
        expect(validateBindingInput('j / k')).toBeNull()
        expect(validateBindingInput('Ctrl + Shift + Arrow Up')).toBeNull()
      })

      it('rejects a modifier-only alternative inside a ` / ` list', () => {
        expect(validateBindingInput('Ctrl + E / Shift')).toBe('modifierOnly')
      })

      // `parseChord` accepts ANY non-empty leftover as the
      // key, so abbreviations the matcher compares literally against
      // `KeyboardEvent.key` (`esc` !== `escape`) used to validate clean and
      // save a dead override, silently costing the action its shortcut.
      describe('unknownKey (#3308)', () => {
        it('#3308: rejects abbreviated / non-existent key names', () => {
          expect(validateBindingInput('Ctrl + Shift + Esc')).toBe('unknownKey')
          expect(validateBindingInput('Cmd + Return')).toBe('unknownKey')
          expect(validateBindingInput('Ctrl + Return')).toBe('unknownKey')
          expect(validateBindingInput('Ctrl + Del')).toBe('unknownKey')
          expect(validateBindingInput('Ctrl + Click')).toBe('unknownKey')
          expect(validateBindingInput('F25')).toBe('unknownKey')
        })

        it('#3308: rejects an unknown key in one ` / ` alternative', () => {
          expect(validateBindingInput('Ctrl + E / Ctrl + Esc')).toBe('unknownKey')
        })

        it('#3308: still accepts every key spelling the matcher honours', () => {
          for (const binding of [
            'Escape',
            'escape',
            'Enter',
            'Tab',
            'Backspace',
            'Delete',
            'Insert',
            'Home',
            'End',
            'Page Up',
            'PageDown',
            'Space',
            'Spacebar',
            'Arrow Up',
            'ArrowUp',
            '↑',
            'Up',
            '←',
            'Left',
            'F1',
            'F12',
            'f24',
            '+',
            '-',
            '/',
            '.',
            '?',
            '@',
            '=',
            '0',
            'Ctrl + Shift + Arrow Right',
            'Alt + ←',
            '+ / =',
            'Enter / n',
            'Ctrl + Y / Ctrl + Shift + Z',
          ]) {
            expect(validateBindingInput(binding), binding).toBeNull()
          }
        })

        it('#3308: every rebindable catalog default still validates clean', () => {
          for (const shortcut of DEFAULT_SHORTCUTS) {
            if (shortcut.rebindable === false || shortcut.keys === '') continue
            expect(validateBindingInput(shortcut.keys), shortcut.id).toBeNull()
          }
        })

        it('#3308: an unknown key is rejected before it can be typed as a chord key', () => {
          // Sanity: the matcher genuinely cannot fire on `Ctrl + Shift + Esc`,
          // which is why validation must reject it.
          setCustomShortcut('toggleTheme', 'Ctrl + Shift + Esc')
          expect(
            matchesShortcutBinding(
              { ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: 'Escape' },
              'toggleTheme',
            ),
          ).toBe(false)
        })
      })
    })
  })

  // ── #724 — formerly hardcoded listeners now consume the config ──────────

  describe('#724 — rebinding is honoured for formerly hardcoded shortcuts', () => {
    function ev(
      key: string,
      opts: Partial<{
        ctrlKey: boolean
        metaKey: boolean
        shiftKey: boolean
        altKey: boolean
      }> = {},
    ): Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'> {
      return {
        key,
        ctrlKey: opts.ctrlKey ?? false,
        metaKey: opts.metaKey ?? false,
        shiftKey: opts.shiftKey ?? false,
        altKey: opts.altKey ?? false,
      }
    }

    it('showShortcuts: default `?` matches regardless of shift, but not with Ctrl/Alt', () => {
      expect(matchesShortcutBinding(ev('?', { shiftKey: true }), 'showShortcuts')).toBe(true)
      expect(matchesShortcutBinding(ev('?'), 'showShortcuts')).toBe(true)
      // Ctrl+Shift+/ produces `?` on US layouts — must NOT fire the default.
      expect(
        matchesShortcutBinding(ev('?', { ctrlKey: true, shiftKey: true }), 'showShortcuts'),
      ).toBe(false)
      expect(matchesShortcutBinding(ev('?', { altKey: true }), 'showShortcuts')).toBe(false)
    })

    it('showShortcuts: rebind fires on the new chord and not on `?`', () => {
      setCustomShortcut('showShortcuts', 'Ctrl + /')
      expect(matchesShortcutBinding(ev('/', { ctrlKey: true }), 'showShortcuts')).toBe(true)
      expect(matchesShortcutBinding(ev('?', { shiftKey: true }), 'showShortcuts')).toBe(false)
    })

    // AltGr layouts present as Ctrl+Alt together. On several
    // non-US layouts `?` is only reachable via AltGr, so the event arrives
    // with ctrlKey && altKey set even though the user pressed no chord. The
    // matcher must treat that pair as a layout shift for unmodified symbol
    // bindings, not as stray Ctrl/Alt modifiers that exclude the match.
    it('showShortcuts: default `?` fires on AltGr layouts (Ctrl+Alt presents the glyph)', () => {
      // AltGr = ctrl+alt together; the layout yields the `?` glyph.
      expect(
        matchesShortcutBinding(ev('?', { ctrlKey: true, altKey: true }), 'showShortcuts'),
      ).toBe(true)
      // …and with shift also held (some layouts), since `?` relaxes shift.
      expect(
        matchesShortcutBinding(
          ev('?', { ctrlKey: true, altKey: true, shiftKey: true }),
          'showShortcuts',
        ),
      ).toBe(true)
    })

    it('showShortcuts: Ctrl-only or Alt-only `?` still does NOT fire (only the AltGr pair)', () => {
      // A lone Ctrl (e.g. real `Ctrl+?` on a layout where `?` is unshifted)
      // is a genuine chord, not AltGr — must not open the sheet.
      expect(matchesShortcutBinding(ev('?', { ctrlKey: true }), 'showShortcuts')).toBe(false)
      expect(matchesShortcutBinding(ev('?', { altKey: true }), 'showShortcuts')).toBe(false)
    })

    it('AltGr relaxation is symbol-only — a letter binding ignores the Ctrl+Alt pair', () => {
      // toggleSidebar is `Ctrl + B` (letter, non-symbol). Ctrl+Alt+B must
      // NOT match it: the AltGr layout-shift relaxation is symbol-key only.
      expect(
        matchesShortcutBinding(ev('b', { ctrlKey: true, altKey: true }), 'toggleSidebar'),
      ).toBe(false)
    })

    it('AltGr relaxation does not weaken a real Ctrl+Alt symbol rebind', () => {
      // If the user deliberately rebinds to `Ctrl + Alt + ?`, that exact
      // chord still matches (parsed.ctrl/alt true → strict path, no AltGr
      // special-casing needed), and a bare `?` does not fire it.
      setCustomShortcut('showShortcuts', 'Ctrl + Alt + ?')
      expect(
        matchesShortcutBinding(ev('?', { ctrlKey: true, altKey: true }), 'showShortcuts'),
      ).toBe(true)
      expect(matchesShortcutBinding(ev('?'), 'showShortcuts')).toBe(false)
    })

    it('toggleSidebar: default Ctrl+B / Cmd+B matches, plain b does not', () => {
      expect(matchesShortcutBinding(ev('b', { ctrlKey: true }), 'toggleSidebar')).toBe(true)
      expect(matchesShortcutBinding(ev('b', { metaKey: true }), 'toggleSidebar')).toBe(true)
      expect(matchesShortcutBinding(ev('b'), 'toggleSidebar')).toBe(false)
    })

    it('toggleSidebar: rebind fires on the new chord and not on Ctrl+B', () => {
      setCustomShortcut('toggleSidebar', 'Ctrl + Shift + L')
      expect(
        matchesShortcutBinding(ev('l', { ctrlKey: true, shiftKey: true }), 'toggleSidebar'),
      ).toBe(true)
      expect(matchesShortcutBinding(ev('b', { ctrlKey: true }), 'toggleSidebar')).toBe(false)
    })

    it('undoLastPageOp: Ctrl+Z fires, Ctrl+Shift+Z does not (redo chord)', () => {
      expect(matchesShortcutBinding(ev('z', { ctrlKey: true }), 'undoLastPageOp')).toBe(true)
      expect(
        matchesShortcutBinding(ev('z', { ctrlKey: true, shiftKey: true }), 'undoLastPageOp'),
      ).toBe(false)
    })

    it('redoLastUndoneOp: both default alternatives fire (Ctrl+Y, Ctrl+Shift+Z)', () => {
      expect(matchesShortcutBinding(ev('y', { ctrlKey: true }), 'redoLastUndoneOp')).toBe(true)
      expect(
        matchesShortcutBinding(ev('z', { ctrlKey: true, shiftKey: true }), 'redoLastUndoneOp'),
      ).toBe(true)
      expect(
        matchesShortcutBinding(ev('Z', { ctrlKey: true, shiftKey: true }), 'redoLastUndoneOp'),
      ).toBe(true)
    })

    it('undo/redo rebinds fire on the new chord and not on the defaults', () => {
      setCustomShortcut('undoLastPageOp', 'Ctrl + Alt + Z')
      expect(
        matchesShortcutBinding(ev('z', { ctrlKey: true, altKey: true }), 'undoLastPageOp'),
      ).toBe(true)
      expect(matchesShortcutBinding(ev('z', { ctrlKey: true }), 'undoLastPageOp')).toBe(false)

      setCustomShortcut('redoLastUndoneOp', 'Ctrl + Alt + Y')
      expect(
        matchesShortcutBinding(ev('y', { ctrlKey: true, altKey: true }), 'redoLastUndoneOp'),
      ).toBe(true)
      expect(matchesShortcutBinding(ev('y', { ctrlKey: true }), 'redoLastUndoneOp')).toBe(false)
    })

    it('findInPageNext / findInPagePrev: F3 and Shift+F3 are disjoint', () => {
      expect(matchesShortcutBinding(ev('F3'), 'findInPageNext')).toBe(true)
      expect(matchesShortcutBinding(ev('F3', { shiftKey: true }), 'findInPageNext')).toBe(false)
      expect(matchesShortcutBinding(ev('F3', { shiftKey: true }), 'findInPagePrev')).toBe(true)
      expect(matchesShortcutBinding(ev('F3'), 'findInPagePrev')).toBe(false)
    })

    it('findInPageNext: rebind fires on the new chord and not on F3', () => {
      setCustomShortcut('findInPageNext', 'Ctrl + G')
      expect(matchesShortcutBinding(ev('g', { ctrlKey: true }), 'findInPageNext')).toBe(true)
      expect(matchesShortcutBinding(ev('F3'), 'findInPageNext')).toBe(false)
    })

    it('selectAllBlocks / clearSelection: defaults fire, rebinds are honoured', () => {
      expect(matchesShortcutBinding(ev('a', { ctrlKey: true }), 'selectAllBlocks')).toBe(true)
      expect(matchesShortcutBinding(ev('Escape'), 'clearSelection')).toBe(true)
      expect(matchesShortcutBinding(ev('Escape', { ctrlKey: true }), 'clearSelection')).toBe(false)

      setCustomShortcut('selectAllBlocks', 'Ctrl + Shift + A')
      expect(
        matchesShortcutBinding(ev('a', { ctrlKey: true, shiftKey: true }), 'selectAllBlocks'),
      ).toBe(true)
      expect(matchesShortcutBinding(ev('a', { ctrlKey: true }), 'selectAllBlocks')).toBe(false)
    })

    it('cycleTaskState / collapseExpand: defaults fire, rebinds are honoured', () => {
      expect(matchesShortcutBinding(ev('Enter', { ctrlKey: true }), 'cycleTaskState')).toBe(true)
      expect(matchesShortcutBinding(ev('.', { metaKey: true }), 'collapseExpand')).toBe(true)

      setCustomShortcut('cycleTaskState', 'Alt + Enter')
      expect(matchesShortcutBinding(ev('Enter', { altKey: true }), 'cycleTaskState')).toBe(true)
      expect(matchesShortcutBinding(ev('Enter', { ctrlKey: true }), 'cycleTaskState')).toBe(false)
    })

    it('moveBlockUp: spelled-out `Arrow Up` key names match real ArrowUp events', () => {
      // The catalog stores `Ctrl + Shift + Arrow Up` — `normalizeKey` must
      // collapse the internal space so it equals `KeyboardEvent.key === 'ArrowUp'`.
      expect(
        matchesShortcutBinding(ev('ArrowUp', { ctrlKey: true, shiftKey: true }), 'moveBlockUp'),
      ).toBe(true)
      // Without the modifiers, no match.
      expect(matchesShortcutBinding(ev('ArrowUp'), 'moveBlockUp')).toBe(false)
    })

    it('moveBlockUp: rebind fires on the new chord and not on the default', () => {
      setCustomShortcut('moveBlockUp', 'Alt + Arrow Up')
      expect(matchesShortcutBinding(ev('ArrowUp', { altKey: true }), 'moveBlockUp')).toBe(true)
      expect(
        matchesShortcutBinding(ev('ArrowUp', { ctrlKey: true, shiftKey: true }), 'moveBlockUp'),
      ).toBe(false)
    })

    it('histRevertSelected: Enter fires by default; rebind is honoured', () => {
      expect(matchesShortcutBinding(ev('Enter'), 'histRevertSelected')).toBe(true)
      setCustomShortcut('histRevertSelected', 'r')
      expect(matchesShortcutBinding(ev('r'), 'histRevertSelected')).toBe(true)
      expect(matchesShortcutBinding(ev('Enter'), 'histRevertSelected')).toBe(false)
    })

    // ── Graph zoom — plain symbol/digit keys, no modifier ──────────
    // `graphZoomIn = '+ / =', graphZoomOut = '-', graphZoomReset = '0'`. These
    // are the catalog bindings the keyboard zoom handler resolves; the matcher
    // must accept both `+` and `=` for zoom-in (the `/` alternative) and treat
    // the `+` symbol's Shift as don't-care (US `Shift+= → +`).
    it('graphZoomIn: both `+` and `=` fire (the `+ / =` alternative), with or without Shift', () => {
      expect(matchesShortcutBinding(ev('+'), 'graphZoomIn')).toBe(true)
      expect(matchesShortcutBinding(ev('='), 'graphZoomIn')).toBe(true)
      // `+` is Shift+= on US layouts — Shift is relaxed for the symbol binding.
      expect(matchesShortcutBinding(ev('+', { shiftKey: true }), 'graphZoomIn')).toBe(true)
      // A genuine modifier chord is NOT the unmodified zoom key.
      expect(matchesShortcutBinding(ev('+', { ctrlKey: true }), 'graphZoomIn')).toBe(false)
    })

    it('graphZoomOut: `-` fires; graphZoomReset: `0` fires; they are disjoint', () => {
      expect(matchesShortcutBinding(ev('-'), 'graphZoomOut')).toBe(true)
      expect(matchesShortcutBinding(ev('0'), 'graphZoomReset')).toBe(true)
      // Cross-checks: `-` is not reset, `0` is not zoom-out, `+` is not either.
      expect(matchesShortcutBinding(ev('-'), 'graphZoomReset')).toBe(false)
      expect(matchesShortcutBinding(ev('0'), 'graphZoomOut')).toBe(false)
      expect(matchesShortcutBinding(ev('+'), 'graphZoomOut')).toBe(false)
    })

    // ── Priority chords — Ctrl+Shift+1..3 ─────────────────────────
    it.each([
      ['priority1', '1'],
      ['priority2', '2'],
      ['priority3', '3'],
    ] as const)('%s resolves from Ctrl+Shift+%s and nothing weaker', (id, digit) => {
      expect(matchesShortcutBinding(ev(digit, { ctrlKey: true, shiftKey: true }), id)).toBe(true)
      // Ctrl alone (the heading/space chord) must NOT fire a priority binding.
      expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), id)).toBe(false)
      // Plain digit must not fire it either.
      expect(matchesShortcutBinding(ev(digit), id)).toBe(false)
    })

    // ── switchSpace1..9 — parametrize all nine, only Alt+N fires ──
    it.each([1, 2, 3, 4, 5, 6, 7, 8, 9] as const)(
      'switchSpace%i resolves from Alt+N but not Ctrl+N or the bare digit',
      (n) => {
        const digit = String(n)
        const id = `switchSpace${n}`
        expect(matchesShortcutBinding(ev(digit, { altKey: true }), id)).toBe(true)
        expect(matchesShortcutBinding(ev(digit), id)).toBe(false)
        // Ctrl+N selects a tab; Ctrl+Alt+N is a heading.
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), id)).toBe(false)
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true, altKey: true }), id)).toBe(false)
      },
    )

    // ── selectTab1..8 + selectLastTab — Ctrl+N, as in Obsidian ──────────
    it.each([1, 2, 3, 4, 5, 6, 7, 8] as const)(
      'selectTab%i resolves from Ctrl+N and Cmd+N only',
      (n) => {
        const digit = String(n)
        const id = `selectTab${n}`
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), id)).toBe(true)
        expect(matchesShortcutBinding(ev(digit, { metaKey: true }), id)).toBe(true)
        expect(matchesShortcutBinding(ev(digit, { altKey: true }), id)).toBe(false)
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true, shiftKey: true }), id)).toBe(false)
      },
    )

    // Obsidian's chords (slice 1), each beside the one it must not be mistaken for.
    it.each([
      ['togglePageMode', 'e', { ctrlKey: true }],
      ['togglePageMode', 'm', { ctrlKey: true, shiftKey: true }],
      ['cycleTaskState', 'l', { ctrlKey: true }],
      ['cycleTaskState', 'Enter', { ctrlKey: true }],
      ['reopenClosedTab', 't', { ctrlKey: true, shiftKey: true }],
      ['quickSwitcher', 'o', { ctrlKey: true }],
      ['commandPalette', 'p', { metaKey: true }],
      ['navigateBack', 'ArrowLeft', { ctrlKey: true, altKey: true }],
      ['navigateForward', 'ArrowRight', { ctrlKey: true, altKey: true }],
    ] as const)('%s resolves from %s with its modifiers', (id, key, opts) => {
      expect(matchesShortcutBinding(ev(key, opts), id)).toBe(true)
    })

    it.each([
      ['inlineCode', 'e', { ctrlKey: true }],
      ['turnIntoBlock', 't', { ctrlKey: true, shiftKey: true }],
      ['commandPalette', 'p', { ctrlKey: true, shiftKey: true }],
      ['navigateBack', 'ArrowLeft', { altKey: true }],
      ['openInNewTab', 't', { ctrlKey: true, shiftKey: true }],
    ] as const)('%s does not resolve from %s with those modifiers', (id, key, opts) => {
      expect(matchesShortcutBinding(ev(key, opts), id)).toBe(false)
    })

    it('selectLastTab resolves from Ctrl+9', () => {
      expect(matchesShortcutBinding(ev('9', { ctrlKey: true }), 'selectLastTab')).toBe(true)
      expect(matchesShortcutBinding(ev('9', { altKey: true }), 'selectLastTab')).toBe(false)
    })

    // macOS's Option turns Option+1 into `key: '¡'`; the digit-row key still names the chord.
    it('Option+digit on macOS (key ¡, code Digit1) resolves switchSpace1', () => {
      expect(
        matchesShortcutBinding({ ...ev('¡', { altKey: true }), code: 'Digit1' }, 'switchSpace1'),
      ).toBe(true)
    })

    // German AltGr+2 types `²` as Ctrl+Alt+2: a character, not the heading chord.
    it('AltGr+2 typing ² (Ctrl+Alt, code Digit2) does not resolve heading2', () => {
      expect(
        matchesShortcutBinding(
          { ...ev('²', { ctrlKey: true, altKey: true }), code: 'Digit2' },
          'heading2',
        ),
      ).toBe(false)
    })

    // ── heading1..6 (moved off Ctrl+N by #2679) ────────────────────
    it.each([1, 2, 3, 4, 5, 6] as const)(
      'heading%i resolves from Ctrl+Alt+%i but not the bare digit / Shift chord',
      (n) => {
        const digit = String(n)
        const id = `heading${n}`
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true, altKey: true }), id)).toBe(true)
        expect(matchesShortcutBinding(ev(digit), id)).toBe(false)
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true, shiftKey: true }), id)).toBe(false)
        // The bare Ctrl+N (no Alt) chord must not resolve heading{n}.
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), id)).toBe(false)
      },
    )

    // ── heading, tab and space digit chords are disjoint ──────────
    it.each([1, 2, 3, 4, 5, 6] as const)(
      'Ctrl+%i selects a tab only; Ctrl+Alt+N is the heading, Alt+N the space',
      (n) => {
        const digit = String(n)
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), `selectTab${n}`)).toBe(true)
        expect(matchesShortcutBinding(ev(digit, { ctrlKey: true }), `heading${n}`)).toBe(false)
        expect(
          matchesShortcutBinding(ev(digit, { ctrlKey: true, altKey: true }), `heading${n}`),
        ).toBe(true)
        expect(
          matchesShortcutBinding(ev(digit, { ctrlKey: true, altKey: true }), `selectTab${n}`),
        ).toBe(false)
        expect(matchesShortcutBinding(ev(digit, { altKey: true }), `heading${n}`)).toBe(false)
      },
    )

    it('Ctrl+K resolves to BOTH paletteOpen and linkPopover (collision is handler-gated)', () => {
      expect(matchesShortcutBinding(ev('k', { ctrlKey: true }), 'paletteOpen')).toBe(true)
      expect(matchesShortcutBinding(ev('k', { ctrlKey: true }), 'linkPopover')).toBe(true)
      // Cmd+K (macOS) resolves the same way; plain k fires neither.
      expect(matchesShortcutBinding(ev('k', { metaKey: true }), 'paletteOpen')).toBe(true)
      expect(matchesShortcutBinding(ev('k'), 'paletteOpen')).toBe(false)
      expect(matchesShortcutBinding(ev('k'), 'linkPopover')).toBe(false)
    })

    // ── strikethrough — primary chord ──────────────────────────────
    it('strikethrough: the catalog binding matches S, not the former X chord', () => {
      expect(
        matchesShortcutBinding(ev('s', { ctrlKey: true, shiftKey: true }), 'strikethrough'),
      ).toBe(true)
      expect(
        matchesShortcutBinding(ev('x', { ctrlKey: true, shiftKey: true }), 'strikethrough'),
      ).toBe(false)
    })
  })
})

describe('isTabKey', () => {
  it('is true for Tab, Shift+Tab, and Shift+Tab as WebKitGTK reports it', () => {
    expect(isTabKey({ key: 'Tab', code: 'Tab' })).toBe(true)
    expect(isTabKey({ key: 'Tab' })).toBe(true)
    expect(isTabKey({ key: 'Unidentified', code: 'Tab' })).toBe(true)
  })

  it('is false for any other key, identified or not', () => {
    expect(isTabKey({ key: 'Unidentified', code: 'KeyA' })).toBe(false)
    expect(isTabKey({ key: 'Unidentified' })).toBe(false)
    expect(isTabKey({ key: 'a', code: 'Tab' })).toBe(false)
  })
})

// Obsidian parity, slice 2: following a link from the keyboard.
describe('link shortcuts', () => {
  const ev = (key: string, opts: Partial<KeyboardEvent> = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...opts,
  })

  it('followLink is Alt + Enter at a link, rebindable, and in the English catalog', () => {
    const s = DEFAULT_SHORTCUTS.find((sc) => sc.id === 'followLink')
    expect(s).toEqual({
      id: 'followLink',
      keys: 'Alt + Enter',
      category: 'keyboard.category.navigation',
      description: 'keyboard.followLink',
      condition: 'keyboard.condition.atLink',
    })
    expect(i18n.t('keyboard.followLink')).toBe('Follow the link')
    expect(i18n.t('keyboard.condition.atLink')).toBe('At a page link or block reference')
  })

  it('followLink resolves from Alt+Enter only, and its chord binds nothing else', () => {
    expect(matchesShortcutBinding(ev('Enter', { altKey: true }), 'followLink')).toBe(true)
    expect(matchesShortcutBinding(ev('Enter'), 'followLink')).toBe(false)
    expect(matchesShortcutBinding(ev('Enter', { ctrlKey: true }), 'followLink')).toBe(false)
    expect(
      matchesShortcutBinding(ev('Enter', { altKey: true, shiftKey: true }), 'followLink'),
    ).toBe(false)
    expect(DEFAULT_SHORTCUTS.filter((sc) => sc.keys === 'Alt + Enter').map((sc) => sc.id)).toEqual([
      'followLink',
    ])
    expect(findConflicts()).toHaveLength(0)
  })
})
