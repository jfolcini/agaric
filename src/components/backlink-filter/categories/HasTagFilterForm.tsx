/**
 * HasTagFilterForm — the `has-tag` filter category: a Radix Popover around the
 * shared `TagSearchList`, storing the picked tag's id.
 */

import type React from 'react'
import { useImperativeHandle, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { FilterFormHandle } from '@/components/backlink-filter/categories/types'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { Button } from '@/components/ui/button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'

export interface HasTagFilterFormProps {
  tags: Array<{ id: string; name: string }>
  ref?: React.Ref<FilterFormHandle>
}

export function HasTagFilterForm({ tags, ref }: HasTagFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [tag, setTag] = useState(tags[0] ?? null)
  const [open, setOpen] = useState(false)
  const tagValue = tag?.id ?? ''

  useImperativeHandle(ref, () => ({ getState: () => ({ tagValue }) }), [tagValue])

  const triggerLabel = tag?.name ?? t('backlink.selectTag')

  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={t('backlink.selectTag')}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={triggerLabel}
          data-testid="tag-search-popover"
        >
          {triggerLabel}
        </Button>
      </PopoverTrigger>
      <MenuPopoverContent className="p-0" align="start">
        <TagSearchList
          onSelect={(row) => {
            setTag({ id: row.tag_id, name: row.name })
            setOpen(false)
          }}
          isSelected={(row) => row.tag_id === tagValue}
        />
      </MenuPopoverContent>
    </Popover>
  )
}
