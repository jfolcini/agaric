/**
 * TemplatePicker — `/template`'s list of template pages: a field to type a name
 * in over the rows, at the caret, or in a bottom sheet on a phone.
 *
 * `data-editor-portal` keeps the roving editor mounted while the field has the
 * focus (`useEditorBlur`); without it the blur unmounts the editor and the
 * template has no block to land after.
 */

import type { Editor } from '@tiptap/react'
import { matchSorter } from 'match-sorter'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { renderRichContent } from '@/components/RichContentRenderer'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { untitledOr } from '@/lib/block-title'
import { foldForSearch } from '@/lib/fold-for-search'
import { useNavigationStore } from '@/stores/navigation'

export interface TemplatePickerProps {
  /** The editor whose caret the list opens at. */
  editor: Editor | null
  templatePages: Array<{ id: string; content: string; preview: string | null }>
  onSelect: (templatePageId: string) => void
  onClose: () => void
}

const MANAGE = 'manage-templates'

export function TemplatePicker({
  editor,
  templatePages,
  onSelect,
  onClose,
}: TemplatePickerProps): React.ReactElement {
  const { t } = useTranslation()
  const richCallbacks = useRichContentCallbacks()
  const [typed, setTyped] = useState('')
  const found =
    typed.trim() === ''
      ? templatePages
      : matchSorter(templatePages, foldForSearch(typed.trim()), {
          keys: [(page) => foldForSearch(untitledOr(page.content))],
        })
  // `null` is the first row, as after each letter.
  const [highlighted, setHighlighted] = useState<string | null>(null)
  // Stable: Radix re-anchors whenever this ref's object changes.
  const caret = useRef({
    getBoundingClientRect: () => {
      if (!editor || editor.isDestroyed) return new DOMRect()
      const c = editor.view.coordsAtPos(editor.state.selection.from)
      return new DOMRect(c.left, c.top, 0, c.bottom - c.top)
    },
  })

  return (
    <Popover
      open
      // A click beside it closes it and presses nothing under it.
      modal
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      sheetTitle={t('slash.templatePicker')}
    >
      <PopoverAnchor virtualRef={caret} />
      <PopoverContent
        align="start"
        className="p-0"
        aria-label={t('slash.templatePicker')}
        data-editor-portal=""
        // There is no trigger to hand focus back to, so it goes to the editor,
        // unless the pick already put it somewhere.
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (focusIsFree() && editor && !editor.isDestroyed) editor.commands.focus()
        }}
      >
        <Command
          shouldFilter={false}
          loop
          value={highlighted ?? found[0]?.id ?? MANAGE}
          onValueChange={setHighlighted}
          label={t('slash.templatePicker')}
          className="h-auto"
        >
          <CommandInput
            value={typed}
            onValueChange={(value) => {
              setTyped(value)
              setHighlighted(null)
            }}
            placeholder={t('templates.search')}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the list opens to take a template's name
            autoFocus
          />
          {found.length === 0 && (
            <EmptyState compact headingLevel="p" message={t('templates.noSearchResults')} />
          )}
          <CommandList label={t('slash.templatePicker')}>
            <CommandGroup>
              {found.map((page) => (
                <CommandItem key={page.id} value={page.id} onSelect={() => onSelect(page.id)}>
                  {/* One flex item, so the preview stacks under the title and truncates. */}
                  <span className="min-w-0">
                    <span className="block truncate font-medium bidi-plaintext">
                      {untitledOr(page.content)}
                    </span>
                    {page.preview && (
                      <span className="block truncate font-note text-xs text-muted-foreground">
                        {renderRichContent(page.preview, { inline: true, ...richCallbacks })}
                      </span>
                    )}
                  </span>
                </CommandItem>
              ))}
              <CommandItem
                value={MANAGE}
                className="text-muted-foreground"
                onSelect={() => {
                  onClose()
                  useNavigationStore.getState().setView('templates')
                }}
              >
                {t('slash.manageTemplates')}
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
