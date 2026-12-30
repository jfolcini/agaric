/**
 * NotificationsTab — the Tasks & reminders tab: the OS reminders for due tasks.
 *
 * Reminders: the backend fires one OS notification per open task on its due
 * date, at the reminder time chosen here, while the app is running; Android
 * announces them itself while the app is not on screen
 * (`useAndroidReminders`), so its switch says something else. Both preferences
 * are device-local and live in the backend's `app_settings`
 * (`commands.getReminderSettings` / `setReminderSettings`), because the
 * maintenance job that fires them reads them without the webview.
 *
 * Affordances:
 *  - "Remind me about due tasks" — the master switch; off means nothing fires.
 *    While it is on and closing the window quits, a line says so and turns
 *    *Keep running when I close the window* on.
 *  - "Reminder time" — local wall-clock `HH:MM`.
 *  - "Request permission" — wires {@link ensureNotificationPermission};
 *    on Android 13+ this prompts for `POST_NOTIFICATIONS`, on desktop it
 *    resolves once the capability is granted.
 *  - "Send test notification" — independent of the switch, since it checks
 *    the OS path, not the reminder job; first ensures the permission, then
 *    fires a sample notification via {@link commands.notifyTask}.
 *
 * Every IPC / plugin call has an error-path fallback per AGENTS.md
 * §Testing Conventions — log + toast, never throw out of a handler.
 */

import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { SectionHeading } from '@/components/ui/section-heading'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { ToggleRow } from '@/components/ui/toggle-row'
import { useKeepRunning } from '@/hooks/useKeepRunning'
import { unwrap } from '@/lib/app-error'
import type { ReminderSettings } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isAndroid, isMobilePlatform } from '@/lib/platform'
import { ensureNotificationPermission } from '@/lib/platform/notifications'

/** Mirrors `ReminderSettings::default()` in `src-tauri/src/reminders.rs`. */
const DEFAULT_SETTINGS: ReminderSettings = { enabled: false, time: '09:00' }

/** A `<input type="time">` reports `''` while incomplete; save only whole values. */
const HH_MM = /^\d{2}:\d{2}$/

export function NotificationsTab(): React.ReactElement {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<ReminderSettings>(DEFAULT_SETTINGS)
  // A press before the load would save the default time over the stored one.
  const [loading, setLoading] = useState<boolean>(true)
  const [requesting, setRequesting] = useState<boolean>(false)
  const [testing, setTesting] = useState<boolean>(false)
  const { enabled: keepRunning, setEnabled: setKeepRunning } = useKeepRunning()
  const enabledSwitch = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const loaded = unwrap(await commands.getReminderSettings())
        if (!cancelled) setSettings(loaded)
      } catch (err) {
        logger.warn('NotificationsTab', 'loading reminder settings failed', undefined, err)
        notify.error(t('notifications.settingsLoadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [t])

  const save = useCallback(
    async (next: ReminderSettings) => {
      const previous = settings
      setSettings(next)
      try {
        unwrap(await commands.setReminderSettings(next))
      } catch (err) {
        logger.warn('NotificationsTab', 'saving reminder settings failed', undefined, err)
        notify.error(t('notifications.settingsSaveFailed'))
        setSettings(previous)
      }
    },
    [settings, t],
  )

  const handleRequestPermission = useCallback(async () => {
    setRequesting(true)
    try {
      const granted = await ensureNotificationPermission()
      if (granted) {
        notify.success(t('notifications.permissionGranted'))
      } else {
        notify.error(t('notifications.permissionDenied'))
      }
    } catch (err) {
      logger.warn('NotificationsTab', 'permission request failed', undefined, err)
      notify.error(t('notifications.permissionDenied'))
    } finally {
      setRequesting(false)
    }
  }, [t])

  const handleSendTest = useCallback(async () => {
    setTesting(true)
    try {
      const granted = await ensureNotificationPermission()
      if (!granted) {
        notify.error(t('notifications.permissionDenied'))
        return
      }
      unwrap(
        await commands.notifyTask({
          title: t('notifications.testTitle'),
          body: t('notifications.testBody'),
          // Android names the channel from every notification posted to it.
          channelName: t('notifications.reminderChannelName'),
        }),
      )
      notify.success(t('notifications.testSent'))
    } catch (err) {
      logger.warn('NotificationsTab', 'test notification failed', undefined, err)
      notify.error(t('notifications.testFailed'))
    } finally {
      setTesting(false)
    }
  }, [t])

  const { enabled, time } = settings
  // A desktop grants it without asking.
  const asksPermission = isMobilePlatform()

  return (
    <div className="notifications-tab space-y-6">
      <Card>
        <CardHeader>
          <CardDescription>{t('notifications.description')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <ToggleRow
              ref={enabledSwitch}
              id="notifications-enabled"
              label={t('notifications.enableLabel')}
              description={t(
                isAndroid()
                  ? 'notifications.enableDescriptionAndroid'
                  : 'notifications.enableDescription',
              )}
              info={isAndroid() ? t('notifications.enableInfoAndroid') : undefined}
              checked={enabled}
              onCheckedChange={(checked) => void save({ enabled: checked, time })}
              disabled={loading}
              data-testid="notifications-enabled-switch"
            />
            {enabled && keepRunning === false && (
              <p className="flex flex-wrap items-center gap-x-2 text-sm">
                {t('notifications.stopOnClose')}
                <Button
                  variant="link"
                  className="px-0"
                  onClick={() => {
                    // The line goes away with the press, and the focus with it.
                    enabledSwitch.current?.focus()
                    void setKeepRunning(true)
                  }}
                >
                  {t('notifications.keepRunning')}
                </Button>
              </p>
            )}
          </div>

          <SettingRow
            label={t('notifications.reminderTimeLabel')}
            description={t('notifications.reminderTimeDescription')}
            controlId="notifications-reminder-time"
          >
            <Input
              id="notifications-reminder-time"
              type="time"
              value={time}
              disabled={!enabled}
              onChange={(e) => {
                const next = e.target.value
                if (HH_MM.test(next)) void save({ enabled, time: next })
              }}
              className="w-40"
              aria-describedby={settingDescriptionId('notifications-reminder-time')}
              data-testid="notifications-reminder-time"
            />
          </SettingRow>

          {/* Permission + test affordances */}
          <div className="space-y-2">
            <SectionHeading level={2} size="sub">
              {t('notifications.permissionLabel')}
            </SectionHeading>
            {asksPermission && (
              <p className="text-xs text-muted-foreground">
                {t('notifications.permissionDescription')}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {asksPermission && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleRequestPermission()}
                  loading={requesting}
                  data-testid="notifications-request-permission-button"
                >
                  {t('notifications.requestPermissionButton')}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleSendTest()}
                loading={testing}
                data-testid="notifications-send-test-button"
              >
                {t('notifications.sendTestButton')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
