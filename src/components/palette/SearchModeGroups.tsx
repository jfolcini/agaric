/**
 * Search-mode result groups renderer. Extracted from CommandPalette.tsx.
 */

import { FileText } from 'lucide-react'
import type React from 'react'
import type { useTranslation } from 'react-i18next'

import { PageIcon } from '@/components/common/PageIcon'
import type { PaletteGroup } from '@/components/palette/types'
import { renderRichContent } from '@/components/RichContentRenderer'
import { markWords, SnippetHighlight, widthOf } from '@/components/search/SnippetHighlight'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { stripBlockMarker } from '@/lib/block-type-convert'
import { displayPageTitle } from '@/lib/date-utils'
import { isQueryBlockText } from '@/lib/query-utils'

/**
 * Search-mode body — renders the merged groups produced by
 * `mergeAndRankGroups`. cmdk owns the highlight state via its own
 * `value`-keyed selection; we forward the same `<CommandItem
 * value={...}>` ids and let cmdk wire up `aria-activedescendant`.
 */
export function SearchModeGroups({
  groups,
  query,
  linkMode,
  onNavigatePage,
  onNavigateBlock,
  onEscalateToMore,
  t,
}: {
  groups: PaletteGroup[]
  /** The typed text, marked in the titles. */
  query: string
  linkMode: boolean
  onNavigatePage: (pageId: string, pageTitle: string) => void
  onNavigateBlock: (blockId: string, pageId: string, pageTitle: string) => void
  onEscalateToMore: () => void
  t: ReturnType<typeof useTranslation>['t']
}): React.ReactElement {
  const richCallbacks = useRichContentCallbacks()
  const phoneLayout = usePhoneLayout()
  // About what a row shows of a title. Only a longer one is cut, to show a mark further on.
  const titleRoom = phoneLayout ? 36 : 90
  const maxTitleLead = (title: string) =>
    widthOf(Array.from(title)) > titleRoom ? titleRoom - 12 : undefined
  return (
    <>
      {groups.map((group) => (
        // No `heading` prop. The page-header CommandItem
        // below IS the visible title; cmdk's muted group-heading would
        // double-render the page title in the same group.
        <CommandGroup key={group.pageId} data-testid={`palette-group-${group.pageId}`}>
          <CommandItem
            value={`page:${group.pageId}`}
            onSelect={() => onNavigatePage(group.pageId, group.pageTitle)}
            data-testid={`palette-page-header-${group.pageId}`}
            className="flex items-center gap-2"
          >
            <PageIcon
              pageId={group.pageId}
              fallback={
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              }
            />
            <SnippetHighlight
              snippet={markWords(displayPageTitle(group.pageTitle), query)}
              maxLead={maxTitleLead(displayPageTitle(group.pageTitle))}
              className="flex-1 truncate bidi-plaintext"
            />
            {!group.hasPageNameMatch && group.alias !== undefined && (
              // Metadata, not a subtitle.
              <span
                className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
                data-testid="palette-alias-match-tag"
              >
                {t('newPageDialog.aliasOf', { alias: group.alias })}
              </span>
            )}
          </CommandItem>
          {!linkMode &&
            group.matches.map((block) => (
              <CommandItem
                key={block.id}
                value={`block:${block.id}`}
                onSelect={() => onNavigateBlock(block.id, group.pageId, group.pageTitle)}
                data-testid={`palette-block-${block.id}`}
                className="ml-6"
              >
                {/* Render the FTS5 snippet with `<mark>` boundaries
                    inline. We avoid wrapping `SearchResultBlockRow`
                    (which is a `<li role="option">`) inside the
                    `<CommandItem>` (already an option) — nesting two
                    listbox options would violate ARIA. SnippetHighlight
                    is the pure renderer extracted in . */}
                {isQueryBlockText(block.content ?? '') ? (
                  <span className="text-muted-foreground">{t('search.queryBlock')}</span>
                ) : block.snippet != null && block.snippet.length > 0 ? (
                  <SnippetHighlight
                    snippet={stripBlockMarker(block.snippet)}
                    maxLead={phoneLayout ? 24 : 48}
                    className="truncate font-note bidi-plaintext"
                  />
                ) : (
                  <span className="truncate font-note bidi-plaintext">
                    {renderRichContent(block.content ?? '', {
                      inline: true,
                      interactive: false,
                      ...richCallbacks,
                    })}
                  </span>
                )}
              </CommandItem>
            ))}
          {!linkMode && group.surplus > 0 && (
            <CommandItem
              value={`more:${group.pageId}`}
              onSelect={onEscalateToMore}
              data-testid={`palette-more-pill-${group.pageId}`}
              className="ml-6 text-xs text-muted-foreground"
            >
              {t('palette.moreInThisPage', { count: group.surplus })}
            </CommandItem>
          )}
        </CommandGroup>
      ))}
    </>
  )
}
