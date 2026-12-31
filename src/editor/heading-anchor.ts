/**
 * Same-page anchor links, `[Action items](#action-items)`, as a meeting
 * summary's agenda writes them: the slug GitHub gives a heading, and the jump
 * to the heading a link names. The system opener cannot open a bare `#slug`.
 */

import { follow } from '@/hooks/useScrollToFocus'
import { blockFindText } from '@/lib/in-page-find/block-text'
import { logger } from '@/lib/logger'
import { mountedTreeStores } from '@/stores/block-command-bus'
import { useResolveStore } from '@/stores/resolve'

const HEADING_BLOCK = /^#{1,6}\s/

/** The anchor GitHub gives a heading: lower case, punctuation dropped, each space a hyphen. */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

/** The heading slug a same-page link names, or null when `href` is not `#slug`. */
export function anchorSlug(href: string): string | null {
  if (!href.startsWith('#') || href.length < 2) return null
  try {
    return decodeURIComponent(href.slice(1)).toLowerCase()
  } catch {
    return href.slice(1).toLowerCase()
  }
}

/**
 * Scrolls to the first heading `slug` names: first in the document the link
 * sits in (an attachment's preview or page mode's editor, marked
 * `data-anchor-scope`), else among the heading blocks of the page the link's
 * block is on, read from the page's store so a heading scrolled out of the DOM
 * is found too. Returns whether it found one.
 */
export function scrollToAnchor(slug: string, link: Element): boolean {
  const target = headingInScope(slug, link) ?? headingRowOnPage(slug, link)
  if (target === null) {
    logger.warn('heading-anchor', 'no heading has the slug', { slug })
    return false
  }
  // A jump, as the outline's: rows on the way of a glide take their own height as they are drawn,
  // and the heading ends screens away. Those drawn above it after the jump move it once more.
  follow(() => target, { block: 'start' })
  return true
}

function headingInScope(slug: string, link: Element): Element | null {
  const scope = link.closest('[data-anchor-scope]')
  if (scope === null) return null
  for (const heading of scope.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (headingSlug(heading.textContent ?? '') === slug) return heading
  }
  return null
}

function headingRowOnPage(slug: string, link: Element): Element | null {
  const rowId = link.closest('li[data-block-id]')?.getAttribute('data-block-id')
  if (!rowId) return null
  const store = mountedTreeStores().find((s) => s.getState().blocks.some((b) => b.id === rowId))
  if (store === undefined) return null
  const resolveTitle = (id: string) => useResolveStore.getState().resolveTitle(id)
  const heading = store
    .getState()
    .blocks.find(
      (b) =>
        b.content !== null &&
        HEADING_BLOCK.test(b.content) &&
        headingSlug(blockFindText(b.content, resolveTitle)) === slug,
    )
  if (heading === undefined) return null
  return document.querySelector(`li[data-block-id="${CSS.escape(heading.id)}"]`)
}
