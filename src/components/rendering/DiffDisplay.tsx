import { ChevronDown, ChevronUp } from 'lucide-react'
import type React from 'react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Button } from '@/components/ui/button'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import type { DiffSpan } from '@/lib/bindings'
import { scrollElementIntoView } from '@/lib/scroll-into-view'
import { scrollParentAny } from '@/lib/scroll-parent'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'

interface DiffDisplayProps {
  spans: DiffSpan[]
}

/** Threshold above which the diff is collapsed by default. */
const LARGE_DIFF_THRESHOLD = 500
/** Number of spans shown when the diff is collapsed. */
const COLLAPSED_SPAN_COUNT = 100

/** Neighbours of one kind as one piece: the backend sends a span per word and per space. */
function joinSpans(spans: DiffSpan[]): DiffSpan[] {
  const joined: DiffSpan[] = []
  for (const span of spans) {
    const last = joined.at(-1)
    if (last?.tag === span.tag)
      joined[joined.length - 1] = { ...last, value: last.value + span.value }
    else joined.push(span)
  }
  return joined
}

/**
 * Renders a word-level diff as inline colored spans.
 * Deletions are red with strikethrough, insertions green.
 * ULID tokens inside spans are resolved via renderRichContent().
 *
 * WCAG 1.4.1 (use of color): insert/delete runs carry a non-color affordance
 * so they stay distinguishable for color-blind sighted users — deletions keep
 * their strikethrough plus a leading "−" marker, insertions get a leading "+"
 * marker. The markers are rendered via a `::before` pseudo-element, so they
 * stay out of the text content (and the a11y tree) — the <ins>/<del> tags
 * already convey the semantics to assistive tech.
 *
 * Sub-fix 5: when the diff has more than {@link LARGE_DIFF_THRESHOLD}
 * spans, the first {@link COLLAPSED_SPAN_COUNT} are shown by default and a
 * `t('diff.showMore')` button reveals the rest. Click the same button
 * (now `t('diff.collapse')`) to re-collapse.
 *
 * Sub-fix 1: the diff is wrapped in a labelled region and exposes
 * prev/next "hunk" navigation. A *hunk* is a maximal run of consecutive spans
 * whose `tag !== 'Equal'` — i.e. a contiguous patch of changes flanked by
 * unchanged context. Buttons step through hunks and `scrollIntoView` the
 * first span of the active hunk so large diffs are no longer one
 * impenetrable paragraph for keyboard / SR users.
 *
 * Part A: the active hunk receives a visible ring so prev/next have
 * obvious feedback; `scrollIntoView` is skipped when the target is already
 * fully visible in its scrollable ancestor; the nav is hidden entirely for
 * single-hunk diffs (nothing to navigate); the counter sits to the left of
 * the buttons so it reads as a label rather than a trailing footnote.
 */
