/**
 * New on a tag's page, against the mock backend: what becomes of the title,
 * and what is said when the page is refused, had the tag, or cannot be tagged.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { TaggedItemsSection } from '@/components/pages/TaggedItemsSection'
import type { BlockRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { newestInView, useUndoStore } from '@/stores/undo'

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

const show = (tagId = book, tagName = 'book') =>
  render(<TaggedItemsSection tagId={tagId} tagName={tagName} onNavigateToPage={vi.fn()} />)

const titles = () =>
  within(screen.getByTestId('tagged-table'))
    .getAllByRole('row')
    .slice(1, -1)
    .map((row) => within(row).getAllByRole('button')[0]?.textContent)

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

describe('NewTaggedPage', () => {
  it('asks for the title again when the page is refused, and says why', async () => {
    const user = userEvent.setup()
    show()

    await user.type(await findField(), 'Tag/book{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.pageTitleReserved'))
    const field = await findField()
    expect(field).toHaveValue('Tag/book')
    expect(field).toBeInvalid()
    expect(field).toHaveAccessibleDescription(t('tags.pageTitleReserved'))
    await user.type(field, 's')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(field).toBeValid()
  })

  it('makes nothing of a blank title', async () => {
    const user = userEvent.setup()
    show()
    const before = blocks.size

    await user.type(await findField(), '  {Enter}')

    expect(blocks.size).toBe(before)
    expect(await findField()).toHaveValue('  ')
  })

  it('offers to tag the page again when only the tag failed', async () => {
    const user = userEvent.setup()
    show()
    const field = await findField()
    refuseInvoke(mockedInvoke, ['add_tag'], 1)

    await user.type(field, 'Piranesi{Enter}')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        t('taggedItems.tagFailed', { title: 'Piranesi', name: 'book' }),
        expect.anything(),
      ),
    )
    expect([...blocks.values()].filter((b) => b['content'] === 'Piranesi')).toHaveLength(1)

    const options = vi.mocked(toast.error).mock.lastCall?.[1] as unknown as {
      action: { onClick: () => void }
    }
    options.action.onClick()
    await waitFor(() => expect(titles()).toEqual(['Piranesi']))
    expect([...blocks.values()].filter((b) => b['content'] === 'Piranesi')).toHaveLength(1)
  })

  it('tags the page that has the title, and Undo takes the tag back', async () => {
    const user = userEvent.setup()
    const dune = await createPage('Dune')
    show()
    useUndoStore
      .getState()
      .onNewAction('OLDER', [{ device_id: 'D', seq: 1 }], undefined, { offPage: true })

    await user.type(await findField(), 'Amber{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Amber']))
    // Nothing undoes the new page, so nothing older goes in its place.
    expect(newestInView('undo')).toBeNull()
    expect(toast.success).not.toHaveBeenCalled()

    await user.type(await findField(), 'Dune{Enter}')
    await waitFor(() => expect(titles()).toEqual(['Amber', 'Dune']))
    expect(toast.success).toHaveBeenCalledWith(
      t('taggedItems.pageTagged', { title: 'Dune', name: 'book' }),
      expect.anything(),
    )
    const options = vi.mocked(toast.success).mock.lastCall?.[1] as unknown as {
      action: { onClick: () => void }
    }
    expect(newestInView('undo')).toBe(dune)
    options.action.onClick()
    await waitFor(() => expect(titles()).toEqual(['Amber']))
  })

  it('offers to tag again when the page was there but the tag failed', async () => {
    const user = userEvent.setup()
    await createPage('Dune')
    show()
    await findField()
    refuseInvoke(mockedInvoke, ['add_tag'])

    await user.type(await findField(), 'Dune{Enter}')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        t('taggedItems.tagFailed', { title: 'Dune', name: 'book' }),
        expect.anything(),
      ),
    )
    expect(titles()).toEqual([])
  })

  it('empties on Escape, and drops what was said of the title', async () => {
    const user = userEvent.setup()
    show()
    await user.type(await findField(), 'Tag/book{Enter}')
    await screen.findByRole('alert')
    await user.keyboard('{Escape}')

    expect(await findField()).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'leaves an Enter that ends a composition to the input method: %o',
    async (sign) => {
      const user = userEvent.setup()
      show()
      await user.type(await findField(), 'Dune')
      fireEvent.keyDown(await findField(), { key: 'Enter', ...sign })
      expect(await findField()).toHaveValue('Dune')
    },
  )

  it('says when the page had the tag already', async () => {
    const user = userEvent.setup()
    await createBook('Dune')
    await createBook('Emma')
    show()

    await user.type(await findField(), 'Dune{Enter}')

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        t('taggedItems.pageHadTag', { title: 'Dune', name: 'book' }),
      ),
    )
    expect(titles()).toEqual(['Emma', 'Dune'])
    await user.type(await findField(), 'Dune{Enter}')
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2))
    expect(titles()).toEqual(['Emma', 'Dune'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('stands under the pages of a tag without fields', async () => {
    const user = userEvent.setup()
    const id = await createTag('film', [])
    show(id, 'film')

    const pages = await screen.findByRole('region', { name: 'Pages' })
    await user.type(within(pages).getByRole('textbox'), 'Solaris{Enter}')
    expect(await within(pages).findByRole('listitem')).toHaveTextContent('Solaris')
  })

  it('has no a11y violations, also with a refused title', async () => {
    const user = userEvent.setup()
    const { container } = show()
    await user.type(await findField(), 'Tag/book{Enter}')
    await screen.findByRole('alert')
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
