/**
 * BookmarksSection — the sidebar's collapsible Bookmarks list.
 *
 * There is ONE bookmark list, the `bookmark` page property, and this
 * is the sidebar view over it. The page header, the Pages browser rows and its batch
 * toolbar write the same list, so a page bookmarked anywhere appears here.
 * (A `pinned` flag on recent pages would be a second feature with the same
 * name.)
 *
 * Titles come from the app-wide resolve cache rather than from the bookmark
 * list, so a rename shows at once. A bookmark the cache has never held — a
 * page created or synced in since the last preload — is resolved on demand,
 * space-scoped, rather than dropped.
 *
 * Bookmarks and their order sync between devices. The list shows the stored
 * order, and dragging a row (or Space, arrows, Space) rewrites the moved
 * page's number. This is the only surface that shows that order; the
 * Pages browser's Bookmarks group follows its own sort.
 *
 * The disclosure state is a per-client view preference, so it lives in the
 * preferences registry (`PREFERENCES.bookmarksCollapsed`) rather than with
 * the bookmarks themselves.
 */

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS, getEventCoordinates } from '@dnd-kit/utilities'
import { Bookmark, BookmarkX, PanelRight } from 'lucide-react'
import type React from 'react'
import { type ReactElement, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { reorderAccessibility, useReorderSensors } from '@/components/layout/reorder-dnd'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useFocusNear } from '@/hooks/useFocusNear'
import { useOpenPageOnClick } from '@/hooks/useOpenInBackgroundTab'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import { useStarredPages } from '@/hooks/useStarredPages'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { resolveStoreTitle } from '@/lib/block-title'
import { displayPageTitle } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { getPageDisplayName } from '@/lib/page-display'
import { dragPageOver, dropPageAt, leavePageDrag } from '@/lib/page-drag'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/** Shared empty set, so a space with nothing asked yet keeps a stable identity. */
const EMPTY_IDS: ReadonlySet<string> = new Set()

interface BookmarkEntry {
  pageId: string
  title: string
}

interface SortableBookmarkProps extends BookmarkEntry {
  isOpen: boolean
  onOpen: (e: React.MouseEvent, pageId: string, title: string) => void
  onRemove: (pageId: string) => void
}

/** One bookmark row. The whole button is the drag handle; the remove action is not. */
function SortableBookmark({ pageId, title, isOpen, onOpen, onRemove }: SortableBookmarkProps) {
  const { t } = useTranslation()
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: pageId })
  const stored = title || t('recent.untitled')
  const fullTitle = displayPageTitle(stored)
  // The leaf first: a date format may hold slashes.
  const label = displayPageTitle(getPageDisplayName(stored, 'leaf').label)
  const openInPane = useOpenInSidePane()
  const menuItems = [
    ...(openInPane
      ? [
          {
            icon: <PanelRight />,
            label: t('sidePane.openIn'),
            onSelect: () => openInPane(pageId, title),
          },
        ]
      : []),
    {
      icon: <BookmarkX />,
      label: t('journal.dayRemoveBookmark'),
      onSelect: () => onRemove(pageId),
    },
  ]

  return (
    <SidebarMenuItem
      ref={setNodeRef}
      // Up and down only: a row carried sideways overflows the sidebar, which
      // dnd-kit then scrolls after it without end.
      style={{ transform: CSS.Translate.toString(transform && { ...transform, x: 0 }), transition }}
      className={cn(isDragging && 'z-10 rounded-md bg-sidebar-accent')}
    >
      <NewTabTarget
        pageId={pageId}
        title={title}
        items={menuItems}
        newTabFirst
        menuTitle={fullTitle}
      >
        <SidebarMenuButton
          ref={setActivatorNodeRef}
          tooltip={fullTitle}
          {...attributes}
          {...listeners}
          onKeyDown={(e) => {
            listeners?.['onKeyDown']?.(e)
            // dnd-kit hears the arrows after the view's own list does.
            if (isDragging) e.preventDefault()
          }}
          isActive={isOpen}
          aria-current={isOpen ? 'page' : undefined}
          onClick={(e) => onOpen(e, pageId, title)}
        >
          <PageIcon pageId={pageId} fallback={<Bookmark />} />
          <TruncatedText text={fullTitle}>{label}</TruncatedText>
        </SidebarMenuButton>
      </NewTabTarget>
      <SidebarMenuAction
        showOnHover
        aria-label={t('bookmarks.remove', { title: fullTitle })}
        // `SidebarMenuAction` already grows its hit area by
        // `after:-inset-2` (36px) on the mobile breakpoint and on touch; -inset-3
        // around the 20px button is the 44px touch target.
        className="coarse:after:-inset-3"
        onClick={() => onRemove(pageId)}
      >
        <BookmarkX />
      </SidebarMenuAction>
    </SidebarMenuItem>
  )
}

