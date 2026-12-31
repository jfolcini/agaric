import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageTitleMenu, pasteIntoTitle } from '@/components/pages/PageTitleMenu'
import { useEmojiRecents } from '@/hooks/useEmojiRecents'
import { readPlainText, writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'

vi.mock('@/lib/clipboard', () => ({ readPlainText: vi.fn(), writeText: vi.fn() }))
let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

// The virtualized grid draws nothing in jsdom.
vi.mock('@/components/EmojiPicker/EmojiPicker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (char: string) => void }) => (
    <button type="button" onClick={() => onSelect('🌳')}>
      pick a tree
    </button>
  ),
}))

// jsdom has no `execCommand`; `e2e/insert-emoji.spec.ts` shows what it does to the title.
const execCommand = vi.fn()

/** Where the selection starts and ends in the text of `el`. */
function offsetsIn(el: HTMLElement): [number, number] {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection() as Selection
  const offset = (node: Node | null, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.setEnd(node as Node, at)
    return range.toString().length
  }
  return [offset(anchorNode, anchorOffset), offset(focusNode, focusOffset)]
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  touch = false
  Object.assign(document, { execCommand })
})

/** A title reading `Trip notes` with `[start, end)` of it selected. */
function renderTitle(start: number, end: number): HTMLElement {
  const ref = createRef<HTMLDivElement>()
  render(
    <PageTitleMenu titleRef={ref}>
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- as `PageTitleEditor` renders it */}
      <div ref={ref} role="textbox" aria-label="Page title" tabIndex={0}>
        Trip notes
      </div>
    </PageTitleMenu>,
  )
  const title = screen.getByRole('textbox')
  const text = title.firstChild as Text
  getSelection()?.setBaseAndExtent(text, start, text, end)
  return title
}

const rows = () => screen.queryAllByRole('menuitem').map((row) => row.textContent)
const choose = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }))
const selectedText = () => getSelection()?.toString()

