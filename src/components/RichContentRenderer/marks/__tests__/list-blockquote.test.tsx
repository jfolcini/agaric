/**
 * Tests for at-rest static rendering of bullet lists and
 * blockquotes/callouts containing non-paragraph children.
 *
 * Both bugs silently dropped content: `renderBlock` had no `bulletList` case
 * (fell through to `default: return null`), and `renderBlockquoteChild` only
 * handled `paragraph`/`heading`, returning null for nested lists/code/etc.
 */

import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { RenderContext } from '@/components/RichContentRenderer/context'
import { renderBlock } from '@/components/RichContentRenderer/marks/block'
import { parse } from '@/editor/markdown-serializer'
import type { BlockLevelNode } from '@/editor/types'
import { t } from '@/lib/i18n'

const ctx: RenderContext = {}

/** Parse markdown and return the first top-level block. */
function firstBlock(markdown: string): BlockLevelNode {
  const doc = parse(markdown)
  const block = doc.content?.[0]
  if (!block) throw new Error(`no block parsed from: ${markdown}`)
  return block as BlockLevelNode
}

describe('renderBlock — bulletList (#1512)', () => {
  it('renders a bulletList as a <ul> with one <li> per item', () => {
    const block = firstBlock('- first\n- second')
    expect(block.type).toBe('bulletList')

    const { container } = render(<>{renderBlock(block, 'k', ctx)}</>)

    const ul = container.querySelector('ul')
    expect(ul).not.toBeNull()
    expect(ul?.className).toContain('list-disc')

    const items = container.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items[0]?.textContent).toContain('first')
    expect(items[1]?.textContent).toContain('second')
  })
})

describe('renderBlock — blockquote with non-paragraph children (#1534)', () => {
  it('renders a nested bullet list inside a blockquote (not empty)', () => {
    const block = firstBlock('> - alpha\n> - beta')
    expect(block.type).toBe('blockquote')

    const { container } = render(<>{renderBlock(block, 'k', ctx)}</>)

    const bq = container.querySelector('blockquote')
    expect(bq).not.toBeNull()

    // The nested list must survive rather than being silently dropped.
    const ul = container.querySelector('blockquote ul')
    expect(ul).not.toBeNull()

    const items = container.querySelectorAll('blockquote li')
    expect(items).toHaveLength(2)
    expect(bq?.textContent).toContain('alpha')
    expect(bq?.textContent).toContain('beta')
  })
})

describe('renderBlock — orderedList start (#6530)', () => {
  it('numbers a list from the number it starts at', () => {
    const { container } = render(<>{renderBlock(firstBlock('5. five\n6. six'), 'k', ctx)}</>)
    expect(container.querySelector('ol')?.getAttribute('start')).toBe('5')
  })

  it('writes no start for a list starting at 1', () => {
    const { container } = render(<>{renderBlock(firstBlock('1. one'), 'k', ctx)}</>)
    expect(container.querySelector('ol')?.hasAttribute('start')).toBe(false)
  })
})

describe('task lines inside a block (#8044)', () => {
  const states = (root: ParentNode) =>
    [...root.querySelectorAll('[data-testid^="task-checkbox"]')].map((box) =>
      box.getAttribute('data-testid'),
    )

  it.each(['', '[!NOTE]\n> '])('a quote shows each with its box, on its own line: %j', (head) => {
    const md = `> ${head}- [ ] open\n> - [x] done\n> - [/] doing\n> - [-] cancelled`
    const { container } = render(<>{renderBlock(firstBlock(md), 'k', ctx)}</>)
    const lines = [...container.querySelectorAll('p[data-todo-state]')]
    expect(lines.map((line) => line.textContent)).toEqual([
      `${t('block.taskState.todo')}open`,
      `${t('block.taskState.done')}done`,
      `${t('block.taskState.doing')}doing`,
      `${t('block.taskState.cancelled')}cancelled`,
    ])
    expect(lines.flatMap(states)).toEqual([
      'task-checkbox-todo',
      'task-checkbox-done',
      'task-checkbox-doing',
      'task-checkbox-cancelled',
    ])
  })

  it('so does a line of a plain block', () => {
    const { container } = render(<>{renderBlock(firstBlock('- [x] done'), 'k', ctx)}</>)
    expect(container.textContent).toBe(`${t('block.taskState.done')}done`)
    expect(states(container)).toEqual(['task-checkbox-done'])
  })
})
