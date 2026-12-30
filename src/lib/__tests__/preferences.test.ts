/**
 * Tests for the preferences registry (`src/lib/preferences.ts`): the pure
 * `effectiveKey` / `readPreference` / `writePreference` helpers and the
 * `usePreference` hook.
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { logger } from '@/lib/logger'
import {
  type LocalGraphPreference,
  type PreferenceDefinition,
  effectiveKey,
  hasPreference,
  imageCollapseKey,
  pruneImageCollapse,
  PREFERENCES,
  readPreference,
  removePreference,
  usePreference,
  writePreference,
} from '@/lib/preferences'

type Flavor = 'a' | 'b' | 'c'
const ALL: ReadonlyArray<Flavor> = ['a', 'b', 'c']

function parseFlavor(raw: string): Flavor {
  if ((ALL as readonly string[]).includes(raw)) return raw as Flavor
  throw new Error(`invalid flavor: ${raw}`)
}

const DEVICE_DEF: PreferenceDefinition<Flavor> = {
  key: 'test-flavor',
  scope: 'device',
  version: 1,
  defaultValue: 'a',
  parse: parseFlavor,
  serialize: (v) => v,
}

const SPACE_DEF: PreferenceDefinition<Flavor> = {
  key: 'test-space-flavor',
  scope: 'space',
  version: 1,
  defaultValue: 'a',
  parse: parseFlavor,
  serialize: (v) => v,
}

const PAGE_DEF: PreferenceDefinition<Flavor> = {
  key: 'test-page-flavor',
  scope: 'page',
  version: 1,
  defaultValue: 'a',
  parse: parseFlavor,
  serialize: (v) => v,
}

const ARR_DEF: PreferenceDefinition<string[]> = {
  key: 'test-arr',
  scope: 'device',
  version: 1,
  defaultValue: [],
  parse: (raw) => JSON.parse(raw) as string[],
  serialize: (value) => JSON.stringify(value),
}

const OBJ_DEF: PreferenceDefinition<Record<string, string>> = {
  key: 'test-obj',
  scope: 'device',
  version: 1,
  defaultValue: {},
  parse: (raw) => JSON.parse(raw) as Record<string, string>,
  serialize: (value) => JSON.stringify(value),
}

// Legacy raw values `x`/`y` migrate to `b`; `drop` discards → default.
const MIGRATE_DEF: PreferenceDefinition<Flavor> = {
  key: 'test-migrate-flavor',
  scope: 'device',
  version: 2,
  defaultValue: 'a',
  parse: parseFlavor,
  serialize: (v) => v,
  migrate: (raw) => {
    if (raw === 'x' || raw === 'y') return 'b'
    if (raw === 'drop') return null
    return raw
  },
}

beforeEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('effectiveKey', () => {
  it('device scope returns the bare key', () => {
    expect(effectiveKey(DEVICE_DEF)).toBe('test-flavor')
    // spaceId is ignored for device scope.
    expect(effectiveKey(DEVICE_DEF, 'space-123')).toBe('test-flavor')
  })

  it('space scope returns `${key}:${spaceId}`', () => {
    expect(effectiveKey(SPACE_DEF, 'space-123')).toBe('test-space-flavor:space-123')
  })

  it('space scope without spaceId warns and falls back to the bare key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    expect(effectiveKey(SPACE_DEF)).toBe('test-space-flavor')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('readPreference / writePreference', () => {
  it('round-trips a device-scoped value', () => {
    writePreference(DEVICE_DEF, 'c')
    expect(localStorage.getItem('test-flavor')).toBe('c')
    expect(readPreference(DEVICE_DEF)).toBe('c')
  })

  it('returns the default when nothing is stored', () => {
    expect(readPreference(DEVICE_DEF)).toBe('a')
  })

  it('round-trips a space-scoped value under the namespaced key', () => {
    writePreference(SPACE_DEF, 'b', 'space-xyz')
    expect(localStorage.getItem('test-space-flavor:space-xyz')).toBe('b')
    expect(readPreference(SPACE_DEF, 'space-xyz')).toBe('b')
    // A different space does not see it.
    expect(readPreference(SPACE_DEF, 'other-space')).toBe('a')
  })

  it('falls back to default on an invalid stored value', () => {
    localStorage.setItem('test-flavor', 'not-a-flavor')
    expect(readPreference(DEVICE_DEF)).toBe('a')
  })

  it('runs migrate on read and transforms a legacy raw value', () => {
    localStorage.setItem('test-migrate-flavor', 'x')
    expect(readPreference(MIGRATE_DEF)).toBe('b')
  })

  it('runs migrate on read and discards (→ default) when migrate returns null', () => {
    localStorage.setItem('test-migrate-flavor', 'drop')
    expect(readPreference(MIGRATE_DEF)).toBe('a')
  })

  it('swallows a write throw and warns', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    try {
      expect(() => writePreference(DEVICE_DEF, 'c')).not.toThrow()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      setItem.mockRestore()
    }
  })

  it('swallows a read throw and warns', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const getItem = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    try {
      expect(readPreference(DEVICE_DEF)).toBe('a')
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      getItem.mockRestore()
    }
  })
})

describe('usePreference', () => {
  it('defaults when nothing is stored', () => {
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    expect(result.current[0]).toBe('a')
  })

  it('reads a persisted bare value on mount', () => {
    localStorage.setItem('test-flavor', 'c')
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    expect(result.current[0]).toBe('c')
  })

  it('persists updates as a bare string', () => {
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    act(() => result.current[1]('b'))
    expect(result.current[0]).toBe('b')
    expect(localStorage.getItem('test-flavor')).toBe('b')
  })

  it('applies migrate on the initial read', () => {
    localStorage.setItem('test-migrate-flavor', 'y')
    const { result } = renderHook(() => usePreference(MIGRATE_DEF))
    expect(result.current[0]).toBe('b')
  })

  it('falls back to default on an invalid stored value', () => {
    localStorage.setItem('test-flavor', 'zzz')
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    expect(result.current[0]).toBe('a')
  })

  it('persists across remount', () => {
    const first = renderHook(() => usePreference(DEVICE_DEF))
    act(() => first.result.current[1]('c'))
    first.unmount()

    const second = renderHook(() => usePreference(DEVICE_DEF))
    expect(second.result.current[0]).toBe('c')
  })

  it('namespaces a space-scoped preference by spaceId', () => {
    const { result } = renderHook(() => usePreference(SPACE_DEF, 'space-42'))
    act(() => result.current[1]('b'))
    expect(localStorage.getItem('test-space-flavor:space-42')).toBe('b')
  })
})

describe('page scope', () => {
  it('effectiveKey returns `${key}:${pageKey}`, same computation as space scope', () => {
    expect(effectiveKey(PAGE_DEF, 'page-123')).toBe('test-page-flavor:page-123')
  })

  it('page scope without a pageKey warns and falls back to the bare key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    expect(effectiveKey(PAGE_DEF)).toBe('test-page-flavor')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('round-trips a page-scoped value under the namespaced key, partitioned per page', () => {
    writePreference(PAGE_DEF, 'b', 'page-a')
    writePreference(PAGE_DEF, 'c', 'page-b')
    expect(localStorage.getItem('test-page-flavor:page-a')).toBe('b')
    expect(readPreference(PAGE_DEF, 'page-a')).toBe('b')
    expect(readPreference(PAGE_DEF, 'page-b')).toBe('c')
    // A different page does not see it.
    expect(readPreference(PAGE_DEF, 'page-c')).toBe('a')
  })
})

describe('mutation safety (cloneDefault)', () => {
  it('does not let a caller mutate the shared default in place across calls (array default)', () => {
    const first = readPreference(ARR_DEF)
    first.push('mutated')
    expect(readPreference(ARR_DEF)).toEqual([])
  })

  it('does not let a caller mutate the shared default in place across calls (object default)', () => {
    const first = readPreference(OBJ_DEF)
    first['x'] = 'mutated'
    expect(readPreference(OBJ_DEF)).toEqual({})
  })
})

describe('hasPreference', () => {
  it('is false when the key was never stored', () => {
    expect(hasPreference(DEVICE_DEF)).toBe(false)
  })

  it('is true once written, even when the value equals the default', () => {
    writePreference(DEVICE_DEF, 'a')
    expect(hasPreference(DEVICE_DEF)).toBe(true)
  })

  it('is true even when the stored value fails to parse (distinct from readPreference)', () => {
    localStorage.setItem('test-flavor', 'not-a-flavor')
    expect(hasPreference(DEVICE_DEF)).toBe(true)
    expect(readPreference(DEVICE_DEF)).toBe('a')
  })

  it('distinguishes "never stored" from "stored empty" for a keyed (space/page) preference', () => {
    expect(hasPreference(SPACE_DEF, 'space-a')).toBe(false)
    writePreference(SPACE_DEF, 'a', 'space-a')
    expect(hasPreference(SPACE_DEF, 'space-a')).toBe(true)
    expect(hasPreference(SPACE_DEF, 'space-b')).toBe(false)
  })

  it('a read error degrades to false instead of throwing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const getItem = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    try {
      expect(() => hasPreference(DEVICE_DEF)).not.toThrow()
      expect(hasPreference(DEVICE_DEF)).toBe(false)
      expect(warn).toHaveBeenCalled()
    } finally {
      getItem.mockRestore()
    }
  })
})

describe('removePreference', () => {
  it('clears a device-scoped stored value so a later read returns the default', () => {
    writePreference(DEVICE_DEF, 'c')
    removePreference(DEVICE_DEF)
    expect(localStorage.getItem('test-flavor')).toBeNull()
    expect(readPreference(DEVICE_DEF)).toBe('a')
  })

  it('clears only the targeted key/spaceId pair for a keyed preference', () => {
    writePreference(SPACE_DEF, 'b', 'space-a')
    writePreference(SPACE_DEF, 'c', 'space-b')
    removePreference(SPACE_DEF, 'space-a')
    expect(readPreference(SPACE_DEF, 'space-a')).toBe('a')
    expect(readPreference(SPACE_DEF, 'space-b')).toBe('c')
  })

  it('a write-side error is swallowed instead of throwing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const removeItem = vi.spyOn(window.localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    try {
      expect(() => removePreference(DEVICE_DEF)).not.toThrow()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      removeItem.mockRestore()
    }
  })
})

describe('registry write broadcast (#2666)', () => {
  it('writePreference updates a mounted usePreference hook on the same key (lib-writer sync)', () => {
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    expect(result.current[0]).toBe('a')

    // Non-hook write — the path lib writers like saved-pages-views.ts use.
    act(() => {
      writePreference(DEVICE_DEF, 'c')
    })
    expect(result.current[0]).toBe('c')
  })

  it('removePreference resets a mounted usePreference hook to the default', () => {
    writePreference(DEVICE_DEF, 'b')
    const { result } = renderHook(() => usePreference(DEVICE_DEF))
    expect(result.current[0]).toBe('b')

    act(() => {
      removePreference(DEVICE_DEF)
    })
    expect(result.current[0]).toBe('a')
  })

  it('writePreference dispatches a fully populated synthetic StorageEvent after the write', () => {
    writePreference(DEVICE_DEF, 'b')
    const events: StorageEvent[] = []
    const listener = (e: StorageEvent) => {
      // Listeners must observe the already-written value (write-before-broadcast).
      expect(localStorage.getItem('test-flavor')).toBe('c')
      events.push(e)
    }
    window.addEventListener('storage', listener)
    try {
      writePreference(DEVICE_DEF, 'c')
    } finally {
      window.removeEventListener('storage', listener)
    }
    expect(events).toHaveLength(1)
    const e = events[0]
    if (!e) throw new Error('no StorageEvent dispatched')
    expect(e.key).toBe('test-flavor')
    expect(e.oldValue).toBe('b')
    expect(e.newValue).toBe('c')
    expect(e.storageArea).toBe(window.localStorage)
  })

  it('a failed write does not broadcast', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    const events: StorageEvent[] = []
    const listener = (e: StorageEvent) => events.push(e)
    window.addEventListener('storage', listener)
    try {
      writePreference(DEVICE_DEF, 'c')
    } finally {
      window.removeEventListener('storage', listener)
      setItem.mockRestore()
    }
    expect(events).toHaveLength(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('space-scoped broadcasts carry the effective (namespaced) key', () => {
    const { result } = renderHook(() => usePreference(SPACE_DEF, 'space-1'))
    // A write to a DIFFERENT space must not leak into this instance.
    act(() => {
      writePreference(SPACE_DEF, 'c', 'space-2')
    })
    expect(result.current[0]).toBe('a')
    // A write to the SAME space syncs.
    act(() => {
      writePreference(SPACE_DEF, 'b', 'space-1')
    })
    expect(result.current[0]).toBe('b')
  })
})

describe('representative real preferences (#2466 migration)', () => {
  it('starredPages defaults to an empty array and drops non-string entries', () => {
    expect(readPreference(PREFERENCES.starredPages)).toEqual([])
    localStorage.setItem(PREFERENCES.starredPages.key, JSON.stringify(['P1', 42, null, 'P2']))
    expect(readPreference(PREFERENCES.starredPages)).toEqual(['P1', 'P2'])
  })

  // Both definitions used the bare generic `jsonParse<string[]>`
  // (`JSON.parse(raw) as string[]`, no shape check). Mirrors the
  // `starredPages` assertion above.
  it('blockCollapse and blockCollapseLegacy drop non-string entries instead of casting them through', () => {
    localStorage.setItem('collapsed_ids:page-1', JSON.stringify(['b1', 42, null, 'b2']))
    localStorage.setItem('collapsed_ids', JSON.stringify(['legacy-1', { bogus: true }]))
    expect(readPreference(PREFERENCES.blockCollapse, 'page-1')).toEqual(['b1', 'b2'])
    expect(readPreference(PREFERENCES.blockCollapseLegacy)).toEqual(['legacy-1'])
  })

  it('blockCollapse (page-scoped) and blockCollapseLegacy (device-scoped) never collide despite sharing a base key', () => {
    writePreference(PREFERENCES.blockCollapse, ['b1'], 'page-1')
    writePreference(PREFERENCES.blockCollapseLegacy, ['legacy-1'])
    expect(localStorage.getItem('collapsed_ids:page-1')).toBe('["b1"]')
    expect(localStorage.getItem('collapsed_ids')).toBe('["legacy-1"]')
    expect(readPreference(PREFERENCES.blockCollapse, 'page-1')).toEqual(['b1'])
    expect(readPreference(PREFERENCES.blockCollapseLegacy)).toEqual(['legacy-1'])
  })

  it('recentCommandsPalette and recentCommandsSlash partition by distinct key prefixes for the same space', () => {
    const entry = { id: 'go-settings', runAt: '2026-01-01T00:00:00.000Z' }
    writePreference(PREFERENCES.recentCommandsPalette, [entry], 'space-1')
    expect(readPreference(PREFERENCES.recentCommandsSlash, 'space-1')).toEqual([])
    expect(readPreference(PREFERENCES.recentCommandsPalette, 'space-1')).toEqual([entry])
    expect(localStorage.getItem('recent_commands:space-1')).toBe(JSON.stringify([entry]))
  })

  it('pathHistory and recentSearches are space-keyed under their pre-registry key shapes', () => {
    writePreference(PREFERENCES.pathHistory, ['*.md'], 'space-1')
    writePreference(PREFERENCES.recentSearches, ['todo'], 'space-1')
    expect(localStorage.getItem('agaric:pathHistory:v1:space-1')).toBe('["*.md"]')
    expect(localStorage.getItem('recent_searches:space-1')).toBe('["todo"]')
  })
})

/**
 * `image_collapsed` used to store each `src` verbatim, and
 * `isValidImageSrc` accepts `data:`, so folding one pasted screenshot wrote
 * megabytes into a ~5 MB origin quota. `writePreference` swallows the
 * resulting `QuotaExceededError`, so the damage was every OTHER preference in
 * the app silently ceasing to persist.
 */
