/**
 * RefPageList against the mock backend: the pages of the tag a key takes come
 * first, any other page can still be picked, and *Create* tags the new page.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands, refuseInvoke } from '@/__tests__/helpers/invoke'
import { RefPageList, type RefPageListProps } from '@/components/properties/RefPageList'
import { displayPageTitle } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blockTags, blocks, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const WORK = SEED_IDS.TAG_WORK
const PAGES = [
  { id: SEED_IDS.PAGE_GETTING_STARTED, content: 'Getting Started' },
  { id: SEED_IDS.PAGE_QUICK_NOTES, content: 'Quick Notes' },
]

/** The list with the search its caller holds, `search` to begin with. */
function Searched({ search: first, ...props }: Omit<RefPageListProps, 'onSearch'>) {
  const [search, setSearch] = useState(first)
  return <RefPageList {...props} search={search} onSearch={setSearch} />
}

function renderList(props: Partial<Omit<RefPageListProps, 'onSearch'>> = {}) {
  const onPick = vi.fn()
  const view = render(
    <Searched
      propKey="author"
      pages={PAGES}
      search=""
      savingId={null}
      onPick={onPick}
      {...props}
    />,
  )
  return { onPick, ...view }
}

const searchField = (): HTMLElement => screen.getByRole('textbox', { name: t('block.searchPages') })
/** What the mark is on, as the field says it. */
const marked = (): string | null =>
  document.getElementById(searchField().getAttribute('aria-activedescendant') ?? '')?.textContent ??
  null

const createButton = (): Promise<HTMLElement> => screen.findByTestId('ref-picker-create-page')

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  mockedInvoke.mockImplementation(async (...call) => dispatch(call[0], call[1]))
})

async function authorTakesWork(tag: string = WORK): Promise<void> {
  await dispatch('set_property', {
    blockId: tag,
    key: 'tag_referenced_by',
    value: { value_list: ['author'] },
  })
}

