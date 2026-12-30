/**
 * NewPageDialog against the in-memory backend (`tauri-mock`), so
 * every create is asserted by re-querying the space's pages, not by the
 * shape of the IPC call.
 *
 * The seed's Personal space holds, among others, `Meetings`, `Projects`
 * (alias `proj`), `Getting Started` (aliases `gs`, `getting-started`) and
 * `Meeting Notes Template`. Searches are debounced (300 ms) under fake timers.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { LazyOverlay } from '@/components/common/LazyOverlay'
import { NewPageDialog } from '@/components/dialogs/NewPageDialog'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, type PageResponse, commands } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)
const SPACE = SEED_IDS.SPACE_PERSONAL

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  seedBlocks()
  // The seed starts the op numbers again, which the entries of earlier tests hold.
  useUndoStore.setState({ pages: new Map() })
  useSpaceStore.setState({
    currentSpaceId: SPACE,
    availableSpaces: [{ id: SPACE, name: 'Personal', accent_color: null }],
    isReady: true,
  })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
})

async function spacePageTitles(): Promise<string[]> {
  const pages = unwrap(
    await commands.listAllPagesInSpace({ kind: 'active', space_id: SPACE }, null),
  )
  return pages.map((page) => page.content ?? '')
}

/** Lets the 300 ms debounce fire and the matcher's IPC chain settle. */
async function settleSearch(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
  await act(async () => {
    await vi.runAllTimersAsync()
  })
}

interface HarnessProps {
  initialTitle?: string
  onOpenPage?: (pageId: string, title: string, blockId?: string) => void
}

/** The dialog behind an opener, kept through its exit the way App keeps it. */
function Harness({ initialTitle = '', onOpenPage = vi.fn() }: HarnessProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <LazyOverlay open={open} name="New page" nameKey="errorBoundary.section.newPage">
        <NewPageDialog
          open={open}
          onOpenChange={setOpen}
          initialTitle={initialTitle}
          onOpenPage={onOpenPage}
        />
      </LazyOverlay>
    </>
  )
}

async function openDialog(props: HarnessProps = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Harness {...props} />)
  await user.click(screen.getByRole('button', { name: 'Opener' }))
  const dialog = screen.getByRole('dialog', { name: t('newPageDialog.title') })
  const input = within(dialog).getByRole('textbox', { name: t('newPageDialog.inputLabel') })
  return { user, view, dialog, input }
}

function similarIds(): string[] {
  const list = screen.queryByTestId('similar-pages')
  if (list === null) return []
  return Array.from(list.querySelectorAll('li')).map((li) => li.dataset['pageId'] ?? '')
}

// The app-wide live region (`announce`) is a `status` too, so look inside the dialog.
function queryDialogStatus(): HTMLElement | null {
  const dialog = screen.queryByRole('dialog')
  return dialog === null ? null : within(dialog).queryByRole('status')
}

function dialogStatus(): HTMLElement {
  return within(screen.getByRole('dialog')).getByRole('status')
}

function similarSection(): HTMLElement | null {
  return screen.queryByRole('region', { name: t('newPageDialog.similarHeading') })
}

function createButton(): HTMLElement {
  return screen.getByRole('button', { name: t('newPageDialog.create') })
}

