/** What a key does to the ticked blocks, and when it is not theirs (`e2e/ticked-blocks.spec.ts` has the writes). */

import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { BlockMenuRequest } from '@/components/block-tree/block-menu-request'
import {
  focusCursorRow,
  onTickedBlocks,
  removeKeepingPlace,
  useTickedBlockKeys,
} from '@/components/block-tree/use-ticked-block-keys'
import { TAB_INDENTS_BLOCKS_KEY } from '@/lib/editor-preferences'
import { setCustomShortcut } from '@/lib/keyboard-config'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'

type Params = Parameters<typeof useTickedBlockKeys>[0]

function mountTree(ids: string[], overrides: Partial<Params> = {}) {
  const blocksById = new Map(ids.map((id) => [id, { id }]))
  const params = {
    pageStore: { getState: () => ({ blocksById }) } as unknown as Params['pageStore'],
    visibleIds: ids as unknown as MountedIds,
    inTurn: async (batch: () => Promise<unknown>) => {
      await batch()
    },
    onMove: vi.fn(async () => {}),
    onCycleTodo: vi.fn(async () => {}),
    onSetPriority: vi.fn(async () => {}),
    onCyclePriority: vi.fn(async () => {}),
    onTurnInto: vi.fn(async () => {}),
    onFold: vi.fn(),
    onDelete: vi.fn(async () => {}),
    onDuplicate: vi.fn(async () => {}),
    onZoomIn: vi.fn(),
    onShowProperties: vi.fn(),
    onShowHistory: vi.fn(),
    ...overrides,
  }
  for (const id of ids) {
    const row = document.createElement('li')
    row.dataset['blockId'] = id
    row.tabIndex = -1
    row.innerHTML = '<div class="sortable-block"><button></button></div>'
    document.body.append(row)
  }
  renderHook(() => useTickedBlockKeys(params))
  /** Every action, by name, that has run, with what it was given. */
  const done = () =>
    Object.entries(params).flatMap(([name, fn]) =>
      vi.isMockFunction(fn) ? fn.mock.calls.map((args) => [name, ...args]) : [],
    )
  return { done, blocksById, params }
}

function tick(...ids: string[]) {
  const last = ids.at(-1) ?? null
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: ids,
    selectionAnchorId: last,
    selectionFocusId: last,
  })
}
const ticked = () => useBlockStore.getState().selectedBlockIds
const row = (id: string) =>
  document.querySelector<HTMLElement>(`li[data-block-id="${id}"]`) as HTMLElement
/** Whether the key was taken. */
const press = (init: KeyboardEventInit, on: Element = document.body) => !fireEvent.keyDown(on, init)

const CTRL = { ctrlKey: true }
const CTRL_SHIFT = { ctrlKey: true, shiftKey: true }
const CTRL_ALT = { ctrlKey: true, altKey: true }

beforeEach(() => tick())
afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
})

