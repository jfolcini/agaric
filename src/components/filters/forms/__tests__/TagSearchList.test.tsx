/**
 * Tests for TagSearchList — the inline tag search the agenda, Pages and
 * backlink tag filters share.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import type { TagCacheRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function tagRow(tag_id: string, name: string): TagCacheRow {
  return { tag_id, name, usage_count: 0, updated_at: '2026-01-01T00:00:00Z' }
}

const WORK = tagRow('01TAGWORK', 'work')
const WORKOUT = tagRow('01TAGWORKOUT', 'workout')
const WIKI = tagRow('01TAGWIKI', 'wiki')

function stubTags(tags: TagCacheRow[]): void {
  stubInvoke(mockedInvoke, {
    list_all_tags_in_space: ({ scope }) =>
      (scope as { space_id: string }).space_id === 'SPACE_TEST' ? tags : [],
  })
}

function optionNames(): string[] {
  return screen.getAllByRole('option').map((o) => o.textContent ?? '')
}

/** Types `query` in the search of the list over `tags`, once those are listed. */
async function search(tags: TagCacheRow[], query: string): Promise<void> {
  stubTags(tags)
  render(<TagSearchList onSelect={vi.fn()} />)
  await screen.findAllByRole('option')
  await userEvent.type(screen.getByRole('combobox'), query)
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  stubTags([WIKI, WORK, WORKOUT])
})

