/**
 * TagFieldPages — beside a page-reference key in "Fields and bulk edit", the
 * tag whose pages the key's picker offers first and tags a new page with.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { PROPERTY_LABEL_WIDTH } from '@/components/properties/PropertyField'
import {
  useReferenceClasses,
  useReferenceClassWrite,
} from '@/components/properties/use-reference-classes'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSpaceTags } from '@/hooks/useSpaceTags'
import { formatPropertyName } from '@/lib/property-utils'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

const ANY = '__any__'

export function TagFieldPages({ propKey }: { propKey: string }): React.ReactElement | null {
  const { t } = useTranslation()
  const { tags } = useSpaceTags(useSpaceStore((s) => s.currentSpaceId))
  const classes = useReferenceClasses(propKey)
  const write = useReferenceClassWrite(propKey)
  if (classes === undefined) return null
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <span aria-hidden className={cn('text-xs text-muted-foreground', PROPERTY_LABEL_WIDTH)}>
        {t('tagProperties.pages')}
      </span>
      <Select
        value={classes[0]?.tag_id ?? ANY}
        onValueChange={(id) => void write(classes, tags.find((tag) => tag.tag_id === id) ?? null)}
      >
        <SelectTrigger
          size="sm"
          className="min-w-0 max-w-64 flex-1"
          aria-label={t('tagProperties.pagesLabel', { key: formatPropertyName(propKey, t) })}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>{t('tagProperties.anyPage')}</SelectItem>
          {tags.map((tag) => (
            <SelectItem key={tag.tag_id} value={tag.tag_id}>
              #{tag.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
