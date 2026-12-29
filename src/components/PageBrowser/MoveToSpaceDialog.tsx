/** MoveToSpaceDialog — asks which space a page moves to; picking one closes it. */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DialogBody } from '@/components/ui/dialog'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { moveMenuFocus } from '@/hooks/useListKeyboardNavigation'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import type { SpaceRow } from '@/lib/bindings'

export function MoveToSpaceDialog({
  pageTitle,
  spaces,
  onClose,
  onPick,
}: {
  /** The dialog is open while there is one. */
  pageTitle: string | null
  spaces: readonly SpaceRow[]
  onClose: () => void
  onPick: (space: SpaceRow) => void
}): React.ReactElement {
  const { t } = useTranslation()
  // The title stays while the dialog fades out.
  const [shownTitle, setShownTitle] = useState('')
  if (pageTitle !== null && pageTitle !== shownTitle) setShownTitle(pageTitle)
  const returnFocus = useReturnFocus(pageTitle !== null)
  const { isMobile, Root, Content, Header, Title } = useDialogOrSheet('dialog')
  const Body = isMobile ? SheetBody : DialogBody
  return (
    <Root open={pageTitle !== null} onOpenChange={onClose}>
      <Content
        aria-describedby={undefined}
        onCloseAutoFocus={returnFocus}
        onKeyDown={moveMenuFocus}
      >
        <Header>
          <Title>{t('pageBrowser.moveDialog.title', { title: shownTitle })}</Title>
        </Header>
        <Body>
          {spaces.map((space) => (
            <PopoverMenuItem
              key={space.id}
              onClick={() => {
                onPick(space)
                onClose()
              }}
            >
              {space.name}
            </PopoverMenuItem>
          ))}
        </Body>
      </Content>
    </Root>
  )
}
