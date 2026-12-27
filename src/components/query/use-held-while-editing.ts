import { useEffect, useState } from 'react'

/**
 * `rows` for a table whose cells edit, and what the table tells of its editor. A
 * cell's write can take its row out of the rows, or move it past the ones
 * loaded, and the editor opened beside it would go too with what is typed, so
 * they stand still until it is gone, and until the press that closed it is over:
 * a row that moved under the pointer would take the press meant for the next
 * cell. The focus goes with a row that leaves; the
 * next Tab goes on from its place.
 *
 * `rows` keeps its identity while nothing changed.
 */
export function useHeldWhileEditing<T>(rows: T): [T, (editing: boolean) => void] {
  const [editing, setEditing] = useState(false)
  const [pressing, setPressing] = useState(false)
  useEffect(() => {
    if (!editing) return
    // After the click, which opens the next cell's editor.
    const release = (): void => void setTimeout(() => setPressing(false))
    const press = (e: MouseEvent): void => {
      // A context menu can take the release of another button.
      if (e.button !== 0) return
      setPressing(true)
      window.addEventListener('mouseup', release, { capture: true, once: true })
    }
    window.addEventListener('mousedown', press, true)
    return () => window.removeEventListener('mousedown', press, true)
  }, [editing])
  const holding = editing || pressing
  const [held, setHeld] = useState(rows)
  if (!holding && held !== rows) setHeld(rows)
  return [holding ? held : rows, setEditing]
}
