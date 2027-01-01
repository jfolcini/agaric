/**
 * DayPageEditor: the daily view's day page opens in page mode where a
 * page view would (the setting or the switch, within the cap), on touch too,
 * else in block mode with its Add block button; Ctrl+E switches it; and
 * a link into the day lands in either mode. Its title row works like a page's:
 * the date, the switch, the bookmark and the Page actions menu.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode, Ref } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { goToToday } from '@/hooks/go-to-today'

vi.mock('@/components/editor/BlockTree', () => ({
  BlockTree: (props: {
    parentId: string
    autoCreateFirstBlock?: boolean
    zoomOnMount: string | null
    onZoomChange: (blockId: string | null) => void
  }) => (
    <div
      data-testid="block-tree"
      data-parent-id={props.parentId}
      data-auto-create={String(!!props.autoCreateFirstBlock)}
      data-zoom-on-mount={props.zoomOnMount ?? ''}
    >
      <button type="button" onClick={() => props.onZoomChange('B0')}>
        Zoom in
      </button>
      <button type="button" onClick={() => props.onZoomChange(null)}>
        Zoom out
      </button>
    </div>
  ),
}))

// Page mode's slot: the editor itself is tested on its own.
const pageModeFlush = vi.fn(() => Promise.resolve(true))
const pageModeCursor = vi.fn((): { blockId: string; pos: number } | null => null)
const pageModeWriteAtEnd = vi.fn()
interface EditorHandle {
  flush: () => Promise<boolean>
  cursor: () => { blockId: string; pos: number } | null
  writeAtEnd: () => void
}
/** Whether page mode has its editor yet: it loads after its slot shows. */
let pageModeLoaded = true
vi.mock('@/editor/page-mode/PageModeSlot', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    loadPageMode: async () => {},
    PageModeSlot: (props: {
      pageId: string
      editorRef: Ref<EditorHandle | null>
      opening: { cursor: { blockId: string } | null } | null
      onOpenReferences: (blockId: string) => void
    }) => {
      useImperativeHandle<EditorHandle | null, EditorHandle | null>(
        props.editorRef,
        () =>
          pageModeLoaded
            ? { flush: pageModeFlush, cursor: pageModeCursor, writeAtEnd: pageModeWriteAtEnd }
            : null,
        [],
      )
      return (
        <div
          data-testid="page-mode"
          data-page-id={props.pageId}
          data-cursor={props.opening?.cursor?.blockId ?? ''}
        >
          <button type="button" onClick={() => props.onOpenReferences('B1')}>
            References of B1
          </button>
        </div>
      )
    },
  }
})

// The page's properties surface (its dialog, or sheet on a phone) is tested on its own;
// here it opens as a dialog that names the page it shows.
vi.mock('@/components/pages/PagePropertyTable', () => ({
  PagePropertyTable: (props: { pageId: string; open: boolean }) =>
    props.open ? (
      <dialog open aria-label="Properties">
        <div data-testid="page-property-table" data-page-id={props.pageId} />
      </dialog>
    ) : null,
}))

import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { bookmarkInvokeHandlers } from '@/__tests__/helpers/bookmarks'
import type { TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { DayHeader, DayPageEditor } from '@/components/journal/DayPageEditor'
import {
  ViewHeaderOutletProvider,
  ViewHeaderOutletSlot,
} from '@/components/layout/ViewHeaderOutlet'
import { PAGE_MODE_BLOCK_CAP } from '@/editor/page-mode/page-mode-fit'
import { switchedTo } from '@/editor/page-mode/use-page-mode'
import { i18n, t } from '@/lib/i18n'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

const DAY = 'PAGE_DAY'
/** 25 November 2026, a Wednesday. */
const DATE = new Date(2026, 10, 25)
const DATE_TITLE = 'Wednesday, November 25, 2026'

function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}): void {
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({ ...bookmarkInvokeHandlers(new Map()), ...handlers }),
  )
}

