/**
 * The page's own state, priority, due date and scheduled date, each shown while it is set: a page
 * that got one from an import is in the Agenda like any task. They are columns of the page's block,
 * so `get_properties` does not list them.
 */

import { useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import { offerPropertyBack } from '@/hooks/undo-message'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PropertyDefinition } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { pagePropertiesQueryKey } from '@/lib/property-caches'
import { queryClient } from '@/lib/query-client'
import { setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { holdUndo } from '@/stores/undo-holds'

const TASK_COLUMNS = ['todo_state', 'priority', 'due_date', 'scheduled_date'] as const
type TaskColumn = (typeof TASK_COLUMNS)[number]

interface PageTaskRowsProps {
  pageId: string
  definitions: readonly PropertyDefinition[]
  /** Called with the ops of each write. */
  onWritten: (refs: OpRef[]) => void
}

export function PageTaskRows({
  pageId,
  definitions,
  onWritten,
}: PageTaskRowsProps): React.ReactElement {
  const { t } = useTranslation()
  // Under the page's properties, so what re-reads those re-reads this.
  const queryKey = [...pagePropertiesQueryKey(pageId), 'block']
  const { data: page } = useQuery(
    { queryKey, queryFn: async () => unwrap(await commands.getBlock(pageId)) },
    queryClient,
  )

  // The row keeps what was chosen in it until its value changes, which a write that is refused or
  // called off does not do.
  const [chosen, setChosen] = useState<{ key: TaskColumn; value: string } | null>(null)

  const write = async (key: TaskColumn, value: string | null): Promise<void> => {
    const recorded = holdUndo(null)
    if (value !== null) setChosen({ key, value })
    try {
      const { op_refs } =
        key === 'todo_state'
          ? await setTodoState(pageId, value)
          : unwrap(await commands.setPropertyBatch([pageId], key, value))
      onWritten(op_refs)
      if (value === null) offerPropertyBack(pageId, pageId, key, op_refs)
    } catch (err) {
      if (err instanceof TaskStateKept) return
      reportIpcErrorWithReason('PageTaskRows', 'pageProperty.saveFailed', err, t, { pageId, key })
    } finally {
      recorded()
      await queryClient.invalidateQueries({ queryKey })
      setChosen(null)
    }
  }

  return (
    <>
      {TASK_COLUMNS.map((key) => {
        const value = chosen?.key === key ? chosen.value : (page?.[key] ?? null)
        if (value === null) return null
        const isDate = key === 'due_date' || key === 'scheduled_date'
        return (
          <div key={key} data-property-row={key}>
            <PropertyRowEditor
              blockId={pageId}
              prop={{
                key,
                value_text: isDate ? null : value,
                value_num: null,
                value_date: isDate ? value : null,
                value_ref: null,
                value_bool: null,
              }}
              def={definitions.find((def) => def.key === key)}
              onSave={(raw) => void write(key, raw || null)}
              onDelete={() => void write(key, null)}
            />
          </div>
        )
      })}
    </>
  )
}
