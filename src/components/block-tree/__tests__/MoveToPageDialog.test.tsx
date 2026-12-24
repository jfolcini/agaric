import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { MoveToPageDialog } from '@/components/block-tree/MoveToPageDialog'
import { setActiveEditor } from '@/editor/active-editor'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useSpaceStore } from '@/stores/space'

const PORTO: PickerItem = { id: 'PORTO', label: 'Porto', title: 'Trips/Porto', breadcrumb: 'Trips' }
/** As the matcher answers a page found by its alias. */
const HOUSE: PickerItem = {
  id: 'HOUSE',
  label: 'House (alias: por)',
  title: 'House',
  isAlias: true,
  aliasText: 'por',
}
const CREATE: PickerItem = { id: '__create__', label: 'Por', isCreate: true }

const searchPages = vi.fn<(query: string) => Promise<PickerItem[]>>()
const onPick = vi.fn()
const onClose = vi.fn()

const dialog = (isOpen: boolean) => (
  <MoveToPageDialog
    open={isOpen}
    excludedIds={['HERE', 'MOVED']}
    searchPages={searchPages}
    onPick={onPick}
    onClose={onClose}
  />
)

const open = () => render(dialog(true))

const field = () => screen.getByRole('combobox')
const rows = () => screen.queryAllByRole('option').map((row) => row.textContent)

/** Type `text` and let the search for it answer. */
async function search(text: string) {
  vi.useFakeTimers()
  fireEvent.change(field(), { target: { value: text } })
  await act(() => vi.advanceTimersByTimeAsync(300))
  vi.useRealTimers()
}

beforeEach(() => {
  vi.clearAllMocks()
  searchPages.mockResolvedValue([PORTO, HOUSE, CREATE])
  useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  useRecentPagesStore.setState({
    recentPagesBySpace: {
      SPACE: [
        { pageId: 'HERE', title: 'This page' },
        { pageId: 'DAY', title: '2026-01-05' },
        { pageId: 'HOUSE', title: 'House' },
      ],
      OTHER: [{ pageId: 'ELSEWHERE', title: 'Another space' }],
    },
  })
})

