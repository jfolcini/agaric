/**
 * The page's own state, priority, due date and scheduled date, each shown while it is set: a page
 * that got one from an import is in the Agenda like any task. They are columns of the page's block,
 * so `get_properties` does not list them.
 */

import { useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PropertyDefinition } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { pagePropertiesQueryKey } from '@/lib/property-caches'
import { BUILTIN_PROPERTY_ICONS } from '@/lib/property-utils'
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

  const write = async (key: TaskColumn, value: string | null): Promise<void> => {
    const recorded = holdUndo(null)
    try {
      const { op_refs } =
        key === 'todo_state'
          ? await setTodoState(pageId, value)
          : unwrap(await commands.setPropertyBatch([pageId], key, value))
      onWritten(op_refs)
    } catch (err) {
      if (err instanceof TaskStateKept) return
      reportIpcErrorWithReason('PageTaskRows', 'pageProperty.saveFailed', err, t, { pageId, key })
    } finally {
      recorded()
      void queryClient.invalidateQueries({ queryKey })
    }
  }

  return (
    <>
      {TASK_COLUMNS.map((key) => {
        const value = page?.[key] ?? null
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
              icon={BUILTIN_PROPERTY_ICONS[key]}
              onSave={(raw) => void write(key, raw || null)}
              onDelete={() => void write(key, null)}
            />
          </div>
        )
      })}
    </>
  )
}
