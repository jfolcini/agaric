/**
 * PeerSyncTimes -- when this device last received from a paired one, and when
 * it last sent to it.
 *
 * Both, because a sync session is one-directional: the later of the two alone
 * reads "just now" for weeks on a device that sends and never receives.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { useMinuteClock } from '@/hooks/useMinuteClock'
import type { PeerRef } from '@/lib/bindings'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { lastSyncActivityAt } from '@/lib/peer-sync-activity'

export function PeerSyncTimes({ peer }: { peer: PeerRef }): React.ReactElement {
  const { t } = useTranslation()
  const now = useMinuteClock()

  if (lastSyncActivityAt(peer) === null) {
    return <p className="text-xs text-muted-foreground">{t('sidebar.lastSyncedNever')}</p>
  }

  const ago = (at: number | null) => (at === null ? null : formatRelativeTime(at, t, now))
  const received = ago(peer.synced_at)
  const sent = ago(peer.streamed_at)

  return (
    <p className="peer-sync-times text-xs text-muted-foreground">
      {received !== null && received === sent ? (
        t('device.receivedAndSentAt', { time: received })
      ) : (
        // Each half stays whole, so a narrow card breaks the line at the dot.
        <>
          <span className="inline-block">
            {received === null
              ? t('device.receivedNever')
              : t('device.receivedAt', { time: received })}{' '}
            ·
          </span>{' '}
          <span className="inline-block">
            {sent === null ? t('device.sentNever') : t('device.sentAt', { time: sent })}
          </span>
        </>
      )}
    </p>
  )
}