describe('RefPageList', () => {
  it("lists the pages of the key's tag first, under its name, and the others after", async () => {
    await authorTakesWork()
    await dispatch('add_tag', { blockId: SEED_IDS.PAGE_QUICK_NOTES, tagId: WORK })
    const user = userEvent.setup()
    const { container, onPick } = renderList()
    const first = await screen.findByText(t('properties.refPagesTagged', { tag: '#work' }))
    const lines = within(first.parentElement as HTMLElement)
    expect(first.parentElement?.textContent).toBe(
      `${first.textContent}Quick Notes${t('properties.refOtherPages')}Getting Started`,
    )
    expect(await axe(container)).toHaveNoViolations()
    await user.click(lines.getByRole('button', { name: 'Getting Started' }))
    expect(onPick).toHaveBeenCalledWith(PAGES[0])
  })

  it('names every tag the key takes and puts the pages of each first', async () => {
    const other = SEED_IDS.TAG_PERSONAL
    await authorTakesWork()
    await authorTakesWork(other)
    await dispatch('add_tag', { blockId: SEED_IDS.PAGE_QUICK_NOTES, tagId: WORK })
    await dispatch('add_tag', { blockId: SEED_IDS.PAGE_GETTING_STARTED, tagId: other })
    renderList()
    const tag = '#personal, #work'
    expect(await screen.findByText(t('properties.refPagesTagged', { tag }))).toBeInTheDocument()
    expect(screen.queryByText(t('properties.refOtherPages'))).not.toBeInTheDocument()
  })

  it('shows and finds a page tagged in its title by the name of the tag', async () => {
    useResolveStore.setState({ cache: new Map() })
    renderList({ pages: [{ id: 'P', content: `Zadie Smith #[${WORK}]` }], search: 'smith work' })
    expect(await screen.findByRole('button', { name: 'Zadie Smith work' })).toBeInTheDocument()
    expect(screen.queryByText(/\[/)).not.toBeInTheDocument()
  })

  // #8050 J6-31 and V2-29.
  it('lists the journal days last, as the app writes a day, and finds them by both', async () => {
    const day = { id: 'DAY', content: '2026-11-12' }
    renderList({ pages: [day, ...PAGES] })
    const shown = displayPageTitle(day.content)
    expect(shown).not.toBe(day.content)
    await screen.findByRole('button', { name: shown })
    expect(screen.getAllByRole('button').map((row) => row.textContent)).toEqual([
      'Getting Started',
      'Quick Notes',
      shown,
    ])

    for (const name of [shown, day.content]) {
      fireEvent.change(searchField(), { target: { value: name } })
      expect(screen.getAllByRole('button').map((row) => row.textContent)).toEqual([shown])
    }
  })

  it('gives no headings to a key that takes any page', async () => {
    renderList()
    expect(await screen.findByRole('button', { name: 'Quick Notes' })).toBeInTheDocument()
    expect(screen.queryByText(t('properties.refOtherPages'))).not.toBeInTheDocument()
  })

  it('offers nothing before the pages are read, so an early Enter creates none', async () => {
    const onPick = vi.fn()
    const list = (pages: typeof PAGES | null) => (
      <Searched propKey="author" pages={pages} search="" savingId={null} onPick={onPick} />
    )
    const { rerender } = render(list(null))
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('list_reference_classes', expect.anything()),
    )
    await userEvent.type(searchField(), 'Quick{Enter}')
    expect(screen.getByRole('status', { name: t('common.loading') })).toBeInTheDocument()
    expect(screen.queryByTestId('ref-picker-create-page')).not.toBeInTheDocument()
    rerender(list(PAGES))
    await userEvent.type(searchField(), '{Enter}')
    expect(onPick).toHaveBeenCalledExactlyOnceWith(PAGES[1])
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
  })

  it('creates a page with the tag and picks it', async () => {
    await authorTakesWork()
    const user = userEvent.setup()
    const { onPick } = renderList({ search: ' Quick ' })
    const create = await createButton()
    expect(create).toHaveTextContent(
      t('properties.createTaggedPageAction', { name: 'Quick', tag: 'work' }),
    )
    await user.click(create)
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1))
    const page = onPick.mock.lastCall?.[0] as { id: string; content: string }
    expect(page.content).toBe('Quick')
    expect(blocks.get(page.id)).toMatchObject({ block_type: 'page', content: 'Quick' })
    expect([...(blockTags.get(page.id) ?? [])]).toEqual([WORK])
  })

  it('creates one page for two presses', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          create_page_in_space: async (args) => {
            await held
            return (await dispatch('create_page_in_space', args)) as string
          },
        },
        { fallback: async (cmd, args) => await dispatch(cmd, args) },
      ),
    )
    const user = userEvent.setup()
    const { onPick } = renderList({ search: 'New' })
    const create = await createButton()
    await user.click(create)
    expect(create).toBeDisabled()
    await user.click(create)
    release()
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1))
    expect(create).toBeEnabled()
  })

  it('creates an untagged page for a key that takes any, and offers none for a name in use', async () => {
    const user = userEvent.setup()
    const { onPick, unmount } = renderList({ search: 'New' })
    await user.click(await createButton())
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1))
    expect(blockTags.get(onPick.mock.lastCall?.[0].id)?.size ?? 0).toBe(0)
    unmount()

    renderList({ search: 'quick notes' })
    expect(await screen.findByRole('button', { name: 'Quick Notes' })).toBeInTheDocument()
    expect(screen.queryByTestId('ref-picker-create-page')).not.toBeInTheDocument()
  })

  it('picks the page that already has the name, without the tag, when the list does not hold it', async () => {
    await authorTakesWork()
    const user = userEvent.setup()
    const { onPick } = renderList({ pages: [], search: 'Quick Notes' })
    await user.click(await createButton())
    await waitFor(() => expect(onPick).toHaveBeenCalledWith(PAGES[1]))
    expect(blockTags.get(SEED_IDS.PAGE_QUICK_NOTES)?.has(WORK) ?? false).toBe(false)
  })

  it('says why a page was not created, and picks one whose tag was refused', async () => {
    await authorTakesWork()
    const user = userEvent.setup()
    const restore = refuseInvoke(mockedInvoke, ['create_page_in_space'])
    const { onPick } = renderList({ search: 'New' })
    await user.click(await createButton())
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(onPick).not.toHaveBeenCalled()
    await user.type(searchField(), 'er')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    restore()

    refuseInvoke(mockedInvoke, ['add_tag'])
    await user.click(await createButton())
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('properties.createdPageUntagged'))
  })

  it('lists every page alike when the tag cannot be read', async () => {
    refuseInvoke(mockedInvoke, ['list_reference_classes'])
    renderList()
    expect(await screen.findByRole('button', { name: 'Getting Started' })).toBeInTheDocument()
  })

  describe('by keys', () => {
    const pages = [
      { id: 'A', content: 'Team notes' },
      { id: 'B', content: 'Team' },
      { id: 'C', content: 'Steam' },
    ]
    const user = userEvent.setup()
    const start = async (search = '') => {
      const { onPick } = renderList({ pages, search })
      await screen.findByRole('button', { name: 'Steam' })
      return onPick
    }

    it('marks nothing before a letter is typed, so Enter picks nothing', async () => {
      const onPick = await start()
      expect(marked()).toBeNull()
      await user.type(searchField(), ' {Enter}')
      expect(onPick).not.toHaveBeenCalled()
      await user.keyboard('{ArrowDown}{Enter}')
      expect(onPick).toHaveBeenCalledExactlyOnceWith(pages[0])
    })

    it('Enter takes the first match, or the page of that very name', async () => {
      const onPick = await start()
      await user.type(searchField(), 'tea')
      expect(marked()).toBe('Team notes')
      await user.keyboard('m')
      expect(marked()).toBe('Team')
      await user.keyboard('{Enter}')
      expect(onPick).toHaveBeenCalledExactlyOnceWith(pages[1])
    })

    it('the arrows go through the matches to Create, and Enter creates', async () => {
      const onPick = await start()
      await user.type(searchField(), 'tea{ArrowDown}{ArrowDown}')
      expect(marked()).toBe('Steam')
      await user.keyboard('{ArrowDown}')
      expect(marked()).toBe(t('properties.createNewPageAction', { name: 'tea' }))
      await user.keyboard('{Enter}')
      await waitFor(() => expect(onPick).toHaveBeenCalledOnce())
      expect(onPick.mock.lastCall?.[0]).toMatchObject({ content: 'tea' })
    })

    it('takes no page on the Enter that ends an input-method word', async () => {
      const onPick = await start('tea')
      fireEvent.keyDown(searchField(), { key: 'Enter', isComposing: true })
      expect(onPick).not.toHaveBeenCalled()
    })
  })
})
