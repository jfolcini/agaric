import { AlertCircle, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

import { alertVariants } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionHeading } from '@/components/ui/section-heading'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { useBootStore } from '@/stores/boot'

/**
 * How long a start may take before the screen says the notes are being made
 * ready and asks to keep the app open: a start that long is a backend that
 * is still backing up and updating the notes, which closing only restarts.
 */
const SLOW_START_MS = 3_000

/** Mounted for one start, so each start counts its own time. */
function StartingText() {
  const { t } = useTranslation()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_START_MS)
    return () => clearTimeout(id)
  }, [])
  return (
    <p className="appear-late max-w-sm px-4 text-center text-sm text-muted-foreground">
      {t(slow ? 'boot.preparingNotes' : 'boot.starting')}
    </p>
  )
}

export function BootGate({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const { state, error, advice, boot } = useBootStore(
    useShallow((s) => ({ state: s.state, error: s.error, advice: s.advice, boot: s.boot })),
  )
  const [retrying, setRetrying] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const [copied, setCopied] = useState(false)
  const diagnostics = useMemo(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'n/a'
    const platform = typeof navigator !== 'undefined' ? navigator.platform : 'n/a'
    return [
      `Error: ${error}`,
      `User-Agent: ${ua}`,
      `Platform: ${platform}`,
      // oxlint-disable-next-line react/purity -- the report is stamped once per error, not per render
      `Time: ${new Date().toISOString()}`,
    ].join('\n')
  }, [error])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(diagnostics)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard write may fail in some browsers; ignore.
    }
  }

  useEffect(() => {
    // `boot` records its failure in the store's `error` state; never rejects.
    void boot()
  }, [boot])

  if (state === 'booting') {
    return (
      <div
        aria-live="polite"
        className="flex h-screen flex-col items-center justify-center gap-3 transition-opacity duration-moderate"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- <output> takes phrasing content only, and this wraps a <p>
        role="status"
      >
        <Spinner size="xl" className="appear-late text-muted-foreground" aria-hidden="true" />
        <StartingText />
      </div>
    )
  }

  if (state === 'error') {
    return (
      <ScrollArea className="h-screen">
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-4 transition-opacity duration-moderate">
          <div
            className={cn(alertVariants({ tone: 'error' }), 'flex flex-col items-center gap-3 p-8')}
            role="alert"
          >
            <AlertCircle className="size-8" />
            <SectionHeading level={2} size="section">
              {t('boot.failedToStart')}
            </SectionHeading>
            <p className="max-w-sm text-center whitespace-pre-line">
              {advice ?? t('boot.failedToStartHint')}
            </p>
            <Button
              variant="alert"
              onClick={() => {
                setRetrying(true)
                // Gate on the promise, not on `state`: `boot` records a hard
                // failure by re-`set`ting the same `error` state, so a second
                // failure changes nothing for an effect to observe and the
                // button would stay disabled forever.
                void boot().finally(() => setRetrying(false))
              }}
              loading={retrying}
            >
              <RefreshCw />
              {t('action.retry')}
            </Button>
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="text-xs underline-offset-2 hover:underline focus-ring-visible"
              data-testid="boot-show-details"
            >
              {showDetails ? t('boot.hideDetailsButton') : t('boot.showDetailsButton')}
            </button>
            {showDetails && (
              <div
                className="mt-2 w-full max-w-md flex flex-col gap-2"
                data-testid="boot-diagnostics"
              >
                <ScrollArea orientation="horizontal" className="bg-background border rounded-md">
                  <pre className="text-xs p-3 whitespace-pre-wrap font-mono text-foreground/80">
                    {diagnostics}
                  </pre>
                </ScrollArea>
                <Button
                  variant="alert"
                  size="sm"
                  onClick={() => void handleCopy()}
                  data-testid="boot-copy-diagnostics"
                >
                  {copied ? t('boot.copiedLabel') : t('boot.copyDiagnosticsLabel')}
                </Button>
              </div>
            )}
          </div>
        </div>
      </ScrollArea>
    )
  }

  return <>{children}</>
}
