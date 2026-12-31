/**
 * Date-related slash commands: `/date`, `/due`, `/schedule`, `/repeat-until`.
 *
 * Each handler opens the date picker in a different mode. State for the
 * picker (`open`, `mode`, `cursorPos`) is owned by the caller and reached
 * through `ctx`, so this sub-hook holds no React state of its own — it just
 * exposes a stable, memoised dispatch slice.
 */

import { useMemo } from 'react'

import {
  openDatePicker,
  saveTyping,
} from '@/components/block-tree/use-block-slash-commands/helpers'
import type {
  DatePickerMode,
  SlashCommandContext,
  SlashHandlerTables,
} from '@/components/block-tree/use-block-slash-commands/types'

/** The date is a value of the block. `/date` writes into its text instead, an editor's step. */
async function pickValue(ctx: SlashCommandContext, mode: DatePickerMode): Promise<void> {
  await saveTyping(ctx)
  openDatePicker(ctx, mode)
}

export function useSlashCommandDate(): SlashHandlerTables {
  return useMemo<SlashHandlerTables>(
    () => ({
      exact: {
        date: (ctx, { word }) => openDatePicker(ctx, 'date', word),
        due: (ctx) => pickValue(ctx, 'due'),
        schedule: (ctx) => pickValue(ctx, 'schedule'),
        'repeat-until': (ctx) => pickValue(ctx, 'repeat-until'),
      },
      prefix: [],
    }),
    [],
  )
}
