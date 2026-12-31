/**
 * A yes/no cell of a query table: the checkbox itself, ticked by a click
 * anywhere in the cell, with no editor to open. A block that holds no value has
 * a fainter box. One write per click, with the table's Undo toast.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { readCurrentValue } from '@/components/properties/PropertyRowEditor/shared'
import { QUERY_CELL_PRESS_CLASS } from '@/components/query/QueryTableCell'
import { Checkbox } from '@/components/ui/checkbox'
import { recordBlockWrite } from '@/hooks/block-value-write'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useSavedDraft } from '@/hooks/useSavedDraft'
import type { BlockRow, OpRef, PropertyRow } from '@/lib/bindings'
import { isUndone, useUndoStore } from '@/stores/undo'

export interface QueryCheckboxCellProps {
  block: BlockRow
  /** The column's header, which names the checkbox and its toast. */
  label: string
  /** The cell's value as the block holds it; every slot null when it holds none. */
  prop: PropertyRow
}

export function QueryCheckboxCell({
  block,
  label,
  prop,
}: QueryCheckboxCellProps): React.ReactElement {
  const { t } = useTranslation()
  const [sentRefs, setSentRefs] = useState<readonly OpRef[]>([])
  const { handleSave } = usePropertySave({
    blockId: block.id,
    // No `setProperties`: the row is read again by the refetch a write starts.
    logTag: 'QueryCheckboxCell',
    onWritten: (refs) => {
      setSentRefs(refs)
      recordBlockWrite(block, refs, t('queryResult.cell.updated', { column: label }))
    },
  })
  // A press shows at once, so that the next one, before the refetch, is its opposite.
  const saved = prop.value_bool === null ? '' : String(prop.value_bool === 1)
  const pressed = useSavedDraft(saved)
  // Undone before the row was read again, a press leaves no new value to give way to.
  const undone = useUndoStore(() => isUndone(sentRefs))
  const shown = undone ? saved : pressed.value
  return (
    // The cell is the touch target, so the box keeps its own size and place,
    // and its hit area is the cell's.
    <div className="flex items-center gap-2 text-muted-foreground [&>[data-slot=checkbox-hitbox]]:min-h-0">
      <Checkbox
        checked={shown === '' ? 'indeterminate' : shown === 'true'}
        className={`${QUERY_CELL_PRESS_CLASS} coarse:static coarse:before:inset-0 coarse:before:size-auto coarse:before:transform-none data-[state=indeterminate]:border-muted-foreground/40 data-[state=indeterminate]:[&_svg]:hidden`}
        onClick={(e) => e.stopPropagation()}
        onCheckedChange={(checked) => {
          setSentRefs([])
          pressed.send(String(checked === true))
          void handleSave(prop.key, String(checked === true), 'boolean').then((written) => {
            if (!written) pressed.drop()
          })
        }}
        aria-label={label}
      />
      {/* A value that is no yes or no stays readable beside the box. */}
      {prop.value_bool === null && readCurrentValue(prop)}
    </div>
  )
}