describe('imageCollapse (#4864)', () => {
  /** A pasted screenshot: a `data:` src thousands of times longer than a digest. */
  const HUGE_DATA_SRC = `data:image/png;base64,${'A'.repeat(100_000)}`

  it('keys an image by a bounded digest, however large its src', () => {
    expect(imageCollapseKey(HUGE_DATA_SRC).length).toBeLessThan(20)
  })

  it('gives one src one stable key and two srcs two keys', () => {
    expect(imageCollapseKey('/c.png')).toBe(imageCollapseKey('/c.png'))
    expect(imageCollapseKey('/c.png')).not.toBe(imageCollapseKey('/d.png'))
    // Two screenshots share a long `data:image/png;base64,` prefix and differ
    // deep inside the payload; a truncating key would collide here.
    expect(imageCollapseKey(`${HUGE_DATA_SRC}x`)).not.toBe(imageCollapseKey(`${HUGE_DATA_SRC}y`))
  })

  it('stores nothing longer than a digest when an image is folded', () => {
    writePreference(PREFERENCES.imageCollapse, [imageCollapseKey(HUGE_DATA_SRC)])
    expect(localStorage.getItem('image_collapsed')?.length).toBeLessThan(100)
  })

  it('drops v1 raw-src entries and keeps digest entries', () => {
    localStorage.setItem(
      'image_collapsed',
      JSON.stringify([HUGE_DATA_SRC, '/c.png', imageCollapseKey('/d.png')]),
    )
    expect(readPreference(PREFERENCES.imageCollapse)).toEqual([imageCollapseKey('/d.png')])
  })

  // The v1 megabytes stay in storage — still filling the quota, still
  // stopping every other preference from persisting — until something writes
  // the key back. `migrate` alone only prunes the value in memory.
  it('pruneImageCollapse frees the quota the v1 entries hold', () => {
    localStorage.setItem('image_collapsed', JSON.stringify([HUGE_DATA_SRC]))
    pruneImageCollapse()
    expect(localStorage.getItem('image_collapsed')).toBe('[]')
  })

  it('pruneImageCollapse leaves a vault that never folded an image alone', () => {
    pruneImageCollapse()
    expect(localStorage.getItem('image_collapsed')).toBeNull()
  })

  it('pruneImageCollapse keeps the digests it finds', () => {
    const keys = [imageCollapseKey('/c.png')]
    localStorage.setItem('image_collapsed', JSON.stringify(keys))
    pruneImageCollapse()
    expect(localStorage.getItem('image_collapsed')).toBe(JSON.stringify(keys))
  })

  // `migrate` runs on EVERY read, not only the first one after the bump, so a
  // discard that cannot tell the two formats apart would erase each fold as
  // soon as it was written.
  it('reads back a value it just wrote', () => {
    const keys = [imageCollapseKey('/c.png'), imageCollapseKey(HUGE_DATA_SRC)]
    writePreference(PREFERENCES.imageCollapse, keys)
    expect(readPreference(PREFERENCES.imageCollapse)).toEqual(keys)
  })
})

