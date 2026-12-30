/**
 * A tag with fields on its own page, against the mock backend: the table's
 * columns and rows, where a page made in its last row stands, and a listing
 * that cannot be read.
 */

import { setTimeout } from 'node:timers/promises'

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  answerInvokeFromMock,
  holdInvoke,
  mockInvokeCommands,
  refuseInvoke,
} from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { TaggedItemsSection } from '@/components/pages/TaggedItemsSection'
import { TAG_FIELDS_KEY } from '@/components/pages/use-tag-fields'
import type {
  AdvancedQueryRequest,
  AdvancedQueryResponse,
  BlockRow,
  PropertyRow,
  ResolvedBlock,
  TagCacheRow,
} from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { invalidateNameCaches } from '@/lib/name-change-bus'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const device = vi.hoisted(() => ({ phone: false }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const mockedInvoke = vi.mocked(invoke)
const SPACE = SEED_IDS.SPACE_PERSONAL
let book = ''

const createPage = async (title: string): Promise<string> =>
  (await dispatch('create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SPACE,
  })) as string

async function createTag(name: string, keys: string[]): Promise<string> {
  const row = (await dispatch('create_block', {
    blockType: 'tag',
    content: name,
    parentId: null,
    index: null,
    scope: { kind: 'active', space_id: SPACE },
    blockId: null,
  })) as BlockRow
  if (keys.length > 0) {
    await dispatch('set_property', {
      blockId: row.id,
      key: 'tag_properties',
      value: { value_list: keys },
    })
  }
  return row.id
}

async function createBook(title: string, effort?: string): Promise<string> {
  const id = await createPage(title)
  await dispatch('add_tag', { blockId: id, tagId: book })
  if (effort) {
    await dispatch('set_property', { blockId: id, key: 'effort', value: { value_text: effort } })
  }
  return id
}

const onNavigate = vi.fn()
const show = (tagId = book, tagName = 'book') =>
  render(<TaggedItemsSection tagId={tagId} tagName={tagName} onNavigateToPage={onNavigate} />)

const titles = () =>
  within(screen.getByTestId('tagged-table'))
    .getAllByRole('row')
    .slice(1, -1)
    .map((row) => within(row).getAllByRole('button')[0]?.textContent)

/** The order the table's rows were last asked in. */
function askedSort(): unknown {
  const requests = mockedInvoke.mock.calls
    .filter(([cmd]) => cmd === 'run_advanced_query')
    .map(([, args]) => (args as { request: { filter: unknown; sort: unknown } }).request)
  // The list below the table asks too, for what is `Not` in it.
  return requests.findLast(({ filter }) => !JSON.stringify(filter).includes('"Not"'))?.sort
}

/** What the tag holds of its table. */
async function storedTable(): Promise<unknown> {
  const rows = (await dispatch('get_properties', { blockId: book })) as PropertyRow[]
  const row = rows.find(({ key }) => key === 'tag_table')
  return row ? JSON.parse(row.value_text ?? '') : null
}

const headings = () => screen.getAllByRole('columnheader').map((th) => th.textContent)

/** Let three rows fill a page of the table, which holds fifty in the app: as many are slow to draw. */
function readThreeRowsAtATime(): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      {
        run_advanced_query: async ({ request }) =>
          (await dispatch('run_advanced_query', {
            request: { ...(request as AdvancedQueryRequest), limit: 3 },
          })) as AdvancedQueryResponse,
      },
      { fallback: async (cmd, args) => await dispatch(cmd, args) },
    ),
  )
}

const findField = () =>
  screen.findByRole('textbox', { name: t('taggedItems.newPage', { name: 'book' }) })

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  useUndoStore.setState({ pages: new Map(), undone: new Set(), viewStart: 0 })
  useSpaceStore.setState({
    currentSpaceId: SPACE,
    availableSpaces: [{ id: SPACE, name: 'Personal', accent_color: null }],
  })
  await answerInvokeFromMock(mockedInvoke)
  book = await createTag('book', ['effort', 'context'])
})

