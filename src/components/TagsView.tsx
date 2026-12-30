/**
 * TagsView — the `tags` sidebar view: the tag browser (`TagList`).
 *
 * Extracted from the inline `tags` branch of `ViewDispatcher` so the
 * router delegates to a single view component like every other case. Blocks
 * are filtered by tag in Search (`tag:` / `under:` / `not-tag:`, joined by
 * `OR`), not here.
 */

import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { TagList } from '@/components/TagList'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'

export interface TagsViewProps {
  /** Open a tag's page when a tag is clicked in the list. */
  onTagClick: (tagId: string, tagName: string) => void
}

export function TagsView({ onTagClick }: TagsViewProps): ReactElement {
  const { t } = useTranslation()
  return (
    <div className="mx-auto flex w-full max-w-list flex-1 flex-col space-y-4">
      <FeaturePageHeader title={t('sidebar.tags')} />
      <TagList onTagClick={onTagClick} />
    </div>
  )
}
