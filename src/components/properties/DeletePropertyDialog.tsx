/**
 * DeletePropertyDialog -- what Settings › Properties shows for *Delete property*:
 * the question, or, while blocks have it and `delete_property_def` would refuse,
 * how many have it, and the merge that ends it with their values kept.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { MergePropertyDefinition } from '@/components/properties/MergePropertyDefinition'
import { Button } from '@/components/ui/button'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import type { PropertyDefinition } from '@/lib/bindings'
import { formatPropertyName } from '@/lib/property-utils'

export interface DeletePropertyDialogProps {
  /** The one to delete; null shows nothing. */
  definition: PropertyDefinition | null
  /** The blocks that have each property, the Trash's left out; absent while unread. */
  usage: ReadonlyMap<string, { count: number }> | null
  spaceId: string | null
  /** The space's definitions, for the merge. */
  definitions: readonly PropertyDefinition[]
  onConfirm: () => void
  /** Read the list again after the merge or its undo. */
  onChanged: () => void
  onClose: () => void
}

export function DeletePropertyDialog({
  definition,
  usage,
  spaceId,
  definitions,
  onConfirm,
  onChanged,
  onClose,
}: DeletePropertyDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const { Root, Content, Header, Title, Description, Footer } = useDialogOrSheet('dialog')
  const name = definition === null ? '' : formatPropertyName(definition.key, t)
  const count = usage?.get(definition?.key ?? '')?.count ?? 0
  if (definition === null || spaceId === null || count === 0) {
    return (
      <ConfirmDialog
        open={definition !== null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        titleKey="property.deleteConfirm"
        descriptionKey="propertiesView.deleteDesc"
        confirmKey="property.delete"
        values={{ name }}
        onConfirm={onConfirm}
      />
    )
  }
  return (
    <Root open onOpenChange={onClose}>
      <Content>
        <Header>
          <Title>{t('propertiesView.inUseTitle', { name })}</Title>
          <Description>
            {t('propertiesView.inUseDescription', { count })} {t('propertiesView.mergeTrashNote')}
          </Description>
        </Header>
        <Footer>
          <Button variant="outline" onClick={onClose}>
            {t('ui.close')}
          </Button>
          <MergePropertyDefinition
            definition={definition}
            spaceId={spaceId}
            definitions={definitions}
            onChanged={() => {
              onClose()
              onChanged()
            }}
            trigger={<Button>{t('propertiesView.mergeAction')}</Button>}
          />
        </Footer>
      </Content>
    </Root>
  )
}
