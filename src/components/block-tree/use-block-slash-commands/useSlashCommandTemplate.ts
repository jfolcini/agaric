/**
 * Template-related slash commands: just `/template`, which opens the
 * template picker. All picker state + the post-pick insertion handler
 * already live in `useTemplateSelection`; this sub-hook loads the picker's
 * component and exposes the picker hooks alongside a single-entry dispatch
 * table for the dispatcher to merge.
 *
 * The dispatch table itself is `useMemo`-stable: the `template` handler
 * reads `ctx.openTemplatePicker` at call time, so changes to the underlying
 * `openTemplatePicker` (which rebuilds whenever `t` changes) don't
 * invalidate the table.
 */

import { useCallback, useMemo, useState } from 'react'

import type { SlashHandlerTables } from '@/components/block-tree/use-block-slash-commands/types'
import {
  type UseTemplateSelectionParams,
  type UseTemplateSelectionReturn,
  useTemplateSelection,
} from '@/hooks/useTemplateSelection'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

type TemplatePickerComponent =
  typeof import('@/components/block-tree/TemplatePicker').TemplatePicker

export interface UseSlashCommandTemplateReturn extends UseTemplateSelectionReturn {
  tables: SlashHandlerTables
  /** The picker to show; `null` while it is closed. */
  TemplatePicker: TemplatePickerComponent | null
}

export function useSlashCommandTemplate(
  params: UseTemplateSelectionParams,
): UseSlashCommandTemplateReturn {
  const selection = useTemplateSelection(params)
  const { openTemplatePicker: openSelection, templatePickerOpen } = selection
  const { t } = params

  // Kept out of the boot bundle, but not `lazy`: React holds that back for 300 ms the first time,
  // and what is typed before the picker's field is there goes into the block.
  const [loadedPicker, setLoadedPicker] = useState<TemplatePickerComponent | null>(null)
  const openTemplatePicker = useCallback(async () => {
    try {
      const { TemplatePicker } = await import('@/components/block-tree/TemplatePicker')
      setLoadedPicker(() => TemplatePicker)
    } catch (err) {
      logger.error('useSlashCommandTemplate', 'the template picker failed to load', {}, err)
      notify.error(t('slash.templateLoadFailed'))
      return
    }
    await openSelection()
  }, [openSelection, t])

  const tables = useMemo<SlashHandlerTables>(
    () => ({
      exact: {
        template: (ctx) => ctx.openTemplatePicker(),
      },
      prefix: [],
    }),
    [],
  )

  return {
    ...selection,
    openTemplatePicker,
    TemplatePicker: templatePickerOpen ? loadedPicker : null,
    tables,
  }
}
