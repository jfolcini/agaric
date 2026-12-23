/**
 * Tests for src/hooks/useAgendaPreferences.ts — localStorage persistence
 * for agenda groupBy/sortBy preferences and the filters of each space.
 */

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_AGENDA_FILTERS, useAgendaPreferences } from '@/hooks/useAgendaPreferences'
import { logger } from '@/lib/logger'

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

describe('useAgendaPreferences', () => {
  describe('defaults', () => {
    it('returns groupBy=date when localStorage is empty', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('date')
    })

    it('returns sortBy=priority when localStorage is empty', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('priority')
    })
  })

  describe('read from localStorage', () => {
    it('reads stored groupBy value', () => {
      localStorage.setItem('agaric:agenda:groupBy', 'priority')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('priority')
    })

    it('reads stored sortBy value', () => {
      localStorage.setItem('agaric:agenda:sortBy', 'state')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('state')
    })

    it('reads groupBy=state', () => {
      localStorage.setItem('agaric:agenda:groupBy', 'state')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('state')
    })

    it('reads groupBy=none', () => {
      localStorage.setItem('agaric:agenda:groupBy', 'none')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('none')
    })

    it('reads sortBy=priority', () => {
      localStorage.setItem('agaric:agenda:sortBy', 'priority')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('priority')
    })
  })

  describe('invalid stored values', () => {
    it('falls back to default groupBy for invalid stored value', () => {
      localStorage.setItem('agaric:agenda:groupBy', 'invalid')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('date')
    })

    it('falls back to default sortBy for invalid stored value', () => {
      localStorage.setItem('agaric:agenda:sortBy', 'invalid')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('priority')
    })

    it('falls back to default groupBy for empty string', () => {
      localStorage.setItem('agaric:agenda:groupBy', '')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('date')
    })

    it('falls back to default sortBy for none (not valid for sortBy)', () => {
      localStorage.setItem('agaric:agenda:sortBy', 'none')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('priority')
    })
  })

  describe('write to localStorage', () => {
    it('persists groupBy changes', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))

      act(() => {
        result.current.setGroupBy('state')
      })

      expect(result.current.groupBy).toBe('state')
      expect(localStorage.getItem('agaric:agenda:groupBy')).toBe('state')
    })

    it('persists sortBy changes', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))

      act(() => {
        result.current.setSortBy('priority')
      })

      expect(result.current.sortBy).toBe('priority')
      expect(localStorage.getItem('agaric:agenda:sortBy')).toBe('priority')
    })

    it('persists groupBy=none', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))

      act(() => {
        result.current.setGroupBy('none')
      })

      expect(localStorage.getItem('agaric:agenda:groupBy')).toBe('none')
    })
  })

  describe('localStorage error handling', () => {
    it('returns defaults when getItem throws', () => {
      const spy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
        throw new Error('access denied')
      })

      try {
        const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
        // The defaults below also hold against an untouched, empty
        // localStorage, so without this the test passes with a dead spy.
        expect(spy).toHaveBeenCalled()
        expect(result.current.groupBy).toBe('date')
        expect(result.current.sortBy).toBe('priority')
      } finally {
        spy.mockRestore()
      }
    })

    it('does not throw when setItem throws', () => {
      const spy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('quota exceeded')
      })

      try {
        const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))

        // Should not throw
        act(() => {
          result.current.setGroupBy('priority')
        })

        // State should still update in React
        expect(result.current.groupBy).toBe('priority')
        // React state updates whether or not the write throws, so this is what
        // pins the throwing write actually happening.
        expect(spy).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('the old default pair (#7603)', () => {
    const open = () => renderHook(() => useAgendaPreferences('SPACE_A'))
    const shown = ({ result }: ReturnType<typeof open>) => [
      result.current.groupBy,
      result.current.sortBy,
    ]
    const store = (groupBy: string, sortBy: string) => {
      localStorage.setItem('agaric:agenda:groupBy', groupBy)
      localStorage.setItem('agaric:agenda:sortBy', sortBy)
    }

    it('gives way to the new one, once: chosen again, it stays', () => {
      store('page', 'state')
      const view = open()
      expect(shown(view)).toEqual(['date', 'priority'])
      act(() => {
        view.result.current.setGroupBy('page')
        view.result.current.setSortBy('state')
      })
      view.unmount()
      expect(shown(open())).toEqual(['page', 'state'])
    })

    it.each([
      ['page', 'date'],
      ['state', 'state'],
    ])('leaves %s and %s, a choice, alone', (groupBy, sortBy) => {
      store(groupBy, sortBy)
      expect(shown(open())).toEqual([groupBy, sortBy])
    })

    it('chosen on a device that never held it, stays', () => {
      const view = open()
      act(() => {
        view.result.current.setGroupBy('page')
        view.result.current.setSortBy('state')
      })
      view.unmount()
      expect(shown(open())).toEqual(['page', 'state'])
    })
  })

  describe('page validation', () => {
    it("validates 'page' as a valid groupBy value", () => {
      localStorage.setItem('agaric:agenda:groupBy', 'page')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.groupBy).toBe('page')
    })

    it("validates 'page' as a valid sortBy value", () => {
      localStorage.setItem('agaric:agenda:sortBy', 'page')
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.sortBy).toBe('page')
    })
  })

  describe('filters', () => {
    const KEY = 'agaric:agenda:filters:SPACE_A'
    const HIGH = [{ dimension: 'priority' as const, values: ['1'] }]

    it('open on the unfinished tasks', () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.filters).toEqual([{ dimension: 'status', values: ['TODO', 'DOING'] }])
    })

    it('outlive the view, each space with its own', () => {
      const view = renderHook(({ space }) => useAgendaPreferences(space), {
        initialProps: { space: 'SPACE_A' as string | null },
      })
      act(() => view.result.current.setFilters(HIGH))
      expect(view.result.current.filters).toEqual(HIGH)

      view.rerender({ space: 'SPACE_B' })
      expect(view.result.current.filters).toEqual(DEFAULT_AGENDA_FILTERS)
      act(() => view.result.current.setFilters([]))
      view.unmount()

      const at = (space: string | null) =>
        renderHook(() => useAgendaPreferences(space)).result.current.filters
      expect(at('SPACE_A')).toEqual(HIGH)
      expect(at('SPACE_B')).toEqual([])
      expect(at(null)).toEqual(DEFAULT_AGENDA_FILTERS)
    })

    it("are stored without the filter bar's keys, which restart with the app", () => {
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      const keyed = [{ ...HIGH[0], _addId: 3 }] as unknown as typeof HIGH
      act(() => result.current.setFilters(keyed))
      expect(JSON.parse(localStorage.getItem(KEY) as string)).toEqual(HIGH)
      // This view keeps the key it was given, or the open chip would remount.
      expect(result.current.filters).toBe(keyed)
    })

    it.each([
      ['no list', '{"dimension":"status","values":["TODO"]}'],
      ['an entry that is no filter', '[null]'],
      ['a bare word', '["status"]'],
      ['an unknown dimension', '[{"dimension":"colour","values":["red"]}]'],
      ['no values', '[{"dimension":"status"}]'],
      ['a value that is no text', '[{"dimension":"status","values":["TODO",1]}]'],
      ['one good and one bad filter', '[{"dimension":"status","values":["TODO"]},{}]'],
    ])('fall back to the default when the stored value has %s', (_name, stored) => {
      localStorage.setItem(KEY, stored)
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      expect(result.current.filters).toEqual(DEFAULT_AGENDA_FILTERS)
    })

    it('filter the open view even when they cannot be stored', () => {
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('storage is full')
      })
      const { result } = renderHook(() => useAgendaPreferences('SPACE_A'))
      act(() => result.current.setFilters(HIGH))
      expect(result.current.filters).toEqual(HIGH)
      expect(warn.mock.lastCall?.[0]).toBe('useAgendaPreferences')
      setItem.mockRestore()
      warn.mockRestore()
    })
  })
})
