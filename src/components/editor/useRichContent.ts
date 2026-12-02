/**
 * useRichContent — the rich-text render concern of StaticBlock.
 *
 * Renders a block's markdown `content` into a memoized React tree of inline
 * chips (block_link, tag_ref, block_ref, external-link) and block nodes,
 * wiring click-to-navigate / tag-click behaviour.
 *
 * The resolve callbacks are captured through stable refs so the expensive
 * `renderRichContent` memo only re-runs when `content` changes — passing a
 * fresh closure each parent render must NOT churn the memo identity. The memo
 * subscribes to the resolve store `version` so it recomputes once a
 * space-switch preload lands (otherwise inline page-link chips stay stuck on
 * the `[[ULID]]` fallback after a switch).
 *
 * `onNavigate` and `onRemoveBrokenLink` are the only callbacks that ALSO
 * affect the produced output (each gates a `undefined` vs wrapper-fn branch),
 * so they are explicit memo deps. The other resolve callbacks feed
 * unconditional wrappers and are intentionally captured via refs — listing
 * them would invalidate the memo on every parent render and defeat the
 * optimization.
 */

import type React from 'react'
import { useMemo, useRef } from 'react'

import { renderRichContent } from '@/components/RichContentRenderer'
import { pageFootnotes } from '@/editor/footnotes'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'

export interface UseRichContentCallbacks {
  /** Called when the user clicks a block-link chip. */
  onNavigate?: ((id: string) => void) | undefined
  /** Resolve a block/page ULID → display title. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** Resolve a tag ULID → display name. */
  resolveTagName?: ((id: string) => string) | undefined
  /** Check whether a linked block is active or deleted. */
  resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Check whether a referenced tag is active or deleted. */
  resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Called with the content without a broken-link chip the user clicked. */
  onRemoveBrokenLink?: ((contentWithoutLink: string) => void | Promise<void>) | undefined
}

export function useRichContent(
  content: string,
  {
    onNavigate,
    resolveBlockTitle,
    resolveTagName,
    resolveBlockStatus,
    resolveTagStatus,
    onRemoveBrokenLink,
  }: UseRichContentCallbacks,
): React.ReactNode {
  // Keep callback refs so the expensive useMemo only re-runs when `content` changes.
  // Callbacks don't affect the rendered output — they only affect click behaviour —
  // so they can safely live in refs that are read at call-time.
  const onNavigateRef = useRef(onNavigate)
  // oxlint-disable-next-line react/refs -- render-phase mirrors: the click handlers read theirs on user action, and the memo below calls the resolvers while rendering, so each must hold this render's value; see the note above and #4406
  onNavigateRef.current = onNavigate
  const resolveBlockTitleRef = useRef(resolveBlockTitle)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveBlockTitleRef.current = resolveBlockTitle
  const resolveTagNameRef = useRef(resolveTagName)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveTagNameRef.current = resolveTagName
  const resolveBlockStatusRef = useRef(resolveBlockStatus)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveBlockStatusRef.current = resolveBlockStatus
  const resolveTagStatusRef = useRef(resolveTagStatus)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveTagStatusRef.current = resolveTagStatus
  const onRemoveBrokenLinkRef = useRef(onRemoveBrokenLink)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  onRemoveBrokenLinkRef.current = onRemoveBrokenLink
  const onTagClick = useTagClickHandler()
  const onTagClickRef = useRef(onTagClick)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  onTagClickRef.current = onTagClick

  // The resolve callbacks are wired through stable refs (so the memo's
  // identity doesn't churn even when the consumer passes a fresh closure
  // each render), but they read a mutable cache. Subscribe to `version`
  // (bumped by preload / set / clearAllForSpace) so the memo recomputes
  // once the space-switch preload lands — otherwise inline page-link
  // chips stay stuck on the `[[ULID]]` fallback after a switch.
  //
  // `onNavigate` and `onRemoveBrokenLink` are the only props that ALSO
  // affect the produced output (each gates a `undefined` vs wrapper-fn
  // branch), so they are listed explicitly. The other resolve props feed
  // unconditional wrappers and are intentionally captured via refs — listing
  // them would invalidate the memo on every parent render and defeat the
  // optimization.
  const resolveVersion = useResolveStore((s) => s.version)
  // #6033 — the page's footnote numbering, worked out once per page; only a
  // block that can hold a footnote reads it, so no other block re-renders when
  // the page's blocks change.
  const footnotes = usePageBlockStoreOptional((s) =>
    content.includes('[^') ? pageFootnotes(s.blocks) : undefined,
  )
  const canRemoveBrokenLink = onRemoveBrokenLink !== undefined
  return useMemo(
    () =>
      content
        ? // oxlint-disable-next-line react/refs -- the closures read the render-phase mirrors above, written earlier in this same render; see #4406
          renderRichContent(content, {
            interactive: true,
            onNavigate: onNavigate ? (id: string) => onNavigateRef.current?.(id) : undefined,
            onTagClick: (id: string) => onTagClickRef.current(id),
            resolveBlockTitle: (id) => resolveBlockTitleRef.current?.(id),
            resolveTagName: (id) => resolveTagNameRef.current?.(id),
            resolveBlockStatus: (id) => resolveBlockStatusRef.current?.(id) ?? 'active',
            resolveTagStatus: (id) => resolveTagStatusRef.current?.(id) ?? 'active',
            onRemoveBrokenLink: canRemoveBrokenLink
              ? (next: string) => void onRemoveBrokenLinkRef.current?.(next)
              : undefined,
            footnotes,
          })
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolve* callbacks captured via refs (intentional perf optimization — see comment above); resolveVersion drives recomputation on cache updates
    [content, onNavigate, canRemoveBrokenLink, resolveVersion, footnotes],
  )
}
