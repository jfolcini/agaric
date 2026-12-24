/**
 * HelpTab — the app and its version, the reference, the guides, Report a bug, Debug mode, the welcome tour, and Updates.
 *
 * Debug mode sits under Report a bug because its own copy says to turn it on
 * when reporting a problem.
 *
 * The bug-report dialog is mounted at App level (lazy) and listens for
 * `BUG_REPORT_EVENT`. This panel just exposes the trigger button and
 * forwards the click through `onReportBugClick`, which SettingsView
 * wires up to `dispatchBugReport()`. Keeping the import indirection
 * here means HelpTab does not pull `BugReportDialog` into its module
 * graph — that was the source of the INEFFECTIVE_DYNAMIC_IMPORT
 * warning that defeated App.tsx's `React.lazy` for the dialog.
 *
 * The Updates row reads the persisted last-check outcome reactively via
 * `useUpdateStatus()` (owned by `useUpdateCheck`) so it always shows state —
 * "Up to date", "Update available", "Couldn't check for updates", or "Checking…" —
 * plus a relative "last checked" time, and calls `checkForUpdatesNow()` when
 * the user clicks the manual button (which also re-surfaces the install toast
 * when an update exists). Mobile builds replace the button with one that opens
 * the releases page, since the Tauri updater plugin is desktop-only, and show
 * the status only when Android's daily check found a newer release.
 * A copy a package manager or store installed (on Android, Google Play) has no
 * updater (`useSelfUpdateDisabled`), so the row drops the button and the status
 * and says where its updates come from instead; until that answer arrives the
 * row shows neither.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AboutHeader } from '@/components/settings/AboutHeader'
import { DebugModeRow } from '@/components/settings/DebugModeRow'
import { ShowWelcomeTourRow } from '@/components/settings/ShowWelcomeTourRow'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { SettingRow } from '@/components/ui/setting-row'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { checkForUpdatesNow, useSelfUpdateDisabled, useUpdateStatus } from '@/hooks/useUpdateCheck'
import { GUIDES_URL, RELEASES_URL } from '@/lib/config'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { openUrl } from '@/lib/open-url'
import { SHOW_SHORTCUTS_EVENT } from '@/lib/overlay-events'
import { isMobilePlatform } from '@/lib/platform'
import type { UpdateStatusValue } from '@/lib/preferences'

interface HelpTabProps {
  onReportBugClick: () => void
}

/**
 * Human-readable status line for the Updates row, derived from the persisted
 * `UpdateStatusValue`. Uses `t()` for every branch (no hardcoded English) so
 * the row reflects whichever outcome the boot / manual check last recorded.
 */
function updateStatusLabel(status: UpdateStatusValue, checking: boolean, t: TFunction): string {
  if (checking || status.status === 'checking') return t('help.updateCheckingLabel')
  switch (status.status) {
    case 'up-to-date': {
      return status.currentVersion != null
        ? t('help.updateUpToDateLabel', { version: status.currentVersion })
        : t('help.updateUpToDateLabelNoVersion')
    }
    case 'available': {
      return t('help.updateAvailableStatus', { version: status.availableVersion ?? '' })
    }
    case 'error': {
      return t('help.updateCheckFailedLabel')
    }
    case 'idle': {
      // Nothing has been checked yet this install.
      return t('help.updateLastCheckedNever')
    }
  }
}

export function HelpTab({ onReportBugClick }: HelpTabProps): React.ReactElement {
  const { t } = useTranslation()
  const keyboardHints = useKeyboardHints()
  const reference = t(keyboardHints ? 'help.referenceTitle' : 'help.guideTitle')
  const [checking, setChecking] = useState(false)
  const updateStatus = useUpdateStatus()
  const selfUpdateDisabled = useSelfUpdateDisabled()
  const mobile = isMobilePlatform()
  // Undefined until the IPC answers: a package-managed copy would flash the
  // button and status before hiding them.
  const showsUpdater = selfUpdateDisabled === false

  const handleCheckNow = useCallback(async () => {
    setChecking(true)
    try {
      await checkForUpdatesNow()
    } finally {
      setChecking(false)
    }
  }, [])

  const busy = checking || updateStatus.status === 'checking'
  const statusLabel = updateStatusLabel(updateStatus, busy, t)
  const isError = updateStatus.status === 'error' && !busy
  const lastCheckedAt = updateStatus.lastCheckedAt
  const lastCheckedLabel =
    lastCheckedAt != null
      ? t('help.updateLastCheckedLabel', { ago: formatRelativeTime(lastCheckedAt, t) })
      : null
  const updateDescription = selfUpdateDisabled
    ? t('help.updatePackageManagedHint')
    : mobile
      ? t('help.updateMobileHint')
      : t('help.updateDescription')

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="space-y-6">
          <AboutHeader />
          <SettingRow
            label={reference}
            description={t(keyboardHints ? 'help.referenceDescription' : 'help.guideDescription')}
          >
            <Button
              variant="outline"
              size="sm"
              aria-label={t('help.referenceButtonLabel', { name: reference })}
              onClick={() => window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))}
            >
              {t('help.referenceButton')}
            </Button>
          </SettingRow>
          <SettingRow label={t('help.howToTitle')} description={t('help.howToDescription')}>
            <Button
              variant="outline"
              size="sm"
              aria-label={t('help.referenceButtonLabel', { name: t('help.howToTitle') })}
              onClick={() => void openUrl(GUIDES_URL)}
            >
              {t('help.referenceButton')}
            </Button>
          </SettingRow>
          <SettingRow label={t('help.reportBugTitle')} description={t('help.reportBugDescription')}>
            <Button
              variant="outline"
              size="sm"
              onClick={onReportBugClick}
              aria-label={t('help.reportBugButton')}
            >
              {t('help.reportBugButton')}
            </Button>
          </SettingRow>
          <DebugModeRow />
          <ShowWelcomeTourRow />
          <div className="space-y-1">
            <SettingRow label={t('help.updateTitle')} description={updateDescription}>
              {showsUpdater &&
                (mobile ? (
                  <Button variant="outline" size="sm" onClick={() => void openUrl(RELEASES_URL)}>
                    {t('help.updateOpenReleasesButton')}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleCheckNow()}
                    disabled={busy}
                  >
                    {busy
                      ? t('help.updateCheckingLabel')
                      : t(isError ? 'help.updateTryAgain' : 'help.updateCheckNowButton')}
                  </Button>
                ))}
            </SettingRow>
            {showsUpdater &&
              (mobile ? (
                updateStatus.status === 'available' && (
                  <output className="block text-sm text-muted-foreground">{statusLabel}</output>
                )
              ) : (
                <>
                  {/* Persistent status — `<output>` is an implicit polite live
                      region (role="status"), so a boot check completing (or
                      failing) while Settings is open is announced, not silent. */}
                  <output
                    className={
                      isError
                        ? 'block text-sm text-destructive'
                        : 'block text-sm text-muted-foreground'
                    }
                  >
                    {statusLabel}
                  </output>
                  {lastCheckedLabel != null && (
                    <p className="text-xs text-muted-foreground">{lastCheckedLabel}</p>
                  )}
                </>
              ))}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
