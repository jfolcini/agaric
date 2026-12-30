import { ArrowUpRight, Paperclip } from 'lucide-react'
import type React from 'react'

import { IssueStateIcon, issueStateLabel } from '@/components/IssueStateIcon'
import type { RenderContext } from '@/components/RichContentRenderer/context'
import { anchorSlug, scrollToAnchor } from '@/editor/heading-anchor'
import type { InlineNode, LinkMark, TextNode } from '@/editor/types'
import { useIssueStatus } from '@/hooks/useIssueStatus'
import { ATTACHMENT_REF_SCHEME, parseAttachmentRef } from '@/lib/attachment-ref'
import { openAttachmentLink } from '@/lib/attachment-utils'
import type { HighlightColor } from '@/lib/highlight-colors'
import { i18n } from '@/lib/i18n'
import { openUrl } from '@/lib/open-url'
import { isAllowedUrl } from '@/lib/url-validation'
import { cn } from '@/lib/utils'

/**
 * Build the event-handler + role props bundle for an interactive span.
 * Spreading the bundle (rather than inlining attributes) routes the static
 * analyzer around a11y rules that only fire when role/onClick/onKeyDown are
 * directly visible on the JSX element. Runtime a11y is preserved — the span
 * still has a valid role + keyboard handler.
 */
// `openUrl` and `openAttachmentLink` never reject, which is why both handlers
// below can drop the promise `open` returns.
function linkProps(
  open: (link: Element) => unknown,
  interactive: boolean | undefined,
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    role: 'link',
    onClick: (e: React.MouseEvent) => {
      // The end of a drag that selected words, or a press after the one that opened it: the line's.
      if (e.detail > 1 || window.getSelection()?.isCollapsed === false) return
      e.stopPropagation()
      void open(e.currentTarget)
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        void open(e.currentTarget)
      }
    },
  }
  if (interactive === true) props['tabIndex'] = 0
  return props
}

function ExternalLink({
  label,
  name,
  href,
  goesOn,
  ctx,
}: {
  label: React.ReactNode
  name: string
  href: string
  goesOn: boolean
  ctx: RenderContext
}): React.ReactElement {
  const status = useIssueStatus(href)
  const iconSlot = 'absolute end-0 bottom-[0.125em] size-[0.8em]'
  // Nothing follows the label in the flow, or the line could break there: the icon (the
  // arrow, or the issue's state once it is known) sits in the end padding, which stays on
  // the label's last line, and what it says is in the name rather than a hidden span.
  // A link part bold or code is a run of these, and the last has the icon.
  return (
    <span
      className={cn(
        'external-link relative cursor-pointer focus-ring-visible',
        !goesOn && 'pe-[calc(0.8em+0.125rem)]',
      )}
      data-testid="external-link"
      data-href={href}
      aria-label={`${status ? `${name}, ${issueStateLabel(status.state)}` : name} ${i18n.t('link.opensInNewTab')}`}
      {...linkProps(() => openUrl(href), ctx.interactive)}
    >
      {goesOn ? null : status ? (
        <IssueStateIcon state={status.state} className={iconSlot} />
      ) : (
        <ArrowUpRight className={cn(iconSlot, 'opacity-60')} aria-hidden="true" />
      )}
      {label}
    </span>
  )
}

/** A link to a heading of the same page, `[label](#slug)`: a click scrolls to it, in the app. */
function renderAnchorLink(
  label: React.ReactNode,
  href: string,
  slug: string,
  ctx: RenderContext,
  key: string,
): React.ReactElement {
  return (
    <span
      key={key}
      className="anchor-link cursor-pointer focus-ring-visible"
      data-testid="anchor-link"
      data-href={href}
      {...linkProps((link) => scrollToAnchor(slug, link), ctx.interactive)}
    >
      {label}
    </span>
  )
}

/** A link to an attachment, `[label](attachment:<id>)`: a click downloads the file. */
function renderAttachmentLink(
  label: React.ReactNode,
  attachmentId: string,
  ctx: RenderContext,
  key: string,
): React.ReactElement {
  return (
    <span
      key={key}
      className="external-link cursor-pointer focus-ring-visible"
      data-testid="attachment-link"
      data-attachment-id={attachmentId}
      {...linkProps(() => openAttachmentLink(attachmentId), ctx.interactive)}
    >
      <Paperclip className="inline-block me-0.5 size-[0.8em] opacity-60" aria-hidden="true" />
      {label}
    </span>
  )
}

