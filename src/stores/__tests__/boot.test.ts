/**
 * Tests for `useBootStore`.
 *
 * Before this fix, `boot()` unconditionally set `state: 'ready'` once
 * `refreshAvailableSpaces()` settled — even when it hard-failed (no space
 * list loaded), leaving the app on `ready` with `currentSpaceId: null`
 * and no toast/retry surface (every page load then silently no-ops,
 * `page-blocks.ts` `load()` early-returns, and the initial `loading: true`
 * skeleton spins forever).
 *
 * `refreshAvailableSpaces()` never rejects (see `space.test.ts` and
 * `space.ts`'s module doc — non-boot callers like `SpaceSwitcher`'s
 * fire-and-forget mount refresh rely on that). Instead it records a
 * `lastRefreshOutcome` on the space store, which `boot()` reads right
 * after its own `await` returns. These tests mock `@/stores/space` to
 * drive that outcome directly, independent of the space store's own
 * hard-vs-soft classification logic (covered separately).
 *
 * Covers:
 *  - happy path: `boot()` awaits `refreshAvailableSpaces()`, sees
 *    `{ kind: 'ok' }`, and flips to `'ready'`.
 *  - hard failure: `{ kind: 'hard-error', error }` flips `boot()` to
 *    `'error'`, carrying a display-ready message.
 *  - retry: re-invoking `boot()` (the BootGate retry button's path) after
 *    a hard failure can recover to `'ready'` on a subsequent success.
 *  - a non-Error hard-error value falls back to the generic
 *    `boot.spacesLoadFailed` copy instead of a useless `String(err)`.
 *  - #5419: every `boot()` writes one `boot resolved` line with its outcome
 *    to the backend log, the milestone `scripts/measure-boot.mjs` times.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { BootFailure } from '@/lib/app-error'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { setLogBackendSink } from '@/lib/logger-transport'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import type { SpaceRefreshOutcome } from '@/stores/space'

let mockOutcome: SpaceRefreshOutcome = { kind: 'ok' }
const mockRefreshAvailableSpaces = vi.fn(async () => {})
const mockLogSink = vi.fn(async () => {})

vi.mock('@/stores/space', () => ({
  LEGACY_SPACE_KEY: '__legacy__',
  useSpaceStore: {
    getState: () => ({
      refreshAvailableSpaces: mockRefreshAvailableSpaces,
      lastRefreshOutcome: mockOutcome,
    }),
    // `boot.ts` imports the journal and navigation stores, whose
    // per-space slices subscribe to the space store at module load.
    subscribe: () => () => {},
  },
}))

beforeEach(() => {
  useBootStore.setState({ state: 'booting', error: null, advice: null })
  mockRefreshAvailableSpaces.mockClear()
  mockOutcome = { kind: 'ok' }
  mockLogSink.mockReset()
  mockLogSink.mockResolvedValue(undefined)
  setLogBackendSink(mockLogSink)
})

describe('useBootStore', () => {
  it('boot() awaits refreshAvailableSpaces and flips to ready on a { kind: "ok" } outcome', async () => {
    mockOutcome = { kind: 'ok' }

    await useBootStore.getState().boot()

    expect(mockRefreshAvailableSpaces).toHaveBeenCalledTimes(1)
    expect(useBootStore.getState().state).toBe('ready')
    expect(useBootStore.getState().error).toBeNull()
  })

  it('boot() flips to error on a hard-error outcome, carrying the error message', async () => {
    mockOutcome = { kind: 'hard-error', error: new Error('backend unreachable') }

    await useBootStore.getState().boot()

    expect(useBootStore.getState().state).toBe('error')
    expect(useBootStore.getState().error).toBe('backend unreachable')
    expect(useBootStore.getState().advice).toBeNull()
  })

  it.each(['Invalid operation', 'Snapshot error'])(
    "keeps the words of a phone's start refused with '%s' as the advice",
    async (kind) => {
      const refusal = 'Do not uninstall Agaric.'
      mockOutcome = { kind: 'hard-error', error: new BootFailure(`${kind}: ${refusal}`) }

      await useBootStore.getState().boot()

      expect(useBootStore.getState()).toMatchObject({ error: refusal, advice: refusal })
    },
  )

  it.each(['malformed', 'Snapshot error: unreadable'])(
    "sends a phone's start that failed for a technical reason to the recent apps: %s",
    async (cause) => {
      mockOutcome = { kind: 'hard-error', error: new BootFailure(`Database error: ${cause}`) }

      await useBootStore.getState().boot()

      expect(useBootStore.getState()).toMatchObject({
        error: cause,
        advice: t('boot.failedToStartHintPhone'),
      })
    },
  )

  it('keeps the code that names the log line of a failure whose cause only the log holds', async () => {
    const message = 'an internal error occurred (err: 01ABC)'
    mockOutcome = { kind: 'hard-error', error: { kind: 'internal', message } }

    await useBootStore.getState().boot()

    expect(useBootStore.getState().error).toContain(message)
  })

  it('falls back to the generic boot.spacesLoadFailed copy for an unrecognized error value', async () => {
    // Not an Error, not a string/number — formatErrorForDisplay has
    // nothing readable to show, so it uses the fallback boot.ts supplies
    // instead of a useless `String(undefined)`.
    mockOutcome = { kind: 'hard-error', error: undefined }

    await useBootStore.getState().boot()

    expect(useBootStore.getState().state).toBe('error')
    expect(useBootStore.getState().error).toBe(t('boot.spacesLoadFailed'))
    expect(useBootStore.getState().advice).toBe(t('boot.spacesLoadFailed'))
  })

  it('retry: a subsequent successful boot() recovers from error to ready', async () => {
    mockOutcome = { kind: 'hard-error', error: new Error('backend unreachable') }
    await useBootStore.getState().boot()
    expect(useBootStore.getState().state).toBe('error')
    expect(useBootStore.getState().error).toBe('backend unreachable')

    // Retry re-invokes boot() (BootGate's retry button path); this time
    // the space store's refresh outcome is ok.
    mockOutcome = { kind: 'ok' }
    await useBootStore.getState().boot()

    expect(mockRefreshAvailableSpaces).toHaveBeenCalledTimes(2)
    expect(useBootStore.getState().state).toBe('ready')
    expect(useBootStore.getState().error).toBeNull()
  })

  describe('boot resolved milestone (#5419)', () => {
    const resolvedLine = (outcome: string) =>
      ['info', 'stores/boot', 'boot resolved', null, null, JSON.stringify({ outcome })] as const

    it('writes one line per boot, carrying the outcome, across a failed boot and its retry', async () => {
      mockOutcome = { kind: 'hard-error', error: new Error('backend unreachable') }
      await useBootStore.getState().boot()
      expect(mockLogSink.mock.calls).toEqual([resolvedLine('error')])

      mockOutcome = { kind: 'ok' }
      await useBootStore.getState().boot()
      expect(mockLogSink.mock.calls).toEqual([resolvedLine('error'), resolvedLine('ready')])
    })

    it('a rejected log write is warned about and leaves boot ready', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      const failure = new Error('ipc down')
      mockLogSink.mockRejectedValue(failure)

      await useBootStore.getState().boot()

      expect(useBootStore.getState().state).toBe('ready')
      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          'stores/boot',
          'boot resolved milestone did not reach the log',
          undefined,
          failure,
        ),
      )
      warn.mockRestore()
    })
  })

  describe('startup view setting', () => {
    const LAST_SESSION_DATE = new Date(2026, 0, 5)

    beforeEach(() => {
      localStorage.clear()
      useNavigationStore.getState().setView('pages')
      useJournalStore.getState().navigateToDate(LAST_SESSION_DATE, 'weekly')
    })

    it('keeps the view and journal date the app was closed on by default', async () => {
      await useBootStore.getState().boot()

      expect(useNavigationStore.getState().currentView).toBe('pages')
      expect(useJournalStore.getState().mode).toBe('weekly')
      expect(useJournalStore.getState().currentDate).toEqual(LAST_SESSION_DATE)
    })

    it.each([
      ['today', 'daily'],
      ['stream', 'stream'],
      ['agenda', 'agenda'],
    ] as const)('%s opens the journal on today in %s mode', async (startup, mode) => {
      writePreference(PREFERENCES.startupView, startup)

      await useBootStore.getState().boot()

      expect(useNavigationStore.getState().currentView).toBe('journal')
      expect(useJournalStore.getState().mode).toBe(mode)
      expect(useJournalStore.getState().currentDate.toDateString()).toBe(new Date().toDateString())
    })
  })
})
