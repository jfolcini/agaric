/**
 * Tests for WelcomeModal: when it shows, what each of its buttons does, the
 * example page it makes, the caret it gives back, and a11y.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { type CommandReturns, deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { WelcomeModal } from '@/components/pages/WelcomeModal'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { getTodayString } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { nameKey } from '@/lib/name-tokens'
import { WELCOME_CLOSED_EVENT } from '@/lib/onboarding'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { useBlockStore } from '@/stores/blocks'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: vi.fn(() => false),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseIsMobile = vi.mocked(useIsMobile)
const mockedUseIsTouch = vi.mocked(useIsTouch)

/** No-op boot function to prevent side-effects. */
const noopBoot = vi.fn(async () => {})

/** Stands in for the real tabs-store navigation so the success path is observable. */
const navigateToPageSpy = vi.fn()

interface FakeBlock {
  id: string
  block_type: string
  content: string
  parent_id: string | null
  todo_state: string | null
  due_date: string | null
}

/**
 * A stateful fake of the commands the example page is made with, so a second
 * attempt reads back what the first one left. `failWrite: n` rejects the n-th
 * write; `writes` counts them.
 */
function installExampleIpc({ failWrite }: { failWrite?: number } = {}) {
  const blocks: FakeBlock[] = []
  const vault = { blocks, writes: 0 }
  const add = (block_type: string, content: string, parent_id: string | null = null): FakeBlock => {
    const block = {
      id: `ID${blocks.length + 1}`,
      block_type,
      content,
      parent_id,
      todo_state: null,
      due_date: null,
    }
    blocks.push(block)
    return block
  }
  const named = (type: string, name: string) =>
    blocks.find((b) => b.block_type === type && nameKey(b.content) === nameKey(name))
  const byId = (id: string) => blocks.find((b) => b.id === id) as FakeBlock
  const under = (id: string): FakeBlock[] =>
    blocks.flatMap((b) => (b.parent_id === id ? [b].concat(under(b.id)) : []))
  type Args = Record<string, string>
  const reads: Record<string, (args: Args) => unknown> = {
    resolve_page_title: ({ title = '' }) => {
      const page = named('page', title)
      return { title: page?.content ?? title, page_id: page?.id ?? null }
    },
    get_journal_page_by_date: ({ date = '' }) => named('page', date) ?? null,
    load_page_subtree: ({ rootBlockId = '' }) => ({
      blocks: structuredClone(under(rootBlockId)),
      truncated: false,
    }),
  }
  const writes: Record<string, (args: Args) => unknown> = {
    create_page_in_space: ({ content = '' }) => (named('page', content) ?? add('page', content)).id,
    create_block: ({ blockType = '', content = '', parentId = null }) => ({
      ...((blockType === 'tag' && named('tag', content)) || add(blockType, content, parentId)),
    }),
    set_todo_state: ({ blockId = '', state = null }) =>
      Object.assign(byId(blockId), { todo_state: state }),
    set_due_date: ({ blockId = '', date = null }) =>
      Object.assign(byId(blockId), { due_date: date }),
  }
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const write = writes[cmd]
    if (!write) return cmd in reads ? reads[cmd]?.(args as Args) : {}
    vault.writes += 1
    if (vault.writes === failWrite) throw new Error('database is locked')
    return write(args as Args)
  })
  return { vault, add }
}

const MARKS: Record<string, string> = { page: '', content: '', tag: '#' }

/** The vault as an outline: titles, lines, tasks and dates, with ids spelled as names. */
function outline(blocks: readonly FakeBlock[]): string[] {
  const spell = (text: string) =>
    text.replace(/ID\d+/g, (id) => blocks.find((b) => b.id === id)?.content ?? id)
  const lines = (parent: string | null, indent: string): string[] =>
    blocks.flatMap((b) => {
      if (b.parent_id !== parent) return []
      const text = `${indent}${MARKS[b.block_type]}${spell(b.content)}`
      const line = [text, b.todo_state, b.due_date].filter((part) => part !== null).join(' | ')
      return [line, ...lines(b.id, `${indent}  `)]
    })
  return lines(null, '')
}

