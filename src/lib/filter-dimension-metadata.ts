import { i18n } from '@/lib/i18n'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { TASK_STATES } from '@/lib/task-states'

export { TASK_STATES } from '@/lib/task-states'

export type AgendaFilterDimension =
  | 'status'
  | 'priority'
  | 'dueDate'
  | 'scheduledDate'
  | 'completedDate'
  | 'createdDate'
  | 'tag'
  | 'property'

/**
 * Moved down from `@/components/agenda/AgendaFilterBuilder` (which
 * re-exports it unchanged) so `lib/`-tier consumers (`agenda-filters.ts`)
 * can depend on the shape without importing `components/`, which the
 * lib-layering guard forbids. Pure data — no React dependency.
 */
export interface AgendaFilter {
  dimension: AgendaFilterDimension
  values: string[] // e.g. ['TODO','DOING'] for status, ['1','2'] for priority
}

/**
 * Accessor for the canonical fixed states: a fresh copy for filter choices.
 */
export function getTaskStates(): string[] {
  return [...TASK_STATES]
}

/** Priority filter choices: a fresh copy of the levels. */
export function getPriorityChoices(): string[] {
  return [...PRIORITY_LEVELS]
}

/** A date choice. Saved filters hold its English name, and a renamed or removed one has no label. */
export type DateChoice =
  | 'Today'
  | 'This week'
  | 'This month'
  | 'Overdue'
  | 'Next 7 days'
  | 'Next 14 days'
  | 'Next 30 days'
  | 'Last 7 days'
  | 'Last 30 days'

export const DIMENSION_OPTIONS: Record<
  AgendaFilterDimension,
  { labelKey: string; choices: DateChoice[] | null | (() => string[]) }
> = {
  status: { labelKey: 'agendaFilter.status', choices: getTaskStates },
  priority: { labelKey: 'agendaFilter.priority', choices: getPriorityChoices },
  dueDate: {
    labelKey: 'agendaFilter.dueDate',
    choices: [
      'Today',
      'This week',
      'This month',
      'Overdue',
      'Next 7 days',
      'Next 14 days',
      'Next 30 days',
    ],
  },
  scheduledDate: {
    labelKey: 'agendaFilter.scheduledDate',
    choices: [
      'Today',
      'This week',
      'This month',
      'Overdue',
      'Next 7 days',
      'Next 14 days',
      'Next 30 days',
    ],
  },
  completedDate: {
    labelKey: 'agendaFilter.completedDate',
    choices: ['Today', 'This week', 'This month', 'Last 7 days', 'Last 30 days'],
  },
  createdDate: {
    labelKey: 'agendaFilter.createdDate',
    choices: ['Today', 'This week', 'This month', 'Last 7 days', 'Last 30 days'],
  },
  tag: { labelKey: 'agendaFilter.tag', choices: null },
  property: { labelKey: 'agendaFilter.property', choices: null },
}

export const ALL_DIMENSIONS: AgendaFilterDimension[] = [
  'status',
  'priority',
  'dueDate',
  'scheduledDate',
  'completedDate',
  'createdDate',
  'tag',
  'property',
]

export function dimensionLabel(dim: AgendaFilterDimension): string {
  return i18n.t(DIMENSION_OPTIONS[dim].labelKey)
}
