/**
 * Tests for `useSpaceStore`.
 *
 * Covers:
 *  - Fresh-state defaults
 *  - `refreshAvailableSpaces` happy path
 *  - IPC error path — logs warn, flips `isReady`, leaves `availableSpaces`
 *  - Stale `currentSpaceId` reconciliation on rehydrate
 *  - The device's default space on launch and as a fallback
 *  - `setCurrentSpace` updates state + persists via middleware
 */

import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SpaceRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { useSpaceStore } from '@/stores/space'

// `useSpaceStore` calls `commands.listSpaces()` from
// `@/lib/bindings` directly (the hand-written wrapper is gone). The spy
// resolves the bare `SpaceRow[]`; the binding shim below wraps it in the
// `{ status: 'ok', data }` envelope `unwrap` expects, so a
// `mockRejectedValueOnce` still surfaces as a rejected IPC.
const mockedListSpaces = vi.hoisted(() => vi.fn())
const mockedGetBootFailure = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listSpaces: (...args: unknown[]) =>
        mockedListSpaces(...args).then((data: unknown) => ({ status: 'ok', data })),
      getBootFailure: (...args: unknown[]) =>
        mockedGetBootFailure(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

const STORAGE_KEY = 'agaric:space'

const PERSONAL: SpaceRow = { id: 'SPACE_AAAA', name: 'Personal', accent_color: 'accent-emerald' }
const WORK: SpaceRow = { id: 'SPACE_ZZZZ', name: 'Work', accent_color: 'accent-blue' }

beforeEach(() => {
  useSpaceStore.setState({
    currentSpaceId: null,
    availableSpaces: [],
    isReady: false,
  })
  localStorage.clear()
  vi.clearAllMocks()
  // A backend that is starting, or has started, has no failure to report.
  mockedGetBootFailure.mockResolvedValue(null)
})

describe('useSpaceStore', () => {
  describe('initial state', () => {
    it('starts with null currentSpaceId, empty availableSpaces, and isReady=false', () => {
      // Not `getState`, which has what `beforeEach` set.
      const state = useSpaceStore.getInitialState()
      expect(state.currentSpaceId).toBeNull()
      expect(state.availableSpaces).toEqual([])
      expect(state.isReady).toBe(false)
      expect(state.lastRefreshOutcome).toEqual({ kind: 'ok' })
    })
  })

  describe('refreshAvailableSpaces', () => {
    it('fetches spaces, populates availableSpaces, and flips isReady to true', async () => {
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      const state = useSpaceStore.getState()
      expect(state.availableSpaces).toEqual([PERSONAL, WORK])
      expect(state.isReady).toBe(true)
      // With no prior currentSpaceId, the store falls back to the first
      // alphabetical entry — Personal.
      expect(state.currentSpaceId).toBe(PERSONAL.id)
    })

    it('keeps the same list when a refresh returns equal rows (#5283)', async () => {
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()
      const first = useSpaceStore.getState().availableSpaces

      mockedListSpaces.mockResolvedValueOnce([{ ...PERSONAL }, { ...WORK }])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().availableSpaces).toBe(first)
    })

    it.each([
      ['a rename', { ...WORK, name: 'Job' }],
      ['a new accent', { ...WORK, accent_color: 'accent-rose' }],
      ['a different space', { id: 'SPACE_NEW1', name: 'Work', accent_color: 'accent-blue' }],
    ])('replaces the list on %s (#5283)', async (_label, changed) => {
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      mockedListSpaces.mockResolvedValueOnce([PERSONAL, changed])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().availableSpaces).toEqual([PERSONAL, changed])
    })

    it('preserves a valid currentSpaceId across refresh', async () => {
      useSpaceStore.setState({ currentSpaceId: WORK.id })
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
    })

    it('on IPC error, logs warn, flips isReady, and leaves availableSpaces unchanged', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      // Seed a prior snapshot so we can verify it is untouched.
      useSpaceStore.setState({ availableSpaces: [PERSONAL], currentSpaceId: PERSONAL.id })

      mockedListSpaces.mockRejectedValueOnce(new Error('fail'))

      await useSpaceStore.getState().refreshAvailableSpaces()

      const state = useSpaceStore.getState()
      expect(state.isReady).toBe(true)
      expect(state.availableSpaces).toEqual([PERSONAL])
      expect(state.currentSpaceId).toBe(PERSONAL.id)
      expect(warnSpy).toHaveBeenCalledWith(
        'stores/space',
        expect.stringContaining('failed to load spaces'),
        undefined,
        expect.any(Error),
      )
    })

    // Hard-vs-soft failure classification.
    describe('#2921 hard vs soft failure', () => {
      it('SOFT: a usable prior snapshot (availableSpaces) survives — stays ready and fires a deduped toast once', async () => {
        useSpaceStore.setState({ availableSpaces: [PERSONAL], currentSpaceId: PERSONAL.id })
        mockedListSpaces.mockRejectedValueOnce(new Error('network down'))

        await useSpaceStore.getState().refreshAvailableSpaces()

        const state = useSpaceStore.getState()
        expect(state.isReady).toBe(true)
        expect(state.availableSpaces).toEqual([PERSONAL])
        expect(state.lastRefreshOutcome).toEqual({ kind: 'ok' })
        expect(toast.error).toHaveBeenCalledTimes(1)
        expect(toast.error).toHaveBeenCalledWith(expect.any(String), { id: 'spaces-load-failed' })
      })

      it('HARD: a first load that fails with only the saved space id records the hard error, so the app never opens on an empty list', async () => {
        // What a launch starts from: the id came back from storage and no
        // list has been fetched yet.
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: WORK.id })
        const err = new Error('database is locked')
        mockedListSpaces.mockRejectedValueOnce(err)

        await useSpaceStore.getState().refreshAvailableSpaces()

        const state = useSpaceStore.getState()
        expect(state.lastRefreshOutcome).toEqual({ kind: 'hard-error', error: err })
        expect(state.currentSpaceId).toBe(WORK.id)
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('HARD: no prior snapshot (empty availableSpaces AND null currentSpaceId) still resolves (never rejects), flips isReady, records a hard-error outcome, and does not toast', async () => {
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: null })
        const err = new Error('backend unreachable')
        mockedListSpaces.mockRejectedValueOnce(err)

        // `refreshAvailableSpaces` never rejects — SpaceSwitcher's
        // fire-and-forget `void refreshAvailableSpaces()` mount refresh
        // and SpacesTab's awaited-but-uncaught refresh both rely
        // on that contract holding even on a hard failure.
        await expect(useSpaceStore.getState().refreshAvailableSpaces()).resolves.toBeUndefined()

        const state = useSpaceStore.getState()
        // `isReady` still flips (never freeze the UI here) — the boot
        // store is the one that reacts to `lastRefreshOutcome` and
        // decides whether to gate rendering on it via BootGate's `error`
        // state instead.
        expect(state.isReady).toBe(true)
        expect(state.lastRefreshOutcome).toEqual({ kind: 'hard-error', error: err })
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('a subsequent successful refresh clears a prior hard-error outcome', async () => {
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: null })
        mockedListSpaces.mockRejectedValueOnce(new Error('backend unreachable'))
        await useSpaceStore.getState().refreshAvailableSpaces()
        expect(useSpaceStore.getState().lastRefreshOutcome.kind).toBe('hard-error')

        mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(useSpaceStore.getState().lastRefreshOutcome).toEqual({ kind: 'ok' })
      })
    })

    // On Android the web view runs while the backend is still
    // registering its state, and the first command is refused.
    describe('a backend still starting (Android)', () => {
      const notManaged =
        'state not managed for field `pool` on command `list_spaces`. You must call `.manage()` before using this command'

      afterEach(() => {
        vi.useRealTimers()
      })

      it('an upgraded device, with its space saved, waits for it and loads its spaces without a toast', async () => {
        vi.useFakeTimers()
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: WORK.id })
        mockedListSpaces
          .mockRejectedValueOnce(notManaged)
          .mockRejectedValueOnce(notManaged)
          .mockResolvedValueOnce([PERSONAL, WORK])

        const refreshing = useSpaceStore.getState().refreshAvailableSpaces()
        await vi.runAllTimersAsync()
        await refreshing

        expect(mockedListSpaces).toHaveBeenCalledTimes(3)
        const state = useSpaceStore.getState()
        expect(state.availableSpaces).toEqual([PERSONAL, WORK])
        expect(state.currentSpaceId).toBe(WORK.id)
        expect(state.lastRefreshOutcome).toEqual({ kind: 'ok' })
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('a backend that keeps starting is waited for, and the spaces load with no toast', async () => {
        vi.useFakeTimers()
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: WORK.id })
        for (let refused = 0; refused < 59; refused++) {
          mockedListSpaces.mockRejectedValueOnce(notManaged)
        }
        mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

        const refreshing = useSpaceStore.getState().refreshAvailableSpaces()
        await vi.advanceTimersByTimeAsync(5_800)
        expect(useSpaceStore.getState().isReady).toBe(false)
        await vi.advanceTimersByTimeAsync(100)
        await refreshing

        expect(mockedListSpaces).toHaveBeenCalledTimes(60)
        const state = useSpaceStore.getState()
        expect(state.availableSpaces).toEqual([PERSONAL, WORK])
        expect(state.currentSpaceId).toBe(WORK.id)
        expect(state.isReady).toBe(true)
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('a start that failed stops the wait and records why, even with a space saved', async () => {
        vi.useFakeTimers()
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: WORK.id })
        mockedListSpaces.mockRejectedValue(notManaged)
        mockedGetBootFailure
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValue('Invalid operation: This vault is too old.')

        const refreshing = useSpaceStore.getState().refreshAvailableSpaces()
        await vi.advanceTimersByTimeAsync(200)
        // Before `await refreshing`: a wait that never ends fails here, not on a timeout.
        expect(useSpaceStore.getState().isReady).toBe(true)
        await refreshing

        expect(mockedListSpaces).toHaveBeenCalledTimes(3)
        const state = useSpaceStore.getState()
        expect(state.lastRefreshOutcome).toEqual({
          kind: 'hard-error',
          error: new Error('Invalid operation: This vault is too old.'),
        })
        // The refusal it replaced stays on the error, for the log.
        expect(state.lastRefreshOutcome).toHaveProperty('error.cause', notManaged)
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('any other error is not asked again', async () => {
        useSpaceStore.setState({ availableSpaces: [], currentSpaceId: WORK.id })
        mockedListSpaces.mockRejectedValueOnce(new Error('network down'))

        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(mockedListSpaces).toHaveBeenCalledTimes(1)
        expect(mockedGetBootFailure).not.toHaveBeenCalled()
        expect(useSpaceStore.getState().lastRefreshOutcome.kind).toBe('hard-error')
      })
    })

    it('falls back to the first available space when the persisted id no longer exists', async () => {
      // Persisted `BOGUS` id (e.g. space deleted on another device).
      useSpaceStore.setState({ currentSpaceId: 'BOGUS' })
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
    })

    // Sub-fix 3: when sync brings down the deletion of the
    // active space we silently switch to the first available one.
    // Surface a one-shot toast so the user understands why they're now
    // looking at a different space without having clicked anything.
    describe('active-space-deleted toast', () => {
      it('fires a warning toast when the active space disappears mid-session', async () => {
        useSpaceStore.setState({ currentSpaceId: WORK.id })
        // Sync brings down a list that no longer contains WORK.
        mockedListSpaces.mockResolvedValueOnce([PERSONAL])

        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
        expect(toast.warning).toHaveBeenCalledTimes(1)
        expect(toast.warning).toHaveBeenCalledWith(
          'Your active space was deleted on another device. Switched to Personal.',
        )
      })

      it('does not toast on first boot when no prior space was set', async () => {
        // currentSpaceId is null (default).
        mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
        expect(toast.warning).not.toHaveBeenCalled()
      })

      it('does not toast when the active space is preserved', async () => {
        useSpaceStore.setState({ currentSpaceId: WORK.id })
        mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(toast.warning).not.toHaveBeenCalled()
      })

      it('does not toast when the fallback finds no space at all', async () => {
        useSpaceStore.setState({ currentSpaceId: WORK.id })
        mockedListSpaces.mockResolvedValueOnce([])

        await useSpaceStore.getState().refreshAvailableSpaces()

        expect(useSpaceStore.getState().currentSpaceId).toBeNull()
        expect(useSpaceStore.getState().lastRefreshOutcome).toEqual({ kind: 'ok' })
        expect(toast.warning).not.toHaveBeenCalled()
      })
    })

    it('sets currentSpaceId to null when no spaces exist', async () => {
      useSpaceStore.setState({ currentSpaceId: 'WHATEVER' })
      mockedListSpaces.mockResolvedValueOnce([])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBeNull()
      expect(useSpaceStore.getState().availableSpaces).toEqual([])
      expect(useSpaceStore.getState().isReady).toBe(true)
    })
  })

  describe('default space (#5362)', () => {
    it('a launch opens the default space even though another space was last used', async () => {
      useSpaceStore.setState({ currentSpaceId: PERSONAL.id })
      writePreference(PREFERENCES.defaultSpace, WORK.id)
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
      // Personal still exists, so nothing was deleted to warn about.
      expect(toast.warning).not.toHaveBeenCalled()
    })

    it('with Last used, a launch keeps the space last used', async () => {
      useSpaceStore.setState({ currentSpaceId: WORK.id })
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
      expect(readPreference(PREFERENCES.defaultSpace)).toBeNull()
    })

    it('after launch, a refresh keeps the space switched to', async () => {
      writePreference(PREFERENCES.defaultSpace, WORK.id)
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()
      useSpaceStore.getState().setCurrentSpace(PERSONAL.id)

      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
    })

    it('when the current space disappears, falls back to the default before the alphabetical first', async () => {
      useSpaceStore.setState({ currentSpaceId: 'BOGUS', isReady: true })
      writePreference(PREFERENCES.defaultSpace, WORK.id)
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
      expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
        'Your active space was deleted on another device. Switched to Work.',
      )
    })

    it('a deleted default falls back to the alphabetical first and resets the preference', async () => {
      useSpaceStore.setState({ currentSpaceId: WORK.id })
      writePreference(PREFERENCES.defaultSpace, WORK.id)
      mockedListSpaces.mockResolvedValueOnce([PERSONAL])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
      expect(readPreference(PREFERENCES.defaultSpace)).toBeNull()
    })

    it('keeps a default that still exists', async () => {
      useSpaceStore.setState({ currentSpaceId: PERSONAL.id, isReady: true })
      writePreference(PREFERENCES.defaultSpace, WORK.id)
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])

      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(readPreference(PREFERENCES.defaultSpace)).toBe(WORK.id)
    })
  })

  describe('setCurrentSpace', () => {
    it('updates currentSpaceId', () => {
      useSpaceStore.getState().setCurrentSpace(WORK.id)
      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
    })

    it('persists currentSpaceId via zustand-persist middleware', () => {
      useSpaceStore.getState().setCurrentSpace(WORK.id)

      const raw = localStorage.getItem(STORAGE_KEY)
      expect(raw).not.toBeNull()
      const parsed = JSON.parse(raw as string)
      expect(parsed.state.currentSpaceId).toBe(WORK.id)
    })

    it('does not persist availableSpaces (server truth only)', async () => {
      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      const raw = localStorage.getItem(STORAGE_KEY)
      expect(raw).not.toBeNull()
      const parsed = JSON.parse(raw as string)
      // partialize() excludes availableSpaces + isReady.
      expect(parsed.state).not.toHaveProperty('availableSpaces')
      expect(parsed.state).not.toHaveProperty('isReady')
    })
  })

  describe('getCurrentAccent', () => {
    it('returns the active space accent token', () => {
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, WORK],
        isReady: true,
      })
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-emerald')
    })

    it('updates when the active space changes', () => {
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, WORK],
        isReady: true,
      })
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-emerald')
      useSpaceStore.getState().setCurrentSpace(WORK.id)
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-blue')
    })

    it('returns the fallback token when no space is active', () => {
      useSpaceStore.setState({
        currentSpaceId: null,
        availableSpaces: [],
        isReady: false,
      })
      // The fallback (`accent-blue`) lines up with Work's seed default
      // and the brand `--primary`. Defined as `DEFAULT_ACCENT_TOKEN`
      // in the store.
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-blue')
    })

    it('returns the fallback token when the active space has no accent_color', () => {
      const noAccent: SpaceRow = { id: 'SPACE_NA', name: 'NA', accent_color: null }
      useSpaceStore.setState({
        currentSpaceId: noAccent.id,
        availableSpaces: [noAccent],
        isReady: true,
      })
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-blue')
    })

    it('returns the fallback token when accent_color is an empty string', () => {
      const blankAccent: SpaceRow = { id: 'SPACE_B', name: 'Blank', accent_color: '' }
      useSpaceStore.setState({
        currentSpaceId: blankAccent.id,
        availableSpaces: [blankAccent],
        isReady: true,
      })
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-blue')
    })

    it('refreshes the selector after a refresh that changes the accent', async () => {
      // Initial state: Personal carries emerald.
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, WORK],
        isReady: true,
      })
      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-emerald')

      // Sync brings down a recoloured Personal (emerald → violet).
      const recoloured: SpaceRow = {
        id: PERSONAL.id,
        name: PERSONAL.name,
        accent_color: 'accent-violet',
      }
      mockedListSpaces.mockResolvedValueOnce([recoloured, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().getCurrentAccent()).toBe('accent-violet')
    })
  })

  describe('rehydrate reconciliation', () => {
    it('keeps stored currentSpaceId when it still appears in the fresh list', async () => {
      // Simulate a prior session that persisted Work as the current space.
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ state: { currentSpaceId: WORK.id }, version: 0 }),
      )
      await useSpaceStore.persist.rehydrate()
      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)

      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(WORK.id)
    })

    it('falls back to first alphabetical space when stored id was deleted elsewhere', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ state: { currentSpaceId: 'BOGUS' }, version: 0 }),
      )
      await useSpaceStore.persist.rehydrate()

      mockedListSpaces.mockResolvedValueOnce([PERSONAL, WORK])
      await useSpaceStore.getState().refreshAvailableSpaces()

      expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL.id)
    })
  })
})