const EXAMPLE = 'Look around an example page'
const exampleRow = () => screen.getByRole('button', { name: new RegExp(EXAMPLE) })

const exampleOutline = (today: string, touch = false): string[] => [
  'Ideas',
  '  Lines that link here are listed below.',
  '#example',
  'Start here',
  '  This line is a block. Press Enter for another one.',
  '  Tick this box. | TODO',
  `  This one is due today. ${touch ? 'Tap' : 'Click'} the date to change it. | TODO | ${today}`,
  '  Lines can sit under other lines.',
  touch
    ? '    Swipe left to move this line out, right to move it back in.'
    : '    Shift+Tab moves this line out, Tab moves it back in.',
  '  On a new line, type / to add anything: a heading, a table, a photo.',
  '  This is a link: [[Ideas]]. Type [[ to make your own.',
  '  Tags gather lines from everywhere: #[example].',
  touch
    ? "  Deleted something? Undo is in the toolbar's ⋯, and the Trash keeps it too."
    : '  Deleted something? Undo brings it back, and the Trash keeps it too.',
  '  Done? Move this page and Ideas to the Trash, each from its ⋮ menu.',
]

afterEach(() => {
  // What is typed as the welcome closes is kept for some seconds, until a press of the pointer.
  fireEvent.pointerDown(document.body)
})

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  installExampleIpc()
  // Default to the desktop path so existing test bodies keep their semantics.
  mockedUseIsMobile.mockReturnValue(false)
  mockedUseIsTouch.mockReturnValue(false)
  useNavigationStore.setState({ currentView: 'journal', pendingSettingsTab: null })
  useJournalStore.setState({ mode: 'daily', currentDate: new Date() })
  useBootStore.setState({ state: 'ready', error: null, boot: noopBoot })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  // The example page is opened through the tabs store. Stub
  // the store action so the assertion is direct and the real cross-store
  // navigation cascade stays out of these component tests.
  useTabsStore.setState({ navigateToPage: navigateToPageSpy })
})

/** What the dialog offers, but for its close button. */
const actions = () =>
  screen
    .getAllByRole('button')
    .filter((button) => !button.matches('[data-slot$="-close"]'))
    .map((button) => button.textContent)