// The graph reopens in the local mode it was left in, per space.
describe('graphLocal', () => {
  it('round-trips mode and depth under the per-space key', () => {
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: true, hops: 1 },
      'SPACE_A',
    )
    expect(localStorage.getItem('agaric:graph-local:SPACE_A')).toBe('{"active":true,"hops":1}')
    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_A')).toEqual({ active: true, hops: 1 })
    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_B')).toEqual({ active: false, hops: 2 })
  })

  it.each([
    ['a depth the control does not offer', '{"active":true,"hops":7}'],
    ['a non-boolean mode', '{"active":"yes","hops":1}'],
    ['a non-object', '[true,1]'],
    ['null', 'null'],
  ])('reads %s as off at the default depth', (_label, raw) => {
    localStorage.setItem('agaric:graph-local:SPACE_A', raw)
    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_A')).toEqual({ active: false, hops: 2 })
  })
})

describe('a choice kept on this device', () => {
  const choice =
    <T>(pref: PreferenceDefinition<T>, start: T, other: T) =>
    (key: string) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      onTestFinished(() => warn.mockRestore())
      expect(readPreference(pref)).toBe(start)
      for (const value of [other, start]) {
        writePreference(pref, value)
        expect(localStorage.getItem(key)).toBe(String(value))
        expect(readPreference(pref)).toBe(value)
      }
      // A preference of a space or a page warns when read without its id.
      expect(warn).not.toHaveBeenCalled()
      localStorage.setItem(key, 'no longer offered')
      expect(readPreference(pref)).toBe(start)
    }

  // The keys are spelled out: under another one, what the user chose is lost.
  it.each([
    ['agaric:sidebarOpen', choice(PREFERENCES.sidebarOpen, true, false)],
    ['tag-fields-collapsed', choice(PREFERENCES.tagFieldsCollapsed, true, false)],
    ['agaric:keep-running-explained', choice(PREFERENCES.keepRunningExplained, false, true)],
    ['agaric:look', choice(PREFERENCES.look, 'default', 'spore')],
    ['agaric:last-light-theme', choice(PREFERENCES.lastLightTheme, 'light', 'solarized-light')],
    ['agaric:last-dark-theme', choice(PREFERENCES.lastDarkTheme, 'dark', 'dracula')],
    ['agaric:note-font', choice(PREFERENCES.noteFont, 'default', 'literata')],
    ['agaric:accent', choice(PREFERENCES.accent, 'default', 'accent-rose')],
    ['agaric:agenda:groupBy', choice(PREFERENCES.agendaGroupBy, 'date', 'none')],
    ['agaric:agenda:sortBy', choice(PREFERENCES.agendaSortBy, 'priority', 'page')],
    ['agaric:agenda:oldDefaultDropped', choice(PREFERENCES.agendaOldDefaultDropped, false, true)],
    ['agaric:tags:sort', choice(PREFERENCES.tagSort, 'name', 'use')],
  ])('%s starts as it should, and is read back as it was left', (key, check) => check(key))
})

