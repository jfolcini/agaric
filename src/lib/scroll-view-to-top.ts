/** The view's scroller and the lists that scroll inside it (Pages, Agenda, Search). */
const SCROLLERS =
  '#main-content, #main-content [data-slot="scroll-area-viewport"], #main-content .overflow-y-auto'

/** Scrolls the view to its top; false when it was there. */
export function scrollViewToTop(): boolean {
  const scrolled = [...document.querySelectorAll(SCROLLERS)].filter((el) => el.scrollTop > 0)
  for (const el of scrolled) el.scrollTop = 0
  return scrolled.length > 0
}