describe('WelcomeModal', () => {
  it('shows when localStorage has no onboarding flag', () => {
    render(<WelcomeModal />)

    expect(screen.getByText('Welcome to Agaric')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Notes, a daily journal and tasks in one place. Everything stays on your devices.',
      ),
    ).toBeInTheDocument()
  })

  it('opens on the logo and title, then Start writing and the three rows', () => {
    render(<WelcomeModal />)

    const logo = screen.getByTestId('welcome-modal').querySelector('img[src="/agaric.svg"]')
    expect(
      (logo as Node).compareDocumentPosition(screen.getByText('Welcome to Agaric')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(actions()).toEqual([
      'Start writing',
      'Look around an example pageLinks, tags and tasks you can try out.',
      'Bring in my notesFrom Obsidian, Logseq, Notion, Evernote, Joplin or Markdown files.',
      'Connect my other deviceKeep both in step.',
    ])
  })

  // Enter on open must trigger the primary action, not a row.
  it('opens with focus on the primary Start writing button', () => {
    render(<WelcomeModal />)

    expect(screen.getByRole('button', { name: 'Start writing' })).toHaveFocus()
  })

  it('opens with focus on the primary Start writing button in the phone sheet', () => {
    mockedUseIsMobile.mockReturnValue(true)
    render(<WelcomeModal />)

    expect(screen.getByRole('button', { name: 'Start writing' })).toHaveFocus()
  })

  it('does NOT show when onboarding flag is set', () => {
    localStorage.setItem('agaric-onboarding-done', 'true')

    render(<WelcomeModal />)

    expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
  })

  it('"Start writing" dismisses and sets localStorage', async () => {
    const user = userEvent.setup()
    render(<WelcomeModal />)

    const getStartedBtn = screen.getByRole('button', { name: 'Start writing' })
    await user.click(getStartedBtn)

    expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
    expect(localStorage.getItem('agaric-onboarding-done')).toBe('true')
  })

  describe('the caret, given back on close', () => {
    /** A page shown behind the welcome, holding block `B1`. */
    function renderOverPage() {
      const view = render(
        <PageBlockStoreProvider pageId="PAGE_1">
          <WelcomeModal />
        </PageBlockStoreProvider>,
      )
      getPageStore('PAGE_1')?.setState({
        blocksById: new Map([['B1', makeBlock({ id: 'B1', parent_id: 'PAGE_1' })]]),
      })
      return view
    }

    /** The dialog taking the focus closes the block's editor. */
    const dialogTookFocus = () => useBlockStore.setState({ focusedBlockId: null })

    beforeEach(() => {
      useBlockStore.setState({ focusedBlockId: null })
    })

    it('returns it to the block that had it as the welcome opened', async () => {
      useBlockStore.setState({ focusedBlockId: 'B1' })
      renderOverPage()
      dialogTookFocus()

      await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

      await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('B1'))
    })

    it('returns it to a block that took it behind the welcome', async () => {
      renderOverPage()
      useBlockStore.setState({ focusedBlockId: 'B1' })
      dialogTookFocus()

      await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

      await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('B1'))
    })

    it('puts the focus in an editor that opened behind the welcome and never got it', async () => {
      renderOverPage()
      const rows = document.createElement('div')
      rows.innerHTML = ['OTHER', 'B1']
        .map(
          (id) =>
            `<div data-testid="block-editor" data-block-id="${id}"><div contenteditable="true" tabindex="0"></div></div>`,
        )
        .join('')
      document.body.append(rows)
      onTestFinished(() => rows.remove())
      useBlockStore.setState({ focusedBlockId: 'B1' })

      await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

      await waitFor(() =>
        expect(rows.querySelector('[data-block-id="B1"] [contenteditable]')).toHaveFocus(),
      )
    })

    it('leaves it alone when no page on screen holds that block', async () => {
      useBlockStore.setState({ focusedBlockId: 'GONE' })
      renderOverPage()
      dialogTookFocus()

      await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

      await waitFor(() => expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument())
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })
  })

  describe('the letters typed as it closes', () => {
    /** Whether the app keeps the letter pressed next. */
    const keepsLetter = () =>
      !fireEvent.keyDown(document.activeElement ?? document.body, { key: 'D' })

    const pressEscape = () =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    // `fireEvent` only: `userEvent` waits for the timer that gives the caret back.
    it.each([
      ['Escape', pressEscape],
      [
        'Start writing',
        () => fireEvent.click(screen.getByRole('button', { name: 'Start writing' })),
      ],
      ['the close-all key', () => fireEvent(window, new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))],
    ])('are kept from the very next one on: %s', (_how, close) => {
      render(<WelcomeModal />)
      expect(keepsLetter()).toBe(false)

      close()

      expect(keepsLetter()).toBe(true)
    })

    it('are kept on while the journal has yet to make its first line', async () => {
      render(<WelcomeModal />)

      pressEscape()
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

      expect(keepsLetter()).toBe(true)
    })

    /** The journal behind the welcome holds a line, which had no caret. */
    function renderOverWrittenDay() {
      useBlockStore.setState({ focusedBlockId: null })
      render(
        <PageBlockStoreProvider pageId="TODAY">
          <WelcomeModal />
        </PageBlockStoreProvider>,
      )
      getPageStore('TODAY')?.setState({
        blocksById: new Map([['B1', makeBlock({ id: 'B1', parent_id: 'TODAY' })]]),
      })
    }

    it('are the app’s again where the journal’s lines are there and none had the caret', async () => {
      renderOverWrittenDay()

      pressEscape()
      expect(keepsLetter()).toBe(true)

      await waitFor(() => expect(keepsLetter()).toBe(false), { timeout: 1000 })
    })

    it('are kept on while Start writing looks for the last of today’s lines', async () => {
      renderOverWrittenDay()

      fireEvent.click(screen.getByRole('button', { name: 'Start writing' }))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

      expect(keepsLetter()).toBe(true)
    })

    it('are the app’s again in a week, whose days get no line by themselves', async () => {
      useJournalStore.setState({ mode: 'weekly' })
      render(<WelcomeModal />)

      pressEscape()

      await waitFor(() => expect(keepsLetter()).toBe(false), { timeout: 1000 })
    })

    it('stay the app’s when the close leads to Settings', () => {
      render(<WelcomeModal />)

      fireEvent.click(screen.getByRole('button', { name: /^Bring in my notes/ }))

      expect(keepsLetter()).toBe(false)
    })

    it('are the app’s again where the view it leaves has no line', async () => {
      useNavigationStore.setState({ currentView: 'settings' })
      render(<WelcomeModal />)

      pressEscape()
      expect(keepsLetter()).toBe(true)

      // Long before the keeping ends by itself.
      await waitFor(() => expect(keepsLetter()).toBe(false), { timeout: 1000 })
    })
  })

  it('"Start writing" goes to today’s page, wherever the welcome was opened', async () => {
    useNavigationStore.setState({ currentView: 'settings' })
    useJournalStore.setState({ mode: 'agenda', currentDate: new Date(2020, 0, 1) })
    render(<WelcomeModal />)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

    expect(useNavigationStore.getState().currentView).toBe('journal')
    const { mode, currentDate } = useJournalStore.getState()
    expect(mode).toBe('daily')
    expect(currentDate.toDateString()).toBe(new Date().toDateString())
  })

  it('"Start writing" puts the caret in the last line of today, not in one under it', async () => {
    const { add } = installExampleIpc()
    const today = add('page', getTodayString())
    add('content', 'First', today.id)
    const last = add('content', 'Last', today.id)
    add('content', 'Under it', last.id)
    useBlockStore.setState({ focusedBlockId: null })
    render(<WelcomeModal />)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe(last.id))
  })

  it.each([
    [
      'a line alone that was written and left',
      (line: string) => {
        useBlockStore.getState().setFocused(line)
        useBlockStore.getState().setFocused(null)
      },
    ],
    [
      'the caret out of a journal that was left',
      () => useNavigationStore.getState().setView('pages'),
    ],
  ])('"Start writing" leaves %s before today was read', async (_what, meanwhile) => {
    const { add } = installExampleIpc()
    const today = add('page', getTodayString())
    const line = add('content', 'Line', today.id)
    const lines = deferred<CommandReturns['load_page_subtree']>()
    const answer = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd, args) =>
      cmd === 'load_page_subtree' ? await lines.promise : await answer?.(cmd, args),
    )
    useBlockStore.setState({ focusedBlockId: null })
    render(<WelcomeModal />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('load_page_subtree', expect.anything()),
    )

    meanwhile(line.id)
    lines.resolve({ blocks: [makeBlockRow({ ...line })], total: 1, truncated: false })
    await act(async () => {})

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('leaves the focus in a sheet that opened as the welcome closed (#7665)', async () => {
    const { add } = installExampleIpc()
    const today = add('page', getTodayString())
    const line = add('content', 'Line', today.id)
    const sheet = document.createElement('div')
    sheet.setAttribute('role', 'dialog')
    const openSheet = () => document.body.append(sheet)
    window.addEventListener(WELCOME_CLOSED_EVENT, openSheet)
    onTestFinished(() => {
      window.removeEventListener(WELCOME_CLOSED_EVENT, openSheet)
      sheet.remove()
    })
    useBlockStore.setState({ focusedBlockId: line.id })
    render(
      <PageBlockStoreProvider pageId={today.id}>
        <WelcomeModal />
      </PageBlockStoreProvider>,
    )
    getPageStore(today.id)?.setState({ blocksById: new Map([[line.id, makeBlock(line)]]) })
    useBlockStore.setState({ focusedBlockId: null })

    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))
    await waitFor(() => expect(sheet).toBeInTheDocument())
    // The dialog gives the focus back in a timer of its own.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it.each([
    ['has no page yet', () => {}],
    ['has a page with no line', () => installExampleIpc().add('page', getTodayString())],
    ['is in no space yet', () => useSpaceStore.setState({ currentSpaceId: null })],
  ])('"Start writing" leaves today to the journal where it %s', async (_, arrange) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    useBlockStore.setState({ focusedBlockId: null })
    arrange()
    render(<WelcomeModal />)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))
    await act(async () => {})

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('"Start writing" still closes the welcome when today cannot be read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        get_journal_page_by_date: () => Promise.reject(new Error('database is locked')),
      }),
    )
    render(<WelcomeModal />)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Start writing' }))

    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
  })

  describe('the example page', () => {
    it.each([
      ['a mouse', false],
      ['touch', true],
    ])(
      'makes Start here, Ideas and the tag with the words for %s, and opens it',
      async (_, touch) => {
        mockedUseIsTouch.mockReturnValue(touch)
        const { vault } = installExampleIpc()
        render(<WelcomeModal />)

        await userEvent.setup().click(exampleRow())

        await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
        expect(outline(vault.blocks)).toEqual(exampleOutline(getTodayString(), touch))
        const page = vault.blocks.find((b) => b.content === 'Start here')
        expect(navigateToPageSpy).toHaveBeenCalledWith(page?.id, 'Start here')
        expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
        expect(localStorage.getItem('agaric-onboarding-done')).toBe('true')
        expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
      },
    )

    // 2 pages, the line of Ideas, the tag, 10 lines, 2 tasks and a date.
    it.each(Array.from({ length: 17 }, (_, i) => i + 1))(
      'finishes the page on Retry when write %i of 17 failed',
      async (failWrite) => {
        const { vault } = installExampleIpc({ failWrite })
        render(<WelcomeModal />)
        await userEvent.setup().click(exampleRow())

        await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
        expect(vault.writes).toBe(failWrite)
        expect(screen.getByText('Welcome to Agaric')).toBeInTheDocument()
        expect(localStorage.getItem('agaric-onboarding-done')).toBeNull()

        const [message, options] = vi.mocked(toast.error).mock.calls[0] ?? []
        expect(message).toBe('Failed to create the example page')
        const { action } = options as { action: { label: string; onClick: () => void } }
        expect(action.label).toBe('Retry')
        act(() => action.onClick())

        await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
        expect(outline(vault.blocks)).toEqual(exampleOutline(getTodayString()))
      },
    )

    it('writes nothing the 18th time: the list of failing writes above is whole', async () => {
      const { vault } = installExampleIpc()
      render(<WelcomeModal />)
      await userEvent.setup().click(exampleRow())
      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      expect(vault.writes).toBe(17)
    })

    it('opens the page that is there as its owner left it, made with either wording', async () => {
      const { vault } = installExampleIpc()
      const user = userEvent.setup()
      const first = render(<WelcomeModal />)
      await user.click(exampleRow())
      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      first.unmount()

      const line = (text: string) =>
        vault.blocks.find((b) => b.content.startsWith(text)) as FakeBlock
      line('Tick').todo_state = 'DONE'
      line('This one is due').due_date = null
      line('This is a link').content = 'My own link'
      const left = structuredClone(vault.blocks)

      // Asked for again, on a phone this time.
      localStorage.clear()
      mockedUseIsTouch.mockReturnValue(true)
      render(<WelcomeModal />)
      await user.click(exampleRow())

      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(2))
      expect(navigateToPageSpy.mock.calls[1]).toEqual(navigateToPageSpy.mock.calls[0])
      expect(vault.blocks).toEqual(left)
    })

    it('keeps the state and date its owner gave the last line that is left', async () => {
      const { vault } = installExampleIpc()
      const user = userEvent.setup()
      const first = render(<WelcomeModal />)
      await user.click(exampleRow())
      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      first.unmount()

      const due = vault.blocks.findIndex((b) => b.due_date !== null)
      Object.assign(vault.blocks[due] as FakeBlock, { todo_state: 'DONE', due_date: '2020-01-01' })
      vault.blocks.length = due + 1

      localStorage.clear()
      render(<WelcomeModal />)
      await user.click(exampleRow())
      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(2))
      expect(vault.blocks[due]).toMatchObject({ todo_state: 'DONE', due_date: '2020-01-01' })
      expect(vault.blocks.at(-1)?.content).toBe(
        'Done? Move this page and Ideas to the Trash, each from its ⋮ menu.',
      )
    })

    it('finishes on a desktop the page a phone left at a line of its own wording', async () => {
      // The 11th write makes the line after the one due today.
      const { vault } = installExampleIpc({ failWrite: 11 })
      mockedUseIsTouch.mockReturnValue(true)
      const phone = render(<WelcomeModal />)
      await userEvent.setup().click(exampleRow())
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
      expect(vault.blocks.at(-1)?.content).toBe('This one is due today. Tap the date to change it.')
      phone.unmount()

      mockedUseIsTouch.mockReturnValue(false)
      render(<WelcomeModal />)
      await userEvent.setup().click(exampleRow())

      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      expect(outline(vault.blocks)).toEqual(
        exampleOutline(getTodayString()).map((line) => line.replace('Click', 'Tap')),
      )
    })

    it('uses the page Ideas and the tag the space already has, and leaves them alone', async () => {
      const { vault, add } = installExampleIpc()
      const ideas = add('page', 'ideas')
      add('content', 'A boat', ideas.id)
      add('tag', 'Example')
      render(<WelcomeModal />)

      await userEvent.setup().click(exampleRow())

      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      const lines = outline(vault.blocks)
      expect(lines.slice(0, 4)).toEqual(['ideas', '  A boat', '#Example', 'Start here'])
      expect(lines).toContain('  This is a link: [[ideas]]. Type [[ to make your own.')
      expect(lines).toContain('  Tags gather lines from everywhere: #[Example].')
    })

    it('tells the pickers about each page and the tag it made, and not about a page it reused', async () => {
      const { add } = installExampleIpc()
      add('page', 'Ideas')
      add('tag', 'Example')
      const changes: NameChange[] = []
      onTestFinished(subscribeToNameChanges((change) => changes.push(change)))
      render(<WelcomeModal />)

      await userEvent.setup().click(exampleRow())

      await waitFor(() => expect(navigateToPageSpy).toHaveBeenCalledTimes(1))
      expect(changes).toMatchObject([
        { kind: 'added', entity: 'tag', name: 'Example', spaceId: 'SPACE_TEST' },
        { kind: 'added', entity: 'page', name: 'Start here', spaceId: 'SPACE_TEST' },
      ])
    })

    it('says so when no space is active, and writes nothing', async () => {
      const { vault } = installExampleIpc()
      useSpaceStore.setState({ currentSpaceId: null })
      render(<WelcomeModal />)

      await userEvent.setup().click(exampleRow())

      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
      expect(vault.writes).toBe(0)
    })

    it('is busy while it is made', async () => {
      mockedInvoke.mockReturnValue(new Promise(() => {}))
      render(<WelcomeModal />)

      await userEvent.setup().click(exampleRow())

      expect(exampleRow()).toBeDisabled()
      expect(exampleRow()).toHaveAttribute('aria-busy', 'true')
      expect(exampleRow().querySelector('[data-slot="spinner"]')).not.toBeNull()
    })
  })

  it('does not show during boot loading state', () => {
    useBootStore.setState({ state: 'booting', error: null, boot: noopBoot })

    render(<WelcomeModal />)

    expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
  })

  it('does not show during boot error state', () => {
    useBootStore.setState({ state: 'error', error: 'Something broke', boot: noopBoot })

    render(<WelcomeModal />)

    expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
  })

  it('has no a11y violations when open', async () => {
    render(<WelcomeModal />)

    expect(await axe(screen.getByTestId('welcome-modal'))).toHaveNoViolations()
  })

  it('has no a11y violations when dismissed', async () => {
    localStorage.setItem('agaric-onboarding-done', 'true')

    const { container } = render(<WelcomeModal />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // An Android icon shortcut and the closeOverlays key dispatch a window
  // CustomEvent that WelcomeModal listens for.
  describe('closeOverlays event', () => {
    it('dispatching agaric:closeAllOverlays closes the modal', async () => {
      render(<WelcomeModal />)

      // Sanity: modal is open
      expect(screen.getByText('Welcome to Agaric')).toBeInTheDocument()

      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))

      await waitFor(() => {
        expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
      })
    })

    it('agaric:closeAllOverlays closes it for now: the next start shows it again (#7665)', async () => {
      const { unmount } = render(<WelcomeModal />)
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      await waitFor(() => {
        expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
      })
      unmount()

      render(<WelcomeModal />)
      expect(screen.getByText('Welcome to Agaric')).toBeInTheDocument()
    })

    it('Escape closes it for good, and says that it closed', async () => {
      const closed = vi.fn()
      window.addEventListener(WELCOME_CLOSED_EVENT, closed)
      onTestFinished(() => window.removeEventListener(WELCOME_CLOSED_EVENT, closed))
      const user = userEvent.setup()
      const { rerender, unmount } = render(<WelcomeModal />)
      expect(closed).not.toHaveBeenCalled()
      await user.keyboard('{Escape}')
      rerender(<WelcomeModal />)
      expect(closed).toHaveBeenCalledTimes(1)
      await waitFor(() => {
        expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
      })
      unmount()

      render(<WelcomeModal />)
      expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
    })

    it('does not throw when event fires while modal is already closed', () => {
      localStorage.setItem('agaric-onboarding-done', 'true')
      render(<WelcomeModal />)

      // Should be a no-op — no error, no extra writes
      expect(() => {
        window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      }).not.toThrow()
    })

    it('unsubscribes on unmount', async () => {
      const { unmount } = render(<WelcomeModal />)

      unmount()

      // After unmount the handler should not run. We cannot assert the
      // callback directly, but we can verify localStorage does not get
      // written by the now-detached listener.
      localStorage.removeItem('agaric-onboarding-done')
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      await Promise.resolve()
      expect(localStorage.getItem('agaric-onboarding-done')).toBeNull()
    })

    it('has no a11y violations after dismissal via close-all-overlays', async () => {
      const { container } = render(<WelcomeModal />)
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      await waitFor(() => {
        expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
      })

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ----------------------------------------------------------------------
  // Modal mounts under both desktop (Dialog) and mobile (Sheet)
  // paths via useDialogOrSheet('dialog'). We don't assert on Radix DOM
  // specifics — just that the title / body content / buttons are
  // accessible under both code paths.
  // ----------------------------------------------------------------------

  // The two things a newcomer came for: bringing notes in and pairing.
  describe('import and pairing actions', () => {
    it.each([
      ['Bring in my notes', 'data'],
      ['Connect my other device', 'sync'],
    ])('"%s" closes the modal and opens Settings on the %s tab', async (label, tab) => {
      const user = userEvent.setup()
      render(<WelcomeModal />)

      await user.click(screen.getByRole('button', { name: new RegExp(label) }))

      expect(screen.queryByText('Welcome to Agaric')).not.toBeInTheDocument()
      expect(localStorage.getItem('agaric-onboarding-done')).toBe('true')
      expect(useNavigationStore.getState().currentView).toBe('settings')
      expect(useNavigationStore.getState().pendingSettingsTab).toBe(tab)
    })
  })

  describe('on a touch phone', () => {
    beforeEach(() => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseIsTouch.mockReturnValue(true)
    })

    it('names no key the phone does not have', () => {
      render(<WelcomeModal />)

      const text = screen.getByTestId('welcome-modal').textContent
      expect(text).not.toMatch(/Press|Ctrl|key combination|Highlight/)
    })

    it('offers to connect to the computer', () => {
      render(<WelcomeModal />)

      expect(actions()[3]).toBe('Connect to my computerKeep both in step.')
    })
  })
})
