/**
 * useAndroidReminders — lets Android announce the due tasks while Agaric is
 * not on screen (#7613).
 *
 * On screen, the backend's minute tick announces them. Each time Agaric
 * leaves the screen, or the recent apps lie over it, this hands the coming ones
 * to `AlarmManager`; each time it starts or comes back, it takes them back,
 * except those of later days, which stay set in case the app dies in front. A
 * new day begun on screen takes that day's back too. The backend decides which
 * (`commands.handOverReminders`, `reminders::hand_over`).
 *
 * The alarms are set here, through the plugin's `batch`: of its commands only
 * that one stores the notification, and Android forgets one that is not stored
 * at the next restart. `sourceJson` is what it stores. The plugin's JavaScript
 * API has no function for it.
 *
 * Nothing happens anywhere but on Android.
 */

// oxlint-disable-next-line eslint/no-restricted-imports -- `batch` is a plugin's command, and the bindings hold only ours
import { invoke } from '@tauri-apps/api/core'
import { cancel, cancelAll, pending, Schedule } from '@tauri-apps/plugin-notification'
import { useCallback, useEffect, useRef } from 'react'

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import { commands, type ScheduledReminder } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { isAndroid } from '@/lib/platform'

/** `REMINDER_CHANNEL_ID` in `src-tauri/src/commands/notifier.rs`. */
const CHANNEL_ID = 'reminders'
/** `NOTIFICATION_ICON` there. */
const ICON = 'ic_notification'

function toNotification({ id, title, body, at }: ScheduledReminder): Record<string, unknown> {
  // Without `allowWhileIdle` the alarm waits for someone to wake the phone.
  const schedule = Schedule.at(new Date(at), false, true)
  const notification = { id, title, body, channelId: CHANNEL_ID, icon: ICON, schedule }
  // An alarm whose time passed while the phone was off is stored again at the
  // start, as the `sourceJson` inside what was stored.
  const stored = { ...notification, sourceJson: JSON.stringify(notification) }
  return { ...notification, sourceJson: JSON.stringify(stored) }
}

/** Cancel the alarms that have not rung; answers with their numbers. */
async function cancelWaiting(): Promise<number[]> {
  let waiting: number[]
  try {
    waiting = (await pending()).map((notification) => notification.id)
  } catch (err) {
    // A second restart before such an alarm rang leaves an entry `pending`
    // fails on, now and every time after. `cancelAll` removes it unread.
    logger.warn('useAndroidReminders', 'the waiting reminders cannot be read', undefined, err)
    await cancelAll()
    return []
  }
  if (waiting.length > 0) await cancel(waiting)
  return waiting
}

async function handOver(onScreen: boolean): Promise<void> {
  const waiting = await cancelWaiting()
  const reminders = unwrap(await commands.handOverReminders(waiting, onScreen))
  if (reminders.length === 0) return
  await invoke('plugin:notification|batch', { notifications: reminders.map(toNotification) })
}

export function useAndroidReminders(): void {
  const today = useToday()
  // One at a time: leaving and coming back in quick succession must not interleave.
  const queue = useRef(Promise.resolve())
  const hasFocus = useRef(true)

  // Leaving tells twice, and the app may end at the second: that one must not cancel the alarms the
  // first has set.
  const handedOver = useRef(false)

  const enqueue = useCallback((): void => {
    queue.current = queue.current
      .then(async () => {
        const onScreen = document.visibilityState === 'visible' && hasFocus.current
        if (!onScreen && handedOver.current) return
        handedOver.current = false
        await handOver(onScreen)
        handedOver.current = !onScreen
      })
      .catch((err: unknown) => {
        logger.warn('useAndroidReminders', 'handing over the reminders failed', undefined, err)
      })
  }, [])

  useEffect(() => {
    if (!isAndroid()) return
    enqueue()
    document.addEventListener('visibilitychange', enqueue)
    return () => document.removeEventListener('visibilitychange', enqueue)
  }, [today, enqueue])

  // A swipe in the recent apps ends the app. The page is told nothing of them: it stays visible,
  // and `document.hasFocus()` true.
  const onFocus = (focused: boolean) => () => {
    hasFocus.current = focused
    enqueue()
  }
  useTauriEventListener('tauri://blur', onFocus(false), { enabled: isAndroid() })
  useTauriEventListener('tauri://focus', onFocus(true), { enabled: isAndroid() })
}
