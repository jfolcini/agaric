/**
 * Tests for useAndroidReminders against a small stand-in for the notification
 * plugin's Android half: `batch` stores alarms, `cancel` drops them, `pending`
 * lists them, `restart` restores them. The assertions are on the alarms left set.
 */

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAndroidReminders } from '@/hooks/useAndroidReminders'
import type { ScheduledReminder } from '@/lib/bindings'
import { logger } from '@/lib/logger'

const h = vi.hoisted(() => ({ android: true, handOver: vi.fn(), invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@/lib/platform', () => ({ isAndroid: () => h.android }))
vi.mock('@/lib/bindings', () => ({ commands: { handOverReminders: h.handOver } }))

interface Alarm {
  id: number
  sourceJson: string
}

/** The alarms Android holds. */
let alarms: Alarm[]
/** What the backend has due: today's go only to an app that is off screen. */
let today: ScheduledReminder[]
let later: ScheduledReminder[]
/** What happened, in order. */
let steps: string[]

const reminder = (id: number): ScheduledReminder => ({
  id,
  title: `Task ${id}`,
  body: 'Due today',
  at: Date.UTC(2026, 8, 7, 9, 0, 0) + id,
})

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** The recent apps come over the page, or go: the page itself hears nothing. */
function setFocus(focused: boolean): void {
  const name = focused ? 'tauri://focus' : 'tauri://blur'
  const event = { event: name, id: 0, payload: null }
  for (const [listened, handler] of vi.mocked(listen).mock.calls)
    if (listened === name) handler(event)
}

/**
 * The phone starts after the time of every alarm: the plugin stores each again
 * as the `sourceJson` inside what it had stored, or as `null` without one, and
 * passes over a `null`.
 */
function restart(): void {
  alarms = alarms.map(({ id, sourceJson }) => {
    const restored = JSON.parse(sourceJson) as Partial<Alarm> | null
    return { id, sourceJson: restored?.sourceJson ?? 'null' }
  })
}

const alarmIds = (): number[] => alarms.map((a) => a.id)

beforeEach(() => {
  vi.clearAllMocks()
  h.android = true
  // The plugin's own import of `invoke` is the real one, which ends here.
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: h.invoke })
  vi.mocked(invoke).mockImplementation(h.invoke)
  alarms = []
  today = [reminder(1)]
  later = [reminder(2)]
  steps = []
  h.invoke.mockImplementation(async (command: string, args: { notifications?: unknown[] }) => {
    steps.push(command.replace('plugin:notification|', ''))
    if (command.endsWith('|get_pending')) {
      if (alarms.some((a) => a.sourceJson === 'null')) throw new Error('NullPointerException')
      return alarms.map(({ id }) => ({ id }))
    }
    if (command.endsWith('|cancel')) {
      const ids = args.notifications
      alarms = ids ? alarms.filter((a) => !ids.includes(a.id)) : []
      return
    }
    if (command.endsWith('|batch')) {
      alarms.push(...(args.notifications as Alarm[]))
      return
    }
    throw new Error(`unexpected ${command}`)
  })
  h.handOver.mockImplementation(async (_cancelled: number[], onScreen: boolean) => {
    steps.push(onScreen ? 'hand over later days' : 'hand over')
    return { status: 'ok', data: onScreen ? later : [...today, ...later] }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
})

describe('useAndroidReminders', () => {
  it('sets every alarm on leaving, and takes today back on returning', async () => {
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(alarmIds()).toEqual([2]))

    steps = []
    setVisibility('hidden')
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))
    expect(steps).toEqual(['get_pending', 'cancel', 'hand over', 'batch'])
    expect(h.handOver).toHaveBeenLastCalledWith([2], false)

    setVisibility('visible')
    await waitFor(() => expect(alarmIds()).toEqual([2]))
    expect(h.handOver).toHaveBeenLastCalledWith([1, 2], true)
  })

  it('sets every alarm in the recent apps, where the page stays visible', async () => {
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(alarmIds()).toEqual([2]))

    setFocus(false)
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))

    setFocus(true)
    await waitFor(() => expect(alarmIds()).toEqual([2]))
  })

  it('leaves the alarms alone when a swipe hides the page, as the app may end there', async () => {
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(alarmIds()).toEqual([2]))
    setFocus(false)
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))

    steps = []
    setVisibility('hidden')
    await act(async () => {})
    expect(steps).toEqual([])
  })

  it('asks for an alarm that wakes the phone and outlives a restart', async () => {
    later = []
    renderHook(() => useAndroidReminders())
    setVisibility('hidden')
    await waitFor(() => expect(alarmIds()).toEqual([1]))

    const { sourceJson, ...alarm } = alarms[0] as Alarm
    // What Android stores to set the alarm again is the alarm itself.
    const { sourceJson: again, ...stored } = JSON.parse(sourceJson) as Alarm
    expect(stored).toEqual(JSON.parse(JSON.stringify(alarm)))
    expect(JSON.parse(again)).toEqual(stored)
    expect(stored).toEqual({
      id: 1,
      title: 'Task 1',
      body: 'Due today',
      channelId: 'reminders',
      icon: 'ic_notification',
      schedule: {
        at: { date: '2026-09-07T09:00:00.001Z', repeating: false, allowWhileIdle: true },
      },
    })
  })

  it('takes back a reminder whose time passed while the phone was off', async () => {
    const { unmount } = renderHook(() => useAndroidReminders())
    setVisibility('hidden')
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))
    unmount()
    restart()

    setVisibility('visible')
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(h.handOver).toHaveBeenLastCalledWith([1, 2], true))
    await waitFor(() => expect(alarmIds()).toEqual([2]))
  })

  it('starts over when a second restart left an alarm Android cannot read', async () => {
    const { unmount } = renderHook(() => useAndroidReminders())
    setVisibility('hidden')
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))
    unmount()
    restart()
    restart()

    setVisibility('visible')
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(h.handOver).toHaveBeenLastCalledWith([], true))
    await waitFor(() => expect(alarmIds()).toEqual([2]))
  })

  it('only cancels when the backend has nothing to hand over, as with reminders off', async () => {
    alarms = [{ id: 7, sourceJson: '' }]
    today = []
    later = []
    renderHook(() => useAndroidReminders())
    await waitFor(() => expect(steps).toEqual(['get_pending', 'cancel', 'hand over later days']))
    expect(alarmIds()).toEqual([])
  })

  it('finishes one hand-over before the next, however quick the return', async () => {
    renderHook(() => useAndroidReminders())
    setVisibility('hidden')
    setVisibility('visible')
    const round = ['get_pending', 'cancel', 'hand over later days', 'batch']
    await waitFor(() => expect(steps).toEqual([...round.toSpliced(1, 1), ...round, ...round]))
    expect(alarmIds()).toEqual([2])
  })

  it('logs a failure and still hands over the next time', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const err = new Error('no alarms today')
    h.handOver.mockRejectedValueOnce(err)
    renderHook(() => useAndroidReminders())
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'useAndroidReminders',
        'handing over the reminders failed',
        undefined,
        err,
      ),
    )
    setVisibility('hidden')
    await waitFor(() => expect(alarmIds()).toEqual([1, 2]))
  })

  it('hands over again when a new day begins on screen', async () => {
    vi.useFakeTimers({ now: new Date(2026, 8, 7, 23, 59, 59) })
    try {
      renderHook(() => useAndroidReminders())
      await act(() => vi.advanceTimersByTimeAsync(500))
      expect(h.handOver).toHaveBeenCalledTimes(1)
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(h.handOver).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does nothing off Android', async () => {
    h.android = false
    renderHook(() => useAndroidReminders())
    setVisibility('hidden')
    await act(async () => {})
    expect(steps).toEqual([])
  })
})
