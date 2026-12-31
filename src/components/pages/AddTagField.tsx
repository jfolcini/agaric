/** Adds a field to a tag, one of the space's own properties or a new one. */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { useTagKeys, useTagKeysWrite } from '@/components/pages/use-tag-fields'
import { useTagTable } from '@/components/pages/use-tag-table'
import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { formatPropertyName } from '@/lib/property-utils'

export function AddTagField({
  tagId,
  iconOnly = false,
}: {
  tagId: string
  /** A bare plus, as at the end of the table's headings. */
  iconOnly?: boolean
}): React.ReactElement | null {
  const { t } = useTranslation()
  const { data: keys } = useTagKeys(tagId)
  const write = useTagKeysWrite(tagId)
  const [table, setTable] = useTagTable(tagId)
  const { data: definitions = [] } = useSpacePropertyDefList()
  if (keys === undefined) return null
  return (
    <AddPropertyPopover
      iconOnly={iconOnly}
      definitions={definitions.filter(
        (d) => !d.builtin && !isInternalPropertyKey(d.key) && !keys.includes(d.key),
      )}
      heldKeys={keys}
      onAdd={async (def) => {
        // Creating a key the space declares answers its definition.
        if (keys.includes(def.key)) return
        // One that was hidden when it left the tag shows again.
        if (table.hidden.includes(def.key)) {
          setTable({ ...table, hidden: table.hidden.filter((key) => key !== def.key) })
        }
        await write(
          [...keys, def.key],
          t('tagProperties.keyAdded', { key: formatPropertyName(def.key, t) }),
        )
      }}
    />
  )
}
