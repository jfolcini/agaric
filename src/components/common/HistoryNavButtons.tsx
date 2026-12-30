/**
 * HistoryNavButtons — the header's Back / Forward, shown on every view except
 * a touch phone. There Android's system back walks the same history
 * (`back-handlers.ts`), and the row's width goes to the journal stepper; an open
 * page's bar has Back alone (`PhoneBackButton`). A narrow
 * desktop window keeps them: it has no system back. Hidden, not
 * unmounted, so the e2e specs can still drive the phone's `goBack` through it.
 *
 * Steps through `@/stores/navigation-history`: journal periods, pages and
 * views in the order they were visited, per space. Arrows rather than
 * chevrons so they never read as the journal's previous / next day.
 */

import { ArrowLeft, ArrowRight } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { getShortcutKeys, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import { marksBack } from '@/lib/mark-above'
import { type NavHistory, selectNavHistory, useNavigationStore } from '@/stores/navigation'
import { canStep, navigateBack, navigateForward } from '@/stores/navigation-history'
import { useResolveStore } from '@/stores/resolve'
import { LEGACY_SPACE_KEY, useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

function useNavHistory(): NavHistory {
  const spaceKey = useSpaceStore((s) => s.currentSpaceId ?? LEGACY_SPACE_KEY)
  // Deleted pages and closed tabs are stepped over, so either can leave an arrow with nowhere to go.
  useResolveStore((s) => s.version)
  useTabsStore((s) => s.tabs)
  return useNavigationStore((s) => selectNavHistory(s, spaceKey))
}

/** A phone page's Back, which stands in the menu button's place while there is a step back. */
export function PhoneBackButton(): React.ReactElement | null {
  const { t } = useTranslation()
  if (!canStep(useNavHistory(), -1)) return null
  return (
    <Button
      ref={marksBack}
      variant="ghost"
      size="icon-xs"
      data-bar-back
      className="-ml-3"
      aria-label={t('nav.back')}
      onClick={navigateBack}
    >
      <ArrowLeft aria-hidden="true" />
    </Button>
  )
}

export function HistoryNavButtons(): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const history = useNavHistory()
  const backKeys = getShortcutKeys('navigateBack')
  const forwardKeys = getShortcutKeys('navigateForward')

  return (
    <div className="flex shrink-0 items-center gap-0.5" hidden={isTouch && phoneLayout}>
      <IconButton
        variant="ghost"
        size="icon-xs"
        ariaLabel={t('nav.back')}
        aria-keyshortcuts={toAriaKeyshortcuts(backKeys)}
        tooltip={t('nav.back')}
        shortcut={backKeys}
        disabled={!canStep(history, -1)}
        onClick={navigateBack}
      >
        <ArrowLeft />
      </IconButton>
      <IconButton
        variant="ghost"
        size="icon-xs"
        ariaLabel={t('nav.forward')}
        aria-keyshortcuts={toAriaKeyshortcuts(forwardKeys)}
        tooltip={t('nav.forward')}
        shortcut={forwardKeys}
        disabled={!canStep(history, 1)}
        onClick={navigateForward}
        // The journal's date needs the room in a window as narrow.
        className="max-[380px]:hidden"
      >
        <ArrowRight />
      </IconButton>
    </div>
  )
}
