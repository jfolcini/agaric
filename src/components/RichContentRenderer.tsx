import type React from 'react'

import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import type { RenderContext } from '@/components/RichContentRenderer/context'
import { renderBlock, renderBlockInline } from '@/components/RichContentRenderer/marks/block'
import {
  renderFootnoteDefinition,
  withoutDefinitionPrefix,
} from '@/components/RichContentRenderer/marks/footnote'
import { renderInlineContent } from '@/components/RichContentRenderer/marks/inline'
import { definedLabel, type FootnoteNumbering } from '@/editor/footnotes'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { BlockLevelNode, BlockLinkNode, DocNode, ParagraphNode } from '@/editor/types'
import { i18n } from '@/lib/i18n'
import { TASK_STATE_LABEL_KEYS } from '@/lib/task-states'

// Re-export `CALLOUT_CONFIG` so existing imports keep working.
// (`{ CALLOUT_CONFIG, renderRichContent } from '@/components/RichContentRenderer'`)
export { CALLOUT_CONFIG } from '@/components/RichContentRenderer/context'

/**
 * Bounded LRU cache for the pure `parse(markdown)` step.
 *
 * `parse` is a pure function of the markdown string alone: the top-level
 * caller always invokes it with the default `depth = 0`, and the render
 * `options` (resolve callbacks, `interactive`, `inline`, …) only feed the
 * downstream RENDER pass — they never touch `parse`. So the produced
 * `DocNode` is fully determined by the markdown string and safe to memoize on
 * that key. (Mirrors `parseMemoized` in `content-delta.ts`.)
 *
 * Backlink / diff / agenda list views re-render on every keystroke or
 * arrow-key focus change, re-running `parse` for every visible row. This cache
 * turns those repeat parses of unchanged content into O(1) lookups.
 *
 * The render pass only READS the cached `DocNode` (walking `.content` to build
 * fresh React elements); it never mutates it, so sharing the node across calls
 * is safe. Recency is refreshed on read (delete + re-set), and the oldest
 * entry is evicted once the cache is full — `Map` preserves insertion order,
 * so `keys().next()` yields the oldest.
 */
const PARSE_CACHE_MAX = 300
const parseCache = new Map<string, DocNode>()

function parseCached(markdown: string): DocNode {
  const hit = parseCache.get(markdown)
  if (hit !== undefined) {
    // Refresh recency: re-insert so this key becomes the most recent.
    parseCache.delete(markdown)
    parseCache.set(markdown, hit)
    return hit
  }
  const doc = parse(markdown) as DocNode
  if (parseCache.size >= PARSE_CACHE_MAX) {
    const oldest = parseCache.keys().next().value
    if (oldest !== undefined) parseCache.delete(oldest)
  }
  parseCache.set(markdown, doc)
  return doc
}

/**
 * Clear the module-level parse cache. Intended for test isolation — tests that
 * spy on `parse` and assert its call count must flush the cache in `beforeEach`
 * so a prior test's cached entry doesn't suppress an expected parse.
 */
export function clearRichContentParseCache(): void {
  parseCache.clear()
}

/**
 * `node` without `link`: its label stays as plain text, since the label is this
 * block's own text and the title is the target's.
 */
function withoutLink<T extends object>(node: T, link: BlockLinkNode): T {
  if (!('content' in node) || !Array.isArray(node.content)) return node
  const content = (node.content as object[]).flatMap((child) => {
    if (child !== link) return [withoutLink(child, link)]
    return link.attrs.label === undefined ? [] : [{ type: 'text', text: link.attrs.label }]
  })
  return { ...node, content }
}

/**
 * Render markdown content as rich React nodes for the static view.
 * Inline tokens (block_link, tag_ref) become styled/clickable spans.
 *
 * This dispatcher is intentionally thin: it parses markdown into a DocNode
 * and delegates each block to a per-type renderer under
 * `./RichContentRenderer/marks/`. See `./RichContentRenderer/context.ts`
 * for the shared `RenderContext` and callout/heading lookup tables.
 */