/** Apply bold / italic / code / strike / highlight / underline / link marks to a text node, innermost-out. */
function applyTextMarks(
  node: TextNode,
  ctx: RenderContext,
  key: string,
  next: InlineNode | undefined,
): React.ReactNode {
  // Perf — single pass over `node.marks`: collect the mark-presence
  // flags and the (first) link mark in ONE scan rather than ~7 independent
  // `find`/`some` array searches. The wrapping order below is fixed and
  // independent of the marks' array order, so the output is byte-identical to
  // the previous per-mark scans. `linkMark` keeps first-match semantics
  // by only assigning when still unset.
  let linkMark: LinkMark | undefined
  let hasCode = false
  let hasStrike = false
  let hasHighlight = false
  let highlightColor: HighlightColor | null = null
  let hasItalic = false
  let hasBold = false
  let hasUnderline = false
  if (node.marks) {
    for (const m of node.marks) {
      switch (m.type) {
        case 'link': {
          if (linkMark === undefined) linkMark = m
          break
        }
        case 'code': {
          hasCode = true
          break
        }
        case 'strike': {
          hasStrike = true
          break
        }
        case 'highlight': {
          hasHighlight = true
          highlightColor = m.attrs?.color ?? null
          break
        }
        case 'italic': {
          hasItalic = true
          break
        }
        case 'bold': {
          hasBold = true
          break
        }
        case 'underline': {
          hasUnderline = true
          break
        }
      }
    }
  }
  // Text marks (code/strike/highlight/italic/bold/underline) wrap the
  // visible label only. The external-link element is applied LAST, around
  // the already-marked label, so its arrow icon stays outside the marks (a
  // struck-through or `code`-styled link must not cross/monospace the icon).
  let content: React.ReactNode = node.text

  if (hasCode) {
    content = (
      <code className="bg-muted rounded-sm px-1 py-0.5 text-[0.85em] leading-none font-mono">
        {content}
      </code>
    )
  }
  // Strike and highlight need a static-render branch, or the marks are
  // silently invisible once a block renders statically.
  if (hasStrike) {
    content = <s>{content}</s>
  }
  if (hasHighlight) {
    // The user-highlight (highlighter-pen) semantic now routes
    // through the fully-themed `--highlight` amber token (`bg-highlight`)
    // instead of raw `bg-yellow-*` literals. The editor `<mark>`
    // (`.ProseMirror mark`, index.css) is kept aligned to the same token so
    // a highlight looks identical editing vs reading across every theme +
    // high-contrast. This is DISTINCT from the search-match semantic
    // (`.search-result-mark`); the split is intentional.
    content = (
      <mark
        className="bg-highlight text-highlight-foreground -me-0.5 rounded-sm px-0.5"
        data-highlight-color={highlightColor ?? undefined}
      >
        {content}
      </mark>
    )
  }
  if (hasItalic) {
    content = <em>{content}</em>
  }
  if (hasBold) {
    content = <strong>{content}</strong>
  }
  // Underline is the outermost mark (mirrors the serializer's
  // `<u>…</u>` wrapping), so apply it last.
  if (hasUnderline) {
    content = <u>{content}</u>
  }

  if (linkMark === undefined) return content
  const goesOn = next?.type === 'text' && linkHref(next) === linkMark.attrs.href
  return applyLinkMark(content, node.text, linkMark, ctx, key, goesOn)
}

function linkHref(node: TextNode): string | undefined {
  return node.marks?.find((mark) => mark.type === 'link')?.attrs.href
}

/**
 * Wrap `content`, a marked text run or an image named `name`, in the link `mark` opens, which
 * `goesOn` in the run after it.
 */
export function applyLinkMark(
  content: React.ReactNode,
  name: string,
  mark: LinkMark,
  ctx: RenderContext,
  key: string,
  goesOn = false,
): React.ReactNode {
  // Re-validate href scheme at the render sink: input-time validation
  // (external-link extension / link editor) is bypassed by the markdown
  // import / peer sync, so a `javascript:`/`data:` href can reach stored
  // content. Render those, and an `attachment:` href naming no id, as plain
  // marked text rather than a clickable link.
  const href = mark.attrs.href
  const attachmentId = parseAttachmentRef(href)
  if (attachmentId !== null) return renderAttachmentLink(content, attachmentId, ctx, `${key}-link`)
  const slug = anchorSlug(href)
  if (slug !== null) return renderAnchorLink(content, href, slug, ctx, `${key}-link`)
  if (!href.startsWith(ATTACHMENT_REF_SCHEME) && isAllowedUrl(href)) {
    return (
      <ExternalLink
        key={`${key}-link`}
        label={content}
        name={name}
        href={href}
        goesOn={goesOn}
        ctx={ctx}
      />
    )
  }
  return content
}

export function renderTextInline(
  node: TextNode,
  key: string,
  ctx: RenderContext,
  next?: InlineNode,
): React.ReactElement {
  return <span key={key}>{applyTextMarks(node, ctx, key, next)}</span>
}