describe('PageTitleMenu', () => {
  it('offers paste and the emoji at a cursor, cut and copy too on selected text', async () => {
    const title = renderTitle(4, 4)
    fireEvent.contextMenu(title)
    expect(rows()).toEqual([t('pageHeader.paste'), t('contextMenu.insertEmoji')])
    expect(await axe(screen.getByRole('menu'))).toHaveNoViolations()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(title).toHaveFocus())

    getSelection()?.setBaseAndExtent(title.firstChild as Text, 0, title.firstChild as Text, 4)
    fireEvent.contextMenu(title)
    expect(rows()).toEqual([
      t('pageHeader.cut'),
      t('pageHeader.copy'),
      t('pageHeader.paste'),
      t('contextMenu.insertEmoji'),
    ])
    for (const row of screen.getAllByRole('menuitem')) {
      expect(row.querySelector('svg')).toBeInTheDocument()
    }
  })

  it('cuts the selected text once the clipboard has it', async () => {
    fireEvent.contextMenu(renderTitle(0, 4))
    choose(t('pageHeader.cut'))
    await waitFor(() => expect(execCommand).toHaveBeenCalledExactlyOnceWith('delete', false, ''))
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Trip')
    expect(selectedText()).toBe('Trip')
  })

  it('copies without changing the title', async () => {
    fireEvent.contextMenu(renderTitle(5, 10))
    choose(t('pageHeader.copy'))
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('notes'))
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('pastes several lines as one, less the line breaks around them', async () => {
    vi.mocked(readPlainText).mockResolvedValue('\r\nto\nold\n  Rome\r\n')
    fireEvent.contextMenu(renderTitle(4, 4))
    choose(t('pageHeader.paste'))
    await waitFor(() =>
      expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, 'to old Rome'),
    )
  })

  // WebKit undoes a paste with the words typed before it, unless the selection was set anew.
  it('selects the text again before it pastes over it, and pastes where nothing is selected', () => {
    renderTitle(0, 4)
    const cleared = vi.spyOn(Selection.prototype, 'removeAllRanges')
    onTestFinished(() => cleared.mockRestore())
    execCommand.mockImplementationOnce(() => expect(selectedText()).toBe('Trip'))
    pasteIntoTitle('Rome')
    expect(cleared).toHaveBeenCalledOnce()

    getSelection()?.removeAllRanges()
    pasteIntoTitle('Oslo')
    const none = vi.spyOn(window, 'getSelection').mockReturnValue(null)
    onTestFinished(() => none.mockRestore())
    pasteIntoTitle('Bonn')
    expect(execCommand.mock.calls.map(([, , text]) => text)).toEqual(['Rome', 'Oslo', 'Bonn'])
  })

  it('pastes nothing when the clipboard holds no text', async () => {
    vi.mocked(readPlainText).mockResolvedValue('')
    fireEvent.contextMenu(renderTitle(0, 4))
    choose(t('pageHeader.paste'))
    await waitFor(() => expect(readPlainText).toHaveBeenCalledOnce())
    await act(async () => {})
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('says so and cuts nothing when the clipboard refuses', async () => {
    vi.mocked(writeText).mockRejectedValue(new Error('denied'))
    fireEvent.contextMenu(renderTitle(0, 4))
    choose(t('pageHeader.cut'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    expect(execCommand).not.toHaveBeenCalled()
  })

  it.each([
    ['after the text selected', 0, 4, 4],
    ['at the cursor', 5, 5, 5],
  ])('puts a picked emoji %s, and keeps it for the next pick', async (_where, start, end, at) => {
    const title = renderTitle(start, end)
    const insertedAt: [number, number][] = []
    execCommand.mockImplementationOnce(() => insertedAt.push(offsetsIn(title)))
    fireEvent.contextMenu(title)
    choose(t('contextMenu.insertEmoji'))
    fireEvent.click(await screen.findByRole('button', { name: 'pick a tree' }))
    await waitFor(() =>
      expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, '🌳'),
    )
    expect(insertedAt).toEqual([[at, at]])
    expect(title).toHaveFocus()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(renderHook(() => useEmojiRecents()).result.current.frequent).toEqual(['🌳'])
  })

  it('gives the selection back, and inserts nothing, when no emoji is picked', async () => {
    const title = renderTitle(0, 4)
    // One picked before is not inserted again.
    fireEvent.contextMenu(title)
    choose(t('contextMenu.insertEmoji'))
    fireEvent.click(await screen.findByRole('button', { name: 'pick a tree' }))
    await waitFor(() => expect(execCommand).toHaveBeenCalledOnce())
    execCommand.mockClear()

    getSelection()?.setBaseAndExtent(title.firstChild as Text, 0, title.firstChild as Text, 4)
    fireEvent.contextMenu(title)
    choose(t('contextMenu.insertEmoji'))
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(offsetsIn(title)).toEqual([0, 4])
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('goes to the end of the title when what is selected is elsewhere', async () => {
    const title = renderTitle(0, 0)
    const elsewhere = document.createElement('p')
    elsewhere.textContent = 'Some notes'
    document.body.append(elsewhere)
    onTestFinished(() => elsewhere.remove())
    getSelection()?.setBaseAndExtent(
      elsewhere.firstChild as Text,
      0,
      elsewhere.firstChild as Text,
      4,
    )
    fireEvent.contextMenu(title)
    expect(rows()).toEqual([t('pageHeader.paste'), t('contextMenu.insertEmoji')])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(offsetsIn(title)).toEqual([10, 10])
  })

  it('finds the selection again in a title typed in pieces, below other text', async () => {
    const above = document.createElement('p')
    above.textContent = 'Projects'
    document.body.prepend(above)
    onTestFinished(() => above.remove())
    const title = renderTitle(0, 0)
    ;(title.firstChild as Text).splitText(4)
    getSelection()?.setBaseAndExtent(title.lastChild as Text, 1, title.lastChild as Text, 6)
    fireEvent.contextMenu(title)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(selectedText()).toBe('notes')
  })

  it('goes to the end of a title that got shorter while the menu was open', async () => {
    const title = renderTitle(10, 10)
    fireEvent.contextMenu(title)
    title.textContent = 'Trip'
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(offsetsIn(title)).toEqual([4, 4])
  })

  it('leaves the webview its own menu on touch', () => {
    touch = true
    expect(fireEvent.contextMenu(renderTitle(0, 4))).toBe(true)
    expect(rows()).toEqual([])
  })
})
