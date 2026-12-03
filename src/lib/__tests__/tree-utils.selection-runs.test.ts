/**
 * Tests for `selectionRuns` and `planRunMove` (src/lib/tree-utils.ts): the
 * block-mode selection's bulk Indent, Outdent, Move up and Move down, one batch
 * per run of adjacent sibling roots.
 */

import { describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { type FlatBlock, planRunMove, selectionRuns } from '@/lib/tree-utils'

const PAGE = 'PAGE'

function row(id: string, parentId: string, depth: number): FlatBlock {
  return makeBlock({ id, parent_id: parentId, depth })
}

/**
 * PAGE
 *   A
 *   B
 *     B1
 *     B2
 *     B3
 *   C
 *   D
 */
const TREE: FlatBlock[] = [
  row('A', PAGE, 0),
  row('B', PAGE, 0),
  row('B1', 'B', 1),
  row('B2', 'B', 1),
  row('B3', 'B', 1),
  row('C', PAGE, 0),
  row('D', PAGE, 0),
]

describe('selectionRuns', () => {
  it('groups a range of adjacent siblings into one run', () => {
    expect(selectionRuns(TREE, ['A', 'B', 'C', 'D'])).toEqual([['A', 'B', 'C', 'D']])
  })

  it('drops a selected descendant of a selected block', () => {
    expect(selectionRuns(TREE, ['B', 'B2', 'C'])).toEqual([['B', 'C']])
  })

  it('splits siblings with an unselected sibling between them', () => {
    expect(selectionRuns(TREE, ['A', 'C'])).toEqual([['A'], ['C']])
  })

  it('splits blocks under different parents, in document order', () => {
    expect(selectionRuns(TREE, ['D', 'B3', 'A'])).toEqual([['A'], ['B3'], ['D']])
  })

  it('does not join a last child to its parent’s next sibling', () => {
    expect(selectionRuns(TREE, ['B3', 'C'])).toEqual([['B3'], ['C']])
  })

  it('does not join a last child to a child of its parent’s next sibling', () => {
    const cousins = [...TREE.slice(0, 6), row('C1', 'C', 1), ...TREE.slice(6)]
    expect(selectionRuns(cousins, ['B3', 'C1'])).toEqual([['B3'], ['C1']])
  })
})

describe('planRunMove', () => {
  it('indents a run under the sibling before it, after its children', () => {
    expect(planRunMove(TREE, ['C', 'D'], 'indent')).toEqual({
      ids: ['C', 'D'],
      parentId: 'B',
      index: 3,
    })
  })

  it('leaves a run with no sibling before it where it is on indent', () => {
    expect(planRunMove(TREE, ['B1', 'B2'], 'indent')).toBeNull()
  })

  it('outdents a run to just after its parent', () => {
    expect(planRunMove(TREE, ['B2', 'B3'], 'dedent')).toEqual({
      ids: ['B2', 'B3'],
      parentId: PAGE,
      index: 2,
    })
  })

  it('leaves a top-level run where it is on outdent', () => {
    expect(planRunMove(TREE, ['C', 'D'], 'dedent')).toBeNull()
  })

  it('moves a run up past the sibling before it', () => {
    expect(planRunMove(TREE, ['C', 'D'], 'up')).toEqual({
      ids: ['C', 'D'],
      parentId: PAGE,
      index: 1,
    })
  })

  it('moves a run down past the sibling after it', () => {
    // Slots count the parent's other children: A, C, D; after C is slot 2.
    expect(planRunMove(TREE, ['B'], 'down')).toEqual({ ids: ['B'], parentId: PAGE, index: 2 })
    expect(planRunMove(TREE, ['A', 'B'], 'down')).toEqual({
      ids: ['A', 'B'],
      parentId: PAGE,
      index: 1,
    })
  })

  it('takes a run of first children out before their parent on move up (#922)', () => {
    expect(planRunMove(TREE, ['B1', 'B2'], 'up')).toEqual({
      ids: ['B1', 'B2'],
      parentId: PAGE,
      index: 1,
    })
  })

  it('takes a run of last children out after their parent on move down (#922)', () => {
    expect(planRunMove(TREE, ['B2', 'B3'], 'down')).toEqual({
      ids: ['B2', 'B3'],
      parentId: PAGE,
      index: 2,
    })
  })

  it('skips a run whose block left the rows after the runs were taken', () => {
    expect(planRunMove(TREE, ['GONE'], 'up')).toBeNull()
  })

  it('leaves a top-level run at the page’s edge where it is', () => {
    expect(planRunMove(TREE, ['A', 'B'], 'up')).toBeNull()
    expect(planRunMove(TREE, ['C', 'D'], 'down')).toBeNull()
  })

  describe('past a folded heading (#7040)', () => {
    /** X, H folded over H1 and H2, Y: siblings under PAGE. */
    const FOLDED: FlatBlock[] = ['X', 'H', 'H1', 'H2', 'Y'].map((id) => row(id, PAGE, 0))
    const hidden = (id: string) => (id === 'H' ? ['H1', 'H2'] : [])

    it('moves a run down past the heading and the siblings its fold hides', () => {
      expect(planRunMove(FOLDED, ['X'], 'down', hidden)).toEqual({
        ids: ['X'],
        parentId: PAGE,
        index: 3,
      })
    })

    it('moves a run up past the siblings a fold hides and its heading', () => {
      expect(planRunMove(FOLDED, ['Y'], 'up', hidden)).toEqual({
        ids: ['Y'],
        parentId: PAGE,
        index: 1,
      })
    })
  })
})