describe('NewPageDialog', () => {
  it('opens with the title field focused and no similar pages', async () => {
    const { view, input } = await openDialog()

    expect(input).toHaveFocus()
    expect(input).toHaveValue('')
    // Nothing is typed, so there is nothing to compare: no Similar pages section.
    expect(similarSection()).toBeNull()
    expect(createButton()).toBeEnabled()
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()
  })

  it('lists near matches with Open buttons that open the page and create nothing', async () => {
    const onOpenPage = vi.fn()
    const { user, view, input } = await openDialog({ onOpenPage })
    const before = await spacePageTitles()

    await user.type(input, 'Meeting')
    await settleSearch()

    expect(similarIds()).toEqual([SEED_IDS.PAGE_TMPL_MEETING, SEED_IDS.PAGE_MEETINGS])
    expect(
      screen.getByRole('region', { name: 'Similar pages: open one instead?' }),
    ).toBeInTheDocument()
    expect(queryDialogStatus()).not.toBeInTheDocument()
    expect(createButton()).toBeEnabled()
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()

    await user.click(
      screen.getByRole('button', { name: t('newPageDialog.openPage', { title: 'Meetings' }) }),
    )

    expect(onOpenPage).toHaveBeenCalledWith(SEED_IDS.PAGE_MEETINGS, 'Meetings')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await spacePageTitles()).toEqual(before)
  })

  it('goes from the title to the similar pages and back with the arrow keys', async () => {
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    await user.type(input, 'Meeting')
    await settleSearch()
    const row = (title: string) =>
      screen.getByRole('button', { name: t('newPageDialog.openPage', { title }) })

    await user.keyboard('{ArrowDown}')
    expect(row('Meeting Notes Template')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(row('Meetings')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onOpenPage).toHaveBeenCalledWith(SEED_IDS.PAGE_MEETINGS, 'Meetings')
  })

  it('reports an exact title match ignoring case, disables Create, and opens it', async () => {
    const onOpenPage = vi.fn()
    const { user, view, input } = await openDialog({ onOpenPage })
    const before = await spacePageTitles()

    await user.type(input, 'meetings')
    await settleSearch()

    expect(dialogStatus()).toHaveTextContent(t('newPageDialog.exists', { title: 'Meetings' }))
    expect(createButton()).toBeDisabled()
    expect(similarIds()).not.toContain(SEED_IDS.PAGE_MEETINGS)
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()

    // Enter takes the primary action, which is now Open it.
    await user.keyboard('{Enter}')

    expect(onOpenPage).toHaveBeenCalledWith(SEED_IDS.PAGE_MEETINGS, 'Meetings')
    expect(await spacePageTitles()).toEqual(before)
  })

  it.each([
    ['holds none of the letters', 'Zzyzx'],
    ['only holds the letters in order, as Meeting Notes Template does', 'mtpl'],
  ])('says nothing of similar pages where every title %s', async (_case, name) => {
    const { user, input } = await openDialog()
    await user.type(input, name)
    await settleSearch()

    expect(similarSection()).toBeNull()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/similar/i)
  })

  it('an exact match with nothing else similar shows the notice alone', async () => {
    const { user, input } = await openDialog()

    await user.type(input, 'Projects')
    await settleSearch()

    expect(dialogStatus()).toHaveTextContent(t('newPageDialog.exists', { title: 'Projects' }))
    expect(similarSection()).toBeNull()
  })

  it.each([
    [
      'Open on a similar page',
      async (user: ReturnType<typeof userEvent.setup>, input: HTMLElement) => {
        await user.type(input, 'Meeting')
        await settleSearch()
        await user.click(
          screen.getByRole('button', { name: t('newPageDialog.openPage', { title: 'Meetings' }) }),
        )
      },
    ],
    [
      'Create',
      async (user: ReturnType<typeof userEvent.setup>, input: HTMLElement) => {
        await user.type(input, 'Fresh page{Enter}')
        await settleSearch()
      },
    ],
  ])(
    'after %s, focus is left for the opened page, not returned to the opener',
    async (_name, act_) => {
      const onOpenPage = vi.fn()
      const { user, input } = await openDialog({ onOpenPage })

      await act_(user, input)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(onOpenPage).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Opener' })).not.toHaveFocus()
    },
  )

  it("reports a title that is another page's alias", async () => {
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })

    await user.type(input, 'PROJ')
    await settleSearch()

    expect(dialogStatus()).toHaveTextContent(
      t('newPageDialog.aliasExists', { alias: 'proj', title: 'Projects' }),
    )
    expect(createButton()).toBeDisabled()
    await user.click(screen.getByRole('button', { name: t('newPageDialog.openExisting') }))
    expect(onOpenPage).toHaveBeenCalledWith(SEED_IDS.PAGE_PROJECTS, 'Projects')
  })

  it('Enter creates exactly one page and opens it', async () => {
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    const before = await spacePageTitles()

    await user.type(input, 'Meeting minutes{Enter}')
    await settleSearch()

    const after = await spacePageTitles()
    expect(after).toHaveLength(before.length + 1)
    expect(after.filter((title) => title === 'Meeting minutes')).toHaveLength(1)
    const created = unwrap(
      await commands.listAllPagesInSpace({ kind: 'active', space_id: SPACE }, null),
    ).find((page) => page.content === 'Meeting minutes')
    expect(onOpenPage).toHaveBeenCalledWith(created?.id, 'Meeting minutes', undefined)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // Enter can land inside the debounce: the name is re-checked before creating.
  it('Enter right after typing an existing name shows the match instead of creating', async () => {
    const { user, input } = await openDialog()
    const before = await spacePageTitles()

    await user.type(input, 'MEETINGS{Enter}')
    await settleSearch()

    expect(dialogStatus()).toHaveTextContent(t('newPageDialog.exists', { title: 'Meetings' }))
    expect(await spacePageTitles()).toEqual(before)
  })

  it('a blank title creates the first free Untitled page', async () => {
    const { user } = await openDialog()

    await user.keyboard('{Enter}')
    await settleSearch()

    expect((await spacePageTitles()).filter((title) => title === 'Untitled')).toHaveLength(1)
  })

  it('shows the error and stays open when the create IPC rejects', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'create_page_in_space') throw new Error('disk full')
      return dispatch(cmd, args)
    })
    const onOpenPage = vi.fn()
    const { user, view, input } = await openDialog({ onOpenPage })
    const before = await spacePageTitles()

    await user.type(input, 'Doomed page')
    await user.click(createButton())
    await settleSearch()

    expect(screen.getByRole('alert')).toHaveTextContent(
      t('pageBrowser.createFailed', { error: 'disk full' }),
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(input).toHaveValue('Doomed page')
    expect(onOpenPage).not.toHaveBeenCalled()
    expect(await spacePageTitles()).toEqual(before)
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()
    // The keys are the title's again, no longer kept for a page that is not coming.
    act(() => input.focus())
    await user.keyboard('?')
    expect(input).toHaveValue('Doomed page?')
    await user.keyboard('{Backspace}')

    // The same window makes the page once the create goes through.
    mockedInvoke.mockImplementation(async (cmd, args) => dispatch(cmd, args))
    await user.click(createButton())
    await settleSearch()
    expect(onOpenPage).toHaveBeenCalledTimes(1)
    expect(await spacePageTitles()).toContain('Doomed page')
  })

  it('disables Create while the page is being created', async () => {
    let finishCreate: () => void = () => {}
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'create_page_in_space') {
        await new Promise<void>((resolve) => {
          finishCreate = resolve
        })
      }
      return dispatch(cmd, args)
    })
    const { user, input } = await openDialog()

    await user.type(input, 'Slow page{Enter}')
    await settleSearch()
    expect(createButton()).toBeDisabled()

    await act(async () => {
      finishCreate()
    })
    await settleSearch()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect((await spacePageTitles()).filter((title) => title === 'Slow page')).toHaveLength(1)
  })

  it('Create under pre-fills the namespace prefix and shows the parent path', async () => {
    const { user, input } = await openDialog({ initialTitle: 'Projects/' })

    expect(input).toHaveValue('Projects/')
    expect(screen.getByTestId('new-page-parent-path')).toHaveTextContent(
      t('newPageDialog.parentPath', { path: 'Projects' }),
    )

    await user.type(input, 'Alpha{Enter}')
    await settleSearch()

    expect((await spacePageTitles()).filter((title) => title === 'Projects/Alpha')).toHaveLength(1)
  })

  it('names no parent for an address', async () => {
    await openDialog({ initialTitle: 'https://example.com' })
    expect(screen.queryByTestId('new-page-parent-path')).toBeNull()
  })

  it('Escape closes the dialog and returns focus to the opener', async () => {
    const { user } = await openDialog()

    await user.keyboard('{Escape}')
    // Focus returns a task after the close.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus()
  })

  it('a title typed is there when it opens again after Escape, until Cancel', async () => {
    const { user, input } = await openDialog()
    await user.type(input, 'Garden')
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Opener' }))
    expect(screen.getByRole('textbox')).toHaveValue('Garden')
    await user.keyboard('Shopping')
    expect(screen.getByRole('textbox')).toHaveValue('Shopping')
    // Another window, and back.
    act(() => screen.getByRole('textbox').blur())
    act(() => screen.getByRole('textbox').focus())
    await user.keyboard(' list')
    expect(screen.getByRole('textbox')).toHaveValue('Shopping list')
    await settleSearch()

    await user.click(screen.getByRole('button', { name: t('newPageDialog.cancel') }))
    await user.click(screen.getByRole('button', { name: 'Opener' }))
    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  it('a title asked for comes first, and making a page forgets the one typed', async () => {
    const { user, view, input } = await openDialog()
    await user.type(input, 'Garden')
    await user.keyboard('{Escape}')
    view.unmount()

    const asked = await openDialog({ initialTitle: 'Projects/' })
    expect(asked.input).toHaveValue('Projects/')
    await asked.user.type(asked.input, 'Alpha{Enter}')
    await settleSearch()
    asked.view.unmount()

    expect((await openDialog()).input).toHaveValue('')
  })

  it('a newer keystroke cancels the pending search', async () => {
    const { input } = await openDialog()

    fireEvent.change(input, { target: { value: 'Meet' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    fireEvent.change(input, { target: { value: 'Proj' } })
    await settleSearch()

    const searched = mockedInvoke.mock.calls
      .filter(([cmd]) => cmd === 'search_blocks')
      .map(([, args]) => (args as { query: string }).query)
    expect(searched).toEqual(['proj'])
  })
})

// On a phone the dialog is a bottom sheet (`useDialogOrSheet`), with
// the same form.
describe('NewPageDialog on a phone', () => {
  const desktopWidth = window.innerWidth
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
  })
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth })
  })

  it('opens as a sheet with the title field focused', async () => {
    const { view, dialog, input } = await openDialog()

    expect(dialog).toHaveAttribute('data-slot', 'sheet-content')
    expect(dialog).toHaveAttribute('data-testid', 'new-page-dialog')
    expect(input).toHaveFocus()
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()
  })

  it('Enter creates the page and opens it', async () => {
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })

    await user.type(input, 'Phone page{Enter}')
    await settleSearch()

    expect((await spacePageTitles()).filter((title) => title === 'Phone page')).toHaveLength(1)
    expect(onOpenPage).toHaveBeenCalledWith(expect.any(String), 'Phone page', undefined)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the error and stays open when the create IPC rejects', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'create_page_in_space') throw new Error('disk full')
      return dispatch(cmd, args)
    })
    const { user, input } = await openDialog()

    await user.type(input, 'Doomed page')
    await user.click(createButton())
    await settleSearch()

    expect(screen.getByRole('alert')).toHaveTextContent(
      t('pageBrowser.createFailed', { error: 'disk full' }),
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

// The seed's Personal space has one template, `Meeting Notes Template`; Work has none.
describe('NewPageDialog, started from a template', () => {
  const inSpace = { kind: 'active', space_id: SPACE } as const
  const startFrom = (): HTMLSelectElement | null =>
    screen.queryByRole<HTMLSelectElement>('combobox', { name: t('newPageDialog.startFrom') })
  const offered = (): string[] =>
    Array.from(startFrom()?.options ?? []).map((option) => option.textContent)

  async function addBlock(parentId: string, content: string): Promise<BlockRow> {
    return unwrap(await commands.createBlock('content', content, parentId, null, inSpace, null))
  }

  /** `Trip`: a heading naming the page, a task with a due date, and a line under the task. */
  async function addTripTemplate(taskText = 'Book the train', title = 'Trip'): Promise<string> {
    const id = unwrap(await commands.createPageInSpace(null, title, SPACE))
    unwrap(
      await commands.setProperty(id, 'template', {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    await addBlock(id, '# <% page title %>')
    const task = await addBlock(id, taskText)
    unwrap(await commands.setTodoState(task.id, 'TODO', null))
    unwrap(await commands.setDueDate(task.id, '2027-03-01'))
    await addBlock(task.id, 'Window seat')
    return id
  }

  /** The page's lines in order: text, task state, due date, and how many lines stand over it. */
  async function linesOf(pageId: string): Promise<unknown[]> {
    const { blocks } = unwrap(await commands.loadPageSubtree(pageId, inSpace))
    const under = (parentId: string, depth: number): unknown[] =>
      blocks
        .filter((block) => block.parent_id === parentId)
        .toSorted((x, y) => (x.position ?? 0) - (y.position ?? 0))
        .flatMap((block) => {
          const line: unknown = [block.content, block.todo_state, block.due_date, depth]
          return [line].concat(under(block.id, depth + 1))
        })
    return under(pageId, 0)
  }

  async function pageTitled(title: string): Promise<string> {
    const pages = unwrap(await commands.listAllPagesInSpace(inSpace, null))
    const found = pages.filter((page) => page.content === title)
    expect(found).toHaveLength(1)
    return found[0]?.id ?? ''
  }

  it('has no row in a space without templates', async () => {
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    await openDialog()
    await settleSearch()

    expect(startFrom()).toBeNull()
  })

  it('offers an empty page, chosen, then the templates by name', async () => {
    await addTripTemplate(undefined, 'Trip')
    await addTripTemplate(undefined, 'Client')
    const { view } = await openDialog()
    await settleSearch()

    expect(startFrom()).toHaveDisplayValue(t('newPageDialog.emptyPage'))
    expect(offered()).toEqual([
      t('newPageDialog.emptyPage'),
      'Client',
      'Meeting Notes Template',
      'Trip',
    ])
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()
  })

  it('makes an empty page while Empty page is chosen', async () => {
    const { user, input } = await openDialog()
    await settleSearch()
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    expect(await linesOf(await pageTitled('Lisbon'))).toEqual([])
  })

  it('makes the page with the lines of the chosen template, before it opens', async () => {
    const template = await addTripTemplate()
    const templateLines = await linesOf(template)
    let linesWhenOpened: Promise<unknown[]> = Promise.resolve([])
    const onOpenPage = vi.fn((pageId: string) => {
      linesWhenOpened = linesOf(pageId)
    })
    const { user, input } = await openDialog({ onOpenPage })
    await settleSearch()

    await user.selectOptions(startFrom() as HTMLElement, 'Trip')
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    const lines = [
      ['# Lisbon', null, null, 0],
      ['Book the train', 'TODO', '2027-03-01', 0],
      ['Window seat', null, null, 1],
    ]
    expect(await linesWhenOpened).toEqual(lines)
    // No `{{cursor}}` in the template: the caret goes to the first line, as on every new page.
    const lisbon = await pageTitled('Lisbon')
    const { blocks } = unwrap(await commands.loadPageSubtree(lisbon, inSpace))
    const first = blocks.find((block) => block.content === '# Lisbon')
    expect(first).toBeDefined()
    expect(onOpenPage.mock.calls).toEqual([[lisbon, 'Lisbon', first?.id]])
    expect(await linesOf(template)).toEqual(templateLines)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('opens the page at the {{cursor}} of the template', async () => {
    await addTripTemplate('Book {{cursor}}')
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    await settleSearch()

    await user.selectOptions(startFrom() as HTMLElement, 'Trip')
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    const pageId = await pageTitled('Lisbon')
    const { blocks } = unwrap(await commands.loadPageSubtree(pageId, inSpace))
    const caret = blocks.find((block) => block.content === 'Book ')
    expect(caret).toBeDefined()
    expect(onOpenPage.mock.calls).toEqual([[pageId, 'Lisbon', caret?.id]])
  })

  it('opens a day made by typing its date at the {{cursor}} of the journal template', async () => {
    const template = unwrap(await commands.createPageInSpace(null, 'Day', SPACE))
    unwrap(await commands.setProperty(template, 'journal-template', { value_text: 'true' }))
    await addBlock(template, '# Plan')
    await addBlock(template, 'Slept {{cursor}}')
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })

    await user.type(input, '2031-05-06{Enter}')
    await settleSearch()

    const pageId = await pageTitled('2031-05-06')
    const { blocks } = unwrap(await commands.loadPageSubtree(pageId, inSpace))
    const caret = blocks.find((block) => block.content?.startsWith('Slept'))
    expect(caret).toBeDefined()
    expect(onOpenPage.mock.calls).toEqual([[pageId, '2031-05-06', caret?.id]])
  })

  it('names the page in its lines as it was created, not as it was typed', async () => {
    unwrap(await commands.createPageInSpace(null, 'Untitled', SPACE))
    await addTripTemplate()
    const { user, input } = await openDialog()
    await settleSearch()

    await user.selectOptions(startFrom() as HTMLElement, 'Trip')
    await user.type(input, '{Enter}')
    await settleSearch()

    expect((await linesOf(await pageTitled('Untitled 2')))[0]).toEqual([
      '# Untitled 2',
      null,
      null,
      0,
    ])
  })

  it('one undo takes the lines away and leaves the page', async () => {
    await addTripTemplate()
    const { user, input } = await openDialog()
    await settleSearch()
    await user.selectOptions(startFrom() as HTMLElement, 'Trip')
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()
    const pageId = await pageTitled('Lisbon')
    expect(await linesOf(pageId)).toHaveLength(3)
    // One step that names what it wrote: without the names the undo guesses by time.
    const steps = useUndoStore.getState().pages.get(pageId)?.undoStack ?? []
    expect(steps.map((step) => (step.refs ?? []).length > 0)).toEqual([true])

    await useUndoStore.getState().undo(pageId)

    expect(await linesOf(pageId)).toEqual([])
    expect(await pageTitled('Lisbon')).toBe(pageId)
  })

  it('is off while the title is the title of a page', async () => {
    const { user, view, input } = await openDialog()
    await settleSearch()
    expect(startFrom()).toBeEnabled()

    await user.type(input, 'Meetings')
    await settleSearch()

    expect(startFrom()).toBeDisabled()
    expect(await axe(view.container.ownerDocument.body)).toHaveNoViolations()
  })

  // The dialog's own check can miss the page (the search failed, or the page
  // came after it); the create then answers with the page that was there.
  it('puts nothing into a page that was there before', async () => {
    const before = await linesOf(SEED_IDS.PAGE_MEETINGS)
    expect(before.length).toBeGreaterThan(0)
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          search_blocks: () => Promise.reject(new Error('search down')),
          list_all_pages_in_space: () => Promise.reject(new Error('search down')),
        },
        { fallback: async (cmd, args) => dispatch(cmd, args) },
      ),
    )
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    await settleSearch()
    await user.selectOptions(startFrom() as HTMLElement, 'Meeting Notes Template')
    await user.type(input, 'Meetings{Enter}')
    await settleSearch()

    expect(onOpenPage.mock.calls).toEqual([[SEED_IDS.PAGE_MEETINGS, 'Meetings', undefined]])
    expect(await linesOf(SEED_IDS.PAGE_MEETINGS)).toEqual(before)
  })

  it('opens the page empty and says so when the lines cannot be put in', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { create_blocks_batch: () => Promise.reject(new Error('disk full')) },
        { fallback: async (cmd, args) => dispatch(cmd, args) },
      ),
    )
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    await settleSearch()
    await user.selectOptions(startFrom() as HTMLElement, 'Meeting Notes Template')
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    const pageId = await pageTitled('Lisbon')
    expect(onOpenPage.mock.calls).toEqual([[pageId, 'Lisbon', undefined]])
    expect(await linesOf(pageId)).toEqual([])
    expect(vi.mocked(toast.error).mock.calls.map(([message]) => message)).toEqual([
      t('slash.templateInsertFailed'),
    ])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a second Enter while the lines are put in makes nothing more', async () => {
    let putIn: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      putIn = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {},
        {
          fallback: async (cmd, args) => {
            if (cmd === 'create_blocks_batch') await held
            return dispatch(cmd, args)
          },
        },
      ),
    )
    const onOpenPage = vi.fn()
    const { user, input } = await openDialog({ onOpenPage })
    await settleSearch()
    await user.selectOptions(startFrom() as HTMLElement, 'Meeting Notes Template')
    const before = await spacePageTitles()
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    expect(createButton()).toBeDisabled()
    // The form submits on Enter whether or not its button is off.
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await settleSearch()
    expect(onOpenPage).not.toHaveBeenCalled()
    // Taken as a new submit it would find the page just made and call it a duplicate.
    expect(queryDialogStatus()).toBeNull()
    await act(async () => {
      putIn()
    })
    await settleSearch()

    expect(onOpenPage).toHaveBeenCalledTimes(1)
    expect(await spacePageTitles()).toHaveLength(before.length + 1)
    expect(await linesOf(await pageTitled('Lisbon'))).toHaveLength(3)
  })

  type Templates = PageResponse<BlockRow>

  /** Has `answer` stand between the templates of `spaceId` and the window. */
  function answerTemplatesOf(
    spaceId: string,
    answer: (real: () => Templates) => Promise<Templates>,
  ): void {
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          query_by_property: (args) => {
            const real = () => dispatch('query_by_property', args) as Templates
            return JSON.stringify(args).includes(spaceId) ? answer(real) : real()
          },
        },
        { fallback: async (cmd, args) => dispatch(cmd, args) },
      ),
    )
  }

  it('drops the templates of the space before when those of the new one cannot be read', async () => {
    answerTemplatesOf(SEED_IDS.SPACE_WORK, () => Promise.reject(new Error('db locked')))
    await openDialog()
    await settleSearch()
    expect(startFrom()).toBeInTheDocument()

    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })
    await settleSearch()
    expect(startFrom()).toBeNull()
  })

  it('ignores the templates of the space before when they come late', async () => {
    let answerLate = (): void => {}
    let late: Templates | undefined
    answerTemplatesOf(
      SPACE,
      (real) =>
        new Promise((resolve) => {
          answerLate = () => {
            late = real()
            resolve(late)
          }
        }),
    )
    await openDialog()
    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })
    await settleSearch()

    await act(async () => {
      answerLate()
    })
    await settleSearch()
    expect(late?.items).toHaveLength(1)
    expect(startFrom()).toBeNull()
  })

  it('offers the templates of the space the page is made in, after a change of space', async () => {
    const { user, input } = await openDialog()
    await settleSearch()
    await user.selectOptions(startFrom() as HTMLElement, 'Meeting Notes Template')

    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })
    await settleSearch()
    expect(startFrom()).toBeNull()
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()

    const work = { kind: 'active', space_id: SEED_IDS.SPACE_WORK } as const
    const made = unwrap(await commands.listAllPagesInSpace(work, null)).find(
      (page) => page.content === 'Lisbon',
    )
    expect(made).toBeDefined()
    expect(unwrap(await commands.loadPageSubtree(made?.id ?? '', work)).blocks).toEqual([])
  })

  it('still creates pages when the templates cannot be read', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { query_by_property: () => Promise.reject(new Error('disk gone')) },
        { fallback: async (cmd, args) => dispatch(cmd, args) },
      ),
    )
    const { user, input } = await openDialog()
    await settleSearch()

    expect(startFrom()).toBeNull()
    await user.type(input, 'Lisbon{Enter}')
    await settleSearch()
    expect(await linesOf(await pageTitled('Lisbon'))).toEqual([])
  })
})