function renderDay(onAddBlock = vi.fn()) {
  return render(
    <PageBlockStoreProvider pageId={DAY}>
      <DayPageEditor pageId={DAY} date={DATE} onAddBlock={onAddBlock} />
    </PageBlockStoreProvider>,
  )
}

/** The day's blocks as `load_page_subtree` answers, `count` of them. */
function dayOf(count: number) {
  return {
    blocks: Array.from({ length: count }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `block ${i}`, parent_id: DAY, position: i }),
    ),
    truncated: false,
    total: count,
  }
}

/** Load the day's store, as the block tree mocked here would. */
async function loadDay(): Promise<void> {
  await act(async () => {
    await getPageStore(DAY)?.getState().load()
  })
}

const radio = (name: string) => screen.getByRole('radio', { name })
const modeSwitch = () => screen.queryByRole('radiogroup', { name: t('pageMode.switchLabel') })
const menuTrigger = () => screen.queryByRole('button', { name: t('pageHeader.pageActions') })

/** A touch screen `width` px wide, until the returned restore runs. */
function asTouch(width: number): () => void {
  const desktopWidth = window.innerWidth
  const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query === '(pointer: coarse)',
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
  const touchPoints = vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5)
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  return () => {
    matchMedia.mockRestore()
    touchPoints.mockRestore()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth })
  }
}
const pressCtrlE = (): void => {
  fireEvent.keyDown(document, { key: 'e', ctrlKey: true })
}

beforeEach(() => {
  vi.clearAllMocks()
  removePreference(PREFERENCES.editMode)
  switchedTo.clear()
  pageModeCursor.mockReturnValue(null)
  pageModeFlush.mockResolvedValue(true)
  useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
  useNavigationStore.setState({ selectedBlockId: null })
  useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
  stubInvoke({ load_page_subtree: () => dayOf(2) })
})

afterEach(() => removePreference(PREFERENCES.editMode))

