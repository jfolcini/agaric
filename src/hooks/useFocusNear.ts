import type React from 'react'
import { useCallback, useLayoutEffect, useRef } from 'react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

const STOPS = 'button, a[href], input, [tabindex]'
const stopsOf = (box: Element) => [...box.querySelectorAll<HTMLElement>(STOPS)]
const isOn = (stop: HTMLElement | undefined) => stop !== undefined && !stop.matches(':disabled')

/** The control that has the focus, and its place: its row, that row's among those drawn, its own in the row. */
interface Held {
  control: Element
  row: Element | null
  index: number
  stop: number
}

/**
 * The ref of a list whose rows hold buttons that take their row away, as *Restore* does. Once a key
 * has done so, the same button of the row now in that place takes the focus: another of its
 * buttons might delete for good. The next row that has it switched on stands in for one that has
 * not, the last row for one past the end, and for a row where none is left the list's search
 * field, else its first button. A row that goes while the dialog that asked is still open counts
 * once the dialog has closed.
 *
 * A list that draws only the rows in view passes `isListed`, which tells a row that was scrolled
 * out from one that is gone.
 *
 * For a list whose rows themselves take the focus: `useKeepListFocus`.
 */
export function useFocusNear<T extends HTMLElement>(
  rowSelector: string,
  isListed?: (row: Element) => boolean,
): React.RefCallback<T> {
  const listed = useRef(isListed)
  useLayoutEffect(() => {
    listed.current = isListed
  })
  return useCallback(
    (list: T | null) => {
      if (list === null) return undefined
      let held: Held | null = null
      const rows = () => [...list.querySelectorAll(rowSelector)]
      const remember = ({ target }: FocusEvent) => {
        const control = target as Element
        if (!list.contains(control)) {
          if (!control.closest('[role$="dialog"]')) held = null
          return
        }
        const row = control.closest(rowSelector)
        held = {
          control,
          row,
          index: row === null ? 0 : rows().indexOf(row),
          stop: row === null ? 0 : stopsOf(row).findIndex((stop) => stop === control),
        }
      }
      // A press on blank space drops the focus; a removed button is gone by the microtask.
      const forget = () =>
        queueMicrotask(() => {
          if (document.activeElement === document.body && held?.control.isConnected) held = null
        })
      const moveOn = () => {
        if (held === null) return
        const { control, row, index, stop } = held
        if (control.isConnected) {
          // Rows drawn or gone above it move it.
          if (row !== null) held.index = rows().indexOf(row)
          return
        }
        if (row !== null && !row.isConnected && listed.current?.(row)) {
          held = null
          return
        }
        if (!focusIsFree()) return
        held = null
        if (document.documentElement.hasAttribute('data-pointer')) return
        const now = rows()
        const next = [...now.slice(index), ...now.slice(0, index).toReversed()]
          .map((other) => stopsOf(other)[stop])
          .find(isOn)
        const beside =
          now[Math.min(index, now.length - 1)] ??
          list.querySelector('[data-slot="search-input"]') ??
          list
        ;(next ?? stopsOf(beside).find(isOn))?.focus()
      }
      const observer = new MutationObserver(moveOn)
      observer.observe(list, { childList: true, subtree: true })
      // A dialog leaves the page here.
      observer.observe(document.body, { childList: true })
      document.addEventListener('focusin', remember)
      document.addEventListener('focusout', forget)
      return () => {
        observer.disconnect()
        document.removeEventListener('focusin', remember)
        document.removeEventListener('focusout', forget)
      }
    },
    [rowSelector],
  )
}
