/**
 * PageFieldChips — the fields a page's tags list, as chips under its title: what
 * the page holds under each, in the tags' order. A press opens the page's
 * properties; a yes or no is ticked, and a page is opened.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { openLinkTarget } from '@/components/block-tree/use-block-navigate-to-link'
import { useFieldsOfTags } from '@/components/pages/use-tag-fields'
import { InlinePropertyChip } from '@/components/properties/InlinePropertyChip'
import type { TagEntry } from '@/hooks/useBlockTags'
import { extraPropertiesOf } from '@/hooks/useExtraBlockProperties'
import { delegatedLinkClickProps, useOpenLinkInNewTab } from '@/hooks/useOpenInBackgroundTab'
import { usePageProperties } from '@/hooks/usePageProperties'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import type { NavigateToPageFn } from '@/lib/block-events'
import { isListedPropertyKey } from '@/lib/block-utils'
import { isUnfit } from '@/lib/property-fit'
import { reportIpcError } from '@/lib/report-ipc-error'
import { useTabsStore } from '@/stores/tabs'

export interface PageFieldChipsProps {
  pageId: string
  /** The page's own tags. */
  tags: readonly TagEntry[]
  /** The space's, for those a tag nests under. */
  allTags: readonly TagEntry[]
  onOpenProperties: () => void
}

export function PageFieldChips({
  pageId,
  tags,
  allTags,
  onOpenProperties,
}: PageFieldChipsProps): React.ReactElement | null {
  const { t } = useTranslation()
  const { data: rows } = usePageProperties(pageId)
  const held = extraPropertiesOf(rows ?? []).filter((p) => isListedPropertyKey(p.key))
  const fields = useFieldsOfTags(held.length > 0 ? tags : [], allTags)
  const defs = useSpacePropertyDefs()
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const follow = async (id: string, open: NavigateToPageFn): Promise<void> => {
    try {
      await openLinkTarget(id, open, t)
    } catch (err) {
      reportIpcError('PageFieldChips', 'blockTree.linkTargetNotFound', err, t, { id })
    }
  }
  const openLinkInNewTab = useOpenLinkInNewTab(follow)

  const shown = fields.flatMap((key) => held.find((p) => p.key === key) ?? [])
  if (shown.length === 0) return null
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 print:hidden"
      data-testid="page-field-chips"
      {...(openLinkInNewTab && delegatedLinkClickProps(openLinkInNewTab))}
    >
      {shown.map((p) => {
        const def = defs?.get(p.key)
        return (
          <InlinePropertyChip
            key={p.key}
            blockId={pageId}
            property={p}
            onEditProp={onOpenProperties}
            onShowProperties={onOpenProperties}
            onNavigate={(id) =>
              void follow(id, (page, title = '', block) => navigateToPage(page, title, block))
            }
            unfit={isUnfit(p.key, p.kind ?? 'text', p.value, def, p.items ?? null)}
            valueType={def?.value_type}
          />
        )
      })}
    </div>
  )
}
