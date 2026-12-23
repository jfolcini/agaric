/**
 * Canonical task-state vocabulary shared by editor, filter, agenda, and block surfaces.
 *
 * `TASK_STATES` follows the user-facing toggle/filter order. Agenda sorting deliberately
 * uses a different order, captured separately by `TASK_STATE_SORT_ORDER`; deriving one
 * from the other would move TODO ahead of in-progress work.
 */
export const TASK_STATES = ['TODO', 'DOING', 'DONE', 'CANCELLED'] as const

export type TodoState = (typeof TASK_STATES)[number]

/** Locked cycle of the key, the toolbar and the block menu: none -> TODO -> DOING -> DONE -> CANCELLED -> none. */
export const TASK_CYCLE: readonly (TodoState | null)[] = [null, ...TASK_STATES]

/** i18n keys of each state's spoken label, for the announcement a state change makes. */
export const TASK_STATE_LABEL_KEYS = {
  TODO: 'block.taskState.todo',
  DOING: 'block.taskState.doing',
  CANCELLED: 'block.taskState.cancelled',
  DONE: 'block.taskState.done',
} as const satisfies Record<TodoState, string>

/** Agenda order: active work first, then queued, completed, cancelled, and no state. */
export const TASK_STATE_SORT_ORDER = [
  'DOING',
  'TODO',
  'DONE',
  'CANCELLED',
] as const satisfies readonly TodoState[]

/** Search/autocomplete adds `none` as a query sentinel, not as a persisted task state. */
export const TASK_STATE_AUTOCOMPLETE_VALUES = [...TASK_STATES, 'none'] as const

/** Canonical serialization marker for each persisted task state. */
export const TASK_STATE_TO_MARKER = {
  TODO: ' ',
  DOING: '/',
  DONE: 'x',
  CANCELLED: '-',
} as const satisfies Record<TodoState, string>

/** GFM / Obsidian Tasks checkbox markers shared by paste and markdown parsing. */
export const TASK_MARKER_TO_STATE = {
  ' ': 'TODO',
  '/': 'DOING',
  x: 'DONE',
  X: 'DONE',
  '-': 'CANCELLED',
} as const satisfies Record<string, TodoState>

export type TaskMarker = keyof typeof TASK_MARKER_TO_STATE

const TASK_STATE_SET: ReadonlySet<unknown> = new Set(TASK_STATES)

// The explicit record is load-bearing: adding or removing a TodoState must fail type-checking
// until its agenda rank is chosen deliberately.
const TASK_STATE_RANK = {
  DOING: 0,
  TODO: 1,
  DONE: 2,
  CANCELLED: 3,
} as const satisfies Record<TodoState, number>

export function isTodoState(value: unknown): value is TodoState {
  return TASK_STATE_SET.has(value)
}

/** Finished or cancelled: the task is no longer late, whatever its due date. */
export function isClosedTaskState(state: string | null | undefined): boolean {
  return state === 'DONE' || state === 'CANCELLED'
}

/** Map a checkbox marker without pretending arbitrary strings are valid keys. */
export function taskStateFromMarker(marker: string): TodoState | null {
  return Object.hasOwn(TASK_MARKER_TO_STATE, marker)
    ? TASK_MARKER_TO_STATE[marker as TaskMarker]
    : null
}

/** Return the next state while preserving the legacy invalid-value recovery (`unknown` -> null). */
export function nextTaskState(current: string | null): TodoState | null {
  const currentIndex = TASK_CYCLE.findIndex((state) => state === current)
  const nextIndex = (currentIndex + 1) % TASK_CYCLE.length
  return TASK_CYCLE[nextIndex] ?? null
}

/** The state a click on a task's checkbox sets: a closed task opens again, any other is done. */
export function clickedTaskState(current: string): TodoState {
  return current === 'DONE' || current === 'CANCELLED' ? 'TODO' : 'DONE'
}

/** i18n key of a task checkbox's accessible name, which says what a click does. */
export function taskMarkerNameKey(state: string): 'block.taskComplete' | 'block.taskReopen' {
  return clickedTaskState(state) === 'DONE' ? 'block.taskComplete' : 'block.taskReopen'
}

/** Unknown and null states sort after every persisted task state. */
export function taskStateRank(state: string | null): number {
  return isTodoState(state) ? TASK_STATE_RANK[state] : TASK_STATE_SORT_ORDER.length
}
