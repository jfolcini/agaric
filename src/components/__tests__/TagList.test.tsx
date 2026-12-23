// @vitest-environment jsdom
// Tag pills now render `var(--accent-*)` inline backgrounds. happy-dom's
// CSS parser rejects `var(--…)` values (drops them, leaving an empty style),
// so the accent-token assertions below would see ''. jsdom preserves the raw
// inline style string. Pinned to jsdom for the same reason as
// SpaceAccentBadge.test.tsx (which also asserts on accent CSS vars).

/**
 * Tests for TagList component.
 *
 * Validates:
 *  - Initial render loads tags
 *  - Creating a tag via the form
 *  - Deleting a tag (with confirmation dialog)
 *  - Renaming a tag (via rename dialog)
 *  - Empty state
 *  - Clickable tag names (onTagClick callback)
 *  - Error feedback via toast on failed operations
 *  - Disabled state styling for Add Tag button
 * Tag color picker
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  type TypedInvokeHandlers,
  mockInvokeCommands,
} from '@/__tests__/helpers/invoke'
import { answerNestedRename } from '@/__tests__/helpers/nested-rename'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { TagList } from '@/components/TagList'
import { i18n, t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import { invalidateNameCaches, subscribeToNameChanges } from '@/lib/name-change-bus'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'
import { selectRecentPagesForSpace, useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

// jsdom gives the scroll viewport no height, so the real virtualizer mounts no
// rows. Every row renders unless a test sets `virtualWindow.size`.
const virtualWindow = vi.hoisted(() => ({ size: null as number | null }))
vi.mock('@tanstack/react-virtual', () => mockReactVirtual({ windowSize: () => virtualWindow.size }))

const mockedInvoke = vi.mocked(invoke)
const mockedToastError = vi.mocked(toast.error)
const mockedToastSuccess = vi.mocked(toast.success)

type TagCacheRow = CommandReturns['list_all_tags_in_space'][number]

function makeTag(id: string, name: string, usageCount = 0): TagCacheRow {
  return {
    tag_id: id,
    name,
    usage_count: usageCount,
    updated_at: '2025-01-15T00:00:00Z',
  }
}

/**
 * Install a COMMAND-KEYED `invoke` implementation for one test.
 *
 * The positional `mockResolvedValueOnce` queue this replaced
 * was consumed in call order regardless of command, so the tag-list read and
 * the mutation under test were only ever matched up by luck.
 */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}) {
  mockedInvoke.mockImplementation(
    // Opening a page stamps it for the Pages view's "Last opened" sort.
    mockInvokeCommands({
      list_all_tags_in_space: () => [],
      record_page_open: () => null,
      ...handlers,
    }),
  )
}

/** {@link stubInvoke} with the tag-list read seeded. */
function stubTags(tags: TagCacheRow[], handlers: Readonly<TypedInvokeHandlers> = {}) {
  stubInvoke({ list_all_tags_in_space: () => tags, ...handlers })
}

/** Find the trash (delete) button within a tag row via its aria-label. */
function findTrashButton(tagRow: HTMLElement): HTMLButtonElement {
  return within(tagRow).getByRole('button', { name: /delete tag/i })
}

/** Find the rename button within a tag row via its aria-label. */
function findRenameButton(tagRow: HTMLElement): HTMLButtonElement {
  return within(tagRow).getByRole('button', { name: /rename tag/i })
}

/** Find the color button within a tag row via its aria-label. */
function findColorButton(tagRow: HTMLElement): HTMLButtonElement {
  return within(tagRow).getByRole('button', { name: /set tag color/i })
}

