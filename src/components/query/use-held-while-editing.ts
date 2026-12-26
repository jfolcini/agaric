import { useState } from 'react'

/**
 * `rows` for a table whose cells edit, and what the table tells of its editor. A
 * cell's write can take its row out of the rows, or move it past the ones
 * loaded, and the editor opened beside it would go too with what is typed, so
 * they stand still until it is gone. The focus goes with a row that leaves; the
 * next Tab goes on from its place.
 *
 * `rows` keeps its identity while nothing changed.
 */
export function useHeldWhileEditing<T>(rows: T): [T, (editing: boolean) => void] {
  const [editing, setEditing] = useState(false)
  const [held, setHeld] = useState(rows)
  if (!editing && held !== rows) setHeld(rows)
  return [editing ? held : rows, setEditing]
}
