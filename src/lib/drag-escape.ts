/**
 * Have Escape give up the drag under way, before anything else hears the key: a dialog, or the
 * block being written, would close on it. Returns what ends the listening.
 */
export function escapeGivesUp(giveUp: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    giveUp()
  }
  window.addEventListener('keydown', onKeyDown, true)
  return () => window.removeEventListener('keydown', onKeyDown, true)
}
