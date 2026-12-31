/**
 * TabBar — horizontal tab bar mounted at the app-shell level.
 *
 * Renders one button per open tab. Hidden when only a single tab is open, and
 * on a touch phone, which navigates through the sidebar and breadcrumbs.
 * Each tab shows the page title (label) and a close area (X icon).
 *
 * The strip is a recessed band that ends in a hairline. The active tab is
 * attached to the content below it: it takes the page background, covers the
 * hairline beneath itself, and carries a 2 px `tab-indicator` bar along its
 * square top edge, with no other border. In any other view than its page it is
 * the place to return to: it lies on the strip like the inactive tabs, plain
 * muted text there, with its label in ink after a small dot.
 *
 * A caret button left of the strip opens `TabSwitcher`: every open tab under
 * a filter input, as Chrome's tab search. Clicking a tab only activates it.
 *
 * Implements ARIA tablist pattern with ArrowLeft/ArrowRight + Home/End
 * keyboard navigation using automatic activation (focus follows selection).
 * A right click, or a hold on touch, offers to close it, the others, or those to
 * its right; the + after the last tab opens what Ctrl+T does.
 * Dragging a tab, or Space, arrows, Space, moves it, as the sidebar's
 * bookmarks move (`reorder-dnd.ts`).
 *
 * The close area is a `<span>` (not a `<button>`) to avoid nested-interactive
 * a11y violations inside `role="tab"` (and `role="option"` in the switcher).
 * Close also available via a middle click, Ctrl+W and Delete / Backspace on a
 * focused tab.
 */

import { closestCenter, DndContext, type DragEndEvent, type UniqueIdentifier } from '@dnd-kit/core'
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { cva } from 'class-variance-authority'
import { ArrowRightToLine, ChevronDown, CopyX, Plus, X } from 'lucide-react'
import type React from 'react'
import { Suspense, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MenuTarget, type TargetMenuItem } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { reorderAccessibility, useReorderSensors } from '@/components/layout/reorder-dnd'
import type { TabSwitcherListProps } from '@/components/layout/TabSwitcherList'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { SCROLL_ONLY_WHEN_WIDER, ScrollArea } from '@/components/ui/scroll-area'
import { TruncatedText } from '@/components/ui/truncated-text'
import { openNewTab } from '@/hooks/useAppKeyboardShortcuts'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useJournalDateFormat } from '@/hooks/useJournalDateFormat'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { delegatedMiddleClickProps } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { formatJournalTitle, isDateFormattedPage } from '@/lib/date-utils'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { lazyPart } from '@/lib/lazy-with-preload'
import { getPageDisplayName } from '@/lib/page-display'
import { cn } from '@/lib/utils'
import { wheelScrollsSideways } from '@/lib/wheel-scroll'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import {
  holdsPage,
  selectActiveTabIndexForSpace,
  selectTabsForSpace,
  useTabsStore,
} from '@/stores/tabs'

// Every tab overlaps the strip's hairline (`-mb-px`) so the active one's
// background opens into the content. The strip's scroll viewport clips below
// that line, so the focus ring is drawn inside the tab.
const tabVariants = cva(
  'flex items-center gap-1 px-3 py-1 -mb-px border-t-2 text-sm truncate max-w-[120px] md:max-w-[200px] cursor-pointer select-none focus-ring-visible focus-visible:-outline-offset-3 coarse:min-h-(--touch-target)',
  {
    variants: {
      state: {
        inactive: 'rounded-t-md border-t-transparent text-muted-foreground hover:bg-accent/50',
        editing: 'border-t-tab-indicator bg-background font-medium text-foreground',
        elsewhere:
          'rounded-t-md border-t-transparent text-foreground hover:bg-accent/50 before:size-1 before:shrink-0 before:rounded-full before:bg-muted-foreground forced-colors:before:bg-[CanvasText]',
      },
    },
  },
)

// Lazy: cmdk loads when the switcher first opens.
const TabSwitcherList = lazyPart(() =>
  import('@/components/layout/TabSwitcherList').then((m) => ({ default: m.TabSwitcherList })),
)

