/**
 * *Exit Focus mode*, the one control Focus mode adds: a mouse's and a tablet's way out. In a row
 * of its own, so it covers no text at any width.
 */

import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { useFocusMode } from '@/hooks/useFocusMode'

export function FocusModeExit(): ReactElement | null {
  const { t } = useTranslation()
  const { on, leave } = useFocusMode()
  if (!on) return null
  return (
    <div className="flex shrink-0 justify-end px-2 pt-2 print:hidden">
      <Button
        variant="ghost"
        size="xs"
        className="text-muted-foreground"
        // The press keeps the caret in the block being typed in.
        onMouseDown={(e) => e.preventDefault()}
        onClick={leave}
      >
        {t('focusMode.exit')}
      </Button>
    </div>
  )
}