describe('debugMode', () => {
  it('reads and writes the persist envelope already on disk', () => {
    const envelope = JSON.stringify({ state: { debugMode: true }, version: 1 })
    localStorage.setItem('agaric:debug', envelope)
    expect(readPreference(PREFERENCES.debugMode)).toBe(true)

    writePreference(PREFERENCES.debugMode, false)
    expect(localStorage.getItem('agaric:debug')).toBe(
      JSON.stringify({ state: { debugMode: false }, version: 1 }),
    )
    writePreference(PREFERENCES.debugMode, true)
    expect(localStorage.getItem('agaric:debug')).toBe(envelope)
  })

  it.each([['true'], ['{"state":{}}'], ['{"state":{"debugMode":"yes"}}'], ['null']])(
    'reads %s as off',
    (raw) => {
      localStorage.setItem('agaric:debug', raw)
      expect(readPreference(PREFERENCES.debugMode)).toBe(false)
    },
  )
})

describe('PREFERENCES.editMode (#5691)', () => {
  it('is blocks until page is chosen, and reads back what was chosen', () => {
    expect(readPreference(PREFERENCES.editMode)).toBe('blocks')

    writePreference(PREFERENCES.editMode, 'page')

    expect(localStorage.getItem('agaric-edit-mode')).toBe('page')
    expect(readPreference(PREFERENCES.editMode)).toBe('page')
  })

  it('reads anything else on disk as blocks', () => {
    localStorage.setItem('agaric-edit-mode', 'document')

    expect(readPreference(PREFERENCES.editMode)).toBe('blocks')
  })
})