function TabSwitcher({ onActivate, ...listProps }: TabSwitcherListProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          variant="ghost"
          size="icon-xs"
          ariaLabel={t('tabs.switcher')}
          tooltip={t('tabs.switcher')}
          // The strip beside it paints over a ring drawn outside.
          className="mr-1 shrink-0 self-center focus-visible:-outline-offset-3"
        >
          <ChevronDown />
        </IconButton>
      </PopoverTrigger>
      <MenuPopoverContent align="start" className="w-72 p-0" aria-label={t('tabs.switcher')}>
        <Suspense fallback={null}>
          <TabSwitcherList
            {...listProps}
            onActivate={(index) => {
              onActivate(index)
              setOpen(false)
            }}
          />
        </Suspense>
      </MenuPopoverContent>
    </Popover>
  )
}

interface SortableTabProps {
  id: string
  pageId: string | undefined
  isActive: boolean
  isTabStop: boolean
  state: 'inactive' | 'editing' | 'elsewhere'
  fullPath: string
  label: string
  buttonRef: (el: HTMLButtonElement | null) => void
  /** The width it keeps while the pointer is on the strip, or its name's. */
  heldWidth: number | undefined
  onClick: (e: React.MouseEvent) => void
  onKeyDown: (e: React.KeyboardEvent) => void
  onClose: () => void
  menu: readonly TargetMenuItem[]
}

/**
 * One tab. The whole tab is the drag handle; while it is up, the arrows move it
 * instead of switching tabs.
 */
