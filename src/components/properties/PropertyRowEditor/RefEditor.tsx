/**
 * RefEditor — renders a popover-driven page picker for ref-typed properties.
 *
 * Trigger button shows the resolved title (or the empty-state placeholder);
 * the popover hosts a search input + the pages (`RefPageList`), with a
 * Spinner gated on the per-page save promise.
 */

import { useTranslation } from 'react-i18next'

import { readCurrentValue } from '@/components/properties/PropertyRowEditor/shared'
import type { RefPickerEditorState } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { RefPageList } from '@/components/properties/RefPageList'
import { useRefTitle } from '@/components/properties/useRefTitle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { PropertyRow } from '@/lib/bindings'

export interface RefEditorProps {
  prop: PropertyRow
  state: RefPickerEditorState
  ariaLabel: string
}

export function RefEditor({ prop, state, ariaLabel }: RefEditorProps) {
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
      <PopoverContent className="w-56 space-y-1" aria-label={t('block.refPickerLabel')}>
        <Input
          size="sm"
          placeholder={t('block.searchPages')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={t('block.searchPages')}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- this search input is the first element of the ref-picker popover content that opens on demand; focusing it lets the user start filtering pages immediately without an extra click/tab
          autoFocus
        />
        <RefPageList
          propKey={prop.key}
          pages={pages}
          held={prop.value_list}
          search={search}
          selectedId={prop.value_ref}
          savingId={savingRefPageId}
          onPick={(page) => void handleSelectPage(page)}
        />
      </PopoverContent>
    </Popover>
  )
}
