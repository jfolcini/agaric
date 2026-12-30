/**
 * A tag's row in the Tags view: a click anywhere on it opens the tag, a middle click opens it in a
 * tab behind, and a right click (on touch a hold) opens its menu, which holds what its ⋮ does.
 */

import { Paintbrush, Pencil, Tag, Trash2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { NewTabTarget } from '@/components/common/NewTabTarget'
import { type TagMenuShown, TagRowMenu } from '@/components/TagList/TagRowMenu'
import { Badge } from '@/components/ui/badge'
import { ListItem } from '@/components/ui/list-item'
import { TruncatedText } from '@/components/ui/truncated-text'
import type { TagCacheRow } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { tagColorStyle } from '@/lib/tag-colors'

interface TagRowProps extends React.ComponentProps<typeof ListItem> {
  tag: TagCacheRow
  label: string
  indent: React.ReactNode
  tagColor: string | undefined
  onOpen: (() => void) | undefined
  onSetColor: (color: string) => void
  onClearColor: () => void
  onRename: () => void
  onDelete: () => void
}

export function TagRow({
  tag,
  label,
  indent,
  tagColor,
  onOpen,
  onSetColor,
  onClearColor,
  onRename,
  onDelete,
  ...rowProps
}: TagRowProps): React.ReactElement {
  const { t } = useTranslation()
  const [shown, setShown] = useState<TagMenuShown>(null)
  const tagName = untitledOr(tag.name)
  return (
    <NewTabTarget
      pageId={tag.tag_id}
      title={tagName}
      items={[
        {
          icon: <Paintbrush />,
          label: t('tagList.colorTagLabel'),
          onSelect: () => setShown('colors'),
        },
        { icon: <Pencil />, label: t('tagList.renameTagLabel'), onSelect: onRename },
        {
          icon: <Trash2 />,
          label: t('tagList.deleteTagLabel'),
          destructive: true,
          onSelect: onDelete,
        },
      ]}
      newTabFirst
      menuTitle={t('tagList.tagActions', { name: tagName })}
    >
      <ListItem {...rowProps}>
        {indent}
        <Tag className="h-4 w-4 shrink-0 text-muted-foreground" />
        <button
          type="button"
          // Its `::after` is the row, all of which opens the tag but the ⋮ after it.
          className="inline-flex min-w-0 cursor-pointer items-center rounded-sm border-none bg-transparent p-0 focus-ring-visible after:absolute after:inset-0"
          onClick={onOpen}
          data-testid={`tag-item-${tagName}`}
          // The name sits inside the badge's TruncatedText, past what the lint can see.
          aria-label={`${label} ${tag.usage_count}`}
        >
          <Badge tone="tag" className="max-w-full" style={tagColorStyle(tagColor)}>
            {/* Above the row's `::after`, or the hover that shows a cut name never reaches it. */}
            <TruncatedText className="relative z-10">{label}</TruncatedText>
            <span className="ml-1.5 shrink-0">{tag.usage_count}</span>
          </Badge>
        </button>
        <div className="flex-1" />
        <TagRowMenu
          tagName={tagName}
          color={tagColor}
          shown={shown}
          onShownChange={setShown}
          onSetColor={onSetColor}
          onClearColor={onClearColor}
          onRename={onRename}
          onDelete={onDelete}
        />
      </ListItem>
    </NewTabTarget>
  )
}
