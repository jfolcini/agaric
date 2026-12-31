/**
 * SuggestedPropertyRows — the keys a block's tags offer it, each an
 * empty row with the editor of its definition, grouped under the tag they come
 * from ("From #book"). A key with no definition in the space is a text row.
 *
 * Nothing is written until a row is filled: an untouched or emptied row saves
 * nothing, and removing one hides it here and takes off what it wrote. A filled row leaves once its
 * value is stored, and the focus it held goes to the next row's field, or past
 * the last row to what the surface puts after them, its *Add property* button.
 */

import type React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import type { OpRef, PropertyDefinition, PropertyRow, SuggestedProperty } from '@/lib/bindings'

export interface SuggestedPropertyRowsProps {
  blockId: string
  suggestions: SuggestedProperty[]
  definitions: PropertyDefinition[]
  /** Keys the block shows a row for already, held or draft. */
  shownKeys: ReadonlySet<string>
  /** Resolves whether the value was stored. */
  onSave: (key: string, def: PropertyDefinition | undefined, rawValue: string) => Promise<boolean>
  /** A ref's page or a list's item written by the row's own editor. */
  onWritten: (refs: OpRef[]) => void
  /** Take `key` off the block: its row is removed after it was written. */
  onDelete: (key: string) => void
}

function emptyRow(key: string): PropertyRow {
  return {
    key,
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  }
}

export function SuggestedPropertyRows({
  blockId,
  suggestions,
  definitions,
  shownKeys,
  onSave,
  onWritten,
  onDelete,
}: SuggestedPropertyRowsProps): React.ReactElement | null {
  const { t } = useTranslation()
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const rows = suggestions.filter((s) => !shownKeys.has(s.key) && !hidden.has(s.key))
  const rowsRef = useRef<HTMLDivElement>(null)
  // The row being written, then the rows after it.
  const leaving = useRef<string[]>([])
  const afterRows = useRef<Element | null>(null)
  const leave = (key: string): void => {
    leaving.current = rows.map((r) => r.key).slice(rows.findIndex((r) => r.key === key))
    // Read now: with the last row gone there is no element left to look from.
    afterRows.current = rowsRef.current?.nextElementSibling ?? null
  }
  useLayoutEffect(() => {
    const [left, ...after] = leaving.current
    if (rows.some((r) => r.key === left)) return
    leaving.current = []
    // Only a focus that went with the row: by now the user may be in another field.
    if (document.activeElement !== document.body) return
    const next = after.find((key) => rows.some((r) => r.key === key))
    const target =
      next === undefined
        ? afterRows.current
        : rowsRef.current?.querySelector(
            `[data-testid="suggested-property-${next}"] :is(input, button)`,
          )
    if (target instanceof HTMLElement) target.focus()
  })
  if (rows.length === 0) return null

  const renderRow = (s: SuggestedProperty): React.ReactElement => {
    const def = definitions.find((d) => d.key === s.key)
    return (
      <div key={s.key} data-testid={`suggested-property-${s.key}`}>
        <PropertyRowEditor
          blockId={blockId}
          prop={emptyRow(s.key)}
          def={def}
          forceSaveOnBlur
          onSave={(raw) => {
            if (raw.trim() === '') return undefined
            leave(s.key)
            return onSave(s.key, def, raw)
          }}
          onDelete={(lastWrite) => {
            setHidden((prev) => new Set(prev).add(s.key))
            void lastWrite?.then((written) => {
              if (written) onDelete(s.key)
            })
          }}
          onRefSaved={(refs) => {
            leave(s.key)
            onWritten(refs)
          }}
        />
      </div>
    )
  }

  return (
    <div ref={rowsRef} className="space-y-3">
      {[...new Map(rows.map((s) => [s.tag_id, s.tag_name]))].map(([tagId, tagName]) => {
        const group = rows.filter((s) => s.tag_id === tagId)
        return (
          <div key={tagId} className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              {t('property.suggestedFrom', { tag: tagName })}
            </p>
            {group.map(renderRow)}
          </div>
        )
      })}
    </div>
  )
}