describe('TagSearchList', () => {
  it("lists the active space's tags, read once however much is typed", async () => {
    render(<TagSearchList onSelect={vi.fn()} />)
    expect(screen.getByRole('combobox', { name: t('search.searchTags') })).toHaveFocus()
    expect(screen.getByPlaceholderText(t('search.searchTags'))).toHaveFocus()
    expect(document.querySelector('.animate-spin')).toBeInTheDocument()
    expect(screen.queryByText(t('search.noTagsFound'))).not.toBeInTheDocument()

    await waitFor(() => expect(optionNames()).toEqual(['wiki', 'work', 'workout']))
    expect(document.querySelector('.animate-spin')).not.toBeInTheDocument()

    await userEvent.type(screen.getByRole('combobox'), 'wo')
    expect(optionNames()).toEqual(['work', 'workout'])
    expect(mockedInvoke).toHaveBeenCalledTimes(1)
  })

  it('finds any part of the name, those that start with the text first', async () => {
    await search(
      ['area/alpha', 'beta', 'project/alpha', 'z-alphabet', 'Alpha-team'].map((name) =>
        tagRow(name, name),
      ),
      'alpha',
    )

    expect(optionNames()).toEqual(['Alpha-team', 'area/alpha', 'project/alpha', 'z-alphabet'])
  })

  it('does not find a name that only holds the letters apart', async () => {
    await search([WORK, tagRow('01TAGWARK', 'w-o-r-k')], 'work')

    expect(optionNames()).toEqual(['work'])
  })

  it.each([
    ['straße/süd', 'STRASSE'],
    ['project/naïve', ' naive '],
    ['ΟΔΟΣ', 'οδοσ'],
  ])('folds %s and the typed "%s" alike', async (name, query) => {
    await search([WORK, tagRow('01TAGFOLD', name)], query)

    expect(optionNames()).toEqual([name])
  })

  it('says "none" where no name holds the text', async () => {
    await search([WORK], 'x')

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(screen.getByText(t('search.noTagsFound'))).toBeInTheDocument()
  })

  describe('a list longer than it shows', () => {
    const numbered = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        const name = `t${String(i).padStart(3, '0')}`
        return tagRow(name, name)
      })

    it('says that there are more, and shows them once the text narrows it', async () => {
      stubTags(numbered(51))
      const { container } = render(<TagSearchList onSelect={vi.fn()} />)
      expect(await screen.findAllByRole('option')).toHaveLength(50)
      expect(screen.getByText(t('search.moreTags'))).toBeInTheDocument()
      expect(await axe(container)).toHaveNoViolations()

      await userEvent.type(screen.getByRole('combobox'), '050')
      expect(optionNames()).toEqual(['t050'])
      expect(screen.queryByText(t('search.moreTags'))).not.toBeInTheDocument()
    })

    it('says nothing where every tag is shown', async () => {
      stubTags(numbered(50))
      render(<TagSearchList onSelect={vi.fn()} />)

      expect(await screen.findAllByRole('option')).toHaveLength(50)
      expect(screen.queryByText(t('search.moreTags'))).not.toBeInTheDocument()
    })
  })

  it('hands the picked row to onSelect', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<TagSearchList onSelect={onSelect} />)

    await user.click(await screen.findByRole('option', { name: 'workout' }))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(WORKOUT)
  })

  describe('where a tag may be made', () => {
    const createRow = (name: string) =>
      screen.queryByRole('option', { name: t('pageHeader.createTag', { name }) })
    const made = {
      ...makeBlockRow({ id: '01TAGMADE', block_type: 'tag', content: 'deep-work' }),
      op_refs: [],
    }

    async function type(query: string): Promise<{ onSelect: ReturnType<typeof vi.fn> }> {
      const onSelect = vi.fn()
      render(<TagSearchList canCreate onSelect={onSelect} />)
      await screen.findByRole('option', { name: 'work' })
      await userEvent.type(screen.getByRole('combobox'), query)
      return { onSelect }
    }

    it('makes the tag named with dashes, in this space, and selects it', async () => {
      const asked: unknown[] = []
      stubInvoke(mockedInvoke, {
        list_all_tags_in_space: () => [WORK],
        create_block: (args) => {
          asked.push(args)
          return made
        },
      })
      const { onSelect } = await type('#deep work')

      expect(optionNames()).toEqual([t('pageHeader.createTag', { name: 'deep-work' })])
      await userEvent.keyboard('{Enter}')

      await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1))
      expect(onSelect.mock.lastCall?.[0]).toMatchObject({ tag_id: '01TAGMADE', name: 'deep-work' })
      expect(asked).toEqual([
        expect.objectContaining({
          blockType: 'tag',
          content: 'deep-work',
          scope: { kind: 'active', space_id: 'SPACE_TEST' },
        }),
      ])
    })

    it('comes last, under the tags that hold the text', async () => {
      await type('wor')

      expect(optionNames()).toEqual(['work', 'workout', t('pageHeader.createTag', { name: 'wor' })])
    })

    it('is not offered for the name of a tag in another case', async () => {
      await type('WORK')

      expect(optionNames()).toEqual(['work', 'workout'])
      expect(createRow('WORK')).not.toBeInTheDocument()
    })

    it('says so when the tag was not made, and selects nothing', async () => {
      stubInvoke(mockedInvoke, {
        list_all_tags_in_space: () => [WORK],
        create_block: () => Promise.reject(new Error('disk full')),
      })
      const { onSelect } = await type('yoga')
      await userEvent.keyboard('{Enter}')

      await waitFor(() =>
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('tags.createFailed')),
      )
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  it('offers to make no tag in a filter', async () => {
    await search([WORK], 'yoga')

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('marks the rows the caller reports as selected', async () => {
    render(<TagSearchList onSelect={vi.fn()} isSelected={(tag) => tag.name === 'work'} />)

    expect(await screen.findByRole('option', { name: 'work' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByRole('option', { name: 'wiki' })).toHaveAttribute('aria-checked', 'false')
    const ticked = screen.getAllByRole('option').filter((row) => row.querySelector('svg'))
    expect(ticked.map((row) => row.textContent)).toEqual(['work'])
  })

  it('shows the tags of the space it is now in', async () => {
    render(<TagSearchList onSelect={vi.fn()} />)
    await screen.findByRole('option', { name: 'work' })

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })

    expect(await screen.findByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('lists a tag made since it was last open', async () => {
    const { unmount } = render(<TagSearchList onSelect={vi.fn()} />)
    await screen.findByRole('option', { name: 'work' })
    unmount()
    stubTags([WIKI, WORK, WORKOUT, tagRow('01TAGNEW', 'yoga')])

    render(<TagSearchList onSelect={vi.fn()} />)

    expect(await screen.findByRole('option', { name: 'yoga' })).toBeInTheDocument()
  })

  it('asks nothing with no active space', () => {
    useSpaceStore.setState({ currentSpaceId: null })
    render(<TagSearchList onSelect={vi.fn()} />)

    expect(screen.getByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('logs a failed read and shows the empty state', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    stubInvoke(mockedInvoke, {
      list_all_tags_in_space: () => Promise.reject(new Error('tag backend unavailable')),
    })
    render(<TagSearchList onSelect={vi.fn()} />)

    expect(await screen.findByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(warn).toHaveBeenCalledWith(
      'useSpaceTags',
      'reading the tags failed',
      { spaceId: 'SPACE_TEST' },
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('has no axe violations with results listed', async () => {
    const { container } = render(
      <TagSearchList onSelect={vi.fn()} isSelected={(tag) => tag.name === 'work'} />,
    )
    expect(await screen.findByRole('option', { name: 'work' })).toBeInTheDocument()

    expect(await axe(container)).toHaveNoViolations()
  })
})
