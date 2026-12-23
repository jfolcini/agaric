import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageTitleMenu } from '@/components/pages/PageTitleMenu'
import { readText, writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'

vi.mock('@/lib/clipboard', () => ({ readText: vi.fn(), writeText: vi.fn() }))
let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

// jsdom has no `execCommand`; `e2e/insert-emoji.spec.ts` shows what it does to the title.
const execCommand = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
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

  it('pastes several lines as one', async () => {
    vi.mocked(readText).mockResolvedValue('to\n  Rome')
    fireEvent.contextMenu(renderTitle(4, 4))
    choose(t('pageHeader.paste'))
    await waitFor(() =>
      expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, 'to Rome'),
    )
  })

  it('pastes nothing when the clipboard holds no text', async () => {
    vi.mocked(readText).mockResolvedValue('')
    fireEvent.contextMenu(renderTitle(0, 4))
    choose(t('pageHeader.paste'))
    await waitFor(() => expect(readText).toHaveBeenCalledOnce())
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

  it('leaves the webview its own menu on touch', () => {
    touch = true
    expect(fireEvent.contextMenu(renderTitle(0, 4))).toBe(true)
    expect(rows()).toEqual([])
  })
})
