import type React from 'react'

import type { RenderContext } from '@/components/RichContentRenderer/context'
import { renderInlineContent } from '@/components/RichContentRenderer/marks/inline'
import type {
  ParagraphNode,
  TableCellAlign,
  TableCellNode,
  TableHeaderNode,
  TableNode,
  TableRowNode,
} from '@/editor/types'
import { cn } from '@/lib/utils'

/** A GFM column alignment, as the editor's cells draw it with `text-align`. */
const ALIGN_CLASS: Record<TableCellAlign, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
}

/**
 * Render a markdown table block in VIEW (read) mode.
 *
 * Before this, `renderBlock` had no `table` case, so a block whose
 * content parsed to a `table` node fell through to the `default: null`
 * branch and rendered as nothing. A user could insert a table, type into
 * it while the block was focused (the TipTap editor mounts real table
 * nodes), then click away and watch the whole table vanish. This renderer
 * closes that gap by mirroring the parser's structure
 * (`markdown-parse.ts` → `buildTableRows`/`buildTableCell`):
 *   - row 0's cells are `tableHeader`; the rest are `tableCell`
 *   - each cell holds `ParagraphNode[]`, whose inline content is rendered
 *     with the shared `renderInlineContent` (so tags/links/marks inside a
 *     cell resolve the same way they do everywhere else).
 *
 * Header cells are grouped into a `<thead>`; the remaining rows into a
 * `<tbody>`. Styling is inline Tailwind (the editor's `.ProseMirror table`
 * rules in `index.css` draw the same table): the code block's corners, a
 * frame in the border token and lighter rules between cells.
 */
export function renderTableBlock(
  block: TableNode,
  key: string,
  ctx: RenderContext,
): React.ReactElement | null {
  const rows = block.content ?? []
  if (rows.length === 0) return null

  const renderCellChildren = (
    cell: TableCellNode | TableHeaderNode,
    cellKey: string,
  ): React.ReactNode[] => {
    const paragraphs = cell.content ?? []
    const children: React.ReactNode[] = []
    for (let p = 0; p < paragraphs.length; p++) {
      const para = paragraphs[p] as ParagraphNode | undefined
      if (para?.content) {
        children.push(...renderInlineContent(para.content, `${cellKey}-${p}`, ctx))
      }
    }
    return children
  }

  const renderRow = (row: TableRowNode, rowKey: string): React.ReactElement => {
    const cells = row.content ?? []
    return (
      <tr key={rowKey}>
        {cells.map((cell, c) => {
          const cellKey = `${rowKey}-${c}`
          const children = renderCellChildren(cell, cellKey)
          const align = cell.attrs?.align
          return cell.type === 'tableHeader' ? (
            <th
              key={cellKey}
              scope="col"
              className={cn(
                'min-w-20 border-b border-border/60 bg-muted/60 px-3 py-1.5 text-block-sm font-medium align-top not-last:border-e',
                'first:rounded-ss-[calc(var(--radius-md)-1px)] last:rounded-se-[calc(var(--radius-md)-1px)]',
                align ? ALIGN_CLASS[align] : 'text-start',
              )}
            >
              {children}
            </th>
          ) : (
            <td
              key={cellKey}
              className={cn(
                'min-w-20 border-border/60 px-3 py-1.5 text-block-sm align-top not-last:border-e [tr:not(:first-child)>&]:border-t',
                align && ALIGN_CLASS[align],
              )}
            >
              {children}
            </td>
          )
        })}
      </tr>
    )
  }

  // Row 0 is the header row when it carries header cells (parser convention).
  const firstRow = rows[0]
  const hasHeader = (firstRow?.content ?? []).some((cell) => cell.type === 'tableHeader')
  const headerRows = hasHeader && firstRow ? [firstRow] : []
  const bodyRows = hasHeader ? rows.slice(1) : rows

  return (
    // Not `ScrollArea`: its root writes `dir="ltr"`, which would keep an Arabic
    // table's columns left to right and out of the block's direction.
    // The editor's own wrapper (`.tableWrapper`) is a plain scroller too.
    <div key={key} className="markdown-table my-1 overflow-x-auto">
      <table
        data-testid="rich-table"
        className="w-auto border-separate border-spacing-0 rounded-md border border-border"
      >
        {headerRows.length > 0 && (
          <thead>{headerRows.map((row, r) => renderRow(row, `${key}-h-${r}`))}</thead>
        )}
        <tbody>{bodyRows.map((row, r) => renderRow(row, `${key}-r-${r}`))}</tbody>
      </table>
    </div>
  )
}
