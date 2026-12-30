import type React from 'react'

import type { RenderContext } from '@/components/RichContentRenderer/context'
import { InfoPopover } from '@/components/ui/info-popover'
import type { FootnoteRefNode, ParagraphNode } from '@/editor/types'
import { i18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * A footnote reference `[^label]`: its number on the page, which
 * focuses the label's definition when clicked, or, muted, a reference whose
 * label nothing on the page defines, which says so on a click, tap or Enter
 * where the content is interactive. With no page to number it (`ctx.footnotes`
 * unset: a search hit, a history row), the label as written.
 */
export function renderFootnoteRef(
  node: FootnoteRefNode,
  key: string,
  ctx: RenderContext,
): React.ReactElement {
  const { label } = node.attrs
  if (ctx.footnotes === undefined) {
    return (
      <sup key={key} className="footnote-ref" data-testid="footnote-ref">
        {label}
      </sup>
    )
  }
  const number = ctx.footnotes.numbers.get(label) ?? label
  const definition = ctx.footnotes.definitions.get(label)
  if (definition === undefined) {
    const missing = i18n.t('editor.footnoteMissing')
    const interactive = ctx.interactive === true
    const said = (
      <span className="sr-only">{interactive ? `${number} ${missing}` : ` ${missing}`}</span>
    )
    return (
      <sup key={key} className="footnote-ref footnote-ref-missing" data-testid="footnote-ref">
        <span aria-hidden={interactive}>{number}</span>
        {interactive ? (
          // Over the number, not around it: a line can break before a button, not before text.
          <span className="absolute inset-0 [&>button]:size-full">
            <InfoPopover content={missing}>{said}</InfoPopover>
          </span>
        ) : (
          said
        )}
      </sup>
    )
  }
  const link = linkTo(definition, i18n.t('editor.footnoteLink', { number }), ctx)
  return (
    <sup
      key={key}
      {...link}
      className={cn('footnote-ref', link.className)}
      data-testid="footnote-ref"
    >
      {number}
    </sup>
  )
}

/** What makes a footnote's number a link to `blockId`, where the content is interactive. */
function linkTo(
  blockId: string | undefined,
  label: string,
  ctx: RenderContext,
): React.ComponentProps<'sup'> {
  const onNavigate = ctx.interactive === true ? ctx.onNavigate : undefined
  if (onNavigate === undefined || blockId === undefined) return {}
  const go = (e: React.SyntheticEvent) => {
    e.preventDefault()
    e.stopPropagation()
    onNavigate(blockId)
  }
  return {
    role: 'link',
    tabIndex: 0,
    'aria-label': label,
    className: 'cursor-pointer focus-ring-visible touch-hit-area',
    onClick: go,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') go(e)
    },
  }
}

/**
 * A definition block's `[^label]: ` prefix (`definedLabel`), as a small marker
 * with the label's number, which goes back to the block that refers to it first.
 */
export function renderFootnoteDefinition(label: string, ctx: RenderContext): React.ReactElement {
  const number = ctx.footnotes?.numbers.get(label) ?? label
  const link = linkTo(
    ctx.footnotes?.references.get(label),
    i18n.t('editor.footnoteBackLink', { number }),
    ctx,
  )
  return (
    <sup
      key="footnote-definition"
      {...link}
      className={cn('footnote-definition', link.className)}
      data-testid="footnote-definition"
    >
      {number}
    </sup>
  )
}

/** A definition block's first paragraph without its `[^label]: ` prefix. */
export function withoutDefinitionPrefix(block: ParagraphNode): ParagraphNode {
  const [, prefix, ...rest] = block.content ?? []
  if (prefix?.type !== 'text') return block
  const text = prefix.text.slice(': '.length)
  return { ...block, content: text === '' ? rest : [{ ...prefix, text }, ...rest] }
}
