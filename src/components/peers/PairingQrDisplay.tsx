/**
 * PairingQrDisplay -- QR code and passphrase display for the pairing dialog.
 *
 * Shows the QR code SVG from the backend, the passphrase text, a countdown
 * timer, and a session-expired retry button. An expired code is faded, with its
 * copy buttons off: a dead one must not be scanned or typed.
 *
 * Extracted from PairingDialog.
 */

import { Copy } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { writeText } from '@/lib/clipboard'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { cn } from '@/lib/utils'

export interface PairingQrDisplayProps {
  qrSvg: string
  passphrase: string
  /** The text the QR encodes, to paste on a device with no camera. */
  pairingCode: string
  countdownDisplay: string | null
  countdown: number | null
  isExpired: boolean
  error: string | null
  onRetry: () => void
  retryBtnRef: React.RefObject<HTMLButtonElement | null>
}

export function PairingQrDisplay({
  qrSvg,
  passphrase,
  pairingCode,
  countdownDisplay,
  countdown,
  isExpired,
  error,
  onRetry,
  retryBtnRef,
}: PairingQrDisplayProps): React.ReactElement {
  const { t } = useTranslation()

  const copy = (text: string, copied: UiCopy, failed: UiCopy, what: string) => {
    writeText(text)
      .then(() => {
        notify.success(copied)
      })
      .catch((err: unknown) => {
        logger.warn('PairingQrDisplay', `failed to copy the ${what}`, undefined, err)
        notify.error(failed)
      })
  }

  return (
    <div className="flex flex-col sm:flex-row coarse:flex-col gap-4 items-center mb-4">
      {/* #290: Use backend QR SVG instead of react-qr-code. The SVG paints its
          own white quiet zone, so the tile adds no padding; it stays light in
          every theme because scanners need dark modules on a light ground. */}
      <div
        className={cn(
          'pairing-qr shrink-0 w-[200px] max-w-full overflow-hidden rounded-lg border bg-white dark:border-0 dark:brightness-90 [&_svg]:block [&_svg]:w-full [&_svg]:h-auto',
          isExpired && 'opacity-20',
        )}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- container for a backend-generated QR SVG injected via dangerouslySetInnerHTML, not a real <img> source; role="img"+aria-label exposes it as a single graphic
        role="img"
        aria-label={t('pairing.qrCodeLabel')}
        data-testid="pairing-qr-code"
        dangerouslySetInnerHTML={{ __html: qrSvg }}
      />
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-muted-foreground">
          {t('pairing.passphraseLabel')}
        </span>
        {/* passphrase + inline copy button. Wrapping in a flex row
            keeps the copy affordance discoverable next to the value. */}
        <div className="flex items-center gap-2">
          <p
            className={cn(
              'pairing-passphrase text-lg font-mono font-semibold break-words',
              isExpired && 'opacity-50',
            )}
          >
            {passphrase}
          </p>
          <Button
            variant="ghost"
            size="icon-xs"
            className="pairing-passphrase-copy shrink-0"
            aria-label={t('pairing.copyPassphraseAriaLabel')}
            disabled={isExpired}
            onClick={() =>
              copy(
                passphrase,
                t('pairing.passphraseCopied'),
                t('pairing.passphraseCopyFailed'),
                'passphrase',
              )
            }
          >
            <Copy />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground mt-1">{t('pairing.scanOrEnterInstruction')}</p>
        <Button
          variant="outline"
          size="sm"
          className="pairing-code-copy self-start mt-1"
          disabled={isExpired}
          onClick={() =>
            copy(
              pairingCode,
              t('pairing.pairingCodeCopied'),
              t('pairing.pairingCodeCopyFailed'),
              'pairing code',
            )
          }
        >
          <Copy />
          {t('pairing.copyPairingCodeButton')}
        </Button>
        {/* #294: Countdown timer. */}
        {countdownDisplay && (
          <p className="pairing-countdown text-xs text-muted-foreground mt-1" aria-hidden="true">
            {t('pairing.sessionExpiresIn')} {countdownDisplay}
          </p>
        )}
        {/* #424: SR-only countdown — announces at key intervals only.
            #758 item 6: routed through t() with i18next plural keys
            (srCountdownMinutes/srCountdownSeconds) instead of hardcoded
            English with manual pluralization. */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {countdown !== null && countdown > 0 && (countdown % 60 === 0 || countdown === 30)
            ? countdown >= 60
              ? t('pairing.srCountdownMinutes', { count: Math.floor(countdown / 60) })
              : t('pairing.srCountdownSeconds', { count: countdown })
            : ''}
        </p>
        {isExpired && !error && (
          <div className="pairing-expired flex items-center gap-2 mt-1">
            <p className="text-xs text-destructive font-medium flex-1">
              {t('pairing.sessionExpired')}
            </p>
            <Button
              variant="outline"
              size="sm"
              ref={retryBtnRef as React.RefObject<HTMLButtonElement>}
              onClick={onRetry}
              className="pairing-retry-expired-btn shrink-0"
            >
              {t('pairing.retryButton')}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
