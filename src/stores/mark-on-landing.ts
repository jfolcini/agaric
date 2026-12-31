import { clear, paint } from '@/lib/in-page-find/highlighter'
import { collectTextNodes, compileQuery, walkSync } from '@/lib/in-page-find/matcher'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

const STEP_MS = 100
/** How long the page may take to show the block, and how long the words then stay marked. */
const WAIT_STEPS = 50
const MARKED_STEPS = 20

let stop: (() => void) | null = null

/**
 * Mark `words` in block `blockId` for two seconds once its page shows it. Marked again at each
 * step, because the block's editor replaces its text while it opens. An open find bar has its own
 * marks, so that ends this.
 */
export function markOnLanding(blockId: string, words: string): void {
  stop?.()
  const compiled = compileQuery(words, { caseSensitive: false, wholeWord: false, isRegex: false })
  if (compiled.kind === 'error' || compiled.kind === 'empty') return
  let waited = 0
  let marked = 0
  const timer = setInterval(() => {
    if (useInPageFindStore.getState().open) return end(false)
    if (marked === 0 && ++waited > WAIT_STEPS) return end(false)
    if (marked > MARKED_STEPS) return end(true)
    const block = document.querySelector<HTMLElement>(
      `[data-block-id="${blockId}"], [data-page-block-id="${blockId}"]`,
    )
    const matches = block ? walkSync(collectTextNodes(block), compiled).matches : []
    if (matches.length > 0) paint(matches, -1)
    if (matches.length > 0 || marked > 0) marked++
  }, STEP_MS)
  const end = (unmark: boolean) => {
    clearInterval(timer)
    stop = null
    if (unmark) clear()
  }
  stop = () => end(marked > 0 && !useInPageFindStore.getState().open)
}