describe('DayPageEditor', () => {
  it('with the setting on Blocks, shows the block tree, its Add block, and a switch on Blocks', () => {
    const onAddBlock = vi.fn()
    renderDay(onAddBlock)

    expect(screen.getByTestId('block-tree')).toHaveAttribute('data-auto-create', 'true')
    expect(screen.queryByTestId('page-mode')).not.toBeInTheDocument()
    expect(radio(t('pageMode.blocks'))).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: t('action.addBlock') }))
    expect(onAddBlock).toHaveBeenCalledTimes(1)
  })

  it('with the setting on Page, opens the day in page mode, the switch on Page', () => {
    writePreference(PREFERENCES.editMode, 'page')
    renderDay()

    expect(screen.getByTestId('page-mode')).toHaveAttribute('data-page-id', DAY)
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('action.addBlock') })).not.toBeInTheDocument()
    expect(radio(t('pageMode.page'))).toHaveAttribute('aria-checked', 'true')
  })

  it.each(['blocks', 'page'] as const)('in %s mode, its row and switch pass axe', async (mode) => {
    writePreference(PREFERENCES.editMode, mode)
    const { container } = render(
      <PageBlockStoreProvider pageId={DAY}>
        <DayPageEditor pageId={DAY} date={DATE} onAddBlock={vi.fn()} />
      </PageBlockStoreProvider>,
    )

    expect(screen.getByRole('button', { name: t('pageHeader.addBookmark') })).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  describe('after Today is pressed', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 25, 12) })
      useJournalStore.setState({ mode: 'daily', currentDate: DATE })
    })
    afterEach(() => {
      vi.useRealTimers()
      useJournalStore.setState({ caretInBlankToday: false })
    })
    /** The day with `count` written lines and a blank one, `asked` for with Today. */
    async function showDay(count: number, asked = true): Promise<void> {
      const { blocks } = dayOf(count)
      const blank = makeBlock({ id: 'BLANK', content: '', parent_id: DAY, position: count })
      stubInvoke({
        load_page_subtree: () => ({ blocks: [...blocks, blank], truncated: false, total: 1 }),
      })
      renderDay()
      await loadDay()
      if (asked) act(() => goToToday())
    }

    it("puts the caret in today's blank line, and only then", async () => {
      await showDay(0)
      expect(useBlockStore.getState().focusedBlockId).toBe('BLANK')
      expect(useJournalStore.getState().caretInBlankToday).toBe(false)
    })

    it('leaves the caret where the day has it, as at the cursor of its template', async () => {
      await showDay(1, false)
      const [first] = dayOf(1).blocks
      act(() => {
        useBlockStore.getState().setFocused(first?.id ?? null)
        goToToday()
      })
      expect(useBlockStore.getState().focusedBlockId).toBe(first?.id)
      expect(useJournalStore.getState().caretInBlankToday).toBe(false)
    })

    it('puts it at the end of the text in page mode', async () => {
      writePreference(PREFERENCES.editMode, 'page')
      await showDay(0)
      expect(pageModeWriteAtEnd).toHaveBeenCalledTimes(1)
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })

    it('puts none where nobody asked, nor in a day with no blank line', async () => {
      await showDay(0, false)
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
      cleanup()
      stubInvoke({ load_page_subtree: () => dayOf(2) })
      renderDay()
      await loadDay()
      act(() => goToToday())
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
      expect(useJournalStore.getState().caretInBlankToday).toBe(false)
    })
  })

  it('with the setting on Page, a day over the cap stays in block mode, an ⓘ saying why', async () => {
    const user = userEvent.setup()
    writePreference(PREFERENCES.editMode, 'page')
    stubInvoke({ load_page_subtree: () => dayOf(PAGE_MODE_BLOCK_CAP + 1) })
    renderDay()

    await loadDay()

    expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('page-mode')).not.toBeInTheDocument()
    expect(radio(t('pageMode.page'))).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('button', { name: t('pageMode.blockedInfo') }))
    expect(
      await screen.findByRole('dialog', { name: t('pageMode.blockedInfo') }),
    ).toHaveTextContent(
      t('pageMode.blocked.overCap', { cap: PAGE_MODE_BLOCK_CAP, blocks: PAGE_MODE_BLOCK_CAP + 1 }),
    )
  })

  it('on touch too, offers the switch and opens the day in page mode', () => {
    writePreference(PREFERENCES.editMode, 'page')
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === '(pointer: coarse)',
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    )
    const touchPoints = vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5)
    try {
      renderDay()

      expect(screen.getByTestId('page-mode')).toHaveAttribute('data-page-id', DAY)
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
      expect(radio(t('pageMode.page'))).toHaveAttribute('aria-checked', 'true')
    } finally {
      matchMedia.mockRestore()
      touchPoints.mockRestore()
    }
  })

  describe('its title row (#7155 R6)', () => {
    it('holds the date, then the switch, the bookmark and the Page actions menu', () => {
      render(
        <PageBlockStoreProvider pageId={DAY}>
          <DayPageEditor pageId={DAY} date={DATE} onAddBlock={vi.fn()} />
        </PageBlockStoreProvider>,
      )

      const header = screen.getByRole('heading', { level: 1, name: DATE_TITLE }).closest('header')
      expect(header).not.toBeNull()
      const row = within(header as HTMLElement)
      const order = [
        row.getByRole('heading', { level: 1 }),
        row.getByRole('radiogroup', { name: t('pageMode.switchLabel') }),
        row.getByRole('button', { name: t('pageHeader.addBookmark') }),
        row.getByRole('button', { name: t('pageHeader.pageActions') }),
      ]
      for (let i = 1; i < order.length; i++) {
        expect(
          (order[i - 1] as Node).compareDocumentPosition(order[i] as Node) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy()
      }
    })

    it('its menu holds Move to Trash, which asks for the delete', async () => {
      const user = userEvent.setup()
      const onDeleteRequest = vi.fn()
      const { baseElement } = render(
        <PageBlockStoreProvider pageId={DAY}>
          <DayPageEditor
            pageId={DAY}
            date={DATE}
            onAddBlock={vi.fn()}
            onDeleteRequest={onDeleteRequest}
          />
        </PageBlockStoreProvider>,
      )

      await user.click(menuTrigger() as HTMLElement)
      const menu = await screen.findByRole('menu', { name: t('pageHeader.pageActions') })
      expect(await axe(baseElement)).toHaveNoViolations()
      await user.click(within(menu).getByRole('menuitem', { name: t('pageHeader.deletePage') }))

      expect(onDeleteRequest).toHaveBeenCalledTimes(1)
      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
      })
    })

    it('its menu’s Properties… opens the day page’s properties in a dialog', async () => {
      const user = userEvent.setup()
      renderDay()

      await user.click(menuTrigger() as HTMLElement)
      const menu = await screen.findByRole('menu', { name: t('pageHeader.pageActions') })
      await user.click(within(menu).getByRole('menuitem', { name: t('journal.dayProperties') }))

      const dialog = await screen.findByRole('dialog', {
        name: t('pageProperty.propertiesButton'),
      })
      expect(within(dialog).getByTestId('page-property-table')).toHaveAttribute('data-page-id', DAY)
    })
  })

  describe('DayHeader', () => {
    const renderHeader = (insideScroller: boolean, actions?: ReactNode, kebab?: ReactNode) =>
      render(
        <ViewHeaderOutletProvider>
          <ViewHeaderOutletSlot insideScroller={insideScroller} />
          <main>
            <DayHeader date={DATE} actions={actions} kebab={kebab} />
          </main>
        </ViewHeaderOutletProvider>,
      )
    const heading = () => screen.getByRole('heading', { name: DATE_TITLE })

    it('on desktop heads the view from its header slot, with the actions', async () => {
      const { container } = renderHeader(false, <button type="button">Act</button>)
      await waitFor(() => {
        expect(screen.getByTestId('view-header-outlet')).toContainElement(heading())
      })
      expect(screen.getByRole('button', { name: 'Act' })).toBeInTheDocument()
      expect(await axe(container)).toHaveNoViolations()
    })

    it('on a phone stays with the day, the title alone', async () => {
      const restore = asTouch(390)
      try {
        const { container } = renderHeader(true)
        expect(screen.getByRole('main')).toContainElement(heading())
        expect(await axe(container)).toHaveNoViolations()
      } finally {
        restore()
      }
    })

    it('on a phone heads the view when it holds the day’s menu', () => {
      const restore = asTouch(390)
      try {
        renderHeader(true, undefined, <button type="button">Menu</button>)
        const outlet = screen.getByTestId('view-header-outlet')
        expect(outlet).toContainElement(heading())
        expect(outlet).toContainElement(screen.getByRole('button', { name: 'Menu' }))
      } finally {
        restore()
      }
    })
  })

  describe('DayHeader’s two lines (#7590)', () => {
    const lines = (container: HTMLElement) => [
      container.querySelector('h1')?.textContent,
      container.querySelector('[data-slot="feature-page-header-subtitle"]')?.textContent,
    ]

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 10, 25, 23, 59, 30))
    })
    afterEach(async () => {
      vi.useRealTimers()
      removePreference(PREFERENCES.journalDateFormat)
      await i18n.changeLanguage('en')
    })

    it.each([
      [new Date(2026, 10, 25), 'Wednesday', 'Today · November 25, 2026'],
      [new Date(2026, 10, 24, 18), 'Tuesday', 'Yesterday · November 24, 2026'],
      [new Date(2026, 10, 26), 'Thursday', 'Tomorrow · November 26, 2026'],
      [new Date(2026, 10, 22), 'Sunday', '3 days ago · November 22, 2026'],
      [new Date(2026, 10, 30), 'Monday', 'In 5 days · November 30, 2026'],
      [new Date(2026, 10, 19), 'Thursday', '6 days ago · November 19, 2026'],
      [new Date(2026, 11, 1), 'Tuesday', 'In 6 days · December 1, 2026'],
      [new Date(2026, 10, 18), 'Wednesday', 'November 18, 2026'],
      [new Date(2026, 11, 2), 'Wednesday', 'December 2, 2026'],
      [new Date(2025, 10, 25), 'Tuesday', 'November 25, 2025'],
    ])('%s reads %s over %s', (date, weekday, line) => {
      const { container } = render(<DayHeader date={date} />)
      expect(lines(container)).toEqual([weekday, line])
    })

    it.each([
      ['yyyy-MM-dd', 'Today · 2026-11-25'],
      ['MMMM d, yyyy', 'Today · November 25, 2026'],
      ['dd/MM/yyyy', 'Today · 25/11/2026'],
      ['EEE, MMM d', 'Today · Wed, Nov 25'],
    ] as const)(
      'in the %s format its second line is %s, its name still the full date',
      (fmt, line) => {
        writePreference(PREFERENCES.journalDateFormat, fmt)
        const { container } = render(<DayHeader date={DATE} />)
        expect(lines(container)).toEqual(['Wednesday', line])
        expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(DATE_TITLE)
      },
    )

    it('opens each line with a capital where the language writes its days small', async () => {
      await i18n.changeLanguage('es')
      const { container } = render(<DayHeader date={DATE} />)
      expect(lines(container)).toEqual(['Miércoles', 'Hoy · 25 de noviembre de 2026'])
      expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(
        'Miércoles, 25 de noviembre de 2026',
      )
    })

    it('sets only Today in ink', () => {
      const { rerender } = render(<DayHeader date={DATE} />)
      expect(screen.getByText('Today')).toHaveClass('text-foreground', 'font-medium')
      rerender(<DayHeader date={new Date(2026, 10, 24)} />)
      expect(screen.getByText('Yesterday')).not.toHaveClass('text-foreground')
    })

    it('becomes Yesterday as midnight passes', () => {
      const { container } = render(<DayHeader date={DATE} />)
      act(() => {
        vi.advanceTimersByTime(31_000)
      })
      expect(lines(container)).toEqual(['Wednesday', 'Yesterday · November 25, 2026'])
    })
  })

  describe('on a phone, the switch a row of the day’s Page actions menu', () => {
    let restore: () => void
    let bookmarks: Map<string, number>
    beforeEach(() => {
      restore = asTouch(390)
      bookmarks = new Map()
      stubInvoke({
        load_page_subtree: () => dayOf(2),
        ...bookmarkInvokeHandlers(bookmarks),
      })
    })
    afterEach(() => restore())

    const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(menuTrigger() as HTMLElement)
      return screen.findByRole('menu', { name: t('pageHeader.pageActions') })
    }

    it('shows the menu and no switch, the row passing axe', async () => {
      const { container } = renderDay()

      expect(modeSwitch()).not.toBeInTheDocument()
      expect(menuTrigger()).toBeInTheDocument()
      expect(await axe(container)).toHaveNoViolations()
    })

    it('its row names the other mode, switches the day to it and closes the menu', async () => {
      const user = userEvent.setup()
      const { baseElement } = renderDay()

      const menu = await openMenu(user)
      expect(await axe(baseElement)).toHaveNoViolations()
      await user.click(within(menu).getByRole('menuitem', { name: t('pageMode.editAsPage') }))

      expect(screen.getByTestId('page-mode')).toHaveAttribute('data-page-id', DAY)
      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
      })
      const inPage = await openMenu(user)
      expect(
        within(inPage).queryByRole('menuitem', { name: t('pageMode.editAsPage') }),
      ).not.toBeInTheDocument()
      await user.click(within(inPage).getByRole('menuitem', { name: t('pageMode.editAsBlocks') }))

      expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
      expect(screen.queryByTestId('page-mode')).not.toBeInTheDocument()
    })

    it('holds the day’s Move to Trash row, which asks for the delete once the menu has closed', async () => {
      const user = userEvent.setup()
      const onDeleteRequest = vi.fn()
      render(
        <PageBlockStoreProvider pageId={DAY}>
          <DayPageEditor
            pageId={DAY}
            date={DATE}
            onAddBlock={vi.fn()}
            onDeleteRequest={onDeleteRequest}
          />
        </PageBlockStoreProvider>,
      )

      const menu = await openMenu(user)
      const row = within(menu).getByRole('menuitem', { name: t('pageHeader.deletePage') })
      expect(row).toHaveClass('hover:bg-destructive/10')
      expect(row).not.toHaveClass('hover:bg-accent')
      expect(row.previousElementSibling).toHaveAttribute('data-slot', 'separator')
      await user.click(row)

      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
      })
      expect(onDeleteRequest).toHaveBeenCalledTimes(1)
    })

    it('its Find in page row opens the search sheet on the day once the menu has closed', async () => {
      useSearchSheetStore.setState({ open: false, mode: 'all-pages' })
      const user = userEvent.setup()
      renderDay()

      const menu = await openMenu(user)
      await user.click(within(menu).getByRole('menuitem', { name: t('findInPage.toolbarLabel') }))

      await waitFor(() => {
        expect(useSearchSheetStore.getState()).toMatchObject({ open: true, mode: 'in-page' })
      })
      expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
    })

    it('its Properties… row opens the day page’s properties once the menu has closed', async () => {
      const user = userEvent.setup()
      renderDay()

      const menu = await openMenu(user)
      await user.click(within(menu).getByRole('menuitem', { name: t('journal.dayProperties') }))

      const sheet = await screen.findByRole('dialog', { name: t('pageProperty.propertiesButton') })
      expect(within(sheet).getByTestId('page-property-table')).toHaveAttribute('data-page-id', DAY)
      expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
    })

    // Under 400 px; from there up the top bar has the bookmark and CSS hides the row.
    it('its first row bookmarks the day and then offers to take the bookmark off', async () => {
      const user = userEvent.setup()
      useSpaceStore.setState({ currentSpaceId: 'SPACE' })
      renderDay()

      const [bookmark] = within(await openMenu(user)).getAllByRole('menuitem')
      expect(bookmark).toHaveTextContent(t('pageHeader.addBookmark'))
      await user.click(bookmark as HTMLElement)
      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
      })
      const [remove] = within(await openMenu(user)).getAllByRole('menuitem')
      expect(remove).toHaveTextContent(t('pageHeader.removeBookmark'))
      expect([...bookmarks.keys()]).toEqual([DAY])
    })

    it('has no Move to Trash row without a delete to ask for', async () => {
      const user = userEvent.setup()
      renderDay()

      const menu = await openMenu(user)
      expect(
        within(menu).queryByRole('menuitem', { name: t('pageHeader.deletePage') }),
      ).not.toBeInTheDocument()
    })
  })

  it('Ctrl+E opens page mode on the block being edited, and back saves first, then shows the blocks', async () => {
    const order: string[] = []
    stubInvoke({
      load_page_subtree: () => {
        order.push('load')
        return dayOf(2)
      },
    })
    pageModeFlush.mockImplementation(() => {
      order.push('flush')
      return Promise.resolve(true)
    })
    useBlockStore.setState({ focusedBlockId: 'B0' })
    renderDay()

    pressCtrlE()

    expect(await screen.findByTestId('page-mode')).toHaveAttribute('data-cursor', 'B0')
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    pageModeCursor.mockReturnValue({ blockId: 'B1', pos: 2 })

    pressCtrlE()

    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(order).toEqual(['flush', 'load'])
    expect(useBlockStore.getState().focusedBlockId).toBe('B1')
  })

  describe('a click below the notes', () => {
    /** The day in the app's scrolling view, where such a click lands. */
    function renderInView(onAddBlock = vi.fn()) {
      render(
        <main id="main-content">
          <PageBlockStoreProvider pageId={DAY}>
            <DayPageEditor pageId={DAY} date={DATE} onAddBlock={onAddBlock} />
          </PageBlockStoreProvider>
        </main>,
      )
      return onAddBlock
    }
    const clickBelow = () => {
      const view = screen.getByRole('main')
      fireEvent.pointerDown(view)
      fireEvent.click(view)
    }

    it('in block mode adds a block, but not before the notes are read, nor while zoomed into one', async () => {
      const onAddBlock = renderInView()
      clickBelow()
      expect(onAddBlock).not.toHaveBeenCalled()
      expect(screen.getByText('Add block').closest('.invisible')).not.toBeNull()

      await loadDay()
      expect(screen.getByText('Add block').closest('.invisible')).toBeNull()
      clickBelow()
      expect(onAddBlock).toHaveBeenCalledTimes(1)

      await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
      clickBelow()
      expect(onAddBlock).toHaveBeenCalledTimes(1)

      await userEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
      clickBelow()
      expect(onAddBlock).toHaveBeenCalledTimes(2)
    })

    it('in page mode writes at the end of the document, and nothing while it loads', () => {
      writePreference(PREFERENCES.editMode, 'page')
      pageModeLoaded = false
      onTestFinished(() => {
        pageModeLoaded = true
      })
      const failed = vi.fn((event: ErrorEvent) => event.preventDefault())
      window.addEventListener('error', failed)
      onTestFinished(() => window.removeEventListener('error', failed))
      const onAddBlock = renderInView()
      clickBelow()
      expect(failed).not.toHaveBeenCalled()
      cleanup()

      pageModeLoaded = true
      renderInView(onAddBlock)
      clickBelow()
      expect(pageModeWriteAtEnd).toHaveBeenCalledTimes(1)
      expect(onAddBlock).not.toHaveBeenCalled()
    })
  })

  it('page mode’s reference count opens block mode zoomed on its block, once', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    stubInvoke({ load_page_subtree: () => dayOf(2) })
    renderDay()

    await userEvent.click(screen.getByRole('button', { name: 'References of B1' }))

    const tree = await screen.findByTestId('block-tree')
    expect(tree).toHaveAttribute('data-zoom-on-mount', 'B1')
    await userEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(tree).toHaveAttribute('data-zoom-on-mount', '')
  })

  describe('a link into the day', () => {
    let scrollSpy: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    })
    afterEach(() => scrollSpy.mockRestore())

    it('in block mode scrolls to its block, focuses it and clears the link', async () => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
      const row = document.createElement('li')
      row.setAttribute('data-block-id', 'B1')
      document.body.append(row)
      try {
        renderDay()

        await waitFor(() => {
          expect(useNavigationStore.getState().selectedBlockId).toBeNull()
        })
        expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
        expect(useBlockStore.getState().focusedBlockId).toBe('B1')
      } finally {
        row.remove()
      }
    })

    it('in block mode still focuses a block not drawn yet, for the tree to take, and clears the link', async () => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
      renderDay()

      await waitFor(() => {
        expect(useNavigationStore.getState().selectedBlockId).toBeNull()
      })
      expect(scrollSpy).not.toHaveBeenCalled()
      expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    })

    it('in page mode is left to page mode’s editor, which puts its cursor there', async () => {
      writePreference(PREFERENCES.editMode, 'page')
      useNavigationStore.setState({ selectedBlockId: 'B1' })
      renderDay()

      await act(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve())
          }),
      )

      expect(useNavigationStore.getState().selectedBlockId).toBe('B1')
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })
  })
})
