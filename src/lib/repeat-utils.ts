import type { TFunction } from 'i18next'

import { unwrap, validationCode } from '@/lib/app-error'
import { commands, type TodoStateBatch, type TodoStateSet, type WithOps } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import { i18n, type UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { askRepeatCancel } from '@/lib/repeat-cancel'
import { ValidationCode } from '@/lib/search-query/validation-codes'

/**
 * The message for the backend's rejection of a `repeat` rule, or
 * `null` when this is not that error.
 *
 * The backend validates the recurrence grammar at `set_property` (see
 * `agaric_engine::recurrence::validate_repeat_rule`) and ships the rejection as
 * a CODED validation error, which renders as the translated rule help. Every
 * property-save surface otherwise collapses failures into one generic toast
 * ("Failed to save property"), which would leave the user exactly as
 * uninformed as the silent misbehaviour the validation replaced. Callers show
 * this string when it is non-null.
 */
export function invalidRepeatRuleMessage(err: unknown): UiCopy | null {
  return validationCode(err) === ValidationCode.InvalidRepeatRule
    ? formatErrorForDisplay(err)
    : null
}

/**
 * What {@link setTodoState} throws when the user dismisses its question: the
 * task is as it was, so a caller takes back what it showed and reports nothing.
 */
export class TaskStateKept extends Error {}

/** Say when a task just completed names another it waits for. Advisory: a failure is only logged. */
async function warnIfBlocked(blockId: string): Promise<void> {
  try {
    const row = unwrap(await commands.getProperty(blockId, 'blocked_by'))
    if (row?.value_ref != null) {
      notify.warning(i18n.t('dependency.dependencyWarning'), { id: 'dependency-warning' })
    }
  } catch (err) {
    logger.warn('repeat-utils', 'dependency check failed', { blockId }, err)
  }
}

/**
 * `set_todo_state`, unwrapped. Cancelling a repeating task first asks what
 * becomes of its series, unless it was cancelled already or `ask` is off: typed
 * Markdown ends it. A repeating task that should have a next occurrence but has
 * neither a due nor a scheduled date makes none, and a toast says why; so does one
 * for a task completed before the one it waits for.
 */
export async function setTodoState(
  blockId: string,
  state: string | null,
  { ask = true }: { ask?: boolean } = {},
): Promise<WithOps<TodoStateSet>> {
  const asks =
    ask &&
    state === 'CANCELLED' &&
    unwrap(await commands.getProperty(blockId, 'repeat')) !== null &&
    unwrap(await commands.getBlock(blockId)).todo_state !== 'CANCELLED'
  const answer = asks ? await askRepeatCancel() : null
  if (asks && answer === null) throw new TaskStateKept()
  const set = unwrap(await commands.setTodoState(blockId, state, answer === 'skip_occurrence'))
  if (set.repeat_needs_date === true) notify.warning(i18n.t('repeat.needsDate'))
  if (state === 'DONE') void warnIfBlocked(blockId)
  return set
}

/**
 * `set_todo_state_batch`, unwrapped. A batch makes no next occurrence, and a
 * toast says so when it completed a repeating task.
 */
export async function setTodoStateBatch(
  blockIds: string[],
  state: string | null,
): Promise<WithOps<TodoStateBatch>> {
  const set = unwrap(await commands.setTodoStateBatch(blockIds, state))
  const count = set.repeats_skipped ?? 0
  if (count > 0) notify.warning(i18n.t('repeat.batchSkipped', { count }))
  return set
}

/**
 * Reload the page after `blockId` moved to DONE or CANCELLED, when it carries a
 * `repeat` rule: `set_todo_state` creates the next occurrence, or takes it away,
 * but reports only the block it was given.
 */
export async function reloadIfRepeating(
  blockId: string,
  state: string | null,
  pageStore: { getState: () => { load: () => Promise<void> } },
): Promise<void> {
  if (state !== 'DONE' && state !== 'CANCELLED') return
  try {
    const repeat = unwrap(await commands.getProperty(blockId, 'repeat'))
    if (repeat != null) await pageStore.getState().load()
  } catch (err) {
    logger.warn('repeat-utils', 'repeat lookup after a state write failed', { blockId }, err)
  }
}

type RepeatUnit = 'd' | 'w' | 'm' | 'y'
const EVERY_ONE = { d: 'daily', w: 'weekly', m: 'monthly', y: 'yearly' } as const

/**
 * The rule a typed text means: "every 2 weeks" in English, a label
 * {@link formatRepeatLabel} writes in the app's language, or a rule in capitals.
 * Any other text comes back as it is, for the backend to refuse.
 */
export function readRepeatRule(typed: string, t: TFunction): string {
  const text = typed.trim().toLowerCase().replaceAll(/\s+/g, ' ')
  const [, count, unit] = /^every (?:(\d+) )?(day|week|month|year)s?$/.exec(text) ?? []
  if (unit !== undefined) {
    const letter = unit.charAt(0) as RepeatUnit
    return count === undefined || Number(count) === 1 ? EVERY_ONE[letter] : `+${count}${letter}`
  }
  const every = Object.values(EVERY_ONE)
  const shown = /\d+/.exec(text)?.[0]
  const counted = shown === undefined ? [] : Object.keys(EVERY_ONE).map((u) => `${shown}${u}`)
  for (const mode of ['', '.+', '++']) {
    const rule = [...every, ...counted].find(
      (r) => formatRepeatLabel(`${mode}${r}`, t).toLowerCase() === text,
    )
    if (rule !== undefined) return `${mode}${rule}`
  }
  return /^(?:\.\+|\+\+|\+)?(?:daily|weekly|monthly|yearly|\d+[dwmy])$/.test(text) ? text : typed
}

/**
 * Format a repeat property value into a human-readable label.
 *
 * Translatable strings (the unit names, "every N days/weeks/months", and the
 * "(from completion)" / "(catch-up)" suffixes) are pulled from the i18n
 * bundle so the label can be localized. Non-component callers must obtain a
 * `t` function via `useTranslation()` (in components) or the standalone
 * `t` exported from `src/lib/i18n.ts` (outside React) and forward it here.
 */
export function formatRepeatLabel(value: string, t: TFunction): string {
  const modeSuffix = value.startsWith('.+')
    ? t('repeat.fromCompletionSuffix')
    : value.startsWith('++')
      ? t('repeat.catchUpSuffix')
      : ''
  const interval = value.replace(/^(\.\+|\+\+|\+)/, '')
  const baseLabels: Record<string, string> = {
    daily: t('repeat.daily'),
    weekly: t('repeat.weekly'),
    monthly: t('repeat.monthly'),
    yearly: t('repeat.yearly'),
  }
  if (baseLabels[interval]) return `${baseLabels[interval]}${modeSuffix}`
  // Custom interval: +3d, 2w, +2y, etc.
  const match = interval.match(/^(\d+)([dwmy])$/)
  if (match) {
    const n = Number.parseInt(match[1] as string, 10)
    if (n === 1) return `${baseLabels[EVERY_ONE[match[2] as RepeatUnit]]}${modeSuffix}`
    const unitKey =
      match[2] === 'd'
        ? 'repeat.everyDays'
        : match[2] === 'w'
          ? 'repeat.everyWeeks'
          : match[2] === 'm'
            ? 'repeat.everyMonths'
            : 'repeat.everyYears'
    return `${t(unitKey, { count: n })}${modeSuffix}`
  }
  return value
}
