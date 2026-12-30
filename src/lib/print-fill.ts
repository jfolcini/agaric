/**
 * Fills the open page in for a print. Rows, controls and files further down than
 * the reader has been are not there until they near the screen, and a print
 * takes the page as it stands when `beforeprint` returns, too soon for anything
 * read over IPC. So *Print…* asks for all of it first (`PRINT_FILL`), and waits.
 */

import { logger } from '@/lib/logger'
import { runWithTimeout } from '@/lib/promise-timeout'
import { queryClient } from '@/lib/query-client'

/** The window event that asks for everything on the page. `afterprint` lets it go. */
export const PRINT_FILL = 'agaric:print-fill'

/** A print goes ahead without what has not come by then. */
export const PRINT_FILL_LIMIT_MS = 10_000

let filling = false
const reads = new Set<Promise<unknown>>()

/** Whether a print waits now: what mounts meanwhile reads its file at once. */
export function isPrintFilling(): boolean {
  return filling
}

/** Have a print wait for `read`, a part of the page that shows no sign it is on its way. */
export function printWaitsFor<T>(read: Promise<T>): Promise<T> {
  reads.add(read)
  const done = () => reads.delete(read)
  read.then(done, done)
  return read
}

function isLoading(page: Element | null): boolean {
  return (
    reads.size > 0 ||
    queryClient.isFetching() > 0 ||
    // A formula's letters stay blank until its fonts are in.
    document.fonts?.status === 'loading' ||
    (page?.querySelector('[data-slot="spinner"], [aria-busy="true"]') ?? null) !== null
  )
}

/** Resolves once `page` holds all it shows, or once the wait is over. */
async function filled(page: Element | null): Promise<void> {
  // What a read brings can start another read once React has drawn it.
  for (let quietFrames = 0; quietFrames < 3 && filling;) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    quietFrames = isLoading(page) ? 0 : quietFrames + 1
  }
  const pictures = [...(page?.querySelectorAll('img') ?? [])]
  for (const picture of pictures) picture.loading = 'eager'
  // One at a time: a page of photos decoded at once can take gigabytes.
  for (const picture of pictures) {
    if (!filling) return
    // A picture that cannot be drawn prints as the page shows it.
    await picture.decode().catch(() => undefined)
  }
}

/** Resolves once the open page holds all it shows, or after `PRINT_FILL_LIMIT_MS`. */
export async function fillPageForPrint(): Promise<void> {
  filling = true
  try {
    window.dispatchEvent(new Event(PRINT_FILL))
    await runWithTimeout(
      filled(document.getElementById('main-content')),
      PRINT_FILL_LIMIT_MS,
      new Error('the page did not load in time'),
    )
  } catch (err) {
    logger.warn('print-fill', 'printing before the page has all it shows', undefined, err)
    // One that never ends would hold up every later print too. A slow one is let go with it.
    reads.clear()
  } finally {
    filling = false
  }
}