export interface BookmarksSectionProps {
  /** The page on screen, whose row is marked. */
  openPageId?: string | undefined
}

export function BookmarksSection({ openPageId }: BookmarksSectionProps): ReactElement {
  const { t } = useTranslation()
  const listRef = useFocusNear<HTMLUListElement>('li')
  const [collapsed, setCollapsed] = usePreference(PREFERENCES.bookmarksCollapsed)

  const { starredIds, loaded, remove, move } = useStarredPages()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // Re-resolve when the cache lands new titles, a rename edits one, or a
  // space switch flushes the previous space's entries.
  const resolveVersion = useResolveStore((s) => s.version)
  /**
   * The bookmark ids this section has asked the backend about and had an
   * answer for — whether or not the answer contained them — and the space they
   * were asked in.
   *
   * An id the answer left out (another space's, or purged) belongs here so the
   * ask is not repeated: the store write that follows an answer bumps
   * `resolveVersion`, which recomputes the pending set below, which would
   * re-fire the resolve effect for that id forever.
   *
   * Dropped on every space switch, because switching AWAY flushes that space's
   * cache (`clearAllForSpace`, `useAppSpaceLifecycle`) while this component
   * stays mounted and keeps the set. Coming back, those ids are uncached AND
   * already recorded as asked, so they would be neither rendered nor pending —
   * the false empty state this whole change exists to remove. The space a
   * switch lands on may list nothing to ask about, so the reset cannot wait
   * for its first answer.
   */
  const [asked, setAsked] = useState<{ space: string | null; ids: ReadonlySet<string> }>(() => ({
    space: currentSpaceId,
    ids: EMPTY_IDS,
  }))
  if (asked.space !== currentSpaceId) setAsked({ space: currentSpaceId, ids: EMPTY_IDS })
  const askedIds = asked.space === currentSpaceId ? asked.ids : EMPTY_IDS

  /**
   * The one pass over the bookmark list: what this space can render, and what
   * it still has to ask about.
   *
   * `pendingIds` are the starred ids the cache does not hold and that have not
   * been looked up. `preload` scans on boot, on a space switch and on
   * `sync:complete` only, so a page bookmarked in the session it was created
   * in — or synced in from another device — is in neither list, and dropping
   * it left the section claiming the user had no bookmarks at all.
   */
  const { bookmarks, pendingKey } = useMemo(() => {
    const resolve = useResolveStore.getState()
    const resolved: BookmarkEntry[] = []
    const pending: string[] = []
    for (const id of starredIds) {
      if (resolve.isResolved(id)) {
        // A trashed page stays starred (a restore lists it again) but is not
        // listed: every click on it would only toast "in the trash".
        if (resolve.resolveStatus(id) === 'active') {
          resolved.push({ pageId: id, title: resolve.resolveTitle(id) })
        }
      } else if (!askedIds.has(id)) pending.push(id)
    }
    // A string, not the array: the effect below re-runs on identity, and this
    // memo recomputes on every `resolveVersion` bump — a page-picker keystroke
    // included. A fresh array each time would cancel an in-flight
    // lookup and re-issue it per keystroke. ULIDs carry no spaces.
    return { bookmarks: resolved, pendingKey: pending.join(' ') }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `resolveVersion` IS the dependency; the store is read imperatively so the memo does not re-run per unrelated cache write
  }, [starredIds, resolveVersion, askedIds])

  useEffect(() => {
    const pendingIds = pendingKey === '' ? [] : pendingKey.split(' ')
    // Fail closed while the space store hydrates, as `preload` does: an
    // unscoped resolve would serve another space's title here.
    if (pendingIds.length === 0 || currentSpaceId == null) return
    let cancelled = false
    void (async () => {
      try {
        // Space-scoped, so a bookmark from another space drops out of the
        // response and stays hidden — the barrier the cache lookup gives the
        // already-resolved ids.
        const rows = unwrap(
          await commands.batchResolve(pendingIds, { kind: 'active', space_id: currentSpaceId }),
        )
        if (cancelled) return
        // Marked before the store write so one render sees both.
        setAsked((prev) => {
          const ids = new Set(prev.space === currentSpaceId ? prev.ids : EMPTY_IDS)
          for (const id of pendingIds) ids.add(id)
          return { space: currentSpaceId, ids }
        })
        useResolveStore.getState().batchSet(
          rows.map((r) => ({
            id: r.id,
            title: resolveStoreTitle(r.block_type, r.title),
            deleted: r.deleted,
          })),
        )
      } catch (err) {
        // Deliberately still pending: an id we never got an answer for must not
        // count towards the empty state.
        logger.warn('BookmarksSection', 'Failed to resolve bookmarked pages', undefined, err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pendingKey, currentSpaceId])

  const openPage = useOpenPageOnClick()
  const { isMobile, setOpenMobile } = useSidebar()

  const sensors = useReorderSensors()
  const dndAccessibility = reorderAccessibility(
    t,
    (id: UniqueIdentifier) => bookmarks.find((b) => b.pageId === id)?.title || t('recent.untitled'),
    t('bookmarks.reorderInstructions'),
  )

  /** Where a drag is once it has left the sidebar, or null. */
  const outOfSidebar = ({ activatorEvent, delta }: DragMoveEvent) => {
    const start = getEventCoordinates(activatorEvent)
    const sidebar = (activatorEvent.target as Element | null)?.closest('[data-sidebar="sidebar"]')
    const box = sidebar?.getBoundingClientRect()
    if (start === null || box === undefined) return null
    const x = start.x + delta.x
    const y = start.y + delta.y
    return x < box.left || x > box.right || y < box.top || y > box.bottom ? { x, y } : null
  }

  // The text under it shows where the link would land, as for a recent page's native drag.
  const handleDragMove = (e: DragMoveEvent) => {
    const at = outOfSidebar(e)
    if (at) dragPageOver(String(e.active.id), at.x, at.y)
    else leavePageDrag(String(e.active.id))
  }

  // A bookmark dragged out of the sidebar is a page dragged into what it is
  // dropped on (`page-drag.ts`). One task later: a press that blurred the block
  // editor keeps it on its block until the press ends (`useEditorBlur`), and a
  // link dropped into it then would be lost.
  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    const at = outOfSidebar(e)
    leavePageDrag(String(active.id))
    if (at) {
      setTimeout(() => dropPageAt(String(active.id), at.x, at.y))
      return
    }
    if (over) move(String(active.id), String(over.id))
  }

  const openBookmark = (e: React.MouseEvent, pageId: string, title: string) => {
    openPage(e, pageId, title)
    if (isMobile) setOpenMobile(false)
  }

  return (
    <SidebarGroup data-testid="sidebar-bookmarks">
      {/*
       * Unlike a static `SidebarGroupLabel`, this header has to
       * disclose, so it borrows the app's disclosure header and
       * takes the group-label metrics (h-8 / px-2 / text-xs). Hidden in the
       * icon rail for the same reason `SidebarGroupLabel` is: there is no
       * room for a text header there.
       */}
      <CollapsiblePanelHeader
        isCollapsed={collapsed}
        onToggle={() => setCollapsed((prev) => !prev)}
        testId="sidebar-bookmarks-toggle"
        className="h-8 px-2 py-0 text-xs font-medium group-data-[collapsible=icon]:hidden coarse:h-(--touch-target)"
      >
        {t('bookmarks.title')}
      </CollapsiblePanelHeader>

      {!collapsed && (
        <SidebarGroupContent>
          {bookmarks.length === 0 ? (
            // Claim emptiness only when it is true: the list has been read
            // and every bookmark looked up. While one is still pending this
            // would tell a user with bookmarks that they have none.
            // The hint has no icon-rail layout, and the rail already hides
            // the header that explains it.
            loaded && pendingKey === '' ? (
              <p className="px-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                {t('bookmarks.emptyHint')}
              </p>
            ) : null
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragMove={handleDragMove}
              onDragEnd={handleDragEnd}
              onDragCancel={({ active }) => leavePageDrag(String(active.id))}
              accessibility={dndAccessibility}
            >
              <SortableContext
                items={bookmarks.map((b) => b.pageId)}
                strategy={verticalListSortingStrategy}
              >
                <SidebarMenu ref={listRef} aria-label={t('bookmarks.title')}>
                  {bookmarks.map((page) => (
                    <SortableBookmark
                      key={page.pageId}
                      pageId={page.pageId}
                      title={page.title}
                      isOpen={page.pageId === openPageId}
                      onOpen={openBookmark}
                      onRemove={remove}
                    />
                  ))}
                </SidebarMenu>
              </SortableContext>
            </DndContext>
          )}
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  )
}
