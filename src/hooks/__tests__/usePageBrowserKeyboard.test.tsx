/**
 * usePageBrowserKeyboard hears keys at the document. Arrows move the list
 * cursor from anywhere; Enter and Space belong to the focused control, and open
 * and select the cursor's row only from the list itself or with nothing focused.
 */

import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { usePageBrowserKeyboard } from '@/hooks/usePageBrowserKeyboard'

interface HarnessProps {
  onSelect: (i: number) => void
  onPress: () => void
  toggleCursorPage: () => boolean
}

function Harness({ onSelect, onPress, toggleCursorPage }: HarnessProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const { focusedIndex, handleKeyDown } = useListKeyboardNavigation({
    itemCount: 3,
    listRef,
    onSelect,
  })
  usePageBrowserKeyboard({
    navHandleKeyDown: handleKeyDown,
    listRef,
    toggleCursorPage,
    selectAllPages: () => {},
    clearMultiSelection: () => {},
    multiSelectedSize: 0,
  })
  return (
    <>
      <button type="button" onClick={onPress}>
        Header
      </button>
      <div
        ref={listRef}
        role="grid"
        aria-label="Pages"
        tabIndex={0}
        data-testid="list"
        data-cursor={focusedIndex}
      >
        <button type="button" onClick={onPress}>
          Star
        </button>
      </div>
    </>
  )
}

function setup({ onPage = true } = {}) {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  const onPress = vi.fn()
  const toggleCursorPage = vi.fn(() => onPage)
  render(<Harness onSelect={onSelect} onPress={onPress} toggleCursorPage={toggleCursorPage} />)
  return { user, onSelect, onPress, toggleCursorPage, list: screen.getByTestId('list') }
}

describe('usePageBrowserKeyboard', () => {
  it.each(['Star', 'Header'])(
    'Enter and Space on the %s button press it, and open and select no row',
    async (name) => {
      const { user, onSelect, onPress, toggleCursorPage } = setup()
      screen.getByRole('button', { name }).focus()

      await user.keyboard('{Enter}')
      expect(onPress).toHaveBeenCalledTimes(1)
      await user.keyboard(' ')
      expect(onPress).toHaveBeenCalledTimes(2)
      expect(onSelect).not.toHaveBeenCalled()
      expect(toggleCursorPage).not.toHaveBeenCalled()
    },
  )

  it('Enter opens and Space selects the cursor row from the list, or with nothing focused', async () => {
    const { user, onSelect, toggleCursorPage, list } = setup()
    list.focus()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onSelect).toHaveBeenNthCalledWith(1, 1)

    list.blur()
    expect(document.activeElement).toBe(document.body)
    await user.keyboard(' ')
    expect(toggleCursorPage).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('Space on a folder row, which is no page, opens the row', async () => {
    const { user, onSelect, list } = setup({ onPage: false })
    list.focus()
    await user.keyboard(' ')
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('Ctrl with the A key of a Russian keyboard selects every page', () => {
    const selectAllPages = vi.fn()
    renderHook(() =>
      usePageBrowserKeyboard({
        navHandleKeyDown: () => false,
        listRef: { current: null },
        toggleCursorPage: () => false,
        selectAllPages,
        clearMultiSelection: () => {},
        multiSelectedSize: 0,
      }),
    )
    fireEvent.keyDown(document, { key: 'ф', code: 'KeyA', ctrlKey: true })
    expect(selectAllPages).toHaveBeenCalledTimes(1)
  })

  it('arrows on a focused button still move the cursor', async () => {
    const { user, list } = setup()
    screen.getByRole('button', { name: 'Star' }).focus()
    // The first shows the cursor on the first row.
    await user.keyboard('{ArrowDown}')
    expect(list).toHaveAttribute('data-cursor', '0')
    expect(list).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(list).toHaveAttribute('data-cursor', '1')
  })
})
