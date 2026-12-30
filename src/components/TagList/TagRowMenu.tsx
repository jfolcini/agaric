/** The ⋮ of a tag's row in the Tags view: its colour, *Rename tag* and *Delete tag*. */

import { MoreVertical, Paintbrush, Pencil, Trash2 } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { accentTokenSwatches } from '@/lib/tag-colors'

interface TagRowMenuProps {
  tagName: string
  color: string | undefined
  onSetColor: (color: string) => void
  onClearColor: () => void
  onRename: () => void
  onDelete: () => void
}

export function TagRowMenu({
  tagName,
  color,
  onSetColor,
  onClearColor,
  onRename,
  onDelete,
}: TagRowMenuProps): React.ReactElement {
  const { t } = useTranslation()
  // The colours take the menu's place in the same popover.
  const [shown, setShown] = useState<'menu' | 'colors' | null>(null)
  // A dialog waits for the menu to close and hand the focus back to the ⋮: a
  // dialog returns it to what held it as the dialog opened.
  const afterClose = useRef<(() => void) | null>(null)
  const closeThen = (open: () => void) => {
    afterClose.current = open
    setShown(null)
  }
  const label = t('tagList.tagActions', { name: tagName })
  const title = shown === 'colors' ? t('tagList.colorTagLabel') : label

  return (
    <Popover
      open={shown !== null}
      onOpenChange={(open) => setShown(open ? 'menu' : null)}
      sheetTitle={title}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative shrink-0" aria-label={label}>
          <MoreVertical />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={shown === 'colors' ? 'w-auto' : 'w-48 p-1'}
        aria-label={title}
        onCloseAutoFocus={() => {
          afterClose.current?.()
          afterClose.current = null
        }}
      >
        {shown === 'colors' ? (
          <ColorSwatchPicker
            aria-label={t('tagList.colorPaletteLabel')}
            swatches={accentTokenSwatches(t)}
            value={color}
            onValueChange={(value) => {
              onSetColor(value)
              setShown(null)
            }}
            // The custom-hex escape hatch; the picker stays open while the
            // colour is tuned.
            onCustomColor={onSetColor}
            onClear={() => {
              onClearColor()
              setShown(null)
            }}
            clearLabel={t('tagList.clearColor')}
            customLabel={t('tagList.customColorLabel')}
            hexLabel={t('tagList.hexColorLabel')}
            hexError={t('tagList.hexColorInvalid')}
          />
        ) : (
          <div role="menu" tabIndex={-1} aria-label={label} className="flex flex-col gap-0.5">
            <PopoverMenuItem role="menuitem" onClick={() => setShown('colors')}>
              <Paintbrush aria-hidden="true" />
              {t('tagList.colorTagLabel')}
            </PopoverMenuItem>
            <PopoverMenuItem role="menuitem" onClick={() => closeThen(onRename)}>
              <Pencil aria-hidden="true" />
              {t('tagList.renameTagLabel')}
            </PopoverMenuItem>
            <Separator className="my-1" />
            <PopoverMenuItem role="menuitem" tone="destructive" onClick={() => closeThen(onDelete)}>
              <Trash2 aria-hidden="true" />
              {t('tagList.deleteTagLabel')}
            </PopoverMenuItem>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
