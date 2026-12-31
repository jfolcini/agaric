/**
 * HistoryNavButtons — the header's Back / Forward, shown on every view except
 * a touch phone. There Android's system back walks the same history
 * (`back-handlers.ts`), and the row's width goes to the journal stepper; an open
 * page's bar has Back alone (`PhoneBackButton`). A narrow
 * desktop window keeps them: it has no system back. Hidden, not
 * unmounted, so the e2e specs can still drive the phone's `goBack` through it.
 *
 * Steps through `@/stores/navigation-history`: journal periods, pages and
 * views in the order they were visited, per space. A right click, or a hold, lists
 * the steps. Arrows rather than
 * chevrons so they never read as the journal's previous / next day.
 */

import { ArrowLeft, ArrowRight, FileText } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { MenuTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { getShortcutKeys, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import { marksBack } from '@/lib/mark-above'
import { NAV_ITEMS } from '@/lib/nav-items'
import { cn } from '@/lib/utils'
import { locationName } from '@/stores/location-name'
import {
  type NavHistory,
  type NavLocation,
  selectNavHistory,
  useNavigationStore,
} from '@/stores/navigation'
import {
  canStep,
  goToStep,
  navigateBack,
  navigateForward,
  stepsAhead,
} from '@/stores/navigation-history'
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

/** How long the mouse holds a button until its menu opens, as in a browser. */
const HOLD_MS = 500

/** The icon the place has where it is listed: a page's own, or its view's in the sidebar. */
function LocationIcon({ loc }: { loc: NavLocation }): React.ReactNode {
  if (loc.kind === 'page') return <PageIcon pageId={loc.pageId} fallback={<FileText />} />
  const view = loc.kind === 'view' ? loc.view : 'journal'
  const Icon = NAV_ITEMS.find((item) => item.id === view)?.icon
  return Icon && <Icon />
}

function HistoryButton({ delta }: { delta: -1 | 1 }): React.ReactElement {
  const { t } = useTranslation()
  const history = useNavHistory()
  const steps = stepsAhead(history, delta)
  const label = t(delta === -1 ? 'nav.back' : 'nav.forward')
  const keys = getShortcutKeys(delta === -1 ? 'navigateBack' : 'navigateForward')
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined)
  const letGo = () => clearTimeout(hold.current)
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    // Touch has a hold of its own, the menu's.
    if (e.button !== 0 || e.pointerType !== 'mouse') return
    const { currentTarget, clientX, clientY } = e
    hold.current = setTimeout(() => {
      currentTarget.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }),
      )
    }, HOLD_MS)
  }
  useEffect(() => letGo, [])
  return (
    <MenuTarget
      rows={steps.map((at) => ({
        id: String(at),
        icon: <LocationIcon loc={history.entries[at] as NavLocation} />,
        label: locationName(history.entries[at] as NavLocation),
        onSelect: () => goToStep(at),
      }))}
      disabled={steps.length === 0}
    >
      <IconButton
        variant="ghost"
        size="icon-xs"
        ariaLabel={label}
        aria-keyshortcuts={toAriaKeyshortcuts(keys)}
        tooltip={label}
        shortcut={keys}
        disabled={steps.length === 0}
        onClick={delta === -1 ? navigateBack : navigateForward}
        onPointerDown={onPointerDown}
        onPointerUp={letGo}
        onPointerLeave={letGo}
        // The journal's date needs Forward's room in a window as narrow.
        className={cn(delta === 1 && 'max-[390px]:hidden')}
      >
        {delta === -1 ? <ArrowLeft /> : <ArrowRight />}
      </IconButton>
    </MenuTarget>
  )
}

export function HistoryNavButtons(): React.ReactElement {
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()

  return (
    <div className="flex shrink-0 items-center gap-0.5" hidden={isTouch && phoneLayout}>
      <HistoryButton delta={-1} />
      <HistoryButton delta={1} />
    </div>
  )
}
