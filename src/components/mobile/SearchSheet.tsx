/**
 * SearchSheet — unified mobile search sheet.
 *
 * Single touch entry point that collapses three desktop search
 * surfaces (Ctrl+F in-page find, Cmd+K palette, Ctrl+Shift+F
 * find-in-files) into one Sheet with two segments. The `'in-page'`
 * segment embeds `<InPageFind variant="embedded" />`; `'all-pages'`
 * embeds `<PaletteBody>`. Mutual exclusion with the desktop overlays
 * is enforced by App.tsx — the leaves themselves stay decoupled.
 *
 * Lifecycle (seed-on-entry, mirror-on-keystroke, close-only-what-we-
 * opened, container-repop reopen) lives in `useSearchSheetBridge`,
 * unit-testable in isolation.
 */

import { FileSearch, Pin, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

// Imported, not lazy: a segment that loaded after the sheet opened grew the
// sheet and moved the scope toggle out from under a tap already on its way.
import { PaletteBody } from '@/components/common/CommandPalette'
import { EmptyState } from '@/components/common/EmptyState'
import { InPageFind } from '@/components/query/InPageFind'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useLongPress } from '@/hooks/useLongPress'
import { useSearchSheetBridge } from '@/hooks/useSearchSheetBridge'
import { haptic } from '@/lib/haptics'
import {
  clearPinnedSearchScope,
  getPinnedSearchScope,
  setPinnedSearchScope,
} from '@/lib/pinned-search-scope'
import { showKeyboard } from '@/lib/platform/android-share-bridge'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'
import { type SearchSheetMode, useSearchSheetStore } from '@/stores/useSearchSheetStore'

function isWritingIn(element: Element | null): boolean {
  return element?.closest('[contenteditable="true"]') != null
}

