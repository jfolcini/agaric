/**
 * A task row of the panels under a journal day, on the outline's two edges
 * (`outline-column`, `index.css`): the checkbox or check starts the column's
 * edge, and the text starts where a task's does in the notes
 * (`--block-task-shift`). The list hangs the row's `px-3` (`-mx-3`), so the
 * tint starts 12 px before the checkbox; the divider keeps to the column, and
 * the focus ring stays inside the row, where the scroll area does not clip it.
 * The `two-line` halves replace the row's own hang on two lines (`leadHangClass`).
 */
export const OUTLINE_ROW_CLASS =
  'pl-[calc(0.75rem+var(--block-task-shift))] two-line:pl-[calc(0.75rem+var(--block-task-shift))] after:inset-x-3 focus-visible:-outline-offset-3 [&>.task-marker]:absolute [&>.task-marker]:left-2.5 two-line:[&>.task-marker]:ml-0 [&>svg]:absolute [&>svg]:left-3 two-line:[&>svg]:ml-0'

/**
 * What stands between the task column's one height and a panel's list: each
 * passes the height on, so the list is what scrolls. Under the notes it does nothing.
 */
export const COLUMN_FILL_CLASS = 'tasks-beside:flex tasks-beside:min-h-0 tasks-beside:flex-col'