describe('a key on ticked blocks', () => {
  it.each<[string, KeyboardEventInit, unknown[]]>([
    ['Ctrl+Shift+→', { key: 'ArrowRight', ...CTRL_SHIFT }, ['onMove', ['A', 'B'], 'indent']],
    ['Ctrl+Shift+←', { key: 'ArrowLeft', ...CTRL_SHIFT }, ['onMove', ['A', 'B'], 'dedent']],
    ['Ctrl+Shift+↑', { key: 'ArrowUp', ...CTRL_SHIFT }, ['onMove', ['A', 'B'], 'up']],
    ['Ctrl+Shift+↓', { key: 'ArrowDown', ...CTRL_SHIFT }, ['onMove', ['A', 'B'], 'down']],
    ['Tab', { key: 'Tab' }, ['onMove', ['A', 'B'], 'indent']],
    ['Shift+Tab', { key: 'Tab', shiftKey: true }, ['onMove', ['A', 'B'], 'dedent']],
    ['Ctrl+.', { key: '.', ...CTRL }, ['onFold', ['A', 'B']]],
    ['Ctrl+Enter', { key: 'Enter', ...CTRL }, ['onCycleTodo', ['A', 'B']]],
    ['Ctrl+Shift+2', { key: '@', code: 'Digit2', ...CTRL_SHIFT }, ['onSetPriority', '2']],
    ['Ctrl+Alt+3', { key: '3', code: 'Digit3', ...CTRL_ALT }, ['onTurnInto', ['A', 'B'], 'h3']],
    [
      'Ctrl+Shift+8',
      { key: '*', code: 'Digit8', ...CTRL_SHIFT },
      ['onTurnInto', ['A', 'B'], 'bullet-list'],
    ],
    ['Delete', { key: 'Delete' }, ['onDelete']],
    ['Backspace', { key: 'Backspace' }, ['onDelete']],
  ])('%s acts on all of them, once', async (_name, key, action) => {
    localStorage.setItem(TAB_INDENTS_BLOCKS_KEY, 'true')
    // Neither has a default key.
    setCustomShortcut('indentBlock', 'Ctrl + Shift + Arrow Right')
    setCustomShortcut('dedentBlock', 'Ctrl + Shift + Arrow Left')
    const { done } = mountTree(['A', 'B', 'C'])
    tick('A', 'B')
    expect(press(key)).toBe(true)
    await waitFor(() => expect(done()).toEqual([action]))
  })

  it.each<[string, KeyboardEventInit, string]>([
    ['Ctrl+Shift+J', { key: 'J', ...CTRL_SHIFT }, 'onDuplicate'],
    ['Alt+.', { key: '.', altKey: true }, 'onZoomIn'],
    ['Ctrl+Shift+P', { key: 'P', ...CTRL_SHIFT }, 'onShowProperties'],
    ['Ctrl+Shift+Y', { key: 'Y', ...CTRL_SHIFT }, 'onShowHistory'],
  ])('%s acts on one, and on no more', async (_name, key, action) => {
    const { done } = mountTree(['A', 'B'])
    tick('A', 'B')
    expect(press(key)).toBe(false)
    tick('B')
    expect(press(key)).toBe(true)
    await waitFor(() => expect(done()).toEqual([[action, 'B']]))
  })

  it('Ctrl+Shift+L asks for the menu of the block under the cursor, with Turn into open', () => {
    mountTree(['A', 'B'])
    tick('A', 'B')
    const asked = vi.fn()
    document.addEventListener('contextmenu', asked, { once: true })
    expect(press({ key: 'L', ...CTRL_SHIFT })).toBe(true)
    const request = asked.mock.lastCall?.[0]
    expect(request).toBeInstanceOf(BlockMenuRequest)
    expect(request.turnInto).toBe(true)
    expect(request.target.closest('li')).toBe(row('B'))
  })

  it('reaches the ticked blocks of every tree on screen', async () => {
    const monday = mountTree(['A', 'B'])
    const tuesday = mountTree(['C', 'D'])
    tick('B', 'C')
    press({ key: 'Enter', ...CTRL })
    await waitFor(() => expect(tuesday.done()).toEqual([['onCycleTodo', ['C']]]))
    expect(monday.done()).toEqual([['onCycleTodo', ['B']]])
  })

  it('a menu row reaches the ticked blocks of every tree, and a page shown in two of them once', async () => {
    const monday = mountTree(['A', 'B'])
    const tuesday = mountTree(['C', 'D'])
    const again = mountTree(['C', 'D'])
    tick('B', 'C')
    act(() => onTickedBlocks((tree, ids) => tree.onMove(ids, 'indent')))
    await waitFor(() => expect(tuesday.done()).toEqual([['onMove', ['C'], 'indent']]))
    expect(monday.done()).toEqual([['onMove', ['B'], 'indent']])
    expect(again.done()).toEqual([])
  })

  it('opens one menu for blocks ticked in two trees, on the cursor’s', () => {
    mountTree(['A', 'B'])
    mountTree(['C', 'D'])
    const asked: unknown[] = []
    const onMenu = (e: Event) => asked.push((e.target as Element).closest('li'))
    document.addEventListener('contextmenu', onMenu)
    onTestFinished(() => document.removeEventListener('contextmenu', onMenu))
    for (const ids of [
      ['A', 'C'],
      ['C', 'A'],
    ]) {
      tick(...ids)
      expect(press({ key: 'L', ...CTRL_SHIFT })).toBe(true)
    }
    expect(asked).toEqual([row('C'), row('A')])
  })

  it('held down, only a move repeats', async () => {
    const { done } = mountTree(['A', 'B'])
    tick('A')
    expect(press({ key: 'Delete', repeat: true })).toBe(true)
    press({ key: 'ArrowDown', ...CTRL_SHIFT, repeat: true })
    await waitFor(() => expect(done()).toEqual([['onMove', ['A'], 'down']]))
  })

  it('leaves Tab to the page where it does not indent', () => {
    localStorage.setItem(TAB_INDENTS_BLOCKS_KEY, 'false')
    const { done } = mountTree(['A'])
    tick('A')
    expect(press({ key: 'Tab' })).toBe(false)
    expect(done()).toEqual([])
  })

  it('is not theirs while a block is edited, on a control outside the list, or once taken', () => {
    const { done } = mountTree(['A'])
    tick('A')
    useBlockStore.setState({ focusedBlockId: 'A' })
    expect(press({ key: 'Delete' })).toBe(false)

    tick('A')
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(press({ key: 'Delete' }, outside)).toBe(false)
    outside.blur()

    const field = document.createElement('input')
    row('A').append(field)
    field.focus()
    expect(press({ key: 'Backspace' }, field)).toBe(false)
    field.blur()

    document.body.addEventListener('keydown', (e) => e.preventDefault(), { once: true })
    press({ key: 'Delete' })
    expect(done()).toEqual([])
  })

  it('on a button in a row, Tab and the arrows stay the button’s and Delete is the selection’s', async () => {
    localStorage.setItem(TAB_INDENTS_BLOCKS_KEY, 'true')
    const { done } = mountTree(['A', 'B'])
    tick('A')
    const button = row('A').querySelector('button') as HTMLButtonElement
    button.focus()
    expect(press({ key: 'Tab' }, button)).toBe(false)
    expect(press({ key: 'ArrowDown' }, button)).toBe(false)
    expect(press({ key: 'Delete' }, button)).toBe(true)
    await waitFor(() => expect(done()).toEqual([['onDelete']]))
  })
})