describe('a tag with fields', () => {
  it('has its own fields first, then those of the tags it nests under, the nearest first', async () => {
    await createTag('book/novel', ['context', 'location'])
    const id = await createTag('Book/Novel/long', ['project'])
    show(id, 'Book/Novel/long')

    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Project', 'Context', 'Location', 'Effort', ''])
  })

  it('is shown with its Page column, not widened by it under the pointer', async () => {
    const block = (await dispatch('create_block', {
      blockType: 'content',
      content: 'Lent from the library',
      parentId: await createPage('Reading notes'),
      index: null,
      scope: { kind: 'active', space_id: SPACE },
      blockId: null,
    })) as BlockRow
    await dispatch('add_tag', { blockId: block.id, tagId: book })
    await dispatch('set_property', {
      blockId: block.id,
      key: 'effort',
      value: { value_text: '1h' },
    })
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          batch_resolve: async (args) => {
            await held
            return (await dispatch('batch_resolve', args)) as ResolvedBlock[]
          },
        },
        { fallback: async (cmd, args) => await dispatch(cmd, args) },
      ),
    )
    show()
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('batch_resolve', expect.anything()),
    )
    expect(screen.queryByTestId('tagged-table')).not.toBeInTheDocument()

    release()
    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Effort', 'Context', 'Page', ''])
  })

  it('shows its own fields, and says so, when those of its parents cannot be read', async () => {
    const id = await createTag('book/novel', ['project'])
    refuseInvoke(mockedInvoke, ['list_all_tags_in_space'])
    show(id, 'book/novel')

    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Project', ''])
    expect(toast.error).toHaveBeenCalledWith(t('tagProperties.loadFailed'))
  })

  it('has the fields of its nearer parent although the one above has none', async () => {
    await createTag('film', [])
    const id = await createTag('film/short', [])
    await dispatch('set_property', { blockId: id, key: 'source', value: { value_text: 'web' } })
    await dispatch('set_property', {
      blockId: id,
      key: 'tag_properties',
      value: { value_list: ['project'] },
    })
    const nested = await createTag('film/short/old', [])
    show(nested, 'film/short/old')

    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Project', ''])
  })

  it('shows the fields of the tag on screen, not those of the nested tag shown before', async () => {
    await createTag('film', ['project'])
    const novel = await createTag('book/novel', [])
    const short = await createTag('film/short', [])
    const { rerender } = show(novel, 'book/novel')
    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Effort', 'Context', ''])

    rerender(<TaggedItemsSection tagId={short} tagName="film/short" />)
    await waitFor(() => expect(headings()).toEqual(['Title', 'Project', '']))
  })

  it('lists what carries a nested tag too once its switch is on, and keeps that', async () => {
    const user = userEvent.setup()
    await createTag('booking', [])
    const novel = await createTag('Book/novel', [])
    const dune = await createPage('Dune')
    await dispatch('add_tag', { blockId: dune, tagId: novel })
    const block = async (content: string) => {
      const { id } = (await dispatch('create_block', {
        blockType: 'content',
        content,
        parentId: dune,
        index: null,
        scope: { kind: 'active', space_id: SPACE },
        blockId: null,
      })) as BlockRow
      return id
    }
    await dispatch('add_tag', { blockId: await block('Lent to a friend'), tagId: novel })
    await block('Inherits it')
    const own = await createPage('Atlas')
    await dispatch('add_tag', { blockId: own, tagId: book })
    const toggle = () => screen.findByRole('switch', { name: 'Include nested tags' })

    const { container, unmount } = show()
    expect(await toggle()).not.toBeChecked()
    expect(titles()).toEqual(['Atlas'])
    expect(screen.queryByText('Lent to a friend')).not.toBeInTheDocument()

    await user.click(await toggle())
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(['Atlas', 'Dune'])))
    expect(titles()).toHaveLength(2)
    expect(await toggle()).toHaveFocus()
    expect(await screen.findByText('Lent to a friend')).toBeInTheDocument()
    expect(screen.queryByText('Inherits it')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    unmount()
    show()
    expect(await toggle()).toBeChecked()
    expect(titles()).toHaveLength(2)

    // One of them may have the nested tag alone.
    await user.pointer({
      keys: '[MouseRight]',
      target: screen.getByRole('button', { name: 'Atlas' }),
    })
    expect(await screen.findByRole('menuitem', { name: t('action.delete') })).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: t('taggedItems.removeTag', { name: 'book' }) }),
    ).not.toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(await toggle())
    await waitFor(() => expect(titles()).toEqual(['Atlas']))
    expect(await toggle()).not.toBeChecked()
  })

  it('turned on and straight off again ends off, and shows each press at once', async () => {
    const user = userEvent.setup()
    await createTag('book/novel', [])
    show()
    const toggle = await screen.findByRole('switch', { name: 'Include nested tags' })
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let releaseOff = () => {}
    const heldOff = new Promise<void>((resolve) => {
      releaseOff = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          set_property: async (args) => {
            await held
            return (await dispatch('set_property', args)) as never
          },
          delete_property: async (args) => {
            await heldOff
            return (await dispatch('delete_property', args)) as never
          },
        },
        { fallback: async (cmd, args) => await dispatch(cmd, args) },
      ),
    )
    await user.click(toggle)
    expect(toggle).toBeChecked()
    await user.click(toggle)
    expect(toggle).not.toBeChecked()
    release()
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: book,
        key: 'tag_table',
      }),
    )
    expect(toggle).not.toBeChecked()
    releaseOff()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const rows = (await dispatch('get_properties', { blockId: book })) as PropertyRow[]
    expect(rows.map((row) => row.key)).not.toContain('tag_table')
    expect(toggle).not.toBeChecked()
  })

  it('keeps a query block that names the tag when nested tags are included', async () => {
    const user = userEvent.setup()
    await createTag('book/novel', [])
    await dispatch('create_block', {
      blockType: 'content',
      content: `{{query tag:#[${book}]}}`,
      parentId: await createPage('Reading notes'),
      index: null,
      scope: { kind: 'active', space_id: SPACE },
      blockId: null,
    })
    show()
    const toggle = await screen.findByRole('switch', { name: 'Include nested tags' })
    const also = () => screen.findByRole('heading', { name: /^Also tagged/ })
    expect(await also()).toHaveTextContent('1')
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(await also()).toHaveTextContent('1')
  })

  it('comes with its switch, not before it', async () => {
    const id = await createTag('Film', ['project'])
    await createTag('film/short', [])
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        {
          list_all_tags_in_space: async (args) => {
            await held
            return (await dispatch('list_all_tags_in_space', args)) as TagCacheRow[]
          },
        },
        { fallback: async (cmd, args) => await dispatch(cmd, args) },
      ),
    )
    show(id, 'Film')
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('run_advanced_query', expect.anything()),
    )
    await act(async () => {
      await dispatch('list_all_tags_in_space', { scope: { kind: 'active', space_id: SPACE } })
    })
    expect(screen.queryByTestId('tagged-table')).not.toBeInTheDocument()
    release()
    await screen.findByTestId('tagged-table')
    expect(screen.getByRole('switch', { name: 'Include nested tags' })).toBeInTheDocument()
  })

  it('gets its switch when the first nested tag is made while it is open', async () => {
    show()
    await screen.findByTestId('tagged-table')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    await createTag('book/novel', [])
    act(() => invalidateNameCaches())
    expect(await screen.findByRole('switch', { name: 'Include nested tags' })).toBeInTheDocument()
  })

  it('has no switch when no tag is nested under it', async () => {
    await createTag('booking', [])
    show()
    await screen.findByTestId('tagged-table')
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('list_all_tags_in_space', expect.anything()),
    )
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('nests by the letters the backend holds as one: Z and z, not Ä and ä', async () => {
    const parent = await createTag('Ärzte', ['effort'])
    const nested = await createTag('ärzte/Zahn', ['context'])
    const tags = render(<TaggedItemsSection tagId={parent} tagName="Ärzte" />)
    await screen.findByTestId('tagged-table')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    tags.unmount()

    show(nested, 'ärzte/Zahn')
    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Context', ''])
  })

  it('says a switch that could not be kept, and stays as it was', async () => {
    const user = userEvent.setup()
    await createTag('book/novel', [])
    show()
    const toggle = await screen.findByRole('switch', { name: 'Include nested tags' })
    refuseInvoke(mockedInvoke, ['set_property'])
    await user.click(toggle)
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(toggle).not.toBeChecked()
  })

  it('is on nothing, without an error, before there is a space', async () => {
    const id = await createTag('book/novel', [])
    useSpaceStore.setState({ currentSpaceId: null })
    show(id, 'book/novel')

    expect(await screen.findByText(t('taggedItems.nothing', { tag: '#book/novel' }))).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('action.loadMore') })).not.toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
    // The backend refuses a query without a space, which the mock answers.
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain('run_advanced_query')
  })

  it('does not take the fields of a tag that only starts alike', async () => {
    const id = await createTag('bookshop/old', [])
    show(id, 'bookshop/old')

    expect(await screen.findByRole('region', { name: 'Pages' })).toBeInTheDocument()
    expect(screen.queryByTestId('tagged-table')).not.toBeInTheDocument()
  })

  it('keeps a made page last until a heading sorts', async () => {
    const user = userEvent.setup()
    await createPage('Amber')
    await createBook('Dune', '1h')
    await createBook('Zed', '2h')
    show()

    await user.type(await findField(), 'Amber{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Dune', 'Zed', 'Amber']))
    // The mock lists by id whatever the sort, and Amber was made first.
    await user.click(screen.getByRole('button', { name: 'Sort by Title' }))
    await waitFor(() => expect(titles()).toEqual(['Amber', 'Dune', 'Zed']))

    await user.type(await findField(), 'Beloved{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Amber', 'Dune', 'Zed', 'Beloved']))
  })

  it('no longer sorts by a property the tag has not, whose heading is gone', async () => {
    await createBook('Dune', '1h')
    const by = (key: string) => ({ source: { type: 'Property', key }, desc: true })
    const table = JSON.stringify({ sort: [by('rating'), by('effort')] })
    await dispatch('set_property', {
      blockId: book,
      key: 'tag_table',
      value: { value_text: table },
    })
    show()
    await screen.findByRole('button', { name: 'Sort by Effort' })
    await waitFor(() => expect(askedSort()).toEqual([by('effort')]))
  })

  it('asks again for "today" when the day turns', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      now: new Date(2026, 11, 24, 23, 59),
      shouldAdvanceTime: true,
    })
    try {
      const filters = [{ column: 'due_date', op: 'within', values: ['today'] }]
      await dispatch('set_property', {
        blockId: book,
        key: 'tag_table',
        value: { value_text: JSON.stringify({ filters }) },
      })
      show()
      const asks = (day: string) =>
        mockedInvoke.mock.calls.some(
          ([cmd, args]) => cmd === 'run_advanced_query' && JSON.stringify(args).includes(day),
        )
      await waitFor(() => expect(asks('2026-12-24')).toBe(true))
      expect(asks('2026-12-25')).toBe(false)
      await act(() => vi.advanceTimersByTimeAsync(2 * 60_000))
      await waitFor(() => expect(asks('2026-12-25')).toBe(true))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps what a heading filters by on the tag, with its chip in sight', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    await createBook('Zed', '2h')
    const { unmount } = show()
    // A page made here stands last whatever the table asks, until it asks anew.
    await user.type(await findField(), 'Amber{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Dune', 'Zed', 'Amber']))

    await user.click(screen.getByRole('button', { name: 'Options for Effort' }))
    await user.click(screen.getByRole('button', { name: 'Filter…' }))
    await user.click(await screen.findByRole('checkbox', { name: '2h' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(titles()).toEqual(['Zed']))
    const filters = [{ column: 'effort', op: 'any', values: ['2h'] }]
    await waitFor(async () => expect(await storedTable()).toMatchObject({ filters }))
    unmount()
    queryClient.clear()

    const { container } = show()
    const remove = await screen.findByRole('button', { name: 'Remove filter Effort is any of 2h' })
    await waitFor(() => expect(titles()).toEqual(['Zed']))
    expect(await axe(container)).toHaveNoViolations()
    await user.click(remove)
    await waitFor(() => expect(titles()).toHaveLength(3))
    // Nothing is left to keep, so the property goes too.
    expect(await storedTable()).toBeNull()
  })

  it('says so when no row matches its filters, above the row that makes a page', async () => {
    await createBook('Dune', '1h')
    await dispatch('set_property', {
      blockId: book,
      key: 'tag_table',
      value: {
        value_text: JSON.stringify({
          filters: [{ column: 'effort', op: 'any', values: ['2h'] }],
        }),
      },
    })
    show()
    expect(await screen.findByText(t('taggedItems.noneMatch'))).toBeInTheDocument()
    expect(await findField()).toBeInTheDocument()
  })

  it('takes the tag off a page from its row, and Undo puts it back', async () => {
    const user = userEvent.setup()
    await createBook('Dune')
    await createBook('Emma')
    show()
    const openMenu = async (title: string) => {
      const button = await screen.findByRole('button', { name: title })
      await user.pointer({ keys: '[MouseRight]', target: button })
    }
    await openMenu('Dune')
    await user.click(
      await screen.findByRole('menuitem', { name: t('taggedItems.removeTag', { name: 'book' }) }),
    )
    await waitFor(() => expect(titles()).toEqual(['Emma']))

    const [message, options] = vi.mocked(toast).mock.calls.at(-1) as unknown as [
      string,
      { action: { onClick: () => void } },
    ]
    expect(message).toBe(t('taggedItems.tagRemoved', { name: 'book', title: 'Dune' }))
    options.action.onClick()
    await waitFor(() => expect(titles()).toHaveLength(2))
  })

  it('moves a page to the Trash from its row, once that is confirmed', async () => {
    const user = userEvent.setup()
    await createBook('Dune')
    await createBook('Emma')
    show()
    const button = await screen.findByRole('button', { name: 'Dune' })
    await user.pointer({ keys: '[MouseRight]', target: button })
    await user.click(await screen.findByRole('menuitem', { name: t('action.delete') }))
    await user.click(await screen.findByRole('button', { name: t('action.moveToTrash') }))
    await waitFor(() => expect(titles()).toEqual(['Emma']))
  })

  it('names the page above what its menu offers on a phone', async () => {
    device.phone = true
    try {
      const user = userEvent.setup()
      await createBook('Dune')
      show()
      const button = await screen.findByRole('button', { name: 'Dune' })
      await user.pointer({ keys: '[MouseRight]', target: button })
      const sheet = await screen.findByRole('dialog', { name: t('contextMenu.blockActions') })
      expect(within(sheet).getByText('Dune')).toBeInTheDocument()
    } finally {
      device.phone = false
    }
  })

  it('keeps its sort on the tag, and asks for it when it is opened again', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    const { unmount } = show()
    const effort = await screen.findByRole('button', { name: 'Sort by Effort' })
    expect(askedSort()).toEqual([{ source: { type: 'Column', name: 'created' }, desc: true }])

    // It sorts before it is written, so a Ctrl+Z pressed then waits.
    const held = heldDuring(mockedInvoke, 'set_property')
    await user.click(effort)
    await waitFor(() => expect(held).toEqual([true]))
    await waitFor(() => expect(useUndoStore.getState().pages.get(book)?.undoStack).toHaveLength(1))
    await user.click(effort)
    await user.keyboard('{Shift>}')
    await user.click(screen.getByRole('button', { name: 'Sort by Title' }))
    await user.keyboard('{/Shift}')
    const sort = [
      { source: { type: 'Property', key: 'effort' }, desc: true },
      { source: { type: 'Column', name: 'content' }, desc: false },
    ]
    await waitFor(async () => expect(await storedTable()).toMatchObject({ sort }))
    unmount()
    queryClient.clear()
    mockedInvoke.mockClear()

    show()
    const again = await screen.findByRole('button', { name: 'Sort by Effort, 1 of 2' })
    expect(again.closest('th')).toHaveAttribute('aria-sort', 'descending')
    await waitFor(() => expect(askedSort()).toEqual(sort))
  })

  it('keeps its columns on the tag, which goes on offering a hidden one', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    const { unmount } = show()
    const first = await screen.findAllByRole('columnheader')
    const names = first.map((th) => th.textContent)
    expect(names.length).toBeGreaterThan(2)
    await user.click(screen.getByRole('button', { name: 'Options for Effort' }))
    await user.click(screen.getByRole('button', { name: 'Hide' }))
    await waitFor(async () => expect(await storedTable()).toMatchObject({ hidden: ['effort'] }))
    // A sort leaves the columns as they are.
    await user.click(screen.getByRole('button', { name: 'Sort by Title' }))
    await waitFor(async () =>
      expect(await storedTable()).toMatchObject({ hidden: ['effort'], sort: [{ desc: false }] }),
    )
    unmount()
    queryClient.clear()

    show()
    await screen.findByRole('table')
    await waitFor(() => expect(headings()).not.toContain('Effort'))
    const keys = (await dispatch('get_properties', { blockId: book })) as PropertyRow[]
    expect(keys.find(({ key }) => key === 'tag_properties')?.value_list).toContain('effort')

    await user.click(screen.getByRole('button', { name: 'Choose columns' }))
    await user.click(screen.getByRole('button', { name: 'Columns as the tag lists them' }))
    await waitFor(async () => expect(await storedTable()).toMatchObject({ order: [], hidden: [] }))
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(names)
  })

  it('holds nothing on the tag once no heading sorts', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    show()
    const effort = await screen.findByRole('button', { name: 'Sort by Effort' })
    await user.click(effort)
    await waitFor(async () => expect(await storedTable()).not.toBeNull())
    await user.click(effort)
    await user.click(effort)
    await waitFor(async () => expect(await storedTable()).toBeNull())
    expect(effort.closest('th')).toHaveAttribute('aria-sort', 'none')
  })

  it('keeps the later of two quick changes when the rows are read between their writes', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    show()
    const effort = await screen.findByRole('button', { name: 'Sort by Effort' })
    const { held } = holdInvoke(mockedInvoke, (command) => command === 'set_property')
    await user.click(effort)
    await user.click(effort)
    act(() => held[0]?.())
    await waitFor(() => expect(held).toHaveLength(2))

    // What the first write's own event does.
    const read = queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
    held[1]?.()
    await act(async () => {
      await read
      // The query tells the table of its rows in the next task.
      await setTimeout(0)
    })
    expect(effort.closest('th')).toHaveAttribute('aria-sort', 'descending')
    expect(await storedTable()).toMatchObject({ sort: [{ desc: true }] })
  })

  it('says so and shows its old order when the sort cannot be saved', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '1h')
    show()
    const effort = await screen.findByRole('button', { name: 'Sort by Effort' })
    refuseInvoke(mockedInvoke, ['set_property'])
    await user.click(effort)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('taggedItems.tableSaveFailed')))
    await waitFor(() => expect(effort.closest('th')).toHaveAttribute('aria-sort', 'none'))
  })

  it('shows a page that was there already though it is not among the rows loaded', async () => {
    const user = userEvent.setup()
    // The mock lists by id, so the first page of rows leaves out the page made last.
    readThreeRowsAtATime()
    for (let n = 1; n <= 3; n++) await createBook(`Book ${n}`)
    await createPage('Old one')
    show()

    await user.type(await findField(), 'Old one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Old one'))
    expect(titles()).toHaveLength(4)
  })

  it('takes the only page tagged here out again on Undo', async () => {
    const user = userEvent.setup()
    await createPage('Old one')
    show()

    await user.type(await findField(), 'Old one{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Old one']))
    const options = vi.mocked(toast.success).mock.lastCall?.[1] as unknown as {
      action: { onClick: () => void }
    }
    act(() => options.action.onClick())
    await waitFor(() => expect(titles()).toEqual([]))
  })

  it('says so when a page tagged here cannot be read, and reads it again', async () => {
    const user = userEvent.setup()
    readThreeRowsAtATime()
    for (let n = 1; n <= 3; n++) await createBook(`Book ${n}`)
    await createPage('Old one')
    show()
    const field = await findField()
    const restore = refuseInvoke(mockedInvoke, ['get_block'])

    await user.type(field, 'Old one{Enter}')
    const alert = await screen.findByRole('alert')
    expect(titles()).toHaveLength(3)
    expect(logger.error).toHaveBeenCalledWith(
      'TaggedTable',
      'failed to load the pages tagged here',
      expect.anything(),
      expect.anything(),
    )
    restore()
    await user.click(within(alert).getByRole('button', { name: t('action.retry') }))
    await waitFor(() => expect(titles().at(-1)).toBe('Old one'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers no write of its fields while they could not be read, and reads them again', async () => {
    const user = userEvent.setup()
    const id = await createTag('book/novel', ['project'])
    const restore = refuseInvoke(mockedInvoke, ['get_properties'])
    show(id, 'book/novel')

    const alert = await screen.findByRole('alert')
    expect(screen.queryByTestId('tagged-table')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('property.addProperty') })).toBeNull()
    restore()
    await user.click(within(alert).getByRole('button', { name: t('action.retry') }))
    await screen.findByTestId('tagged-table')
    expect(headings()).toEqual(['Title', 'Project', 'Effort', 'Context', ''])
  })

  it('has its pages and the blocks with a value in the table, and counts the other blocks below it', async () => {
    await createBook('Dune')
    const tagged = async (content: string): Promise<string> => {
      const block = (await dispatch('create_block', {
        blockType: 'content',
        content,
        parentId: SEED_IDS.PAGE_MEETINGS,
        index: null,
        scope: { kind: 'active', space_id: SPACE },
        blockId: null,
      })) as BlockRow
      await dispatch('add_tag', { blockId: block.id, tagId: book })
      return block.id
    }
    const read = await tagged('Read chapter one')
    await dispatch('set_property', { blockId: read, key: 'effort', value: { value_text: '2h' } })
    for (let n = 1; n <= 51; n++) await tagged(`Quote ${n}`)
    show()

    await screen.findByRole('button', { name: 'Edit Effort: 2h' })
    expect(titles()).toEqual(['Dune', 'Read chapter one'])
    const below = await screen.findByRole('region', {
      name: t('taggedItems.alsoTagged', { n: 51 }),
    })
    expect(within(below).queryByText('Read chapter one')).not.toBeInTheDocument()
    expect(within(below).getByText('Quote 1')).toBeInTheDocument()
  })

  it('shows a page tagged elsewhere when it is opened again', async () => {
    await createBook('Dune')
    const { unmount } = show()
    await screen.findByRole('button', { name: 'Dune' })
    unmount()

    await createBook('Zed')
    show()
    expect(await screen.findByRole('button', { name: 'Zed' })).toBeInTheDocument()
  })

  it('opens a page from its title, and a block on the page it is on', async () => {
    const user = userEvent.setup()
    const dune = await createBook('Dune')
    const untitled = await createBook('')
    const block = SEED_IDS.BLOCK_MTG_1
    await dispatch('add_tag', { blockId: block, tagId: book })
    await dispatch('set_property', { blockId: block, key: 'effort', value: { value_text: '2h' } })
    show()

    await user.click(await screen.findByRole('button', { name: 'Dune' }))
    expect(onNavigate).toHaveBeenLastCalledWith(dune, 'Dune')
    await user.click(screen.getByRole('button', { name: '(empty)' }))
    expect(onNavigate).toHaveBeenLastCalledWith(untitled, t('common.untitled'))

    const row = screen.getByRole('button', { name: 'Edit Effort: 2h' }).closest('tr')
    await user.click(within(row as HTMLElement).getAllByRole('button')[0] as HTMLElement)
    expect(onNavigate).toHaveBeenLastCalledWith(SEED_IDS.PAGE_MEETINGS, 'Meetings', block)
  })

  it('shows the values of a page made here', async () => {
    const user = userEvent.setup()
    const old = await createPage('Old one')
    await dispatch('set_property', { blockId: old, key: 'effort', value: { value_text: '1h' } })
    show()

    await user.type(await findField(), 'Old one{Enter}')
    expect(await screen.findByRole('button', { name: 'Edit Effort: 1h' })).toBeInTheDocument()
  })

  it('leaves out a page tagged here once it is in the Trash, and keeps the others', async () => {
    const user = userEvent.setup()
    readThreeRowsAtATime()
    for (let n = 1; n <= 3; n++) await createBook(`Book ${n}`)
    const old = await createPage('Old one')
    await createPage('Older one')
    show()
    await user.type(await findField(), 'Old one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Old one'))
    await dispatch('delete_block', { blockId: old })

    await user.type(await findField(), 'Older one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Older one'))
    expect(titles()).toHaveLength(4)
  })

  it('keeps its rows under the error when a later read fails', async () => {
    const user = userEvent.setup()
    await createBook('Dune')
    show()
    await screen.findByRole('button', { name: 'Dune' })
    const restore = refuseInvoke(mockedInvoke, ['run_advanced_query'])

    await user.type(await findField(), 'Amber{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Dune', 'Amber']))
    // Once, over the rows; the retry takes it away.
    expect(await screen.findByRole('alert')).toHaveTextContent(t('taggedItems.loadFailed'))
    restore()
    await user.click(screen.getByRole('button', { name: t('action.retry') }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(titles()).toEqual(['Dune', 'Amber'])
  })

  it('says so when the rows cannot be read, and reads them again', async () => {
    const user = userEvent.setup()
    await createBook('Dune')
    const restore = refuseInvoke(mockedInvoke, ['get_batch_properties'])
    show()

    expect(await screen.findByText(t('taggedItems.loadFailed'))).toBeInTheDocument()
    restore()
    await user.click(screen.getByRole('button', { name: t('action.retry') }))
    await waitFor(() => expect(titles()).toEqual(['Dune']))
  })

  it('has no a11y violations', async () => {
    await createBook('Dune', '1h')
    const { container } = show()
    await screen.findByText('Dune')
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
