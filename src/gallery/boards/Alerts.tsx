import type { ReactElement } from 'react'
import { useEffect } from 'react'

import { ListErrorState } from '@/components/common/ListViewState'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { useTheme } from '@/hooks/useTheme'
import { notify } from '@/lib/notify'

const FOREVER = { duration: Number.POSITIVE_INFINITY }

/** The inline message in each tone, and one toast of each tone. */
export function Alerts(): ReactElement {
  const { isDark } = useTheme()
  useEffect(() => {
    const action = { label: 'Undo', onClick: () => undefined }
    // Fixed ids: StrictMode runs an effect twice in development.
    notify('Captured to today', { ...FOREVER, id: 'plain' })
    notify('Moved to Trash', { ...FOREVER, id: 'undo', action })
    notify.success('Exported 24 pages', { ...FOREVER, id: 'success' })
    notify.warning('The mirror folder is not there', { ...FOREVER, id: 'warning' })
    notify.retry(new Error('Could not sync'), () => undefined, { ...FOREVER, id: 'retry' })
  }, [])
  return (
    <div className="flex max-w-full flex-col gap-3" style={{ width: '36rem' }}>
      <ListErrorState onRetry={() => undefined} />
      <Alert
        tone="error"
        title="Could not search your notes"
        action={
          <Button variant="alert" size="sm">
            Retry
          </Button>
        }
      >
        Your notes are safe. Try again in a moment.
      </Alert>
      <Alert tone="warning">Only the first 5,000 results are shown.</Alert>
      <Alert tone="note" title="Two blocks share an id">
        Nothing to do: the newer one is used.
      </Alert>
      <Alert tone="info" size="sm">
        Pick a page to link
      </Alert>
      {/* A transformed box is what the toasts' fixed position then refers to. */}
      <div className="relative" style={{ height: '24rem', transform: 'translateZ(0)' }}>
        <Toaster
          theme={isDark ? 'dark' : 'light'}
          richColors
          expand
          closeButton
          visibleToasts={5}
        />
      </div>
    </div>
  )
}