beforeEach(() => {
  vi.clearAllMocks()
  virtualWindow.size = null
  localStorage.removeItem('tag-colors')
  useResolveStore.setState({ tagColors: {} })
  // b1 — `list_all_tags_in_space` is required-active; seed an active space
  // so the tag-list load runs.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('TagList', () => {
  it('renders create form on mount', async () => {
    stubTags([])

    render(<TagList />)

    await waitFor(() => {
      expect(screen.getByPlaceholderText('New tag name...')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /Add tag/i })).toBeInTheDocument()
  })

  it('loads and renders tags', async () => {
    stubTags([makeTag('T1', 'important', 3), makeTag('T2', 'work', 7)])

    render(<TagList />)

    expect(await screen.findByText('important')).toBeInTheDocument()
    expect(screen.getByText('work')).toBeInTheDocument()
  })

  // limit-clamp-followup — pins that the initial load goes through
  // `list_all_tags_in_space` (no clamp, no pagination) and NOT through
  // `list_tags_by_prefix` (clamped at MAX_TAGS_PREFIX=200).  Regressing
  // back to the prefix call would silently truncate workspaces with
  // more than 200 tags.
  it('loadTags routes through list_all_tags_in_space (limit-clamp-followup)', async () => {
    stubTags([makeTag('T1', 'a-tag')])

    render(<TagList />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_all_tags_in_space',
        expect.objectContaining({ scope: { kind: 'active', space_id: 'SPACE_TEST' } }),
      )
    })
    // Belt-and-braces: the legacy prefix command must not be invoked
    // on initial load.
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_tags_by_prefix', expect.anything())
  })

  it('does not load tags when no space is active (b1)', async () => {
    // b1 — `list_all_tags_in_space` is required-active. With no active space
    // the load short-circuits to an empty list rather than dispatching a
    // Global scope (which the backend rejects).
    useSpaceStore.setState({ currentSpaceId: null })

    render(<TagList />)

    await new Promise((r) => setTimeout(r, 0))
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_all_tags_in_space', expect.anything())
  })

  it('displays usage counts next to tag names', async () => {
    stubTags([makeTag('T1', 'important', 3), makeTag('T2', 'work', 7)])

    render(<TagList />)

    expect(await screen.findByText('important')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('exposes a stable tag-item-<name> data-testid on each tag button', async () => {
    stubTags([makeTag('T1', 'important', 3), makeTag('T2', 'work', 7)])

    render(<TagList />)

    // Wait for the tag buttons to render, then assert on the data-testid used
    // by the E2E suite to survive the usage_count suffix in the visible text.
    expect(await screen.findByTestId('tag-item-important')).toBeInTheDocument()
    expect(screen.getByTestId('tag-item-work')).toBeInTheDocument()
  })

  it('nests a tag under the name it shares a prefix with (#6760)', async () => {
    stubTags([
      makeTag('T1', 'projects/web/site', 1),
      makeTag('T2', 'area/home', 2),
      makeTag('T3', 'projects', 3),
      makeTag('T4', 'projects/web', 4),
      makeTag('T5', 'Projects/API', 5),
      // SQLite's NOCASE folds ASCII only, so the filter keeps these two apart.
      makeTag('T6', 'été', 6),
      makeTag('T7', 'Été/x', 7),
    ])

    const { container } = render(<TagList />)

    await screen.findByTestId('tag-item-projects')
    // `projects` gathers its nested tags where its first one was listed, in
    // any case, and `area`, a name no tag holds, is a row of its own above
    // `area/home`.
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => `${row.getAttribute('aria-level')} ${row.textContent}`)).toEqual([
      '1 projects3',
      '2 web4',
      '3 site1',
      '2 API5',
      '1 area',
      '2 home2',
      '1 été6',
      '1 Été',
      '2 x7',
    ])
    // The full name stays on the tag's button, its leaf on the badge; the parent name has no button.
    expect(screen.getByTestId('tag-item-projects/web/site')).toHaveTextContent('site')
    expect(within(rows[4] as HTMLElement).queryByRole('button')).not.toBeInTheDocument()
    expect(
      within(rows[1] as HTMLElement).getByRole('button', { name: /rename tag/i }),
    ).toBeVisible()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows empty state when no tags exist', async () => {
    stubTags([])

    render(<TagList />)

    expect(await screen.findByText(/No tags yet/)).toBeInTheDocument()
  })

  it('shows skeleton loaders during initial load', () => {
    // Mock that never resolves — keeps loading state
    stubInvoke({ list_all_tags_in_space: () => new Promise<TagCacheRow[]>(() => {}) })

    const { container } = render(<TagList />)

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(3)
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })

  it('creates a tag via the form', async () => {
    const user = userEvent.setup()
    // Initial load — empty.
    // `create_block` returns `WithOps<BlockRow>`; the literal here was
    // a partial row with no `op_refs` envelope.
    stubTags([], {
      create_block: () =>
        withOps(
          makeBlockRow({ id: 'T1', block_type: 'tag', content: 'my-new-tag', position: null }),
        ),
    })

    render(<TagList />)

    await waitFor(() => {
      expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
    })

    // Type tag name and submit
    const input = screen.getByPlaceholderText('New tag name...')
    await user.type(input, 'my-new-tag')

    const addBtn = screen.getByRole('button', { name: /Add tag/i })
    await user.click(addBtn)

    // New tag should appear
    expect(await screen.findByText('my-new-tag')).toBeInTheDocument()

    // The tag is created ATOMICALLY space-scoped: the active
    // `currentSpaceId` is threaded through as an ACTIVE scope so the backend
    // stamps `blocks.space_id` in the same transaction. There is NO separate
    // best-effort `set_property(space)` follow-up.
    expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
      blockType: 'tag',
      content: 'my-new-tag',
      parentId: null,
      index: null,
      scope: { kind: 'active', space_id: 'SPACE_TEST' },
      // Tag creation supplies no client id; the binding sends null.
      blockId: null,
    })
    // No orphaning follow-up: `set_property` is never invoked for the new tag.
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())

    // Input should be cleared
    expect(input).toHaveValue('')
  })

  // The backend answers an existing name in the space (a case variant
  // too) with THAT tag, not a new one; the list already shows it.
  it('lists a tag once when the create resolves to an existing tag', async () => {
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'project')], {
      create_block: () =>
        withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'project', position: null })),
    })

    render(<TagList />)
    expect(await screen.findByTestId('tag-item-project')).toBeInTheDocument()

    await user.type(screen.getByPlaceholderText('New tag name...'), 'Project')
    await user.click(screen.getByRole('button', { name: /Add tag/i }))

    await waitFor(() => {
      expect(screen.getByPlaceholderText('New tag name...')).toHaveValue('')
    })
    expect(screen.getAllByTestId('tag-item-project')).toHaveLength(1)
  })

  it('does not submit when input is empty', async () => {
    const user = userEvent.setup()
    stubTags([])

    render(<TagList />)

    await waitFor(() => {
      expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
    })

    const addBtn = screen.getByRole('button', { name: /Add tag/i })
    expect(addBtn).toBeDisabled()

    // Type whitespace only — should still be disabled
    const input = screen.getByPlaceholderText('New tag name...')
    await user.type(input, '   ')
    expect(addBtn).toBeDisabled()
  })

  // UX #1: Tag deletion confirmation dialog
  describe('delete confirmation dialog', () => {
    it('shows AlertDialog when trash icon is clicked', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'to-delete', 2)])

      render(<TagList />)

      expect(await screen.findByText('to-delete')).toBeInTheDocument()

      // Click the trash icon (ghost variant button, not the tag name button)
      const tagRow = screen.getByText('to-delete').closest('li') as HTMLElement
      const deleteBtn = findTrashButton(tagRow)
      expect(deleteBtn).toBeInTheDocument()
      await user.click(deleteBtn)

      expect(await screen.findByText('Delete the tag “to-delete”?')).toBeInTheDocument()
      expect(screen.getByText("It comes off 2 blocks. You can't undo this.")).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Delete tag' })).toBeInTheDocument()
    })

    it('cancelling the dialog keeps the tag', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'keep-me')])

      render(<TagList />)

      expect(await screen.findByText('keep-me')).toBeInTheDocument()

      // Open dialog
      const tagRow = screen.getByText('keep-me').closest('li') as HTMLElement
      const deleteBtn = findTrashButton(tagRow)
      await user.click(deleteBtn)

      // Click Cancel
      const cancelBtn = await screen.findByRole('button', { name: /Cancel/i })
      await user.click(cancelBtn)

      // Tag should still be there, dialog should be gone
      expect(screen.getByText('keep-me')).toBeInTheDocument()
      expect(screen.queryByText(/^Delete the tag “.+”\?$/)).not.toBeInTheDocument()
    })

    it('confirming the dialog deletes the tag', async () => {
      const user = userEvent.setup()
      // `delete_block` returns `WithOps<DeleteResponse>`; `deleted_at`
      // is epoch ms, not an ISO string, and `affected_page_ids` is required.
      stubTags([makeTag('T1', 'to-delete')], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        purge_block: () => ({ block_id: 'T1', purged_count: 1 }),
      })

      render(<TagList />)

      expect(await screen.findByText('to-delete')).toBeInTheDocument()

      // Open dialog
      const tagRow = screen.getByText('to-delete').closest('li') as HTMLElement
      const deleteBtn = findTrashButton(tagRow)
      await user.click(deleteBtn)

      // Click Delete (the confirm action)
      const confirmBtn = await screen.findByRole('button', { name: 'Delete tag' })
      await user.click(confirmBtn)

      // Tag should be removed from the list
      await waitFor(() => {
        expect(screen.queryByText('to-delete')).not.toBeInTheDocument()
      })
    })

    // The delete dialog must be wired through the i18n ConfirmDialog
    // API with the destructive variant so initial focus lands on the safe
    // Cancel button (a reflex Enter dismisses, it does NOT hard-purge the tag).
    it('renders the dialog with translated strings (not hardcoded English) and the destructive variant', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'i18n-tag')])

      render(<TagList />)

      expect(await screen.findByText('i18n-tag')).toBeInTheDocument()

      const tagRow = screen.getByText('i18n-tag').closest('li') as HTMLElement
      await user.click(findTrashButton(tagRow))

      // Strings come from the i18n catalog (t()), not inline literals.
      expect(
        await screen.findByText(t('tags.deleteTitle', { name: 'i18n-tag' })),
      ).toBeInTheDocument()
      // A tag on no block has only the warning.
      expect(screen.getByText("You can't undo this.")).toBeInTheDocument()

      const cancelBtn = screen.getByRole('button', { name: t('dialog.cancel') })
      const confirmBtn = screen.getByRole('button', {
        name: new RegExp(`^${t('tags.deleteConfirm')}$`),
      })
      expect(cancelBtn).toBeInTheDocument()
      expect(confirmBtn).toBeInTheDocument()

      // Destructive variant: the confirm (Delete) button carries the
      // destructive styling and initial focus is on the safe Cancel action.
      expect(confirmBtn.className).toContain('destructive')
      expect(cancelBtn).toHaveFocus()
    })

    it('has no a11y violations with the delete dialog open', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'a11y-delete', 1)])

      const { container } = render(<TagList />)

      const tag = await screen.findByText('a11y-delete')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findTrashButton(tagRow))

      // Ensure the dialog is mounted before running axe.
      await screen.findByText(t('tags.deleteTitle', { name: 'a11y-delete' }))

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // UX #2: Tag rename dialog
  describe('rename dialog', () => {
    it('renders rename button for each tag', async () => {
      stubTags([makeTag('T1', 'alpha'), makeTag('T2', 'beta')])

      render(<TagList />)

      const alpha = await screen.findByText('alpha')
      const beta = screen.getByText('beta')
      const alphaRow = alpha.closest('li') as HTMLElement
      const betaRow = beta.closest('li') as HTMLElement

      expect(findRenameButton(alphaRow)).toBeInTheDocument()
      expect(findRenameButton(betaRow)).toBeInTheDocument()
    })

    it('clicking rename opens the rename dialog', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'my-tag')])

      render(<TagList />)

      const tag = await screen.findByText('my-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const renameBtn = findRenameButton(tagRow)
      await user.click(renameBtn)

      // The RenameDialog should open with an input pre-filled
      expect(await screen.findByDisplayValue('my-tag')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Save/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument()
    })

    it('submitting new name calls editBlock', async () => {
      const user = userEvent.setup()
      // `edit_block` returns `WithOps<BlockRow>`.
      stubTags([makeTag('T1', 'old-name')], {
        edit_block: () =>
          withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'new-name' })),
      })

      render(<TagList />)

      const tag = await screen.findByText('old-name')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findRenameButton(tagRow))

      // Clear and type new name
      const input = await screen.findByDisplayValue('old-name')
      await user.clear(input)
      await user.type(input, 'new-name')

      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'T1',
          toText: 'new-name',
          baseText: null,
        })
      })

      // Tag list should show updated name
      expect(await screen.findByText('new-name')).toBeInTheDocument()
    })

    it('empty name validation prevents submission', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'keep-name')])

      render(<TagList />)

      const tag = await screen.findByText('keep-name')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findRenameButton(tagRow))

      const input = await screen.findByDisplayValue('keep-name')
      await user.clear(input)

      // Save button should be disabled when input is empty
      const saveBtn = screen.getByRole('button', { name: /Save/i })
      expect(saveBtn).toBeDisabled()
    })

    it('shows success toast after rename', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'before')], {
        edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'after' })),
      })

      render(<TagList />)

      const tag = await screen.findByText('before')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findRenameButton(tagRow))

      const input = await screen.findByDisplayValue('before')
      await user.clear(input)
      await user.type(input, 'after')

      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastSuccess).toHaveBeenCalledWith('Tag renamed successfully.')
      })
    })

    it('asks whether the tags under it follow, and lists them renamed', async () => {
      const user = userEvent.setup()
      const batches: unknown[] = []
      stubTags([makeTag('T1', 'before'), makeTag('T2', 'Before/deep')], {
        edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'after' })),
        edit_blocks_batch: ({ edits }) => {
          batches.push(edits)
          return { skipped: [], op_refs: [] }
        },
        resolve_page_title: () => ({ title: null, page_id: null }) as never,
      })
      render(<TagList />)
      const row = (await screen.findByText('before')).closest('li') as HTMLElement
      await user.click(findRenameButton(row))
      const input = await screen.findByDisplayValue('before')
      await user.clear(input)
      await user.type(input, 'after')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      expect((await answerNestedRename(true)).renames).toEqual([
        { id: 'T2', from: 'Before/deep', to: 'after/deep' },
      ])

      await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('2 tags renamed'))
      expect(batches).toEqual([[{ blockId: 'T2', expected: 'Before/deep', toText: 'after/deep' }]])
    })

    it('shows error toast when rename fails', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'fail-rename')], {
        edit_block: () => Promise.reject(new Error('Rename failed')),
      })

      render(<TagList />)

      const tag = await screen.findByText('fail-rename')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findRenameButton(tagRow))

      const input = await screen.findByDisplayValue('fail-rename')
      await user.clear(input)
      await user.type(input, 'new-fail-name')

      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(
          expect.stringContaining('Failed to rename tag'),
        )
      })
    })

    // The toast read "Failed to rename tag: [object Object]" for any
    // IPC refusal; an uncoded one now says why, without the bridge's prefix.
    it("shows the backend's reason when it refuses the rename uncoded", async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'refused-tag')], {
        edit_block: () =>
          Promise.reject({ kind: 'validation', message: 'Validation error: name too long' }),
      })

      render(<TagList />)

      const tag = await screen.findByText('refused-tag')
      await user.click(findRenameButton(tag.closest('li') as HTMLElement))
      const input = await screen.findByDisplayValue('refused-tag')
      await user.clear(input)
      await user.type(input, 'renamed-tag')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('name too long')
      })
    })

    it('prevents renaming to an existing tag name', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag'), makeTag('T2', 'second-tag')])

      render(<TagList />)

      const tag = await screen.findByText('first-tag')
      const tagRow = tag.closest('li') as HTMLElement
      await user.click(findRenameButton(tagRow))

      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'second-tag')

      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('A tag with that name already exists.')
      })

      // editBlock should not have been called (only the initial list call)
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })

    // Tag identity is case-folded (`normalize_tag_name`), so a case
    // variant of another tag's name is that name.
    it('prevents renaming to a case variant of an existing tag name', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag'), makeTag('T2', 'Second-Tag')])

      render(<TagList />)

      const tag = await screen.findByText('first-tag')
      await user.click(findRenameButton(tag.closest('li') as HTMLElement))
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'second-TAG')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.duplicateName'))
      })
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })

    // The list can be stale; the backend's coded refusal names the
    // clash instead of the generic failure.
    it('shows the duplicate-name toast when the backend refuses the rename', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag')], {
        edit_block: () =>
          Promise.reject({
            kind: 'validation',
            code: 'DuplicatePageTitle',
            message: "a tag named 'taken' already exists in this space",
          }),
      })

      render(<TagList />)

      const tag = await screen.findByText('first-tag')
      await user.click(findRenameButton(tag.closest('li') as HTMLElement))
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'taken')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.duplicateName'))
      })
      expect(mockedToastError).not.toHaveBeenCalledWith(
        expect.stringContaining('Failed to rename tag'),
      )
    })
  })

  // A rename whose page would land on another page's title is refused
  // coded; the toast names that page as what to resolve.
  it("shows the page-in-the-way toast when the tag's page cannot follow the rename", async () => {
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'first-tag')], {
      edit_block: () =>
        Promise.reject({
          kind: 'validation',
          code: 'TagPageTitleTaken',
          message: "the page 'Tag/second' already exists",
        }),
    })

    render(<TagList />)

    const tag = await screen.findByText('first-tag')
    await user.click(findRenameButton(tag.closest('li') as HTMLElement))
    const input = await screen.findByDisplayValue('first-tag')
    await user.clear(input)
    await user.type(input, 'second')
    await user.click(screen.getByRole('button', { name: /Save/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('tags.pageTitleTaken'))
    })
    expect(mockedToastError).toHaveBeenCalledTimes(1)
  })

  // A tag name holding whitespace is refused coded; the toast says
  // to use `-`, not the generic failure.
  describe('a name holding whitespace', () => {
    const refusal = () =>
      Promise.reject({
        kind: 'validation',
        code: 'TagNameWhitespace',
        message: "the tag name 'deep work' holds whitespace; use '-' instead",
      })

    it('shows the use-a-dash toast when the backend refuses the create', async () => {
      const user = userEvent.setup()
      stubTags([], { create_block: refusal })

      render(<TagList />)

      await user.type(await screen.findByPlaceholderText('New tag name...'), 'deep work')
      await user.click(screen.getByRole('button', { name: /Add tag/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.nameHasWhitespace'))
      })
      expect(mockedToastError).toHaveBeenCalledTimes(1)
    })

    it('shows the use-a-dash toast when the backend refuses the rename', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag')], { edit_block: refusal })

      render(<TagList />)

      const tag = await screen.findByText('first-tag')
      await user.click(findRenameButton(tag.closest('li') as HTMLElement))
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'deep work')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.nameHasWhitespace'))
      })
      expect(mockedToastError).toHaveBeenCalledTimes(1)
    })
  })

  // UX #7: Clickable tag names
  describe('clickable tag names', () => {
    it('calls onTagClick when a tag name is clicked', async () => {
      const user = userEvent.setup()
      const onTagClick = vi.fn()
      stubTags([makeTag('T1', 'clickable-tag', 5)])

      render(<TagList onTagClick={onTagClick} />)

      const tagName = await screen.findByText('clickable-tag')
      await user.click(tagName)

      expect(onTagClick).toHaveBeenCalledWith('T1', 'clickable-tag')
    })

    it('opens a nameless tag under the localized Untitled label, not an English literal', async () => {
      const user = userEvent.setup()
      const onTagClick = vi.fn()
      stubTags([makeTag('T1', '', 1)])
      // A distinct string stands in for another locale's label.
      const english = t('block.untitled')
      i18n.addResource('en', 'translation', 'block.untitled', 'Sin nombre')
      try {
        render(<TagList onTagClick={onTagClick} />)

        await user.click(await screen.findByTestId('tag-item-Sin nombre'))

        expect(onTagClick).toHaveBeenCalledWith('T1', 'Sin nombre')
      } finally {
        i18n.addResource('en', 'translation', 'block.untitled', english)
      }
    })

    it('calls onTagClick with correct args for each tag', async () => {
      const user = userEvent.setup()
      const onTagClick = vi.fn()
      stubTags([makeTag('T1', 'alpha', 1), makeTag('T2', 'beta', 2)])

      render(<TagList onTagClick={onTagClick} />)

      const betaTag = await screen.findByText('beta')
      await user.click(betaTag)

      expect(onTagClick).toHaveBeenCalledWith('T2', 'beta')
    })

    it('does not crash when onTagClick is not provided', async () => {
      stubTags([makeTag('T1', 'no-handler')])

      render(<TagList />)

      // Should render without errors
      expect(await screen.findByText('no-handler')).toBeInTheDocument()
    })
  })

  // UX #8: Error feedback on failed operations
  describe('error feedback', () => {
    it('reports a failed tag load once, in the inline alert and not as a toast', async () => {
      stubInvoke({ list_all_tags_in_space: () => Promise.reject(new Error('Network error')) })

      render(<TagList />)

      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load tags')
      expect(mockedToastError).not.toHaveBeenCalled()
    })

    it('shows toast on failed tag creation', async () => {
      const user = userEvent.setup()
      stubTags([], { create_block: () => Promise.reject(new Error('Create failed')) })

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
      })

      const input = screen.getByPlaceholderText('New tag name...')
      await user.type(input, 'fail-tag')
      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      await user.click(addBtn)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(
          expect.stringContaining('Failed to create tag'),
        )
      })
    })

    // When the backend rejects `create_block` with the new
    // discriminated `conflict` kind (sqlx UNIQUE-constraint violation),
    // the toast should surface the friendly "already exists" message
    // and NOT the generic "Failed to create tag" fallback.
    it('shows the "already exists" toast on kind="conflict" creation rejection', async () => {
      const user = userEvent.setup()
      stubTags([], {
        create_block: () => Promise.reject({ kind: 'conflict', message: 'UNIQUE failed' }),
      })

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
      })

      const input = screen.getByPlaceholderText('New tag name...')
      await user.type(input, 'duplicate-tag')
      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      await user.click(addBtn)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.duplicateName'))
      })
      // Make sure we did NOT also fire the generic toast.
      expect(mockedToastError).not.toHaveBeenCalledWith(
        expect.stringContaining('Failed to create tag'),
      )
    })

    it('shows toast on failed tag deletion', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'fail-delete')], {
        delete_block: () => Promise.reject(new Error('Delete failed')),
      })

      render(<TagList />)

      expect(await screen.findByText('fail-delete')).toBeInTheDocument()

      // Open dialog and confirm
      const tagRow = screen.getByText('fail-delete').closest('li') as HTMLElement
      const deleteBtn = findTrashButton(tagRow)
      await user.click(deleteBtn)
      const confirmBtn = await screen.findByRole('button', { name: 'Delete tag' })
      await user.click(confirmBtn)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(
          expect.stringContaining('Failed to delete tag'),
        )
      })
    })

    it('drops the tag from the list when only its purge fails', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'half-deleted'), makeTag('T2', 'kept')], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        purge_block: () => Promise.reject(new Error('Purge failed')),
      })
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TagList />)
        const tag = await screen.findByText('half-deleted')
        await user.click(findTrashButton(tag.closest('li') as HTMLElement))
        await user.click(await screen.findByRole('button', { name: 'Delete tag' }))

        await waitFor(() => expect(screen.queryByText('half-deleted')).not.toBeInTheDocument())
        expect(screen.getByText('kept')).toBeInTheDocument()
        expect(changes).toEqual([
          { kind: 'removed', entity: 'tag', id: 'T1', spaceId: 'SPACE_TEST' },
        ])
        await waitFor(() => expect(mockedToastError).toHaveBeenCalledOnce())
        expect(mockedToastError).toHaveBeenCalledWith(t('tags.purgeFailed'))
      } finally {
        unsubscribe()
      }
    })
  })

  // UX #10: Add Tag disabled state styling
  describe('disabled state styling', () => {
    it('Add Tag button is disabled when input is empty', async () => {
      stubTags([])

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByPlaceholderText('New tag name...')).toBeInTheDocument()
      })

      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      expect(addBtn).toBeDisabled()
    })

    it('Add Tag button has opacity-50 styling when disabled', async () => {
      stubTags([])

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByPlaceholderText('New tag name...')).toBeInTheDocument()
      })

      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      expect(addBtn).toBeDisabled()
      // The button component's built-in disabled variant applies disabled:opacity-50
      // Verify the attribute is set (CSS classes are applied via cva)
      expect(addBtn).toHaveAttribute('disabled')
    })

    it('Add Tag button becomes enabled when input has text', async () => {
      const user = userEvent.setup()
      stubTags([])

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByPlaceholderText('New tag name...')).toBeInTheDocument()
      })

      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      expect(addBtn).toBeDisabled()

      const input = screen.getByPlaceholderText('New tag name...')
      await user.type(input, 'something')
      expect(addBtn).not.toBeDisabled()
    })
  })

  it('has no a11y violations', async () => {
    stubTags([makeTag('T1', 'accessible-tag', 4)])

    const { container } = render(<TagList />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // A long list mounts only the virtualizer's window. Scrolling the
  // window into place on focus is browser behaviour, covered by
  // e2e/tag-list-virtualization.spec.ts.
  describe('virtualized list (#5366)', () => {
    const manyTags = Array.from({ length: 500 }, (_, i) =>
      makeTag(`T${i}`, `tag-${String(i).padStart(3, '0')}`),
    )

    it('mounts only the window and sizes the list for every tag', async () => {
      virtualWindow.size = 10
      stubTags(manyTags)

      render(<TagList />)

      expect(await screen.findByTestId('tag-item-tag-009')).toBeInTheDocument()
      expect(screen.queryByTestId('tag-item-tag-010')).not.toBeInTheDocument()
      const rows = screen.getAllByRole('listitem')
      expect(rows).toHaveLength(10)
      expect(rows[0]).toHaveAttribute('aria-setsize', '500')
      expect(rows[0]).toHaveAttribute('aria-posinset', '1')
      expect(rows[9]).toHaveAttribute('aria-posinset', '10')
      // The mock sums the 40 px estimate over all 500 rows.
      expect(screen.getByRole('list')).toHaveStyle({ height: '20000px' })
    })

    it('Tab moves from one row into the next and back', async () => {
      const user = userEvent.setup()
      virtualWindow.size = 3
      stubTags(manyTags)

      render(<TagList />)

      const first = await screen.findByTestId('tag-item-tag-000')
      act(() => first.focus())
      // Each row holds four tab stops: the tag, its color, rename and delete.
      for (let i = 0; i < 4; i++) await user.tab()
      expect(screen.getByTestId('tag-item-tag-001')).toHaveFocus()
      await user.tab({ shift: true })
      expect(findTrashButton(first.closest('li') as HTMLElement)).toHaveFocus()
    })

    it('has no a11y violations with a windowed list', async () => {
      virtualWindow.size = 10
      stubTags(manyTags)

      const { container } = render(<TagList />)

      await screen.findByTestId('tag-item-tag-009')
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('long tag name overflow', () => {
    it('truncates long tag names', async () => {
      const longName = 'a'.repeat(200)
      stubTags([makeTag('T1', longName)])

      render(<TagList />)

      const label = await screen.findByText(longName)
      expect(label).toHaveAttribute('data-slot', 'truncated-text')
    })
  })

  describe('tag name validation', () => {
    it('rejects tag names over 100 characters', async () => {
      const user = userEvent.setup()
      stubTags([])

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
      })

      const longName = 'x'.repeat(101)
      const input = screen.getByPlaceholderText('New tag name...')
      await user.type(input, longName)

      const addBtn = screen.getByRole('button', { name: /Add tag/i })
      await user.click(addBtn)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('Tag name must be under 100 characters')
      })

      // Should NOT have called create_block (only the initial list_blocks)
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })
  })

  // Tag color picker
  describe('tag color picker', () => {
    it('renders color button for each tag', async () => {
      stubTags([makeTag('T1', 'alpha'), makeTag('T2', 'beta')])

      render(<TagList />)

      const alpha = await screen.findByText('alpha')
      const beta = screen.getByText('beta')
      const alphaRow = alpha.closest('li') as HTMLElement
      const betaRow = beta.closest('li') as HTMLElement

      expect(findColorButton(alphaRow)).toBeInTheDocument()
      expect(findColorButton(betaRow)).toBeInTheDocument()
    })

    it('clicking color button opens popover with palette', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'my-tag')])

      render(<TagList />)

      const tag = await screen.findByText('my-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      const palette = await screen.findByRole('radiogroup', { name: /color palette/i })
      expect(palette).toBeInTheDocument()

      // The palette is now the 7 themed --accent-* tokens
      // (emerald/blue/violet/amber/rose/slate/orange), not 8 flat sRGB hexes.
      const swatches = within(palette).getAllByRole('radio')
      expect(swatches).toHaveLength(7)
    })

    it('selecting a color calls setProperty', async () => {
      const user = userEvent.setup()
      // `set_property` returns `WithOps<BlockRow>`.
      stubTags([makeTag('T1', 'color-tag')], {
        set_property: () =>
          withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'color-tag' })),
      })

      render(<TagList />)

      const tag = await screen.findByText('color-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      // Click the "rose" swatch — #1099 persists the accent *token*, not a
      // raw sRGB hex, so the value re-themes across light/dark/high-contrast.
      const roseSwatch = await screen.findByRole('radio', { name: t('tagList.color.rose') })
      await user.click(roseSwatch)

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
          blockId: 'T1',
          key: 'color',
          value: {
            value_text: 'accent-rose',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        })
      })
    })

    it('badge paints an accent-token tag through var(--accent-*) (#1099)', async () => {
      // A token-coloured tag renders the themed CSS var, not a flat
      // hex, so it re-themes across light/dark/high-contrast.
      localStorage.setItem('tag-colors', JSON.stringify({ T1: 'accent-blue' }))
      stubTags([makeTag('T1', 'blue-tag')])

      render(<TagList />)

      const badge = await screen.findByText('blue-tag')
      const badgeEl = badge.closest('[data-slot="badge"]') as HTMLElement
      expect(badgeEl.style.getPropertyValue('--tag-color')).toBe(
        'var(--accent-blue, var(--accent-current))',
      )
    })

    it('badge paints a custom hex verbatim (escape hatch, #1099)', async () => {
      localStorage.setItem('tag-colors', JSON.stringify({ T1: '#1e3a8a' }))
      stubTags([makeTag('T1', 'navy-tag')])

      render(<TagList />)

      const badge = await screen.findByText('navy-tag')
      const badgeEl = badge.closest('[data-slot="badge"]') as HTMLElement
      expect(badgeEl.style.getPropertyValue('--tag-color')).toBe('#1e3a8a')
    })

    it('migrates a legacy hex tag to its themed accent token on render (#1099)', async () => {
      // A tag coloured before #1099 with the old red-500 preset re-themes to
      // accent-rose (nearest hue) rather than rendering the flat sRGB hex.
      localStorage.setItem('tag-colors', JSON.stringify({ T1: '#ef4444' }))
      stubTags([makeTag('T1', 'legacy-tag')])

      render(<TagList />)

      const badge = await screen.findByText('legacy-tag')
      const badgeEl = badge.closest('[data-slot="badge"]') as HTMLElement
      expect(badgeEl.getAttribute('style')).toContain('var(--accent-rose')
    })

    it('clear option removes color', async () => {
      const user = userEvent.setup()
      // Pre-set color in localStorage
      localStorage.setItem('tag-colors', JSON.stringify({ T1: '#ef4444' }))
      // `delete_property` returns `WithOps<DeletePropertyResponse>`,
      // not nothing.
      stubTags([makeTag('T1', 'red-tag')], {
        delete_property: () => withOps({ block_id: 'T1', key: 'color' }),
      })

      render(<TagList />)

      const tag = await screen.findByText('red-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      const clearBtn = await screen.findByRole('button', { name: t('tagList.clearColor') })
      await user.click(clearBtn)

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
          blockId: 'T1',
          key: 'color',
        })
      })

      // Color should be removed from localStorage
      const stored = JSON.parse(localStorage.getItem('tag-colors') ?? '{}')
      expect(stored.T1).toBeUndefined()
    })

    it('clear option is disabled when no color is set', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'no-color')])

      render(<TagList />)

      const tag = await screen.findByText('no-color')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      // Wait for popover to appear
      await screen.findByRole('radiogroup', { name: /color palette/i })

      expect(screen.getByRole('button', { name: t('tagList.clearColor') })).toBeDisabled()
    })

    // Color preset swatches use the canonical focus-ring-visible
    // utility, not the legacy 2px ring.
    it('#1092: color preset swatch uses focus-ring-visible (no legacy 2px ring)', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'ring-tag')])

      render(<TagList />)

      const tag = await screen.findByText('ring-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      const palette = await screen.findByRole('radiogroup', { name: /color palette/i })
      const swatch = within(palette).getByRole('radio', { name: t('tagList.color.emerald') })
      expect(swatch.className).toContain('focus-ring-visible')
      expect(swatch.className).not.toContain('focus-visible:ring-2')
      expect(swatch.className).not.toContain('focus-visible:ring-ring')
    })

    it('names each swatch through the catalog (#6548)', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'named-tag')])

      render(<TagList />)

      const tag = await screen.findByText('named-tag')
      await user.click(findColorButton(tag.closest('li') as HTMLElement))

      const palette = await screen.findByRole('radiogroup', { name: /color palette/i })
      expect(
        within(palette)
          .getAllByRole('radio')
          .map((b) => b.getAttribute('aria-label')),
      ).toEqual(TAG_COLOR_PRESETS.map((p) => t(`tagList.color.${p.name}`)))
    })

    it('a preset or clear closes the picker; a custom hex keeps it open', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'close-tag')], {
        set_property: () =>
          withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'close-tag' })),
        delete_property: () => withOps({ block_id: 'T1', key: 'color' }),
      })

      render(<TagList />)

      const row = (await screen.findByText('close-tag')).closest('li') as HTMLElement
      await user.click(findColorButton(row))
      await user.click(await screen.findByRole('button', { name: t('tagList.customColorLabel') }))
      const field = screen.getByRole('textbox', { name: t('tagList.hexColorLabel') })
      await user.clear(field)
      await user.type(field, '#1e8a7a{Enter}')

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
          blockId: 'T1',
          key: 'color',
          value: {
            value_text: '#1e8a7a',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        })
      })
      expect(screen.getByRole('radiogroup', { name: /color palette/i })).toBeInTheDocument()
      const badge = screen.getByText('close-tag').closest('[data-slot="badge"]') as HTMLElement
      expect(badge.style.getPropertyValue('--tag-color')).toBe('#1e8a7a')

      await user.click(screen.getByRole('radio', { name: t('tagList.color.rose') }))
      await waitFor(() => {
        expect(screen.queryByRole('radiogroup', { name: /color palette/i })).not.toBeInTheDocument()
      })

      await user.click(findColorButton(row))
      await user.click(await screen.findByRole('button', { name: t('tagList.clearColor') }))
      await waitFor(() => {
        expect(screen.queryByRole('radiogroup', { name: /color palette/i })).not.toBeInTheDocument()
      })
      expect(badge.style.getPropertyValue('--tag-color')).toBe('')
    })

    it('has no a11y violations with the custom colour open', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'custom-a11y-tag', 1)])

      render(<TagList />)

      const row = (await screen.findByText('custom-a11y-tag')).closest('li') as HTMLElement
      await user.click(findColorButton(row))
      await user.click(await screen.findByRole('button', { name: t('tagList.customColorLabel') }))
      await screen.findByRole('slider', { name: 'Hue' })

      // The popover portals out of the render container, so it is audited itself.
      const popover = screen.getByRole('dialog', { name: t('tagList.colorTagLabel') })
      await waitFor(async () => {
        expect(await axe(popover)).toHaveNoViolations()
      })
    })

    it('has no a11y violations with color picker open', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'a11y-tag', 2)])

      const { container } = render(<TagList />)

      const tag = await screen.findByText('a11y-tag')
      const tagRow = tag.closest('li') as HTMLElement
      const colorBtn = findColorButton(tagRow)
      await user.click(colorBtn)

      await screen.findByRole('radiogroup', { name: /color palette/i })

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // Placeholder resolves via t()
  it('new tag input placeholder resolves via t()', async () => {
    stubTags([])

    render(<TagList />)

    expect(await screen.findByPlaceholderText(t('tagList.newTagPlaceholder'))).toBeInTheDocument()
  })

  // The `#` picker caches the tag list once per space in a React ref
  // (`tagsListRef` in `useBlockResolve`), so the Tags view can only reach it
  // through the name-change bus. Without these emissions the picker keeps
  // offering a tag under its old name — or offering a purged tag at all —
  // until the next space switch.
  describe('name-change broadcast (#4007)', () => {
    it('broadcasts a rename to the picker name caches', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'before-rename')], {
        edit_block: () =>
          withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'after-rename' })),
      })
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TagList />)

        const tag = await screen.findByText('before-rename')
        await user.click(findRenameButton(tag.closest('li') as HTMLElement))

        const input = await screen.findByDisplayValue('before-rename')
        await user.clear(input)
        await user.type(input, 'after-rename')

        await user.click(screen.getByRole('button', { name: /Save/i }))

        // The 'page' event is `renamePage`'s; the picker's tag
        // cache reads the 'tag' one.
        await waitFor(() =>
          expect(changes).toEqual([
            {
              kind: 'renamed',
              entity: 'page',
              id: 'T1',
              name: 'after-rename',
              spaceId: 'SPACE_TEST',
            },
            {
              kind: 'renamed',
              entity: 'tag',
              id: 'T1',
              name: 'after-rename',
              spaceId: 'SPACE_TEST',
            },
          ]),
        )
      } finally {
        unsubscribe()
      }
    })

    // The create was the one mutation this view made silently. A
    // tag created here stayed missing from a warm `#`-picker cache for the
    // rest of the session, because `searchTags` only re-fetches while its
    // cache is empty.
    it('broadcasts a create to the picker name caches', async () => {
      const user = userEvent.setup()
      stubTags([], {
        create_block: () =>
          withOps(
            makeBlockRow({ id: 'T_NEW', block_type: 'tag', content: 'brandnew', position: null }),
          ),
      })
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TagList />)

        expect(
          await screen.findByPlaceholderText(t('tagList.newTagPlaceholder')),
        ).toBeInTheDocument()

        await user.type(screen.getByPlaceholderText(t('tagList.newTagPlaceholder')), 'brandnew')
        await user.click(screen.getByRole('button', { name: /Add tag/i }))

        await waitFor(() =>
          expect(changes).toEqual([
            { kind: 'added', entity: 'tag', id: 'T_NEW', name: 'brandnew', spaceId: 'SPACE_TEST' },
          ]),
        )
      } finally {
        unsubscribe()
      }
    })

    it('broadcasts a delete to the picker name caches', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'to-purge')], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        purge_block: () => ({ block_id: 'T1', purged_count: 1 }),
      })
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TagList />)

        const tag = await screen.findByText('to-purge')
        await user.click(findTrashButton(tag.closest('li') as HTMLElement))
        await user.click(await screen.findByRole('button', { name: 'Delete tag' }))

        await waitFor(() =>
          expect(changes).toEqual([
            { kind: 'removed', entity: 'tag', id: 'T1', spaceId: 'SPACE_TEST' },
          ]),
        )
      } finally {
        unsubscribe()
      }
    })
  })

  // The Tags view stays mounted across a space switch (each space
  // remembers its view), and the list used to keep the space it first loaded.
  describe('follows the active space (#5257)', () => {
    function stubSpaces(tagsBySpace: Record<string, TagCacheRow[]>) {
      stubInvoke({
        list_all_tags_in_space: (args) => {
          const spaceId = (args as { scope: { space_id: string } }).scope.space_id
          return tagsBySpace[spaceId] ?? []
        },
        delete_block: (args) =>
          withOps({
            block_id: (args as { blockId: string }).blockId,
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        purge_block: (args) => {
          const blockId = (args as { blockId: string }).blockId
          for (const [space, rows] of Object.entries(tagsBySpace)) {
            tagsBySpace[space] = rows.filter((row) => row.tag_id !== blockId)
          }
          return { block_id: blockId, purged_count: 1 }
        },
      })
    }

    it('lists the space switched back to, and a delete purges only that space', async () => {
      const user = userEvent.setup()
      const tagsBySpace = {
        SPACE_A: [makeTag('TAG_A', 'alpha')],
        SPACE_B: [makeTag('TAG_B', 'beta')],
      }
      stubSpaces(tagsBySpace)
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })

      render(<TagList />)
      expect(await screen.findByText('alpha')).toBeInTheDocument()

      await act(async () => useSpaceStore.setState({ currentSpaceId: 'SPACE_B' }))
      expect(await screen.findByText('beta')).toBeInTheDocument()
      expect(screen.queryByText('alpha')).not.toBeInTheDocument()

      await act(async () => useSpaceStore.setState({ currentSpaceId: 'SPACE_A' }))
      expect(await screen.findByText('alpha')).toBeInTheDocument()
      expect(screen.queryByText('beta')).not.toBeInTheDocument()

      await user.click(findTrashButton(screen.getByText('alpha').closest('li') as HTMLElement))
      await user.click(await screen.findByRole('button', { name: 'Delete tag' }))

      await waitFor(() => expect(tagsBySpace.SPACE_A).toEqual([]))
      expect(tagsBySpace.SPACE_B).toEqual([makeTag('TAG_B', 'beta')])
    })

    it('drops a load for the previous space that resolves after the switch', async () => {
      let resolveA!: (rows: TagCacheRow[]) => void
      stubInvoke({
        list_all_tags_in_space: (args) => {
          const spaceId = (args as { scope: { space_id: string } }).scope.space_id
          if (spaceId === 'SPACE_A') {
            return new Promise<TagCacheRow[]>((resolve) => {
              resolveA = resolve
            })
          }
          return [makeTag('TAG_B', 'beta')]
        },
      })
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })

      render(<TagList />)
      await waitFor(() => expect(resolveA).toBeDefined())

      await act(async () => useSpaceStore.setState({ currentSpaceId: 'SPACE_B' }))
      expect(await screen.findByText('beta')).toBeInTheDocument()

      await act(async () => resolveA([makeTag('TAG_A', 'alpha')]))

      expect(screen.getByText('beta')).toBeInTheDocument()
      expect(screen.queryByText('alpha')).not.toBeInTheDocument()
    })

    it('drops a failure for the previous space that lands after the switch', async () => {
      let rejectA!: (error: Error) => void
      stubInvoke({
        list_all_tags_in_space: (args) => {
          const spaceId = (args as { scope: { space_id: string } }).scope.space_id
          if (spaceId === 'SPACE_A') {
            return new Promise<TagCacheRow[]>((_resolve, reject) => {
              rejectA = reject
            })
          }
          return [makeTag('TAG_B', 'beta')]
        },
      })
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })

      render(<TagList />)
      await waitFor(() => expect(rejectA).toBeDefined())

      await act(async () => useSpaceStore.setState({ currentSpaceId: 'SPACE_B' }))
      expect(await screen.findByText('beta')).toBeInTheDocument()

      await act(async () => rejectA(new Error('offline')))

      expect(mockedToastError).not.toHaveBeenCalled()
    })
  })

  // `useSyncEvents` announces a sync or MCP write as `invalidated`.
  it('reloads when the name caches are invalidated', async () => {
    let rows = [makeTag('T1', 'alpha')]
    stubInvoke({ list_all_tags_in_space: () => rows })

    render(<TagList />)
    expect(await screen.findByText('alpha')).toBeInTheDocument()

    rows = [makeTag('T1', 'alpha'), makeTag('T2', 'synced')]
    act(() => invalidateNameCaches())

    expect(await screen.findByText('synced')).toBeInTheDocument()
  })

  // A tag opens as a page, so a tab and the recents strip hold its name.
  it('renames the tag in its open tab and its recents entry', async () => {
    const user = userEvent.setup()
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {}, rawKeysMerged: true })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
    useTabsStore.getState().navigateToPage('T1', 'old-name')
    stubTags([makeTag('T1', 'old-name')], {
      edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'new-name' })),
    })

    render(<TagList />)
    const tag = await screen.findByText('old-name')
    await user.click(findRenameButton(tag.closest('li') as HTMLElement))
    const input = await screen.findByDisplayValue('old-name')
    await user.clear(input)
    await user.type(input, 'new-name')
    await user.click(screen.getByRole('button', { name: /Save/i }))

    await waitFor(() => expect(useTabsStore.getState().tabs[0]?.label).toBe('new-name'))
    expect(selectRecentPagesForSpace(useRecentPagesStore.getState(), 'SPACE_TEST')[0]?.title).toBe(
      'new-name',
    )
  })
})
