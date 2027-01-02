/**
 * Page mode's footer hint, "Supports Markdown. Type / for commands": each
 * half opens its reference sheet. A press does not take the focus from the
 * editor, so closing the sheet returns it there with its selection.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MarkdownReferenceSheet } from '@/components/editor/MarkdownReferenceSheet'
import { SlashCommandReferenceSheet } from '@/components/editor/SlashCommandReferenceSheet'
import { Button } from '@/components/ui/button'

function keepFocus(e: React.MouseEvent): void {
  e.preventDefault()
}

export function PageFooterHint(): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState<'markdown' | 'commands' | null>(null)
  const sheetProps = (sheet: 'markdown' | 'commands') => ({
    open: open === sheet,
    onOpenChange: (next: boolean) => setOpen(next ? sheet : null),
  })
  return (
    // One line on a phone too, as high as block mode's Add block button beside the same place.
    <p className="flex min-w-0 items-center">
      <Button
        variant="link"
        size="xs"
        className="min-w-0 shrink px-0 text-muted-foreground"
        aria-haspopup="dialog"
        onMouseDown={keepFocus}
        onClick={() => setOpen('markdown')}
      >
        <span className="truncate">{t('pageMode.footerHint.markdown')}</span>
      </Button>
      <span className="whitespace-pre">{'. '}</span>
      <Button
        variant="link"
        size="xs"
        className="min-w-0 shrink px-0 text-muted-foreground"
        aria-haspopup="dialog"
        onMouseDown={keepFocus}
        onClick={() => setOpen('commands')}
      >
        <span className="truncate">{t('pageMode.footerHint.commands')}</span>
      </Button>
      <MarkdownReferenceSheet {...sheetProps('markdown')} />
      <SlashCommandReferenceSheet {...sheetProps('commands')} />
    </p>
  )
}
