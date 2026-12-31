/**
 * PageOutline — table of contents / outline panel for page headings.
 *
 * Reads blocks from the per-page block store, extracts markdown headings
 * (# , ## , ### , etc.) and renders them as a hierarchical list inside a
 * slide-out Sheet. Clicking a heading opens the folds that hide its block and
 * scrolls it to the top of the view. The arrow keys walk the headings. The
 * page-actions menu and the command palette open it.
 */

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { renderRichContent } from '@/components/RichContentRenderer'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { moveMenuFocus } from '@/hooks/useListKeyboardNavigation'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { follow } from '@/hooks/useScrollToFocus'
import { logger } from '@/lib/logger'
import type { FlatBlock } from '@/stores/page-blocks'
import { usePageBlockStore } from '@/stores/page-blocks'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

// ── Heading extraction ───────────────────────────────────────────────────

export interface HeadingEntry {
  blockId: string
  level: number
  text: string
}

const HEADING_RE = /^(#{1,6})\s/

/**
 * Extract headings from a flat block list.
 *
 * Scans each block's `content` for a markdown heading prefix (`# `, `## `, …)
 * and returns an ordered list of `{ blockId, level, text }` entries.
 */
export function extractHeadings(blocks: FlatBlock[]): HeadingEntry[] {
  const headings: HeadingEntry[] = []
  for (const block of blocks) {
    if (!block.content) continue
    const match = HEADING_RE.exec(block.content)
    if (match?.[1]) {
      headings.push({
        blockId: block.id,
        level: match[1].length,
        text: block.content.slice(match[0].length),
      })
    }
  }
  return headings
}

// ── PageOutline component ────────────────────────────────────────────────

export interface PageOutlineProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: ((e: Event) => void) | undefined
}

export function PageOutline({ open, onOpenChange, onCloseAutoFocus }: PageOutlineProps) {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const blocks = usePageBlockStore((s) => s.blocks)
  const headings = extractHeadings(blocks)
  // Not `useBlockResolvers`: the outline mounts from `PageHeader`, outside the
  // tree's resolver provider.
  const resolvers = useRichContentCallbacks()

  const stopFollowing = useRef<(() => void) | null>(null)
  useEffect(() => () => stopFollowing.current?.(), [])

  const handleClick = (blockId: string) => {
    const id = CSS.escape(blockId)
    const { setRevealBlockId } = useInPageFindStore.getState()
    let found = false
    const find = () => {
      // A block's row, or its node in page mode.
      const row = document.querySelector(`[data-block-id="${id}"], [data-page-block-id="${id}"]`)
      found ||= row !== null
      return row
    }
    stopFollowing.current?.()
    // Under a fold: the page opens it, as for a match of find in page.
    setRevealBlockId(blockId)
    // Jump to the top, not a smooth scroll to the center: rows never scrolled
    // into view are placeholders of estimated height that take their own as they
    // hydrate, so a smooth scroll lands short by every row it passes, and a
    // centered target is pushed down by the rows above it.
    stopFollowing.current = follow(find, { block: 'start' }, () => {
      setRevealBlockId(null)
      if (!found) logger.warn('PageOutline', 'the heading has no row', { blockId })
    })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={phoneLayout ? 'bottom' : 'right'}
        onKeyDown={moveMenuFocus}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader>
          <SheetTitle>{t('outline.title')}</SheetTitle>
          <SheetDescription className="sr-only">{t('outline.navLabel')}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {headings.length === 0 ? (
            <EmptyState
              compact
              message={t('pages.outline.empty')}
              description={t('pages.outline.emptyHint')}
            />
          ) : (
            <nav aria-label={t('outline.navLabel')}>
              <ul className="space-y-1">
                {headings.map((h) => (
                  <li key={h.blockId} style={{ paddingLeft: `${(h.level - 1) * 12}px` }}>
                    <PopoverMenuItem onClick={() => handleClick(h.blockId)}>
                      <span className="truncate font-note">
                        {renderRichContent(h.text, {
                          ...resolvers,
                          inline: true,
                          interactive: false,
                        })}
                      </span>
                    </PopoverMenuItem>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  )
}
