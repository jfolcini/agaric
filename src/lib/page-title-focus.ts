/** Focus `title`, the field of a page's title, with the caret behind its text. */
export function focusEndOf(title: HTMLElement): void {
  title.focus()
  const selection = window.getSelection()
  selection?.selectAllChildren(title)
  selection?.collapseToEnd()
}

/** From the top of the text `editor` is in, up into its page's title; false in a journal day, which has none. */
export function focusTitleAbove(editor: Element): boolean {
  if (editor.closest('.page-editor') === null) return false
  // In the header, which is no part of the page's own element.
  const title = document.querySelector<HTMLElement>('h1 [role="textbox"]')
  if (title === null) return false
  focusEndOf(title)
  return true
}

/** Whether the caret is on the last line of `field`; an empty one has a single line. */
export function onLastLine(field: Element): boolean {
  const range = window.getSelection()?.getRangeAt(0).cloneRange()
  range?.collapse(false)
  const caret = range?.getBoundingClientRect()
  if (!caret || caret.height === 0) return true
  return field.getBoundingClientRect().bottom - caret.bottom < caret.height / 2
}
