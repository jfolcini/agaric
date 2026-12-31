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
 *  - Finding a tag in the field, and creating the name none has
 *  - Deleting a tag (with confirmation dialog)
 *  - Renaming a tag (via rename dialog)
 *  - Empty state
 *  - Clickable tag names (onTagClick callback)
 *  - Error feedback via toast on failed operations
 *  - The row's ⋮ and its color picker
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  type TypedInvokeHandlers,
  mockInvokeCommands,
} from '@/__tests__/helpers/invoke'
import { answerNestedRename } from '@/__tests__/helpers/nested-rename'
import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { TagList } from '@/components/TagList'
import { PrimaryFocusProvider, usePrimaryFocusRegistry } from '@/hooks/usePrimaryFocus'
import { i18n, t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import { invalidateNameCaches, subscribeToNameChanges } from '@/lib/name-change-bus'
import { PREFERENCES, removePreference } from '@/lib/preferences'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'
import { selectRecentPagesForSpace, useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

// jsdom gives the scroll viewport no height, so the real virtualizer mounts no
// rows. Every row renders unless a test sets `virtualWindow.size`.
const virtualWindow = vi.hoisted(() => ({ size: null as number | null }))
vi.mock('@tanstack/react-virtual', () => mockReactVirtual({ windowSize: () => virtualWindow.size }))

const device = vi.hoisted(() => ({ touch: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))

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

/** Opens the row's ⋮ and picks an entry of it. */
async function pickRowAction(
  user: ReturnType<typeof userEvent.setup>,
  row: HTMLElement,
  key: 'colorTagLabel' | 'renameTagLabel' | 'deleteTagLabel',
): Promise<void> {
  await user.click(within(row).getByRole('button', { name: /^Actions for / }))
  await user.click(await screen.findByRole('menuitem', { name: t(`tagList.${key}`) }))
}

const field = (): HTMLElement => screen.getByRole('textbox', { name: t('tagList.fieldLabel') })
const createRow = (): HTMLElement => screen.getByRole('button', { name: /^Create "#/ })
/** The names in the list, in its order. */
const listed = (): Array<string | undefined> =>
  screen.queryAllByTestId(/^tag-item-/).map((el) => el.dataset['testid']?.slice('tag-item-'.length))

beforeEach(() => {
  vi.clearAllMocks()
  virtualWindow.size = null
  device.touch = false
  localStorage.removeItem('tag-colors')
  removePreference(PREFERENCES.tagSort)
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
    // By name. `projects` gathers its nested tags in any case, and `area`, a
    // name no tag holds, is a row of its own above `area/home`.
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => `${row.getAttribute('aria-level')} ${row.textContent}`)).toEqual([
      '1 area',
      '2 home2',
      '1 été6',
      '1 Été',
      '2 x7',
      '1 projects3',
      '2 API5',
      '2 web4',
      '3 site1',
    ])
    // The full name stays on the tag's button, its leaf on the badge; the parent name has no button.
    expect(screen.getByTestId('tag-item-projects/web/site')).toHaveTextContent('site')
    expect(within(rows[0] as HTMLElement).queryByRole('button')).not.toBeInTheDocument()
    expect(
      within(rows[1] as HTMLElement).getByRole('button', {
        name: t('tagList.tagActions', { name: 'area/home' }),
      }),
    ).toBeVisible()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('lays each row under the one before it, one step further in per level', async () => {
    stubTags([makeTag('T1', 'a'), makeTag('T2', 'a/b'), makeTag('T3', 'a/b/c')])
    render(<TagList />)
    await screen.findByTestId('tag-item-a')
    const rows = screen.getAllByRole('listitem')
    const offsets = rows.map((row) =>
      Number(/^translateY\((\d+)px\)$/.exec(row.style.transform)?.[1]),
    )
    expect(offsets[0]).toBe(0)
    expect(offsets[1]).toBeGreaterThan(0)
    expect(offsets[2]).toBe(2 * (offsets[1] ?? Number.NaN))
    const indents = rows.map((row) =>
      [...row.querySelectorAll<HTMLElement>('[aria-hidden]')].map((el) => el.style.width),
    )
    expect(indents.map((widths) => widths.filter((width) => width !== ''))).toEqual([
      [],
      ['16px'],
      ['32px'],
    ])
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
    useUndoStore.setState({ passedOver: false })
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
    const input = field()
    await user.type(input, 'my-new-tag')

    await user.click(createRow())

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

    // The name stays, so the list shows the tag it made; the *Create* row is gone.
    expect(input).toHaveValue('my-new-tag')
    expect(input).toHaveFocus()
    expect(screen.queryByRole('button', { name: /^Create "#/ })).not.toBeInTheDocument()
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // The backend answers a name it already has with THAT tag, which a list
  // behind a sync shows under its old name.
  it('lists a tag once when the create resolves to an existing tag', async () => {
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'project')], {
      create_block: () =>
        withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'renamed', position: null })),
    })
    render(<TagList />)
    expect(await screen.findByTestId('tag-item-project')).toBeInTheDocument()

    await user.type(field(), 'renamed')
    await user.click(createRow())
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', expect.anything()),
    )
    await user.clear(field())

    expect(listed()).toEqual(['project'])
  })

  describe('the field', () => {
    const TAGS = [
      makeTag('T1', 'garden', 2),
      makeTag('T2', 'work/Garage', 9),
      makeTag('T3', 'café', 9),
      makeTag('T4', 'work', 1),
    ]

    it('finds the tags whose name holds the text, by their whole names, and offers to create it', async () => {
      const user = userEvent.setup()
      stubTags(TAGS)
      const { container } = render(<TagList />)
      await screen.findByTestId('tag-item-garden')
      expect(listed()).toEqual(['café', 'garden', 'work', 'work/Garage'])

      await user.type(field(), 'gar')
      expect(listed()).toEqual(['garden', 'work/Garage'])
      const rows = screen.getAllByRole('listitem')
      expect(rows.map((row) => row.textContent)).toEqual(['garden2', 'work/Garage9'])
      expect(rows.map((row) => row.getAttribute('aria-level'))).toEqual(['1', '1'])
      expect(screen.getByRole('button', { name: 'work/Garage 9' })).toBeInTheDocument()
      expect(createRow()).toHaveTextContent('Create "#gar"')
      // After what was found.
      expect(rows.at(-1)?.compareDocumentPosition(createRow())).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
      expect(await axe(container)).toHaveNoViolations()

      await user.clear(field())
      expect(listed()).toEqual(['café', 'garden', 'work', 'work/Garage'])
      expect(screen.queryByRole('button', { name: /^Create "#/ })).not.toBeInTheDocument()
    })

    it('spells the tag it offers and makes with dashes for spaces', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'deep-work/plans')], {
        create_block: ({ content }) =>
          withOps(
            makeBlockRow({ id: 'T9', block_type: 'tag', content: String(content), position: null }),
          ),
      })
      render(<TagList />)
      await screen.findByTestId('tag-item-deep-work/plans')

      await user.type(field(), 'deep work')
      expect(listed()).toEqual(['deep-work/plans'])
      expect(createRow()).toHaveTextContent('Create "#deep-work"')
      await user.click(createRow())

      expect(await screen.findByTestId('tag-item-deep-work')).toBeInTheDocument()
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_block',
        expect.objectContaining({ content: 'deep-work' }),
      )
      // The words typed still name it.
      expect(screen.queryByRole('button', { name: /^Create "#/ })).not.toBeInTheDocument()
      expect(mockedToastError).not.toHaveBeenCalled()
    })

    it.each([false, true])('takes the focus as the view opens, but not on touch (%s)', (touch) => {
      device.touch = touch
      function FocusOnEntry(): null {
        const registry = usePrimaryFocusRegistry()
        useEffect(() => void registry?.focus(), [registry])
        return null
      }
      stubTags(TAGS)
      render(
        <PrimaryFocusProvider>
          <TagList />
          <FocusOnEntry />
        </PrimaryFocusProvider>,
      )
      expect(document.activeElement).toBe(touch ? document.body : field())
    })

    it.each([' #Garden ', 'CAFÉ'])('offers no new tag for "%s", which a tag is', async (text) => {
      const user = userEvent.setup()
      stubTags(TAGS)
      render(<TagList />)
      await screen.findByTestId('tag-item-garden')

      await user.type(field(), text)

      expect(listed()).toHaveLength(1)
      expect(screen.queryByRole('button', { name: /^Create "#/ })).not.toBeInTheDocument()
    })

    it('keeps the list box away when no tag has the text', async () => {
      const user = userEvent.setup()
      stubTags(TAGS)
      render(<TagList />)
      await screen.findByTestId('tag-item-garden')

      await user.type(field(), 'gardn')

      expect(createRow()).toHaveTextContent('Create "#gardn"')
      expect(screen.queryByRole('list')).not.toBeInTheDocument()
    })

    it.each([
      ['garden', 'T1', 'garden'],
      // Named exactly, before the first that holds the text.
      ['work', 'T4', 'work'],
      ['gara', 'T2', 'work/Garage'],
    ])('Enter on "%s" opens a tag', async (text, id, name) => {
      const user = userEvent.setup()
      const onTagClick = vi.fn()
      stubTags([...TAGS, makeTag('T5', 'homework')])
      render(<TagList onTagClick={onTagClick} />)
      await screen.findByTestId('tag-item-garden')

      await user.type(field(), `${text}{Enter}`)

      expect(onTagClick.mock.calls).toEqual([[id, name]])
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
    })

    it('Enter creates the tag when none has the text, and does nothing on an empty field', async () => {
      const user = userEvent.setup()
      const onTagClick = vi.fn()
      stubTags(TAGS, {
        create_block: () =>
          withOps(makeBlockRow({ id: 'T9', block_type: 'tag', content: 'gardn', position: null })),
      })
      render(<TagList onTagClick={onTagClick} />)
      await screen.findByTestId('tag-item-garden')

      await user.type(field(), '{Enter}')
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())

      await user.type(field(), '#gardn{Enter}')
      expect(await screen.findByTestId('tag-item-gardn')).toBeInTheDocument()
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_block',
        expect.objectContaining({ content: 'gardn' }),
      )
      expect(onTagClick).not.toHaveBeenCalled()
    })

    it('offers nothing to create while the tags are not known', async () => {
      const user = userEvent.setup()
      stubInvoke({ list_all_tags_in_space: () => Promise.reject(new Error('Network error')) })
      render(<TagList />)
      await screen.findByRole('alert')

      await user.type(field(), 'gardn{Enter}')

      expect(screen.queryByRole('button', { name: /^Create "#/ })).not.toBeInTheDocument()
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
    })

    it('sorts by use, most first, and keeps the choice', async () => {
      const user = userEvent.setup()
      stubTags(TAGS)
      const { unmount } = render(<TagList />)
      await screen.findByTestId('tag-item-garden')

      const sort = screen.getByRole('combobox', { name: t('pageBrowser.sortLabel') })
      await user.selectOptions(sort, t('tagList.sortMostUsed'))
      const byUse = ['café', 'work/Garage', 'garden', 'work']
      expect(listed()).toEqual(byUse)
      await user.type(field(), 'gar')
      expect(listed()).toEqual(['work/Garage', 'garden'])

      unmount()
      render(<TagList />)
      await screen.findByTestId('tag-item-garden')
      expect(listed()).toEqual(byUse)

      await user.selectOptions(
        screen.getByRole('combobox', { name: t('pageBrowser.sortLabel') }),
        t('pageBrowser.sortAlphabetical'),
      )
      expect(listed()).toEqual(['café', 'garden', 'work', 'work/Garage'])
    })

    it('finds a tag under a name no tag has, and takes only a leading # off the text', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'projects/web')])
      render(<TagList />)
      await screen.findByTestId('tag-item-projects/web')

      await user.type(field(), 'web')
      expect(listed()).toEqual(['projects/web'])
      expect(screen.getAllByRole('listitem')).toHaveLength(1)

      await user.clear(field())
      await user.type(field(), '#c#')
      expect(createRow()).toHaveTextContent('Create "#c#"')
      await user.clear(field())
      await user.type(field(), 'c#')
      expect(createRow()).toHaveTextContent('Create "#c#"')
    })

    it('offers to create a name that only its capitals spell like a tag', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'STRASSE')])
      render(<TagList />)
      await screen.findByTestId('tag-item-STRASSE')

      await user.type(field(), 'straße')
      expect(createRow()).toHaveTextContent('Create "#straße"')
    })
  })

  it('walks its ⋮ with the arrow keys, wrapping, and Escape gives the focus back', async () => {
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'garden')])
    render(<TagList />)
    const trigger = await screen.findByRole('button', { name: 'Actions for garden' })
    await user.click(trigger)
    const [colour, rename, remove] = await screen.findAllByRole('menuitem')
    await waitFor(() => expect(colour).toHaveFocus())
    // Not prevented, an arrow key would scroll the list behind the menu too.
    expect(fireEvent.keyDown(colour as HTMLElement, { key: 'ArrowDown' })).toBe(false)
    expect(rename).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(remove).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(colour).toHaveFocus()
    // A click beside the rows leaves the focus on the menu itself.
    act(() => screen.getByRole('menu').focus())
    await user.keyboard('{ArrowUp}')
    expect(remove).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(
      await axe(screen.getByRole('dialog', { name: 'Actions for garden' })),
    ).toHaveNoViolations()

    // Any other key is the row's own: Enter opens the colours, in the menu's place.
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('radiogroup')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
  })

  it('on a phone Back leaves the colours for the menu, then the menu', async () => {
    const width = window.innerWidth
    window.innerWidth = 390
    onTestFinished(() => {
      window.innerWidth = width
    })
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'garden')])
    render(<TagList />)
    await user.click(await screen.findByRole('button', { name: 'Actions for garden' }))
    await user.click(await screen.findByRole('menuitem', { name: t('tagList.colorTagLabel') }))
    expect(await screen.findByRole('radiogroup')).toBeInTheDocument()

    // A phone's Back is an Escape (`useAndroidBack`).
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menuitem')).not.toBeInTheDocument())
  })

  // UX #1: Tag deletion confirmation dialog
  describe('delete confirmation dialog', () => {
    it('asks before Delete tag deletes', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'to-delete', 2)])

      render(<TagList />)

      expect(await screen.findByText('to-delete')).toBeInTheDocument()

      const tagRow = screen.getByText('to-delete').closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'deleteTagLabel')

      expect(await screen.findByText('Delete the tag “to-delete”?')).toBeInTheDocument()
      expect(
        screen.getByText('It goes to the Trash and comes off 2 blocks. Restoring it puts it back.'),
      ).toBeInTheDocument()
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
      await pickRowAction(user, tagRow, 'deleteTagLabel')

      // Click Cancel
      const cancelBtn = await screen.findByRole('button', { name: /Cancel/i })
      await user.click(cancelBtn)

      // Tag should still be there, dialog should be gone, and the focus is on the row's ⋮
      expect(screen.getByText('keep-me')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Actions for keep-me' })).toHaveFocus()
      expect(screen.queryByText(/^Delete the tag “.+”\?$/)).not.toBeInTheDocument()
    })

    it('confirming the dialog deletes the tag', async () => {
      useUndoStore.setState({ passedOver: false })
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
      })

      render(<TagList />)

      expect(await screen.findByText('to-delete')).toBeInTheDocument()

      // Open dialog
      const tagRow = screen.getByText('to-delete').closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'deleteTagLabel')

      // Click Delete (the confirm action)
      const confirmBtn = await screen.findByRole('button', { name: 'Delete tag' })
      await user.click(confirmBtn)

      // Tag should be removed from the list
      await waitFor(() => {
        expect(screen.queryByText('to-delete')).not.toBeInTheDocument()
      })
      expect(useUndoStore.getState().passedOver).toBe(true)
    })

    // The delete dialog must be wired through the i18n ConfirmDialog
    // API with the destructive variant so initial focus lands on the safe
    // Cancel button (a reflex Enter dismisses, it does NOT delete the tag).
    it('renders the dialog with translated strings (not hardcoded English) and the destructive variant', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'i18n-tag')])

      render(<TagList />)

      expect(await screen.findByText('i18n-tag')).toBeInTheDocument()

      const tagRow = screen.getByText('i18n-tag').closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'deleteTagLabel')

      // Strings come from the i18n catalog (t()), not inline literals.
      expect(
        await screen.findByText(t('tags.deleteTitle', { name: 'i18n-tag' })),
      ).toBeInTheDocument()
      // A tag on no block comes off none.
      expect(screen.getByText('It goes to the Trash.')).toBeInTheDocument()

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
      await pickRowAction(user, tagRow, 'deleteTagLabel')

      // Ensure the dialog is mounted before running axe.
      await screen.findByText(t('tags.deleteTitle', { name: 'a11y-delete' }))

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // UX #2: Tag rename dialog
  describe('rename dialog', () => {
    it('clicking rename opens the rename dialog', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'my-tag')])

      render(<TagList />)

      const tag = await screen.findByText('my-tag')
      const tagRow = tag.closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'renameTagLabel')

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
      await pickRowAction(user, tagRow, 'renameTagLabel')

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
      await pickRowAction(user, tagRow, 'renameTagLabel')

      const input = await screen.findByDisplayValue('keep-name')
      await user.clear(input)

      // Save button should be disabled when input is empty
      const saveBtn = screen.getByRole('button', { name: /Save/i })
      expect(saveBtn).toBeDisabled()
    })

    it('shows the new name in the list, with no message', async () => {
      useUndoStore.setState({ passedOver: false })
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'before')], {
        edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'after' })),
      })

      render(<TagList />)

      const tag = await screen.findByText('before')
      const tagRow = tag.closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'renameTagLabel')

      const input = await screen.findByDisplayValue('before')
      await user.clear(input)
      await user.type(input, 'after')

      await user.click(screen.getByRole('button', { name: /Save/i }))

      expect(await screen.findByText('after')).toBeInTheDocument()
      expect(mockedToastSuccess).not.toHaveBeenCalled()
      expect(useUndoStore.getState().passedOver).toBe(true)
    })

    it('keeps a renamed tag in view when the old name was searched for', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'before'), makeTag('T2', 'other')], {
        edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'after' })),
      })

      render(<TagList />)

      await screen.findByText('before')
      await user.type(field(), '#bef')
      await pickRowAction(
        user,
        screen.getByText('before').closest('li') as HTMLElement,
        'renameTagLabel',
      )
      const input = await screen.findByDisplayValue('before')
      await user.clear(input)
      await user.type(input, 'after')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      expect(await screen.findByText('after')).toBeInTheDocument()
      expect(field()).toHaveValue('after')
      expect(screen.queryByTestId('tag-create-row')).not.toBeInTheDocument()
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
      await pickRowAction(user, row, 'renameTagLabel')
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
      await pickRowAction(user, tagRow, 'renameTagLabel')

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
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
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
      await pickRowAction(user, tagRow, 'renameTagLabel')

      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'second-tag')

      expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.duplicateName'))
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
      await user.keyboard('{Enter}')

      // Nothing was asked of the backend after the list itself.
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })

    // Tag identity is case-folded (`normalize_tag_name`), so a case
    // variant of another tag's name is that name.
    it('prevents renaming to a case variant of an existing tag name', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag'), makeTag('T2', 'Second-Tag')])

      render(<TagList />)

      const tag = await screen.findByText('first-tag')
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'second-TAG')

      expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.duplicateName'))
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
    })

    it('takes its own name in other capitals', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'first-tag')], {
        edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'x' })),
      })
      render(<TagList />)
      const tag = await screen.findByText('first-tag')
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'First-Tag{Enter}')
      expect(await screen.findByTestId('tag-item-First-Tag')).toBeInTheDocument()
    })

    // The list can be stale; the backend's coded refusal names the
    // clash instead of the generic failure.
    it('keeps the dialog and says so in it when the backend knows the name as taken', async () => {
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
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
      const input = await screen.findByDisplayValue('first-tag')
      await user.clear(input)
      await user.type(input, 'taken')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.duplicateName'))
      expect(input).toHaveValue('taken')
      expect(mockedToastError).not.toHaveBeenCalled()

      await user.type(input, 'x')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Save/i })).toBeEnabled()
    })
  })

  // A rename whose page would land on another page's title is refused
  // coded; the dialog names that page as what to resolve.
  it("says in the dialog that a page is in the way when the tag's page cannot follow the rename", async () => {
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
    await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
    const input = await screen.findByDisplayValue('first-tag')
    await user.clear(input)
    await user.type(input, 'second')
    await user.click(screen.getByRole('button', { name: /Save/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.pageTitleTaken'))
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it.each([
    ['deep work', 'tags.nameHasWhitespace'],
    ['x'.repeat(101), 'rename.errorTooLong'],
  ])('refuses the name "%s" in the rename dialog', async (name, reason) => {
    const user = userEvent.setup()
    stubTags([makeTag('T1', 'first-tag')])
    render(<TagList />)

    const tag = await screen.findByText('first-tag')
    await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
    const input = await screen.findByDisplayValue('first-tag')
    await user.clear(input)
    await user.click(input)
    await user.paste(name)

    expect(await screen.findByRole('alert')).toHaveTextContent(t(reason, { max: 100 }))
    expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
  })

  describe("the row's own menu", () => {
    const openMenu = async () => {
      stubTags([makeTag('T1', 'garden', 2)])
      render(<TagList />)
      const row = (await screen.findByTestId('tag-item-garden')).closest('li') as HTMLElement
      fireEvent.contextMenu(row)
      return screen.findAllByRole('menuitem')
    }

    it('offers a new tab and what the ⋮ does', async () => {
      const items = await openMenu()
      expect(items.map((item) => item.textContent)).toEqual([
        t('tabs.openInNewTab'),
        t('tagList.colorTagLabel'),
        t('tagList.renameTagLabel'),
        t('tagList.deleteTagLabel'),
      ])
    })

    it.each([
      ['colorTagLabel', () => screen.findByRole('radiogroup', { name: /color palette/i })],
      ['renameTagLabel', () => screen.findByDisplayValue('garden')],
      ['deleteTagLabel', () => screen.findByRole('alertdialog')],
    ] as const)('opens what %s names', async (key, opened) => {
      const user = userEvent.setup()
      await openMenu()
      await user.click(screen.getByRole('menuitem', { name: t(`tagList.${key}`) }))
      expect(await opened()).toBeInTheDocument()
    })

    it('a middle click on the row opens the tag in a tab behind', async () => {
      stubTags([makeTag('T1', 'garden', 2)])
      render(<TagList />)
      const row = (await screen.findByTestId('tag-item-garden')).closest('li') as HTMLElement
      const before = useTabsStore.getState().activeTabIndex
      fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
      await waitFor(() =>
        expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toContain('garden'),
      )
      expect(useTabsStore.getState().activeTabIndex).toBe(before)
    })

    it('leaves a middle click and a hold on a colour of the ⋮ alone', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'garden', 2)])
      render(<TagList />)
      const row = (await screen.findByTestId('tag-item-garden')).closest('li') as HTMLElement
      await pickRowAction(user, row, 'colorTagLabel')
      const [swatch] = await screen.findAllByRole('radio')
      const labels = useTabsStore.getState().tabs.map((tab) => tab.label)

      vi.useFakeTimers()
      try {
        fireEvent(swatch as Element, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
        fireEvent.pointerDown(swatch as Element, { pointerType: 'touch' })
        await act(async () => vi.advanceTimersByTime(1000))
      } finally {
        vi.useRealTimers()
      }

      expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(labels)
      expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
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

      const errors = uncaughtErrors()
      const user = userEvent.setup()
      render(<TagList />)

      await user.click(await screen.findByText('no-handler'))
      await user.type(field(), 'no-handler{Enter}')
      expect(errors).toEqual([])
    })
  })

  // UX #8: Error feedback on failed operations
  describe('error feedback', () => {
    it('reports a failed tag load once, in the inline alert and not as a toast', async () => {
      stubInvoke({ list_all_tags_in_space: () => Promise.reject(new Error('Network error')) })

      render(<TagList />)

      expect(await screen.findByRole('alert')).toHaveTextContent(t('tags.loadFailed'))
      expect(mockedToastError).not.toHaveBeenCalled()
    })

    it('shows toast on failed tag creation', async () => {
      const user = userEvent.setup()
      stubTags([], { create_block: () => Promise.reject(new Error('Create failed')) })

      render(<TagList />)

      await waitFor(() => {
        expect(screen.getByText(/No tags yet/)).toBeInTheDocument()
      })

      const input = field()
      await user.type(input, 'fail-tag')
      await user.click(createRow())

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

      const input = field()
      await user.type(input, 'duplicate-tag')
      await user.click(createRow())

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
      await pickRowAction(user, tagRow, 'deleteTagLabel')
      const confirmBtn = await screen.findByRole('button', { name: 'Delete tag' })
      await user.click(confirmBtn)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(
          expect.stringContaining('Failed to delete tag'),
        )
      })
    })

    it.each([
      ['a failure', new Error('locked'), 'Failed to restore tag'],
      [
        'a name another tag took meanwhile',
        {
          kind: 'validation',
          code: 'DuplicatePageTitle',
          message: 'a tag titled "design" already exists in this space',
        },
        'a tag titled "design" already exists in this space',
      ],
    ])('Undo of a delete says so on %s', async (_, failure: unknown, message: string) => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'design', 2)], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        restore_blocks_by_ids: () => Promise.reject(failure),
      })
      render(<TagList />)
      const tag = await screen.findByText('design')
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'deleteTagLabel')
      await user.click(await screen.findByRole('button', { name: 'Delete tag' }))
      await waitFor(() =>
        expect(mockedToastSuccess).toHaveBeenCalledWith(
          'Deleted #design from 2 blocks',
          expect.anything(),
        ),
      )

      const [, options] = mockedToastSuccess.mock.calls[0] as unknown as [
        unknown,
        { action: { onClick: () => void } },
      ]
      await act(async () => options.action.onClick())
      expect(mockedToastError).toHaveBeenCalledExactlyOnceWith(message)
      expect(mockedToastSuccess).toHaveBeenCalledOnce()
    })

    it('Undo of a delete is newer for Ctrl+Z than what was done since the delete', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'design')], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
        restore_blocks_by_ids: () => ({ affected_count: 1, affected_page_ids: [] }),
        batch_resolve: () => [],
      })
      render(<TagList />)
      const tag = await screen.findByText('design')
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'deleteTagLabel')
      await user.click(await screen.findByRole('button', { name: 'Delete tag' }))
      await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalled())
      useUndoStore.setState({ passedOver: false })

      const [, options] = mockedToastSuccess.mock.calls[0] as unknown as [
        unknown,
        { action: { onClick: () => void } },
      ]
      await act(async () => options.action.onClick())
      expect(mockedToastError).not.toHaveBeenCalled()
      expect(useUndoStore.getState().passedOver).toBe(true)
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
      // The mock sums the 44 px estimate over all 500 rows.
      expect(screen.getByRole('list')).toHaveStyle({ height: '22000px' })
    })

    it('Tab moves from one row into the next and back', async () => {
      const user = userEvent.setup()
      virtualWindow.size = 3
      stubTags(manyTags)

      render(<TagList />)

      const first = await screen.findByTestId('tag-item-tag-000')
      act(() => first.focus())
      // Each row holds two tab stops: the tag and its ⋮.
      await user.tab()
      await user.tab()
      expect(screen.getByTestId('tag-item-tag-001')).toHaveFocus()
      await user.tab({ shift: true })
      expect(screen.getByRole('button', { name: 'Actions for tag-000' })).toHaveFocus()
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
      const input = field()
      await user.type(input, longName)

      await user.click(createRow())

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('Tag name must be under 100 characters')
      })

      // Should NOT have called create_block (only the initial list_blocks)
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })
  })

  // Tag color picker
  describe('tag color picker', () => {
    it('Set tag color shows the palette', async () => {
      const user = userEvent.setup()
      stubTags([makeTag('T1', 'my-tag')])

      render(<TagList />)

      const tag = await screen.findByText('my-tag')
      const tagRow = tag.closest('li') as HTMLElement
      await pickRowAction(user, tagRow, 'colorTagLabel')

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
      await pickRowAction(user, tagRow, 'colorTagLabel')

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
      await pickRowAction(user, tagRow, 'colorTagLabel')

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
      await pickRowAction(user, tagRow, 'colorTagLabel')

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
      await pickRowAction(user, tagRow, 'colorTagLabel')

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
      await pickRowAction(user, tag.closest('li') as HTMLElement, 'colorTagLabel')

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
      await pickRowAction(user, row, 'colorTagLabel')
      await user.click(await screen.findByRole('button', { name: t('tagList.customColorLabel') }))
      const hex = screen.getByRole('textbox', { name: t('tagList.hexColorLabel') })
      await user.clear(hex)
      await user.type(hex, '#1e8a7a{Enter}')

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

      await pickRowAction(user, row, 'colorTagLabel')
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
      await pickRowAction(user, row, 'colorTagLabel')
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
      await pickRowAction(user, tagRow, 'colorTagLabel')

      await screen.findByRole('radiogroup', { name: /color palette/i })

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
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
        await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')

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

        await user.type(
          await screen.findByRole('textbox', { name: t('tagList.fieldLabel') }),
          'brandnew',
        )
        await user.click(createRow())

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
      stubTags([makeTag('T1', 'to-drop')], {
        delete_block: () =>
          withOps({
            block_id: 'T1',
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          }),
      })
      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TagList />)

        const tag = await screen.findByText('to-drop')
        await pickRowAction(user, tag.closest('li') as HTMLElement, 'deleteTagLabel')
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
        delete_block: (args) => {
          const blockId = (args as { blockId: string }).blockId
          for (const [space, rows] of Object.entries(tagsBySpace)) {
            tagsBySpace[space] = rows.filter((row) => row.tag_id !== blockId)
          }
          return withOps({
            block_id: blockId,
            deleted_at: 1736899200000,
            descendants_affected: 1,
            affected_page_ids: [],
          })
        },
      })
    }

    it('lists the space switched back to, and a delete takes only that tag', async () => {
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

      await pickRowAction(
        user,
        screen.getByText('alpha').closest('li') as HTMLElement,
        'deleteTagLabel',
      )
      await user.click(await screen.findByRole('button', { name: 'Delete tag' }))

      await waitFor(() => expect(tagsBySpace.SPACE_A).toEqual([]))
      expect(tagsBySpace.SPACE_B).toEqual([makeTag('TAG_B', 'beta')])
    })

    it('leaves the text of one space behind, so the next lists its tags', async () => {
      const user = userEvent.setup()
      stubSpaces({ SPACE_A: [makeTag('TAG_A', 'alpha')], SPACE_B: [makeTag('TAG_B', 'beta')] })
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
      render(<TagList />)
      await screen.findByText('alpha')
      await user.type(field(), 'alp')

      await act(async () => useSpaceStore.setState({ currentSpaceId: 'SPACE_B' }))

      expect(await screen.findByText('beta')).toBeInTheDocument()
      expect(field()).toHaveValue('')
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
    stubTags([makeTag('T1', 'old-name')], {
      edit_block: () => withOps(makeBlockRow({ id: 'T1', block_type: 'tag', content: 'new-name' })),
    })
    useTabsStore.getState().navigateToPage('T1', 'old-name')

    render(<TagList />)
    const tag = await screen.findByText('old-name')
    await pickRowAction(user, tag.closest('li') as HTMLElement, 'renameTagLabel')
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