describe('MoveToPageDialog', () => {
  it('opens on the pages visited last in this space, without the one the blocks are on', async () => {
    const { baseElement } = open()
    expect(rows()).toEqual(['Mon, Jan 5, 2026', 'House'])
    expect(screen.getByText(t('moveToPage.recentPages'))).toBeInTheDocument()
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('has the focus in the field and leaves no link unless asked', async () => {
    open()
    await waitFor(() => expect(field()).toHaveFocus())
    expect(screen.getByRole('checkbox', { name: t('moveToPage.leaveLink') })).not.toBeChecked()
  })

  it('keeps the editor under it open', () => {
    open()
    expect(screen.getByRole('dialog')).toHaveAttribute('data-editor-portal')
  })

  it('searches once the typing pauses', async () => {
    open()
    vi.useFakeTimers()
    fireEvent.change(field(), { target: { value: 'P' } })
    await act(() => vi.advanceTimersByTimeAsync(299))
    fireEvent.change(field(), { target: { value: 'Por ' } })
    await act(() => vi.advanceTimersByTimeAsync(299))
    expect(searchPages).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(1))
    vi.useRealTimers()
    expect(searchPages).toHaveBeenCalledExactlyOnceWith('Por')
  })

  it('shows what tells two hits apart, and the page there is not last', async () => {
    const { baseElement } = open()
    await search('Por')
    expect(rows()).toEqual([
      'PortoTrips',
      `House${t('newPageDialog.aliasOf', { alias: 'por' })}`,
      t('moveToPage.createPage', { name: 'Por' }),
    ])
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('picks with the arrow keys and Enter, by the full title', async () => {
    const user = userEvent.setup()
    open()
    await search('Por')
    await user.click(field())
    await user.keyboard('{ArrowDown}{ArrowUp}{Enter}')
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ id: 'PORTO', title: 'Trips/Porto' }, false)
  })

  it('shows and picks a page found by its alias under its own title', async () => {
    const user = userEvent.setup()
    open()
    await search('por')
    const row = screen.getByRole('option', { name: /House/ })
    expect(row).toHaveTextContent(`House${t('newPageDialog.aliasOf', { alias: 'por' })}`)
    expect(row).not.toHaveTextContent('House (alias')
    await user.click(row)
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ id: 'HOUSE', title: 'House' }, false)
  })

  it('picks with a click, with the link when the box is ticked', async () => {
    const user = userEvent.setup()
    open()
    await user.click(screen.getByLabelText(t('moveToPage.leaveLink')))
    await user.click(screen.getByRole('option', { name: 'House' }))
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ id: 'HOUSE', title: 'House' }, true)
  })

  it('asks for a new page by the typed name', async () => {
    const user = userEvent.setup()
    open()
    await search('  Por ')
    await user.click(
      screen.getByRole('option', { name: t('moveToPage.createPage', { name: 'Por' }) }),
    )
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ create: 'Por' }, false)
  })

  it('takes no Enter for a row of the text before', async () => {
    const user = userEvent.setup()
    open()
    await user.type(field(), 'Por{Enter}')
    expect(rows()).toEqual(['Mon, Jan 5, 2026', 'House'])
    expect(onPick).not.toHaveBeenCalled()
  })

  it('says so when nothing is left to pick', async () => {
    searchPages.mockResolvedValue([{ id: 'HERE', label: 'This page' }])
    const { baseElement } = open()
    expect(screen.queryByText(t('moveToPage.noMatch'))).not.toBeInTheDocument()
    await search('This page')
    expect(rows()).toEqual([])
    expect(screen.getByText(t('moveToPage.noMatch'))).toBeInTheDocument()
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('goes back to the recent pages once the field is empty, whatever answers late', async () => {
    let answer: (items: PickerItem[]) => void = () => {}
    searchPages.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    open()
    await search('Por')
    fireEvent.change(field(), { target: { value: '' } })
    await act(async () => answer([PORTO]))
    expect(rows()).toEqual(['Mon, Jan 5, 2026', 'House'])
  })

  it('searches nothing once the field is empty again', async () => {
    useRecentPagesStore.setState({ recentPagesBySpace: {} })
    open()
    vi.useFakeTimers()
    fireEvent.change(field(), { target: { value: 'Por' } })
    fireEvent.change(field(), { target: { value: '' } })
    await act(() => vi.advanceTimersByTimeAsync(300))
    vi.useRealTimers()
    expect(searchPages).not.toHaveBeenCalled()
    expect(screen.queryByText(t('moveToPage.noMatch'))).not.toBeInTheDocument()
  })

  it('highlights the first row of every answer, whichever recent page was highlighted', async () => {
    open()
    const highlighted = () => screen.getByRole('option', { selected: true }).textContent
    fireEvent.keyDown(field(), { key: 'ArrowDown' })
    await waitFor(() => expect(highlighted()).toBe('House'))
    await search('por')
    await waitFor(() => expect(highlighted()).toBe('PortoTrips'))
    searchPages.mockResolvedValue([CREATE])
    await search('Zebra')
    await waitFor(() => expect(highlighted()).toBe(t('moveToPage.createPage', { name: 'Zebra' })))
  })

  it('gives the focus back to the button that opened it', async () => {
    const user = userEvent.setup()
    render(<button type="button">opener</button>)
    screen.getByRole('button', { name: 'opener' }).focus()
    const { rerender } = open()
    await user.keyboard('{Escape}')
    rerender(dialog(false))
    await waitFor(() => expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus())
  })

  describe('with a block open in the editor', () => {
    const editing = () => {
      render(<div data-testid="editor" tabIndex={-1} />)
      const element = screen.getByTestId('editor')
      setActiveEditor({ commands: { focus: () => element.focus() } } as unknown as Editor)
      return element
    }
    const opener = () => {
      const view = render(<button type="button">opener</button>)
      screen.getByRole('button', { name: 'opener' }).focus()
      return view
    }
    afterEach(() => setActiveEditor(null))

    it('goes back to it once the menu row that opened the window is gone', async () => {
      const element = editing()
      const menu = opener()
      const { rerender } = open()
      menu.unmount()
      rerender(dialog(false))
      await waitFor(() => expect(element).toHaveFocus())
    })

    it('leaves the focus on the button that opened the window', async () => {
      editing()
      opener()
      const { rerender } = open()
      rerender(dialog(false))
      await waitFor(() => expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus())
    })
  })

  it('stays closed with nothing to go back to', async () => {
    const { rerender } = open()
    rerender(dialog(false))
    await waitFor(() => expect(screen.queryByRole('combobox')).not.toBeInTheDocument())
  })

  it('closes on Escape without a pick', async () => {
    const user = userEvent.setup()
    open()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPick).not.toHaveBeenCalled()
  })
})
