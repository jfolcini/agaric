/**
 * InternetFallbackOffer — the pairing dialog's way past two devices that share
 * no network (#7414).
 *
 * A scanned QR names the host's key, and with the internet fallback on at both
 * ends the joiner's dial reaches the host through the relay even when no LAN
 * address does. Shown with the joiner's no-answer hint when the fallback is
 * off on this device; the daemon reads the setting at launch, so the copy says
 * to restart. Renders nothing for a typed code, which names no key; while the
 * setting loads; when it is already on; or when it cannot be read.
 */

import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

type OfferState = 'loading' | 'off' | 'saving' | 'turnedOn' | 'hidden'

export function InternetFallbackOffer({
  scanned,
}: {
  /** Whether the wait is on a host a scanned QR named. */
  scanned: boolean
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [state, setState] = useState<OfferState>('loading')

  useEffect(() => {
    if (!scanned) return
    let cancelled = false
    commands
      .getSyncRelaySettings()
      .then((result) => {
        if (!cancelled) setState(unwrap(result).enabled ? 'hidden' : 'off')
      })
      .catch((err: unknown) => {
        logger.warn('InternetFallbackOffer', 'loading the relay setting failed', undefined, err)
        if (!cancelled) setState('hidden')
      })
    return () => {
      cancelled = true
    }
  }, [scanned])

  const turnOn = async () => {
    setState('saving')
    try {
      unwrap(await commands.setSyncRelaySettings({ enabled: true }))
      setState('turnedOn')
    } catch (err) {
      logger.warn('InternetFallbackOffer', 'turning the relay setting on failed', undefined, err)
      notify.error(t('device.internetRelaySaveFailed'))
      setState('off')
    }
  }

  if (!scanned || state === 'loading' || state === 'hidden') return null
  if (state === 'turnedOn') {
    return (
      <p className="text-xs text-muted-foreground max-w-xs" data-testid="internet-fallback-offer">
        {t('pairing.internetFallbackTurnedOn')}
      </p>
    )
  }
  return (
    <div
      className="flex flex-col items-center gap-2 text-xs text-muted-foreground max-w-xs"
      data-testid="internet-fallback-offer"
    >
      <p>{t('pairing.internetFallbackOffer')}</p>
      <Button
        variant="outline"
        size="sm"
        disabled={state === 'saving'}
        onClick={() => void turnOn()}
      >
        {t('pairing.internetFallbackTurnOn')}
      </Button>
    </div>
  )
}
