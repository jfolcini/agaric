import type React from 'react'
import { useCallback } from 'react'

import { focusIsFree } from '@/hooks/useFocusOnClose'

const STOPS = 'button:not(:disabled), a[href], [tabindex]'
const stopsOf = (box: Element) => [...box.querySelectorAll<HTMLElement>(STOPS)]

/**
 * The ref of a list whose rows hold buttons that take their row away, as *Restore* does. Once a key
 * has done so, the same button of the row now in that place takes the focus: another of its
 * buttons might delete for good. The last row stands in for one past the end, and the list's first
 * button for a row where none is left. A row that goes while the dialog that asked is still open
 * counts once the dialog has closed.
 *
 * For a list whose rows themselves take the focus: `useKeepListFocus`.
 */
export function useFocusNear<T extends HTMLElement>(rowSelector: string): React.RefCallback<T> {
  return useCallback(
    (list: T | null) => {
      if (list === null) return undefined
      let held: { control: Element; row: number; stop: number } | null = null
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
          row: row === null ? 0 : rows().indexOf(row),
          stop: row === null ? 0 : stopsOf(row).findIndex((stop) => stop === control),
        }
      }
      // A press on blank space drops the focus; a removed button is gone by the microtask.
      const forget = () =>
        queueMicrotask(() => {
          if (document.activeElement === document.body && held?.control.isConnected) held = null
        })
      const moveOn = () => {
        if (held === null || held.control.isConnected || !focusIsFree()) return
        const { row, stop } = held
        held = null
        if (document.documentElement.hasAttribute('data-pointer')) return
        const now = rows()
        const beside = now[Math.min(row, now.length - 1)]
        const next = beside ? stopsOf(beside)[stop] : stopsOf(list)[0]
        next?.focus()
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
