/**
 * RefEditor — renders a popover-driven page picker for ref-typed properties.
 *
 * Trigger button shows the resolved title (or the empty-state placeholder);
 * the popover hosts the pages and their search (`RefPageList`), with a
 * Spinner gated on the per-page save promise.
 */

import { useTranslation } from 'react-i18next'

import { readCurrentValue } from '@/components/properties/PropertyRowEditor/shared'
import type { RefPickerEditorState } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { RefPageList } from '@/components/properties/RefPageList'
import { useRefTitle } from '@/components/properties/useRefTitle'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { PropertyList, PropertyRow } from '@/lib/bindings'

export interface RefEditorProps {
  prop: PropertyRow
  /** The pages of the list this adds to, which are not offered. */
  held?: PropertyList | undefined
  state: RefPickerEditorState
  ariaLabel: string
}

export function RefEditor({ prop, held, state, ariaLabel }: RefEditorProps) {
  const { t } = useTranslation()
  const { open, setOpen, search, setSearch, pages, savingRefPageId, handleOpen, handleSelectPage } =
    state
  const refDisplayTitle = useRefTitle(prop.value_ref)

  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={t('block.refPickerLabel')}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          className="w-full justify-start font-normal"
          onClick={handleOpen}
          aria-label={ariaLabel}
        >
          {refDisplayTitle ||
            // A value in another slot doesn't fit, and shows as it is.
            (prop.value_ref == null && readCurrentValue(prop)) || (
              <span className="text-muted-foreground">{t('block.searchPages')}</span>
            )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56" aria-label={t('block.refPickerLabel')}>
        <RefPageList
          propKey={prop.key}
          pages={pages}
          held={held}
          search={search}
          onSearch={setSearch}
          selectedId={prop.value_ref}
          savingId={savingRefPageId}
          onPick={(page) => void handleSelectPage(page)}
        />
      </PopoverContent>
    </Popover>
  )
}