describe('NewPageDialog and the [[ picker', () => {
  // Both call `matchPages`; the dialog lists the picker's pages (minus the
  // create item and the page that already carries the name), at most five.
  // Both start warm, as in real use: the picker's cache is filled by the empty
  // query `[[` opens with, and the dialog fills its own on open. FTS folds
  // case but not accents, so only the cache finds "Café plans" for "cafe plans".
  beforeEach(async () => {
    await dispatch('create_page_in_space', {
      parentId: null,
      content: 'Café plans',
      spaceId: SPACE,
    })
  })

  it.each(['me', 'Meeting', 'proj', 'gs', 'notes', 'cafe plans'])(
    'list the same pages for %j',
    async (query) => {
      const { result } = renderHook(() => useBlockResolve())
      let pickerItems: Awaited<ReturnType<typeof result.current.searchPages>> = []
      await act(async () => {
        await result.current.searchPages('')
        pickerItems = await result.current.searchPages(query)
      })

      const onOpenPage = vi.fn()
      const { user, input } = await openDialog({ onOpenPage })
      fireEvent.change(input, { target: { value: query } })
      await settleSearch()
      const listed = similarIds()
      // The page that already carries the name is offered as Open it, not listed.
      if (queryDialogStatus() !== null) {
        await user.click(screen.getByRole('button', { name: t('newPageDialog.openExisting') }))
      }
      const existingId = onOpenPage.mock.calls[0]?.[0] as string | undefined

      const pickerPages = pickerItems.filter((item) => !item.isCreate).map((item) => item.id)
      expect(pickerPages.length).toBeGreaterThan(0)
      expect(listed).toEqual(pickerPages.filter((id) => id !== existingId).slice(0, 5))
    },
  )
})
