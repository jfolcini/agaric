/**
 * Opening a page in a background tab, the way a browser opens a middle-clicked
 * or Ctrl/Cmd+clicked link: a new tab behind the active one, with the view left
 * as it is. A Shift+clicked link opens in the side pane instead.
 */

import type React from 'react'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import { announce } from '@/lib/announcer'
import type { NavigateToPageFn } from '@/lib/block-events'
import { pageLinkIdAt } from '@/lib/link-chip'
import { useTabsStore } from '@/stores/tabs'

export type OpenInBackgroundTab = (pageId: string, title: string, blockId?: string) => void

/**
 * The opener, or `undefined` on a touch phone, where `TabBar` is hidden and a
 * background tab could never be reached.
 */
export function useOpenInBackgroundTab(): OpenInBackgroundTab | undefined {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const openInBackgroundTab = useTabsStore((s) => s.openInBackgroundTab)
  const open = useCallback<OpenInBackgroundTab>(
    (pageId, title, blockId) => {
      openInBackgroundTab(pageId, title, blockId)
      // Nothing on screen moves, so a screen reader would hear nothing.
      announce(t('tabs.openedInBackground', { title }))
    },
    [openInBackgroundTab, t],
  )
  return isTouch && phoneLayout ? undefined : open
}

/**
 * The click on a page's name: here, or with Ctrl/Cmd in a tab behind and with Shift in the side
 * pane, where there is one.
 */
export function useOpenPageOnClick(): (e: React.MouseEvent, pageId: string, title: string) => void {
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const openInBackgroundTab = useOpenInBackgroundTab()
  const openInSidePane = useOpenInSidePane()
  return useCallback(
    (e, pageId, title) => {
      if ((e.ctrlKey || e.metaKey) && openInBackgroundTab) openInBackgroundTab(pageId, title)
      else if (e.shiftKey && openInSidePane) openInSidePane(pageId, title)
      else navigateToPage(pageId, title)
    },
    [navigateToPage, openInBackgroundTab, openInSidePane],
  )
}

/**
 * Opens a link chip's target in a new tab behind the active one, on the block a `((ref))` names;
 * `'side-pane'` opens its page in the side pane instead, where there is one.
 */
export type OpenLinkInNewTab = (linkId: string, where?: 'tab' | 'side-pane') => void

/**
 * The opener for a link chip's target, given the editor's link navigation
 * (`useBlockNavigateToLink`), or `undefined` on a touch phone, as `useOpenInBackgroundTab`.
 */
export function useOpenLinkInNewTab(
  navigate: (linkId: string, openPage: NavigateToPageFn) => Promise<void>,
): OpenLinkInNewTab | undefined {
  const openInBackgroundTab = useOpenInBackgroundTab()
  const openInSidePane = useOpenInSidePane()
  return useMemo(
    () =>
      openInBackgroundTab &&
      ((linkId, where = 'tab') =>
        void navigate(linkId, (pageId, title = '', blockId) => {
          if (where === 'side-pane' && openInSidePane) openInSidePane(pageId, title)
          else openInBackgroundTab(pageId, title, blockId)
        })),
    [navigate, openInBackgroundTab, openInSidePane],
  )
}

export interface MiddleClickProps {
  onMouseDown?: (e: React.MouseEvent) => void
  onMouseUp?: (e: React.MouseEvent) => void
  onAuxClick?: (e: React.MouseEvent) => void
}

/**
 * Mouse props that hand a middle click to the opener `openFor` returns for the
 * event's target; `undefined` means the target opens nothing and leaves the
 * click to the browser. A middle click fires no `click`, so the element's own
 * navigation never runs; the browser's own middle-button actions, autoscroll
 * on `mousedown` and the X11 primary-selection paste on `mouseup`, are
 * cancelled.
 */
export function delegatedMiddleClickProps(
  openFor: (e: React.MouseEvent) => (() => void) | undefined,
): MiddleClickProps {
  const cancel = (e: React.MouseEvent) => {
    if (e.button === 1 && openFor(e) !== undefined) e.preventDefault()
  }
  return {
    onMouseDown: cancel,
    onMouseUp: cancel,
    onAuxClick: (e) => {
      if (e.button !== 1) return
      const open = openFor(e)
      if (open === undefined) return
      e.preventDefault()
      // The innermost target wins: an enclosing row must not open its page too.
      e.stopPropagation()
      open()
    },
  }
}

/**
 * Mouse props for one element that opens a page on a click: with Ctrl/Cmd held
 * the click is `openInTab`'s, and with Shift `openInPane`'s. A control of its
 * own inside the element keeps its clicks, and without an opener the click
 * stays the element's.
 */
export function modifiedClickProps(
  openInTab: (() => void) | undefined,
  openInPane: (() => void) | undefined,
): { onMouseDown: (e: React.MouseEvent) => void; onClickCapture: (e: React.MouseEvent) => void } {
  const openerFor = (e: React.MouseEvent) => {
    if (e.button !== 0) return undefined
    // React hands over the clicks in a popover opened from here too, which is not in here.
    if (!e.currentTarget.contains(e.target as Node)) return undefined
    const control = (e.target as Element).closest('button, a, input, [role="link"]')
    if (control !== e.currentTarget && e.currentTarget.contains(control)) return undefined
    if (e.ctrlKey || e.metaKey) return openInTab
    return e.shiftKey ? openInPane : undefined
  }
  return {
    // A Shift+press would stretch the text selection to here before the click opens it.
    onMouseDown: (e) => {
      if (e.shiftKey && openerFor(e) !== undefined) e.preventDefault()
    },
    // Capture: before the element's own click, which opens the page in this tab.
    onClickCapture: (e) => {
      const open = openerFor(e)
      if (open === undefined) return
      e.preventDefault()
      e.stopPropagation()
      open()
    },
  }
}

export interface LinkClickProps extends MiddleClickProps {
  onClickCapture: (e: React.MouseEvent) => void
}

/**
 * Mouse props for a container of link chips: a middle click or a Ctrl/Cmd+click
 * on a chip opens its target in a background tab, and a Shift+click in the side
 * pane. A click anywhere else is left alone, so Ctrl+click still selects a
 * block and Shift+click still extends the selection.
 */
export function delegatedLinkClickProps(open: OpenLinkInNewTab): LinkClickProps {
  const middleClick = delegatedMiddleClickProps((e) => {
    const linkId = pageLinkIdAt(e.target)
    return linkId === undefined ? undefined : () => open(linkId)
  })
  return {
    ...middleClick,
    onMouseDown: (e) => {
      middleClick.onMouseDown?.(e)
      // A Shift+press would stretch the text selection to the chip before the click opens it.
      if (e.button === 0 && e.shiftKey && pageLinkIdAt(e.target) !== undefined) e.preventDefault()
    },
    // Capture: a chip's own click handler stops the click and follows the link in this tab.
    onClickCapture: (e) => {
      if (e.button !== 0 || !(e.ctrlKey || e.metaKey || e.shiftKey)) return
      const linkId = pageLinkIdAt(e.target)
      if (linkId === undefined) return
      e.preventDefault()
      e.stopPropagation()
      if (e.ctrlKey || e.metaKey) open(linkId)
      else open(linkId, 'side-pane')
    },
  }
}
