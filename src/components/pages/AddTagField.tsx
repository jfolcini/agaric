/** Adds a field to a tag, one of the space's own properties or a new one. */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { useTagKeys, useTagKeysWrite } from '@/hooks/useTagFields'
import { isInternalPropertyKey } from '@/lib/block-utils'

export function AddTagField({
  tagId,
  iconOnly = false,
}: {
  tagId: string
  /** A bare plus, as at the end of the table's headings. */
  iconOnly?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const keys = useTagKeys(tagId) ?? []
  const write = useTagKeysWrite(tagId)
  const { data: definitions = [] } = useSpacePropertyDefList()
  return (
    <AddPropertyPopover
      iconOnly={iconOnly}
      definitions={definitions.filter(
        (d) => !d.builtin && !isInternalPropertyKey(d.key) && !keys.includes(d.key),
      )}
      onAdd={async (def) => {
        // Creating a key the space declares answers its definition.
        if (keys.includes(def.key)) return
        await write([...keys, def.key], t('tagProperties.keyAdded', { key: def.key }))
      }}
    />
  )
}