function SortableTab({
  id,
  pageId,
  isActive,
  isTabStop,
  state,
  fullPath,
  label,
  buttonRef,
  heldWidth,
  onClick,
  onKeyDown,
  onClose,
  menu,
}: SortableTabProps): React.ReactElement {
  const { attributes, listeners, node, setNodeRef, transform, transition, isDragging } =
    useSortable({ id })

  // Keyed on this tab becoming the active one, not on the active index: closing
  // a tab to its left shifts that index, and the strip stays where it was.
  useEffect(() => {
    if (isActive) node.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [isActive, node])

  return (
    <MenuTarget rows={menu} onRelease>
      <button
        ref={(el) => {
          setNodeRef(el)
          buttonRef(el)
        }}
        type="button"
        {...attributes}
        role="tab"
        tabIndex={isTabStop ? 0 : -1}
        // A tab announces itself as a tab, not as dnd-kit's "sortable".
        aria-roledescription={undefined}
        // dnd-kit marks a dragged button `aria-pressed`, which a tab does not take.
        aria-pressed={undefined}
        aria-selected={isActive}
        data-elsewhere={state === 'elsewhere' ? '' : undefined}
        // Along the strip only: it clips anything above or below it.
        style={{
          transform: CSS.Translate.toString(transform && { ...transform, y: 0 }),
          transition,
          width: heldWidth,
        }}
        className={cn(tabVariants({ state }), isDragging && 'z-10', heldWidth && 'shrink-0')}
        {...listeners}
        {...delegatedMiddleClickProps(() => onClose)}
        onClick={onClick}
        onKeyDown={(e) => {
          listeners?.['onKeyDown']?.(e)
          if (!isDragging && !e.defaultPrevented) onKeyDown(e)
        }}
      >
        {pageId && <PageIcon pageId={pageId} />}
        <TruncatedText className="mr-1" text={fullPath}>
          {label}
        </TruncatedText>
        <span
          data-tab-close=""
          className="ml-auto rounded-sm hover:bg-destructive/20 p-0.5 inline-flex coarse:-me-2 coarse:p-2.5"
          aria-hidden="true"
        >
          <X className="size-3" />
        </span>
      </button>
    </MenuTarget>
  )
}

/** Widths kept while the mouse closes tabs, until it leaves the strip. */
interface HeldWidths {
  tabs: Record<string, number>
  strip?: number | undefined
}
const NOTHING_HELD: HeldWidths = { tabs: {} }

export function TabBar(): React.ReactElement | null {
  const { t } = useTranslation()
  // DISPLAY-ONLY journal-tab title formatting. `fullPath`/`tab.label`
  // remain the canonical ISO identity (used for the hover, switching and
  // close announcements); only the visible leaf label is reformatted.
  const { journalDateFormat } = useJournalDateFormat()
  const displayLabel = (fullPath: string): string => {
    const leaf = getPageDisplayName(fullPath, 'leaf').label
    return isDateFormattedPage(fullPath) ? formatJournalTitle(fullPath, journalDateFormat) : leaf
  }
  // Read tabs through the per-space selector so tabs
  // opened in space-A never bleed into space-B's bar.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const all = useTabsStore((s) => selectTabsForSpace(s, currentSpaceId))
  const activeInAll = useTabsStore((s) => selectActiveTabIndexForSpace(s, currentSpaceId))
  // The empty tab of a space with no page open is not shown. Only the first can be empty: tabs
  // open behind it (`openInBackgroundTab`), and it goes once a page is shown.
  const hidden = all[0] !== undefined && !holdsPage(all[0]) ? 1 : 0
  const tabs = all.slice(hidden)
  const activeTabIndex = activeInAll - hidden
  const currentView = useNavigationStore((s) => s.currentView)
  const store = useTabsStore.getState()
  const inAll = (i: number) => i + hidden
  const switchTab = (i: number) => store.switchTab(inAll(i))
  const closeTab = (i: number) => store.closeTab(inAll(i))
  const closeOtherTabs = (i: number, which?: 'right') => store.closeOtherTabs(inAll(i), which)
  const sensors = useReorderSensors()

  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const keyNavRef = useRef(false)
  const [held, setHeld] = useState<HeldWidths>(NOTHING_HELD)
  const [strip, setStrip] = useState<HTMLElement | null>(null)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()

  const { handleKeyDown: handleListKeyDown } = useListKeyboardNavigation({
    itemCount: tabs.length,
    horizontal: true,
    homeEnd: true,
    wrap: true,
  })

  // Focus the active tab button after a key switched tabs or closed one
  useEffect(() => {
    if (keyNavRef.current) {
      tabRefs.current[activeTabIndex]?.focus()
      keyNavRef.current = false
    }
  }, [activeTabIndex, tabs.length])

  // A narrower strip can leave the active tab outside.
  const showActiveTab = useEffectEvent(() =>
    tabRefs.current[activeTabIndex]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
  )
  useEffect(() => {
    if (strip === null) return
    const resized = new ResizeObserver(() => showActiveTab())
    resized.observe(strip)
    const stopWheel = wheelScrollsSideways(strip)
    return () => {
      resized.disconnect()
      stopWheel()
      setHeld(NOTHING_HELD)
    }
  }, [strip])

  // A touch phone has no tab bar: it navigates through the sidebar and
  // breadcrumbs, and every opener of a new tab is withheld there
  // (`useOpenInBackgroundTab`). A narrow mouse window keeps its tabs.
  if (isTouch && phoneLayout) return null

  // Per decision: autohide guard preserved by explicit user direction
  // in session 461.
  if (all.length <= 1) return null

  /**
   * Close a tab with the mouse: the next one takes its width, and the strip keeps its own, which
   * would scroll it back, so the next × is where this one was.
   */
  function closeUnderPointer(i: number) {
    const width = tabRefs.current[i]?.getBoundingClientRect().width
    const next = tabs[i + 1]
    if (next && width && !isTouch) {
      setHeld(({ tabs: widths }) => ({
        tabs: { ...widths, [next.id]: width },
        strip: strip?.scrollWidth,
      }))
    }
    closeTab(i)
  }

  /** Close a tab by its key or its menu, which leaves the focus on the strip. */
  function closeAndStay(close: () => void) {
    close()
    requestAnimationFrame(() => {
      if (!focusIsFree()) return
      // One tab has no strip.
      const tab = tabRefs.current[useTabsStore.getState().activeTabIndex - hidden]
      ;(tab ?? document.getElementById('main-content'))?.focus()
    })
  }

  function handleTabClick(i: number, e: React.MouseEvent) {
    // Check if the click was on the close icon (data-close attribute)
    const target = e.target as HTMLElement
    if (target.closest('[data-tab-close]')) {
      e.stopPropagation()
      closeUnderPointer(i)
      return
    }
    switchTab(i)
  }

  function handleTabKeyDown(i: number, e: React.KeyboardEvent) {
    // Delete / Backspace on a tab closes it
    const closeKeys = getShortcutKeys('closeTabOnFocus')
      .split('/')
      .map((k) => k.trim().toLowerCase())
    if (closeKeys.includes(e.key.toLowerCase())) {
      e.preventDefault()
      closeAndStay(() => closeTab(i))
      return
    }

    // Arrow key navigation with automatic activation
    if (handleListKeyDown(e)) {
      e.preventDefault()
      // Compute the new index manually (useState is async)
      let newIndex = i
      if (e.key === 'ArrowRight') newIndex = i >= tabs.length - 1 ? 0 : i + 1
      else if (e.key === 'ArrowLeft') newIndex = i <= 0 ? tabs.length - 1 : i - 1
      else if (e.key === 'Home') newIndex = 0
      else if (e.key === 'End') newIndex = tabs.length - 1
      keyNavRef.current = true
      switchTab(newIndex)
    }
  }

  function tabState(i: number): 'inactive' | 'editing' | 'elsewhere' {
    if (i !== activeTabIndex) return 'inactive'
    return currentView === 'page-editor' ? 'editing' : 'elsewhere'
  }

  const indexOf = (id: UniqueIdentifier) => tabs.findIndex((tab) => tab.id === id)
  const dndAccessibility = reorderAccessibility(
    t,
    (id) => displayLabel(tabs[indexOf(id)]?.label || t('tabs.untitled')),
    t('tabs.reorderInstructions'),
  )
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) store.moveTab(inAll(indexOf(active.id)), inAll(indexOf(over.id)))
  }

  return (
    // Left edge matches the ViewHeaderOutletSlot rows below so the
    // chrome stack aligns vertically. The hairline is drawn twice, under the
    // caret and on the tablist, because each tab overlaps the tablist's own.
    <div data-slot="tab-bar" className="flex min-w-0 bg-muted/30">
      <div className="flex shrink-0 border-b border-border pl-(--pane-gutter) pt-1">
        <TabSwitcher
          tabs={tabs}
          activeTabIndex={activeTabIndex}
          displayLabel={displayLabel}
          onActivate={switchTab}
          onClose={closeTab}
        />
      </div>
      <ScrollArea
        orientation="horizontal"
        className="min-w-0"
        viewportProps={SCROLL_ONLY_WHEN_WIDER}
        viewportRef={setStrip}
        onPointerLeave={() => setHeld(NOTHING_HELD)}
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          accessibility={dndAccessibility}
        >
          <SortableContext
            items={tabs.map((tab) => tab.id)}
            strategy={horizontalListSortingStrategy}
          >
            <div
              role="tablist"
              aria-label={t('tabs.tabList')}
              className="flex items-end gap-1 border-b border-border pt-1 min-w-0"
              style={{ minWidth: held.strip }}
            >
              {tabs.map((tab, i) => {
                // Bug 1: tabs are space-constrained (`max-w-[120px]
                // md:max-w-[200px]`) — full namespaced paths overflow fast.
                // Display the LEAF only, with the full path on hover. The
                // empty-label fallback to "Untitled" is preserved.
                const fullPath = tab.label || t('tabs.untitled')
                return (
                  <SortableTab
                    key={tab.id}
                    id={tab.id}
                    pageId={tab.pageStack.at(-1)?.pageId}
                    isActive={i === activeTabIndex}
                    isTabStop={i === Math.max(0, activeTabIndex)}
                    state={tabState(i)}
                    fullPath={fullPath}
                    label={displayLabel(fullPath)}
                    buttonRef={(el) => {
                      tabRefs.current[i] = el
                    }}
                    onClick={(e) => handleTabClick(i, e)}
                    onKeyDown={(e) => handleTabKeyDown(i, e)}
                    heldWidth={held.tabs[tab.id]}
                    onClose={() => closeUnderPointer(i)}
                    menu={[
                      {
                        icon: <X />,
                        label: t('tabs.close'),
                        onSelect: () => closeAndStay(() => closeTab(i)),
                      },
                      {
                        icon: <CopyX />,
                        label: t('tabs.closeOthers'),
                        onSelect: () => closeAndStay(() => closeOtherTabs(i)),
                      },
                      ...(i < tabs.length - 1
                        ? [
                            {
                              icon: <ArrowRightToLine />,
                              label: t('tabs.closeToTheRight'),
                              onSelect: () => closeAndStay(() => closeOtherTabs(i, 'right')),
                            },
                          ]
                        : []),
                    ]}
                  />
                )
              })}
            </div>
          </SortableContext>
        </DndContext>
      </ScrollArea>
      <div className="flex shrink-0 grow border-b border-border pr-(--pane-gutter) pt-1">
        <IconButton
          variant="ghost"
          size="icon-xs"
          ariaLabel={t('tabs.new')}
          tooltip={t('tabs.new')}
          shortcut={getShortcutKeys('openInNewTab')}
          className="ml-1 shrink-0 self-center focus-visible:-outline-offset-3"
          onClick={openNewTab}
        >
          <Plus />
        </IconButton>
      </div>
    </div>
  )
}