export function DiffDisplay({ spans: pieces }: DiffDisplayProps): React.ReactElement {
  const { t } = useTranslation()
  const spans = useMemo(() => joinSpans(pieces), [pieces])
  const richCallbacks = useRichContentCallbacks()
  const isLarge = spans.length > LARGE_DIFF_THRESHOLD
  const [expanded, setExpanded] = useState(false)
  const [currentHunk, setCurrentHunk] = useState(0)
  const spanRefs = useRef<Map<number, HTMLElement | null>>(new Map())

  const visibleSpans = isLarge && !expanded ? spans.slice(0, COLLAPSED_SPAN_COUNT) : spans
  const hiddenCount = spans.length - visibleSpans.length

  // Memoize the recursive-descent parse of each visible span so a
  // hunk-nav click (which only flips the active-hunk ring) doesn't re-run
  // `renderRichContent` → `parse` for every span on the screen. The parse
  // depends solely on `span.value` + the resolve callbacks (which are stable
  // identities from `useRichContentCallbacks`), so the only legitimate
  // recompute triggers are: the visible span set changes (expand/collapse or
  // a new entry), a resolve callback identity churns, or the resolve cache
  // updates. Mirrors the `StaticBlock`/`BlockListItem` at-rest memo (keyed on
  // source content + resolve version). The active-hunk ring / data attributes
  // stay out of this memo and are computed per-render below.
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, resolveTagStatus } = richCallbacks
  const resolveVersion = useResolveStore((s) => s.version)
  const renderedSpans = useMemo(
    () =>
      visibleSpans.map(
        (span) =>
          renderRichContent(span.value, {
            interactive: false,
            // Diff spans render inside inline <del>/<ins>/<span> within a
            // <p>; inline mode avoids invalid block-in-inline nesting.
            inline: true,
            resolveBlockTitle,
            resolveBlockStatus,
            resolveTagName,
            resolveTagStatus,
          }) ?? span.value,
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is intentionally load-bearing — the resolve callbacks read a mutable cache via refs that oxlint cannot see through, so the version is the only trigger for re-resolution when the resolve store updates.
    [
      visibleSpans,
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus,
      resolveVersion,
    ],
  )

  // Group consecutive non-Equal spans into hunks. `hunkStarts[i]` is the
  // index of the first span of hunk `i` in `visibleSpans`. `hunkOfSpan[j]`
  // is the hunk index a given span belongs to (`null` for Equal spans).
  // Tracking every span's hunk membership (not just the first span) is what
  // lets us highlight the contiguous run for the active hunk.
  const { hunkStarts, hunkOfSpan } = useMemo(() => {
    const starts: number[] = []
    const ofSpan: (number | null)[] = Array.from(
      { length: visibleSpans.length },
      (): number | null => null,
    )
    let inHunk = false
    let currentHunkIdx = -1
    for (let i = 0; i < visibleSpans.length; i++) {
      const span = visibleSpans[i]
      const isChange = span?.tag === 'Insert' || span?.tag === 'Delete'
      if (isChange) {
        if (!inHunk) {
          starts.push(i)
          currentHunkIdx++
          inHunk = true
        }
        ofSpan[i] = currentHunkIdx
      } else {
        inHunk = false
      }
    }
    return { hunkStarts: starts, hunkOfSpan: ofSpan }
  }, [visibleSpans])

  const hasNav = hunkStarts.length > 1
  const atFirstHunk = currentHunk <= 0
  const atLastHunk = currentHunk >= hunkStarts.length - 1

  const goToHunk = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(hunkStarts.length - 1, index))
      setCurrentHunk(clamped)
      const spanIndex = hunkStarts[clamped]
      if (spanIndex == null) return
      const el = spanRefs.current.get(spanIndex)
      if (!el || typeof el.scrollIntoView !== 'function') return
      // Skip the scroll if the target is already fully visible in its
      // nearest scrollable ancestor — avoids the "I clicked but nothing
      // moved" feedback gap on short diffs that already fit on screen.
      const ancestor = scrollParentAny(el)
      if (ancestor) {
        const elRect = el.getBoundingClientRect()
        const ancestorRect = ancestor.getBoundingClientRect()
        if (elRect.top >= ancestorRect.top && elRect.bottom <= ancestorRect.bottom) return
      }
      scrollElementIntoView(el, { block: 'nearest', behavior: 'smooth' })
    },
    [hunkStarts],
  )

  const handlePrevHunk = useCallback(() => {
    goToHunk(currentHunk - 1)
  }, [currentHunk, goToHunk])

  const handleNextHunk = useCallback(() => {
    goToHunk(currentHunk + 1)
  }, [currentHunk, goToHunk])

  if (spans.length === 0) {
    return <EmptyState compact message={t('history.diff.empty')} />
  }

  return (
    <div className="diff-display-wrapper">
      <section aria-label={t('diff.regionLabel')}>
        <p className="diff-display text-block-sm leading-relaxed whitespace-pre-wrap break-words m-0">
          {visibleSpans.map((span, i) => {
            const key = `${i}-${span.tag}`
            // Reuse the memoized parse so the active-hunk ring update
            // on prev/next nav doesn't re-parse every span.
            const content = renderedSpans[i] ?? span.value
            const hunkIdx = hunkOfSpan[i]
            const isHunkStart = hunkIdx != null && hunkStarts[hunkIdx] === i
            const isActiveHunk = hunkIdx != null && hunkIdx === currentHunk && hasNav
            const refCallback = (el: HTMLElement | null) => {
              if (el) spanRefs.current.set(i, el)
              else spanRefs.current.delete(i)
            }
            switch (span.tag) {
              case 'Delete': {
                return (
                  <del
                    key={key}
                    ref={refCallback}
                    data-hunk-start={isHunkStart || undefined}
                    data-hunk-active={isActiveHunk || undefined}
                    className={cn(
                      'bg-destructive/10 text-destructive no-underline line-through',
                      // Non-color affordance (WCAG 1.4.1): a leading "−" marker
                      // (via ::before so it stays out of textContent and the a11y
                      // tree — the <del> element already conveys the semantics).
                      "before:content-['−'] before:mr-0.5 before:font-semibold before:no-underline",
                      isActiveHunk && 'ring-2 ring-inset ring-ring rounded-sm',
                    )}
                  >
                    {content}
                  </del>
                )
              }
              case 'Insert': {
                return (
                  <ins
                    key={key}
                    ref={refCallback}
                    data-hunk-start={isHunkStart || undefined}
                    data-hunk-active={isActiveHunk || undefined}
                    className={cn(
                      'bg-status-done text-status-done-foreground no-underline',
                      // Non-color affordance (WCAG 1.4.1): a leading "+" marker
                      // (via ::before so it stays out of textContent and the a11y
                      // tree — the <ins> element already conveys the semantics).
                      "before:content-['+'] before:mr-0.5 before:font-semibold",
                      isActiveHunk && 'ring-2 ring-inset ring-ring rounded-sm',
                    )}
                  >
                    {content}
                  </ins>
                )
              }
              case 'Equal': {
                return (
                  <span key={key} ref={refCallback}>
                    {content}
                  </span>
                )
              }
            }
          })}
        </p>
      </section>
      {hasNav && (
        <div className="diff-hunk-nav mt-2 flex flex-wrap items-center gap-2">
          <span
            className="text-xs text-muted-foreground"
            data-testid="diff-hunk-counter"
            aria-live="polite"
            aria-atomic="true"
          >
            {t('diff.hunkCounter', {
              current: currentHunk + 1,
              count: hunkStarts.length,
            })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="diff-hunk-prev px-2"
            data-testid="diff-prev-hunk-btn"
            onClick={handlePrevHunk}
            disabled={atFirstHunk}
            aria-label={t('diff.prevHunk')}
          >
            <ChevronUp />
            {t('diff.prevHunk')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="diff-hunk-next px-2"
            data-testid="diff-next-hunk-btn"
            onClick={handleNextHunk}
            disabled={atLastHunk}
            aria-label={t('diff.nextHunk')}
          >
            <ChevronDown />
            {t('diff.nextHunk')}
          </Button>
        </div>
      )}
      {isLarge && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="diff-toggle-btn mt-1"
          data-testid="diff-toggle-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? t('diff.collapse') : t('diff.showMore', { count: hiddenCount })}
        </Button>
      )}
    </div>
  )
}
