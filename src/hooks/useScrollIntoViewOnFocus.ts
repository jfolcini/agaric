/**
 * Keep a focused block in view: the block once the editor has laid it out (a
 * block reached by arrow keys or created by Enter below the fold), and its
 * caret whenever the window resizes under it.
 *
 * On Android the on-screen keyboard opening is such a resize: it shrinks the
 * layout viewport (`MainActivity.kt`), and Chromium leaves the focused
 * text where it was, under the keyboard (`e2e/phone-keyboard-pan.spec.ts`).
 * The editor's own scroll puts the caret above the toolbar pinned there.
 */

import { useEffect } from 'react'

import { getActiveEditor } from '@/editor/active-editor'
import { caretRoom } from '@/lib/toolbar-cover'

/** Scroll `row` into view with the room its caret keeps (`caret-props.ts`). */
function reveal(row: HTMLElement): void {
  const { margin } = caretRoom()
  // The scroller adds the recent pages' row itself (`scroll-padding-top`, views.css).
  row.style.scrollMarginTop = `calc(${margin.top}px - var(--recents-h, 0px))`
  row.style.scrollMarginBottom = `${margin.bottom}px`
  row.scrollIntoView({ block: 'nearest' })
}

export function useScrollIntoViewOnFocus(
  ref: React.RefObject<HTMLElement | null>,
  focused: boolean,
): void {
  useEffect(() => {
    const row = ref.current
    if (!focused || !row) return
    const raf = requestAnimationFrame(() => reveal(row))
    const revealCaret = () => getActiveEditor()?.commands.scrollIntoView()
    window.addEventListener('resize', revealCaret)
    return () => {
      cancelAnimationFrame(raf)
      // A later jump to the row centres it with its margins counted in.
      row.style.scrollMarginTop = ''
      row.style.scrollMarginBottom = ''
      window.removeEventListener('resize', revealCaret)
    }
  }, [ref, focused])
}