export function SearchSheet(): React.ReactElement {
  const { t } = useTranslation()
  const { open, mode, typeRequest, close, closeForResult, setMode } = useSearchSheetStore(
    useShallow((s) => ({
      open: s.open,
      mode: s.mode,
      typeRequest: s.typeRequest,
      close: s.close,
      closeForResult: s.closeForResult,
      setMode: s.setMode,
    })),
  )
  // `useInPageFindStore.container` is `null` whenever no page surface
  // is registered (Pages list, Trash, Settings, etc.). The body
  // branches on it: empty-state when null, embedded toolbar otherwise.
  const inPageContainer = useInPageFindStore((s) => s.container)

  // The currently-pinned default scope (localStorage), used to
  // badge the matching segment and to toggle on long-press. Tracked in
  // component state so the badge updates immediately after a pin without
  // a remount. Seeded from storage on first render.
  const [pinnedScope, setPinnedScope] = useState<SearchSheetMode | null>(() =>
    getPinnedSearchScope(),
  )

  useSearchSheetBridge(open, mode)

  // The words kept from the last result opened, selected for the next to type
  // over; a frame later, once the bridge's seed is in the field.
  useEffect(() => {
    if (!open || useSearchSheetStore.getState().query === '') return
    const id = requestAnimationFrame(() => {
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.select()
    })
    return () => cancelAnimationFrame(id)
  }, [open])

  // A frame later, once the palette's field is there.
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || typeRequest === null) return
    const id = requestAnimationFrame(() => {
      contentRef.current?.querySelector('input')?.focus()
      showKeyboard()
    })
    return () => cancelAnimationFrame(id)
  }, [open, typeRequest])

  // Long-press a scope segment to pin/unpin it as the default.
  // Toggling: long-pressing the already-pinned scope clears the pin.
  const pinScope = (scope: SearchSheetMode) => {
    haptic('tick')
    if (pinnedScope === scope) {
      clearPinnedSearchScope()
      setPinnedScope(null)
      return
    }
    setPinnedSearchScope(scope)
    setPinnedScope(scope)
  }

  const inPagePinHandlers = useLongPress({ onLongPress: () => pinScope('in-page') })
  const allPagesPinHandlers = useLongPress({ onLongPress: () => pinScope('all-pages') })

  const findsInPage = mode === 'in-page' && inPageContainer !== null

  const handleOpenChange = (next: boolean) => {
    if (next) return
    // In the same step, or the page's own find bar shows for a moment and takes the focus.
    if (findsInPage) useInPageFindStore.getState().close()
    close()
  }

  // ToggleGroup's `onValueChange` may fire with `''` when the user
  // taps the active item — single-select toggle groups can de-select.
  // Ignore that case so the sheet always has an active segment.
  const handleSegmentChange = (next: string) => {
    if (next === 'in-page' || next === 'all-pages') {
      setMode(next satisfies SearchSheetMode)
    }
  }

  // `onClose` for the embedded palette — closes both stores so the
  // existing `escalate()` flow (setPendingViewQuery → onClose →
  // setView('search')) tears down the sheet en route to the search
  // view.
  const handlePaletteClose = () => {
    useCommandPaletteStore.getState().close()
    close()
  }
  const handleResultOpened = () => {
    useCommandPaletteStore.getState().close()
    closeForResult()
  }

  return (
    // Find in a page leaves the page free: no scrim, and it scrolls behind the sheet.
    <Sheet open={open} onOpenChange={handleOpenChange} modal={!findsInPage}>
      <SheetContent
        ref={contentRef}
        side="bottom"
        // Deliberately lower than SheetContent's shared viewport-minus-2rem
        // cap: 90dvh keeps the page partially visible for the in-page
        // highlight pipeline, including while the iOS keyboard is open.
        // All pages fills that cap, so the palette input stays where it
        // opened instead of riding the sheet's top edge as results narrow.
        className={mode === 'all-pages' ? 'h-[90dvh] max-h-[90dvh]' : 'max-h-[90dvh]'}
        // Suppress Radix's default first-focus — both embedded
        // surfaces auto-focus their own inputs.
        onOpenAutoFocus={(e: Event) => e.preventDefault()}
        // The menu row that opened find is gone, so the page takes the focus. The match is not
        // selected in its block, as it is on a desktop: that would bring the keyboard up.
        onCloseAutoFocus={(e: Event) => {
          // Still open, the other segment took the content's place, and the focus to its field.
          const switched = useSearchSheetStore.getState().open
          if (mode !== 'in-page' && !switched) return
          e.preventDefault()
          // Nor does it take the caret from the text that closed the sheet.
          if (!switched && !isWritingIn(document.activeElement))
            document.getElementById('main-content')?.focus({ preventScroll: true })
        }}
        // The page may take the focus then: a tap in a block goes on writing there.
        {...(findsInPage && { onBlur: undefined })}
        // A tap on the page does not end the search there. A pull on the sheet does, and writing
        // in the page: above the keyboard the sheet would cover the caret and the toolbar.
        onInteractOutside={(e) => {
          if (e.type === 'sheet.pull' || !findsInPage) return
          if (!isWritingIn(document.activeElement)) e.preventDefault()
        }}
        // Its × is in the row of the segments.
        showCloseButton={false}
        data-testid="search-sheet"
      >
        <SheetHeader>
          {/* The segment control directly below is the visible title;
              keeping a separate Sheet title would chew vertical space
              on a phone. Reserved for screen readers only. The Radix
              Sheet primitive requires a Description for axe-clean
              dialog semantics — point it at the segment-group's
              aria-label by reusing the same key. */}
          <SheetTitle className="sr-only">{t('searchSheet.title')}</SheetTitle>
          <SheetDescription className="sr-only">
            {t('searchSheet.dialogDescription')}
          </SheetDescription>
          <div className="flex items-center gap-2">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={handleSegmentChange}
              aria-label={t('searchSheet.title')}
              // Stretch the two segments over the row for thumb-friendly touch targets.
              className="min-w-0 flex-1"
            >
              <ToggleGroupItem
                value="in-page"
                aria-label={t('searchSheet.segmentInPage')}
                className="flex-1 gap-1.5"
                data-testid="search-sheet-segment-in-page"
                data-pinned={pinnedScope === 'in-page' ? 'true' : undefined}
                {...inPagePinHandlers}
              >
                {pinnedScope === 'in-page' && (
                  <Pin
                    aria-label={t('searchSheet.scopePinnedBadge')}
                    className="size-3 shrink-0"
                    fill="currentColor"
                    data-testid="search-sheet-segment-in-page-pin"
                  />
                )}
                {t('searchSheet.segmentInPage')}
              </ToggleGroupItem>
              <ToggleGroupItem
                value="all-pages"
                aria-label={t('searchSheet.segmentAllPages')}
                className="flex-1 gap-1.5"
                data-testid="search-sheet-segment-all-pages"
                data-pinned={pinnedScope === 'all-pages' ? 'true' : undefined}
                {...allPagesPinHandlers}
              >
                {pinnedScope === 'all-pages' && (
                  <Pin
                    aria-label={t('searchSheet.scopePinnedBadge')}
                    className="size-3 shrink-0"
                    fill="currentColor"
                    data-testid="search-sheet-segment-all-pages-pin"
                  />
                )}
                {t('searchSheet.segmentAllPages')}
              </ToggleGroupItem>
            </ToggleGroup>
            <IconButton
              variant="ghost"
              onClick={close}
              // The segments set the row's height; its 44 px reach past them.
              className="coarse:-my-1"
              ariaLabel={t('ui.close')}
              tooltip={t('ui.close')}
            >
              <X aria-hidden="true" />
            </IconButton>
          </div>
        </SheetHeader>
        {mode === 'in-page' ? (
          <SheetBody>
            {inPageContainer == null ? (
              <div data-testid="search-sheet-in-page-empty">
                <EmptyState
                  icon={FileSearch}
                  headingLevel="p"
                  message={t('searchSheet.emptyInPage')}
                  action={
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setMode('all-pages')}
                      data-testid="search-sheet-in-page-empty-switch"
                    >
                      {t('searchSheet.emptyInPageSwitchCta')}
                    </Button>
                  }
                />
              </div>
            ) : (
              // `onCloseRequest` routes the toolbar's Escape to the SHEET (not
              // the find store). The bridge's cleanup closes the find store as
              // part of the sheet-close transition.
              <InPageFind variant="embedded" onCloseRequest={close} />
            )}
          </SheetBody>
        ) : (
          // Not a SheetBody, which takes its content's height: here the results take the room
          // the field and the escalation card leave above the keyboard. In a window too low
          // for three of them beside the card, the sheet scrolls to it.
          //
          // PaletteBody is the inner cmdk surface. The escalation
          // footer it renders runs `setPendingViewQuery → onClose →
          // setView('search')`; our `handlePaletteClose` closes the
          // sheet too.
          <ScrollArea
            className="min-h-0 flex-1"
            viewportClassName="[&>div]:block! [&>div]:h-full [&_[data-slot=command]]:overflow-visible [&_[data-slot=command-list]]:min-h-[min(8rem,var(--cmdk-list-height))]"
            data-testid="search-sheet-all-pages"
          >
            <PaletteBody onClose={handlePaletteClose} onResultOpened={handleResultOpened} />
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  )
}
