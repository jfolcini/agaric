/**
 * A tag with fields on its own page, against the mock backend: the table's
 * columns and rows, where a page made in its last row stands, and a listing
 * that cannot be read.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock, mockInvokeCommands, refuseInvoke } from '@/__tests__/helpers/invoke'
import { TaggedItemsSection } from '@/components/pages/TaggedItemsSection'
import type { BlockRow, PropertyRow, ResolvedBlock, TagCacheRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { invalidateNameCaches } from '@/lib/name-change-bus'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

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

const headings = () => screen.getAllByRole('columnheader').map((th) => th.textContent)

const findField = () =>
  screen.findByRole('textbox', { name: t('taggedItems.newPage', { name: 'book' }) })

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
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
        key: 'tag_nested_rows',
      }),
    )
    expect(toggle).not.toBeChecked()
    releaseOff()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const rows = (await dispatch('get_properties', { blockId: book })) as PropertyRow[]
    expect(rows.map((row) => row.key)).not.toContain('tag_nested_rows')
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
    await createBook('Dune', '1h')
    await createBook('Zed', '2h')
    show()

    await user.type(await findField(), 'Amber{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Dune', 'Zed', 'Amber']))
    await user.click(screen.getByRole('button', { name: /^Sort by Title/ }))
    expect(titles()).toEqual(['Amber', 'Dune', 'Zed'])

    await user.type(await findField(), 'Beloved{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Amber', 'Dune', 'Zed', 'Beloved']))
  })

  it('shows a page that was there already though it is not among the rows loaded', async () => {
    const user = userEvent.setup()
    // The mock lists by id, so a first page of 50 leaves out the page made last.
    for (let n = 1; n <= 50; n++) await createBook(`Book ${n}`)
    await createPage('Old one')
    show()

    await user.type(await findField(), 'Old one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Old one'))
    expect(titles()).toHaveLength(51)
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
    for (let n = 1; n <= 50; n++) await createBook(`Book ${n}`)
    await createPage('Old one')
    show()
    const field = await findField()
    const restore = refuseInvoke(mockedInvoke, ['get_block'])

    await user.type(field, 'Old one{Enter}')
    const alert = await screen.findByRole('alert')
    expect(titles()).toHaveLength(50)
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

  it('shows and sorts by the values, also of a page made here', async () => {
    const user = userEvent.setup()
    await createBook('Dune', '4h')
    const old = await createPage('Old one')
    await dispatch('set_property', { blockId: old, key: 'effort', value: { value_text: '1h' } })
    show()
    await screen.findByRole('button', { name: 'Edit Effort: 4h' })

    await user.type(await findField(), 'Old one{Enter}')
    expect(await screen.findByRole('button', { name: 'Edit Effort: 1h' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Sort by Effort/ }))
    expect(titles()).toEqual(['Old one', 'Dune'])
  })

  it('leaves out a page tagged here once it is in the Trash, and keeps the others', async () => {
    const user = userEvent.setup()
    for (let n = 1; n <= 50; n++) await createBook(`Book ${n}`)
    const old = await createPage('Old one')
    await createPage('Older one')
    show()
    await user.type(await findField(), 'Old one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Old one'))
    await dispatch('delete_block', { blockId: old })

    await user.type(await findField(), 'Older one{Enter}')
    await waitFor(() => expect(titles().at(-1)).toBe('Older one'))
    expect(titles()).toHaveLength(51)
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