describe('the selection moves', () => {
  it('↑ and ↓ select the block beside the cursor alone, and stop at the ends', () => {
    mountTree(['A', 'B', 'C'])
    tick('A', 'B')
    press({ key: 'ArrowDown' })
    expect(ticked()).toEqual(['C'])
    press({ key: 'ArrowDown' })
    expect(ticked()).toEqual(['C'])
    press({ key: 'ArrowUp' })
    press({ key: 'ArrowUp' })
    press({ key: 'ArrowUp' })
    expect(ticked()).toEqual(['A'])
    expect(press({ key: 'ArrowDown', shiftKey: true })).toBe(false)
    expect(ticked()).toEqual(['A'])
  })

  it('goes from a ticked block that shows when a fold hides the cursor’s', () => {
    const { blocksById } = mountTree(['A', 'B', 'C'])
    blocksById.set('HIDDEN', { id: 'HIDDEN' })
    tick('B', 'HIDDEN')
    press({ key: 'ArrowDown' })
    expect(ticked()).toEqual(['C'])
  })

  it.each([
    ['the block above', ['B', 'C'], 'A'],
    ['the block below, with none above', ['A', 'B'], 'C'],
  ])('a delete leaves the cursor, and nothing selected, on %s', async (_where, gone, cursor) => {
    const tree = mountTree(['A', 'B', 'C'], {
      onDelete: async () => {
        for (const id of gone) tree.blocksById.delete(id)
        useBlockStore.setState({ selectedBlockIds: [] })
      },
    })
    tick(...gone)
    press({ key: 'Delete' })
    await waitFor(() => expect(useBlockStore.getState().selectionFocusId).toBe(cursor))
    expect(ticked()).toEqual([])
  })

  it('a delete of a block that a fold hides leaves the cursor nowhere', async () => {
    const { blocksById } = mountTree(['A', 'B', 'C'], {
      onDelete: async () => {
        blocksById.delete('HIDDEN')
        useBlockStore.setState({ selectedBlockIds: [] })
      },
    })
    blocksById.set('HIDDEN', { id: 'HIDDEN' })
    tick('HIDDEN')
    press({ key: 'Delete' })
    await waitFor(() => expect(useBlockStore.getState().selectionFocusId).toBeNull())
  })

  it('a delete that fails leaves the cursor where it was', async () => {
    const answered = vi.fn(async () => {})
    mountTree(['A', 'B'], { onDelete: answered })
    tick('B')
    press({ key: 'Delete' })
    await waitFor(() => expect(answered).toHaveBeenCalledOnce())
    expect(useBlockStore.getState().selectionFocusId).toBe('B')
    expect(ticked()).toEqual(['B'])
  })
})

it('the Menu key on a focused row opens its block’s menu', () => {
  mountTree(['A'])
  const asked = vi.fn()
  row('A').querySelector('.sortable-block')?.addEventListener('contextmenu', asked)
  expect(fireEvent.contextMenu(row('A'))).toBe(false)
  expect(asked).toHaveBeenCalledOnce()
  expect(asked.mock.lastCall?.[0].turnInto).toBe(false)
  // What is inside the row hears its own.
  fireEvent.contextMenu(row('A').querySelector('button') as HTMLElement)
  expect(asked).toHaveBeenCalledTimes(2)
})

describe('removeKeepingPlace', () => {
  it('puts a cursor that was nowhere before the deleted blocks, and leaves one on another block', async () => {
    const { params, blocksById } = mountTree(['A', 'B', 'C', 'D'])
    const remove = (id: string) =>
      removeKeepingPlace(params.pageStore, params.visibleIds, [id], async () => {
        blocksById.delete(id)
        return `deleted ${id}`
      })
    useBlockStore.setState({ selectionFocusId: 'D' })
    expect(await remove('C')).toBe('deleted C')
    expect(useBlockStore.getState().selectionFocusId).toBe('D')

    useBlockStore.setState({ selectionFocusId: null })
    await remove('B')
    expect(useBlockStore.getState().selectionFocusId).toBe('A')
  })
})

describe('focusCursorRow', () => {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const focused = (html: string): Element => {
    document.body.insertAdjacentHTML('beforeend', html)
    const element = document.body.lastElementChild as HTMLElement
    element.focus()
    return element
  }

  it('takes the focus from the view, which a right click gave it to', async () => {
    mountTree(['A'])
    tick('A')
    expect(focused('<main id="main-content" tabindex="-1"></main>')).toHaveFocus()
    focusCursorRow()
    await nextFrame()
    expect(row('A')).toHaveFocus()
  })

  it('leaves it to a control', async () => {
    mountTree(['A'])
    tick('A')
    const button = focused('<button></button>')
    focusCursorRow()
    await nextFrame()
    expect(button).toHaveFocus()
  })
})