export function renderRichContent(
  markdown: string,
  options: {
    onNavigate?: ((id: string) => void) | undefined
    onTagClick?: ((id: string) => void) | undefined
    resolveBlockTitle?: ((id: string) => string | undefined) | undefined
    resolveTagName?: ((id: string) => string | undefined) | undefined
    resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
    resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
    interactive?: boolean | undefined
    /**
     * The block this content is being rendered *about*. A chip naming
     * it gets the `.ref-chip-anchor` highlight. See `RenderContext`.
     */
    anchorRefId?: string | undefined
    /**
     * Preview/inline-only mode. When true, block-level nodes are
     * downgraded to inline text (no <h*>, <ol>/<ul>, <table>, <pre>,
     * <blockquote> or <div>) so the result is safe to place inside an inline
     * wrapper such as a clamping <span> (HistoryItemCore) or a <p>
     * (DiffDisplay). Default (omitted/false) leaves at-rest full-document
     * rendering byte-identical for the editor/static-view callers.
     */
    inline?: boolean | undefined
    /**
     * Where the content can be edited: clicking a broken `[[link]]` chip hands
     * this the content without that link, as the editor would serialize it.
     */
    onRemoveBrokenLink?: ((contentWithoutLink: string) => void) | undefined
    /** The numbering of the page the content is on; unset, a footnote shows its label. */
    footnotes?: FootnoteNumbering | undefined
    /**
     * A Markdown file read as a document (a recording's summary): each paragraph in its own
     * `<p>`, a task led by its checkbox. Unset, paragraphs run on as one block's text does.
     */
    paragraphs?: boolean | undefined
  },
): React.ReactNode {
  if (!markdown) return null
  const doc = parseCached(markdown)
  if (!doc.content) return null

  const inline = options.inline ?? false
  const elements: React.ReactNode[] = []
  const { onRemoveBrokenLink } = options
  const ctx: RenderContext =
    onRemoveBrokenLink === undefined
      ? options
      : {
          ...options,
          removeBrokenLink: (link) => onRemoveBrokenLink(serialize(withoutLink(doc, link))),
        }
  const defines = inline ? null : definedLabel(doc)
  for (let bIdx = 0; bIdx < doc.content.length; bIdx++) {
    let block = doc.content[bIdx] as BlockLevelNode
    if (bIdx === 0 && defines !== null) {
      elements.push(renderFootnoteDefinition(defines, ctx))
      block = withoutDefinitionPrefix(block as ParagraphNode)
    }
    if (inline) {
      const inlineNodes = renderBlockInline(block, `b-${bIdx}`, ctx)
      if (inlineNodes.length === 0) continue
      // Separator before this block's content, but only once we've already
      // emitted something — keeps previews from starting with a stray space.
      if (elements.length > 0) {
        elements.push(<span key={`sep-${bIdx}`}> </span>)
      }
      elements.push(...inlineNodes)
      continue
    }
    if (options.paragraphs) {
      if (block.type === 'paragraph') {
        if (block.content) {
          elements.push(renderDocumentParagraph(block, block.content, `b-${bIdx}`, ctx))
        }
        continue
      }
    } else if (bIdx > 0) {
      // A space between blocks, which breaks the line between two paragraphs.
      const breaks = block.type === 'paragraph' && doc.content[bIdx - 1]?.type === 'paragraph'
      elements.push(
        <span key={`sep-${bIdx}`} className={breaks ? 'paragraph-break' : undefined}>
          {' '}
        </span>,
      )
    }
    const rendered = renderBlock(block, `b-${bIdx}`, ctx)
    if (Array.isArray(rendered)) {
      elements.push(...rendered)
    } else if (rendered !== null) {
      elements.push(rendered)
    }
  }

  return <>{elements}</>
}

/** A document's paragraph, a task's checkbox leading it and naming its state to assistive tech. */
function renderDocumentParagraph(
  block: ParagraphNode,
  content: NonNullable<ParagraphNode['content']>,
  key: string,
  ctx: RenderContext,
): React.ReactElement {
  const state = block.attrs?.todoState
  const text = renderInlineContent(content, key, ctx)
  if (state === undefined) return <p key={key}>{text}</p>
  return (
    <p key={key} className="flex items-start gap-2" data-todo-state={state}>
      <span className="flex h-[1lh] shrink-0 items-center">
        <TaskCheckbox state={state} />
        <span className="sr-only">{i18n.t(TASK_STATE_LABEL_KEYS[state])}</span>
      </span>
      <span className="min-w-0">{text}</span>
    </p>
  )
}
