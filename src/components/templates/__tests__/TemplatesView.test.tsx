/**
 * Tests for TemplatesView component.
 *
 * Validates:
 *  - Loading skeleton while fetching
 *  - Empty state when no templates
 *  - Renders template list with preview
 *  - Filters templates by search input
 *  - Navigates to template on click
 *  - Removes template status from its row's remove button
 *  - Shows journal template badge
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlockRow } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { TemplatesView } from '@/components/templates/TemplatesView'
import { invalidateDomains } from '@/hooks/derived-caches'
import type { ChangeDomain } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)

/**
 * The commands `TemplatesView` fires on mount, defaulted to "nothing here".
 * A test overrides what it drives; anything unlisted fails by name.
 */
function stubTemplates(handlers: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    query_by_property: () => emptyPage,
    first_child_for_blocks: () => ({}),
    resolve_page_title: (args) => ({ title: args['title'] as string, page_id: null }),
    ...handlers,
  })
}

function makeTemplate(id: string, content: string) {
  return {
    id,
    block_type: 'page',
    content,
    parent_id: null,
    position: null,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
  }
}

function makeChild(id: string, content: string, parentId: string) {
  return {
    id,
    block_type: 'content',
    content,
    parent_id: parentId,
    position: null,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useNavigationStore.setState({
    currentView: 'templates',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  // TemplatesView routes page creation through
  // `createPageInSpace`, which reads `useSpaceStore.getState().currentSpaceId`.
  // Seed the store so the create-template path doesn't bail.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('TemplatesView', () => {
  it('renders loading skeleton while fetching', () => {
    // Parked promise keeps the component in its loading state.
    const pending = deferred<CommandReturns['query_by_property']>()
    stubTemplates({ query_by_property: () => pending.promise })

    const { container } = render(<TemplatesView />)

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(3)
  })

  it('renders empty state when no templates exist', async () => {
    stubTemplates()

    render(<TemplatesView />)

    expect(
      await screen.findByText('No templates yet. Name one above to make it.'),
    ).toBeInTheDocument()
  })

  it('surfaces the dynamic template variables as a discoverability hint (#215)', async () => {
    stubTemplates()

    render(<TemplatesView />)

    // The hint row lives outside `ListViewState`, so it renders even with
    // zero templates. It shows the first two tokens verbatim and
    // counts the rest, which the ⓘ lists, instead of ten monospace chips.
    expect(await screen.findByTestId('template-variable-today')).toHaveTextContent('<% today %>')
    expect(screen.getByTestId('template-variable-time')).toHaveTextContent('<% time %>')
    expect(screen.queryByTestId('template-variable-datetime')).not.toBeInTheDocument()
    expect(screen.getByText(t('templates.variablesMore', { n: 9 }))).toBeInTheDocument()
    expect(screen.getByText(t('templates.variablesHintLabel'))).toBeInTheDocument()
  })

  it('opens what each placeholder expands to from the ⓘ beside the label (#6895)', async () => {
    const user = userEvent.setup()
    stubTemplates()

    const { container } = render(<TemplatesView />)

    await user.click(
      await screen.findByRole('button', { name: t('templates.variablesHintInfoLabel') }),
    )
    const help = await screen.findByRole('dialog', {
      name: t('templates.variablesHintInfoLabel'),
    })
    expect(help).toHaveTextContent(t('templates.variablesHintIntro'))
    expect(help).toHaveTextContent('<% today %>')
    expect(help).toHaveTextContent(t('templates.variableToday'))
    expect(help).toHaveTextContent('<% recording %>')
    expect(help).toHaveTextContent(t('templates.variableRecording'))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('leads with what a template is, before the placeholder hint (#6548)', async () => {
    stubTemplates()

    render(<TemplatesView />)

    const description = screen.getByText(t('templates.description'))
    const hint = await screen.findByText(t('templates.variablesHintLabel'))
    expect(description.compareDocumentPosition(hint)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('renders template list with preview', async () => {
    // Preview fetches go through the
    // `first_child_for_blocks` batch IPC, not per-template `list_blocks`.
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes'), makeTemplate('T2', 'Weekly Review')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        // journal-template query
        return emptyPage
      }
      if (cmd === 'first_child_for_blocks') {
        return {
          T1: makeChild('C1', 'First section of meeting notes', 'T1'),
          T2: makeChild('C2', 'Review items for the week', 'T2'),
        }
      }
      return emptyPage
    })

    render(<TemplatesView />)

    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()
    expect(screen.getByText('Weekly Review')).toBeInTheDocument()
    expect(screen.getByText('First section of meeting notes')).toBeInTheDocument()
    expect(screen.getByText('Review items for the week')).toBeInTheDocument()

    // A single batch IPC for previews; no per-template
    // `list_blocks` call.
    const firstChildCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'first_child_for_blocks',
    )
    expect(firstChildCalls).toHaveLength(1)
    expect(firstChildCalls[0]?.[1]).toEqual({ blockIds: ['T1', 'T2'] })
    const listBlocksCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_blocks')
    expect(listBlocksCalls).toHaveLength(0)
  })

  // The preview showed the first block's Markdown, `## Attendees`.
  it('renders the preview as rich text, without its Markdown', async () => {
    stubTemplates({
      query_by_property: (args) =>
        (args as { request: { key: string } }).request.key === 'template'
          ? {
              ...emptyPage,
              items: [makeBlockRow({ id: 'T1', block_type: 'page', content: 'Meeting Notes' })],
            }
          : emptyPage,
      first_child_for_blocks: () => ({
        T1: makeBlockRow({ id: 'C1', content: '## Attendees', parent_id: 'T1' }),
      }),
    })

    const { container } = render(<TemplatesView />)

    expect(await screen.findByText('Attendees')).toBeInTheDocument()
    expect(screen.queryByText(/##/)).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('filters templates by search input', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes'), makeTemplate('T2', 'Weekly Review')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    // Wait for templates to load
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()
    expect(screen.getByText('Weekly Review')).toBeInTheDocument()

    // Type in search to filter
    const searchInput = screen.getByPlaceholderText('Search templates\u2026')
    await user.type(searchInput, 'meeting')

    // Only the matching template should remain
    expect(screen.getByText('Meeting Notes')).toBeInTheDocument()
    expect(screen.queryByText('Weekly Review')).not.toBeInTheDocument()
  })

  it('keeps the search when the view remounts, as opening a template and going back does', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes'), makeTemplate('T2', 'Weekly Review')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
      }
      return emptyPage
    })

    const { unmount } = render(<TemplatesView />)
    await user.type(await screen.findByPlaceholderText('Search templates\u2026'), 'meeting')
    unmount()

    render(<TemplatesView />)

    expect(await screen.findByPlaceholderText('Search templates\u2026')).toHaveValue('meeting')
    expect(screen.getByText('Meeting Notes')).toBeInTheDocument()
    expect(screen.queryByText('Weekly Review')).not.toBeInTheDocument()
  })

  // Unicode-aware fold: template search matches Turkish /
  // German / accented titles via `matchesSearchFolded`.
  it('template search matches Turkish İstanbul when query is lowercase istanbul', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [
              makeTemplate('T1', 'İstanbul trip template'),
              makeTemplate('T2', 'Ankara plans'),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    expect(await screen.findByText('İstanbul trip template')).toBeInTheDocument()
    expect(screen.getByText('Ankara plans')).toBeInTheDocument()

    const searchInput = screen.getByPlaceholderText('Search templates\u2026')
    await user.type(searchInput, 'istanbul')

    expect(screen.getByText('İstanbul trip template')).toBeInTheDocument()
    expect(screen.queryByText('Ankara plans')).not.toBeInTheDocument()
  })

  describe('a row', () => {
    beforeEach(() => {
      stubTemplates({
        query_by_property: (args) =>
          (args['request'] as { key: string }).key === 'template'
            ? {
                ...emptyPage,
                items: [
                  makeBlockRow(makeTemplate('T1', 'One')),
                  makeBlockRow(makeTemplate('T2', 'Two')),
                ],
              }
            : emptyPage,
      })
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
        activeTabIndex: 0,
      })
    })
    const row = (name: string) =>
      screen.findByRole('button', { name: t('templates.navigateLabel', { name }) })
    const opened = () => useTabsStore.getState().tabs.map((tab) => tab.pageStack.at(-1)?.pageId)

    it('opens in a tab behind on a Ctrl+click and a middle click', async () => {
      render(<TemplatesView />)
      fireEvent.click(await row('One'), { ctrlKey: true })
      expect(opened()).toEqual(['CUR', 'T1'])
      fireEvent(await row('Two'), new MouseEvent('auxclick', { bubbles: true, button: 1 }))
      expect(opened()).toEqual(['CUR', 'T1', 'T2'])
      expect(useNavigationStore.getState().currentView).toBe('templates')
    })

    it('is reached with the arrow keys from the search field and back', async () => {
      const user = userEvent.setup()
      render(<TemplatesView />)
      const [one, two] = [await row('One'), await row('Two')]
      const search = screen.getByRole('textbox', { name: t('templates.search') })
      search.focus()
      await user.keyboard('{ArrowDown}')
      expect(one).toHaveFocus()
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(two).toHaveFocus()
      await user.keyboard('{Home}')
      expect(one).toHaveFocus()
      await user.keyboard('{End}')
      expect(two).toHaveFocus()
      await user.keyboard('{ArrowUp}{ArrowUp}')
      expect(search).toHaveFocus()
      // In the field they are the text's own.
      await user.keyboard('o{Home}')
      expect(search).toHaveFocus()
      expect(fireEvent.keyDown(search, { key: 'ArrowUp' })).toBe(true)
      // So is an arrow with a key held, and one among the candidates of an IME.
      expect(fireEvent.keyDown(search, { key: 'ArrowDown', shiftKey: true })).toBe(true)
      expect(fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })).toBe(true)
      expect(search).toHaveFocus()
    })

    it('has no tooltip, which would say its name again over the row above', async () => {
      render(<TemplatesView />)
      // What Radix puts on the trigger of one.
      expect(await row('One')).not.toHaveAttribute('data-state')
    })
  })

  it('navigates to template on click', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    const templateBtn = await screen.findByRole('button', { name: /Open template Meeting Notes/i })
    await user.click(templateBtn)

    const state = useNavigationStore.getState()
    expect(state.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())).toEqual([
      { pageId: 'T1', title: 'Meeting Notes' },
    ])
  })

  it('removes template status from its row', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      if (cmd === 'delete_property') {
        return null
      }
      return emptyPage
    })

    render(<TemplatesView />)

    // Wait for the template to appear
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

    // Click the remove button — opens confirmation dialog
    const removeBtn = screen.getByRole('button', {
      name: /Stop using Meeting Notes as a template/i,
    })
    await user.click(removeBtn)

    // Confirm in the dialog
    const confirmBtn = await screen.findByRole('button', { name: 'Stop using' })
    await user.click(confirmBtn)

    // Template should be removed from the list
    await waitFor(() => {
      expect(screen.queryByText('Meeting Notes')).not.toBeInTheDocument()
    })

    // Verify delete_property was called
    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'T1',
      key: 'template',
    })

    // Verify success toast
    expect(toast.success).toHaveBeenCalledWith('Meeting Notes is no longer a template')
  })

  // Remove button must be reachable on desktop without hovering
  // the row. Pin the visibility so a future "hide-until-hover" regression
  // is caught at test time.
  it('remove button is always visible (no opacity-0 / group-hover gating)', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') return emptyPage
      return emptyPage
    })

    render(<TemplatesView />)

    const removeBtn = await screen.findByRole('button', {
      name: /Stop using Meeting Notes as a template/i,
    })
    expect(removeBtn).toBeInTheDocument()

    const className = removeBtn.className
    expect(className).not.toMatch(/(^|\s)opacity-0(\s|$)/)
    expect(className).not.toMatch(/group-hover:opacity-100/)
  })

  describe('remove template confirmation dialog', () => {
    const setupSingleTemplate = () => {
      mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === 'query_by_property') {
          const params = (args as { request: { key: string } }).request
          if (params.key === 'template') {
            return {
              items: [makeTemplate('T1', 'Meeting Notes')],
              next_cursor: null,
              has_more: false,
              total_count: null,
            }
          }
          return emptyPage
        }
        if (cmd === 'list_blocks') return emptyPage
        if (cmd === 'delete_property') return null
        return emptyPage
      })
    }

    it('shows confirmation dialog when clicking remove template', async () => {
      const user = userEvent.setup()
      setupSingleTemplate()

      render(<TemplatesView />)
      expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

      const removeBtn = screen.getByRole('button', {
        name: /Stop using Meeting Notes as a template/i,
      })
      await user.click(removeBtn)

      // Dialog should appear with title and description
      expect(
        await screen.findByText('Stop using “Meeting Notes” as a template?'),
      ).toBeInTheDocument()
      expect(screen.getByText('The page stays.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Stop using' })).toBeInTheDocument()
    })

    it('removes template after confirming dialog', async () => {
      useUndoStore.setState({ passedOver: false })
      const user = userEvent.setup()
      setupSingleTemplate()

      render(<TemplatesView />)
      expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

      const removeBtn = screen.getByRole('button', {
        name: /Stop using Meeting Notes as a template/i,
      })
      await user.click(removeBtn)

      // Confirm
      const confirmBtn = await screen.findByRole('button', { name: 'Stop using' })
      await user.click(confirmBtn)

      // Template removed from list
      await waitFor(() => {
        expect(screen.queryByText('Meeting Notes')).not.toBeInTheDocument()
      })

      // delete_property was called
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: 'T1',
        key: 'template',
      })
      expect(useUndoStore.getState().passedOver).toBe(true)
    })

    it('by key hands the focus to the next template, the search that found no other, and after the last to the new name', async () => {
      const user = userEvent.setup()
      const templates = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name) => makeTemplate(name, name))
      mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
        cmd === 'query_by_property' &&
        (args as { request: { key: string } }).request.key === 'template'
          ? { ...emptyPage, items: templates }
          : emptyPage,
      )
      render(<TemplatesView />)
      const remove = (name: string) =>
        screen.getByRole('button', { name: `Stop using ${name} as a template` })
      const removeByKey = async () => {
        await user.keyboard('{Enter}')
        const confirm = await screen.findByRole('button', { name: 'Stop using' })
        act(() => confirm.focus())
        await user.keyboard('{Enter}')
      }
      await screen.findByText('Alpha')
      const search = screen.getByLabelText('Search templates…')
      await user.type(search, 'Delta')
      act(() => remove('Delta').focus())
      await removeByKey()
      await waitFor(() => expect(search).toHaveFocus())
      await user.clear(search)

      act(() => remove('Alpha').focus())
      await removeByKey()
      await waitFor(() => expect(remove('Beta')).toHaveFocus())

      await removeByKey()
      await waitFor(() => expect(remove('Gamma')).toHaveFocus())
      await removeByKey()
      await waitFor(() => expect(screen.getByLabelText('New template name')).toHaveFocus())
    })

    it('does not remove template when dialog is cancelled', async () => {
      const user = userEvent.setup()
      setupSingleTemplate()

      render(<TemplatesView />)
      expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

      const removeBtn = screen.getByRole('button', {
        name: /Stop using Meeting Notes as a template/i,
      })
      await user.click(removeBtn)

      // Cancel
      const cancelBtn = await screen.findByRole('button', { name: /Cancel/i })
      await user.click(cancelBtn)

      // Template should still be visible
      expect(screen.getByText('Meeting Notes')).toBeInTheDocument()

      // Dialog should be gone
      expect(screen.queryByText('Stop using as template')).not.toBeInTheDocument()

      // delete_property should NOT have been called
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
    })
  })

  it('lists a page that is only the journal template, once one that is both, and stops both uses', async () => {
    const user = userEvent.setup()
    const deleted: [string, string][] = []
    stubTemplates({
      query_by_property: (args) => {
        const { key } = args['request'] as { key: string }
        const both = makeBlockRow({ id: 'BOTH', content: 'Daily', block_type: 'page' })
        const only = makeBlockRow({ id: 'ONLY', content: 'Morning', block_type: 'page' })
        return { ...emptyPage, items: key === 'template' ? [both] : [both, only] }
      },
      delete_property: (args) => {
        deleted.push([args['blockId'] as string, args['key'] as string])
        return {
          op_refs: [],
          block_id: args['blockId'] as string,
          key: args['key'] as string,
        }
      },
    })
    render(<TemplatesView />)
    expect(await screen.findAllByText('Journal template')).toHaveLength(2)

    for (const name of ['Daily', 'Morning']) {
      await user.click(screen.getByRole('button', { name: `Stop using ${name} as a template` }))
      expect(await screen.findByText('The page stays. New days start empty.')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Stop using' }))
      await waitFor(() => expect(screen.queryByText(name)).not.toBeInTheDocument())
    }
    expect(deleted).toEqual([
      ['BOTH', 'template'],
      ['BOTH', 'journal-template'],
      ['ONLY', 'journal-template'],
    ])
  })

  it('shows journal template badge', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes'), makeTemplate('T2', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        if (params.key === 'journal-template') {
          return {
            items: [makeTemplate('T2', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    // Wait for templates to load
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

    // Journal template badge should appear for T2
    expect(screen.getByText('Journal template')).toBeInTheDocument()
  })

  it('queries journal-template membership at the same 100-cap as the template list (#1523)', async () => {
    // Regression: the journal-template membership query is the sole source of
    // the per-template scope badge. If it caps lower than
    // loadTemplatePagesWithPreview's paginationLimit(100), any journal template
    // ranked beyond the cap is mislabeled with the 'page' scope. The two caps
    // must match.
    let journalLimit: unknown = null
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string; limit?: unknown } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        if (params.key === 'journal-template') {
          journalLimit = params.limit
          return emptyPage
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()
    // Must match loadTemplatePagesWithPreview's paginationLimit(100).
    expect(journalLimit).toBe(100)
  })

  it("explains a journal template's scope from the ⓘ beside its badge", async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        if (params.key === 'journal-template') {
          return {
            items: [makeTemplate('T1', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    await screen.findByText('Journal template')
    await user.click(
      screen.getByRole('button', {
        name: t('templates.scopeInfoLabel', { name: 'Daily Journal' }),
      }),
    )

    expect(await screen.findByRole('dialog')).toHaveTextContent(t('templates.journalTooltip'))
  })

  it('shows a page-template scope badge for non-journal templates', async () => {
    // Every template carries a scope badge. T1 is a plain template
    // (page scope); T2 is also a journal template. Both must show a badge:
    // T1 → "Page template", T2 → "Journal template" (T2 is NOT a page badge).
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes'), makeTemplate('T2', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        if (params.key === 'journal-template') {
          return {
            items: [makeTemplate('T2', 'Daily Journal')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    await screen.findByText('Meeting Notes')

    // The non-journal template shows a single "Page template" badge, a quiet
    // label rather than the bordered one that read as a button.
    const pageBadges = screen.getAllByText('Page template')
    expect(pageBadges).toHaveLength(1)
    expect(pageBadges[0]).toHaveAttribute('data-variant', 'ghost')
    // The journal template keeps its own badge (and is not double-badged).
    expect(screen.getByText('Journal template')).toBeInTheDocument()
  })

  it("explains a page template's scope from the ⓘ beside its badge", async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      return emptyPage
    })

    render(<TemplatesView />)

    await screen.findByText('Page template')
    await user.click(
      screen.getByRole('button', {
        name: t('templates.scopeInfoLabel', { name: 'Meeting Notes' }),
      }),
    )

    expect(await screen.findByRole('dialog')).toHaveTextContent(t('templates.pageTooltip'))
  })

  it('has no a11y violations', async () => {
    stubTemplates()

    render(<TemplatesView />)

    await waitFor(async () => {
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with templates loaded', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') {
        return {
          items: [makeChild('C1', 'First child preview', 'T1')],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      return emptyPage
    })

    render(<TemplatesView />)

    // Wait for templates to render
    await screen.findByText('Meeting Notes')

    await waitFor(async () => {
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  it('shows "no results" message with total count when search filters out all templates', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [
              makeTemplate('T1', 'Meeting Notes'),
              makeTemplate('T2', 'Weekly Review'),
              makeTemplate('T3', 'Daily Plan'),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') return emptyPage
      return emptyPage
    })

    render(<TemplatesView />)
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

    const searchInput = screen.getByPlaceholderText('Search templates\u2026')
    await user.type(searchInput, 'zzzzz')

    expect(screen.queryByText('Meeting Notes')).not.toBeInTheDocument()
    // The "no search results" message now includes the total
    // template count so users have context for the empty state.
    expect(
      screen.getByText('No templates match your search (3 templates total).'),
    ).toBeInTheDocument()
  })

  it.each<[string, ChangeDomain[] | null]>([
    ['a sync', null],
    ['a property written elsewhere', ['properties']],
    ['a title edited elsewhere', ['structure']],
  ])('follows %s while it is open', async (_change, domains) => {
    let title = 'Meeting Notes'
    stubTemplates({
      query_by_property: (args) => ({
        ...emptyPage,
        items:
          (args as { request: { key: string } }).request.key === 'template'
            ? [makeBlockRow({ id: 'T1', block_type: 'page', content: title })]
            : [],
      }),
    })
    render(<TemplatesView />)
    await screen.findByText('Meeting Notes')

    title = 'Weekly Review'
    act(() => invalidateDomains(domains))

    expect(await screen.findByText('Weekly Review')).toBeInTheDocument()
    expect(screen.queryByText('Meeting Notes')).not.toBeInTheDocument()
  })

  it('reports a failed templates load once, in the inline alert and not as a toast', async () => {
    stubTemplates({ query_by_property: () => Promise.reject(new Error('network')) })

    render(<TemplatesView />)

    expect(await screen.findByTestId('list-error-state')).toHaveTextContent(
      'Failed to load templates',
    )
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('shows error toast when removing template status fails', async () => {
    const user = userEvent.setup()
    const mockedToastError = vi.mocked(toast.error)
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'query_by_property') {
        const params = (args as { request: { key: string } }).request
        if (params.key === 'template') {
          return {
            items: [makeTemplate('T1', 'Meeting Notes')],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return emptyPage
      }
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'delete_property') throw new Error('fail')
      return emptyPage
    })

    render(<TemplatesView />)
    expect(await screen.findByText('Meeting Notes')).toBeInTheDocument()

    // Open dialog
    const removeBtn = screen.getByRole('button', {
      name: /stop using .* as a template/i,
    })
    await user.click(removeBtn)

    // Confirm in the dialog
    const confirmBtn = await screen.findByRole('button', { name: 'Stop using' })
    await user.click(confirmBtn)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to remove template status')
    })
  })

  // ── create template form ───────────────────────────────────

  describe('create template form', () => {
    it('renders input and Create button', async () => {
      stubTemplates()
      render(<TemplatesView />)

      await waitFor(() => {
        expect(screen.getByPlaceholderText('New template name...')).toBeInTheDocument()
      })
      expect(screen.getByRole('button', { name: /create template/i })).toBeInTheDocument()
    })

    it('disables Create button when input is empty', async () => {
      stubTemplates()
      render(<TemplatesView />)

      await waitFor(() => {
        expect(screen.getByPlaceholderText('New template name...')).toBeInTheDocument()
      })
      const createBtn = screen.getByRole('button', { name: /create template/i })
      expect(createBtn).toBeDisabled()
    })

    it('disables Create button when input is whitespace only', async () => {
      const user = userEvent.setup()
      stubTemplates()
      render(<TemplatesView />)

      const input = await screen.findByPlaceholderText('New template name...')
      await user.type(input, '   ')

      const createBtn = screen.getByRole('button', { name: /create template/i })
      expect(createBtn).toBeDisabled()
    })

    it('valid submit calls create_page_in_space then setProperty with template=true', async () => {
      useUndoStore.setState({ passedOver: false })
      const user = userEvent.setup()
      // TemplatesView routes page creation through
      // `create_page_in_space` (returns the new ULID as a plain string).
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'query_by_property') return emptyPage
        if (cmd === 'list_blocks') return emptyPage
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: null }
        if (cmd === 'create_page_in_space') return 'T_NEW'
        if (cmd === 'set_property') {
          return {
            id: 'T_NEW',
            block_type: 'page',
            content: 'My Template',
            parent_id: null,
            position: null,
            deleted_at: null,
          }
        }
        return emptyPage
      })

      render(<TemplatesView />)

      const input = await screen.findByPlaceholderText('New template name...')
      await user.type(input, 'My Template')

      const createBtn = screen.getByRole('button', { name: /create template/i })
      await user.click(createBtn)

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
          parentId: null,
          content: 'My Template',
          spaceId: 'SPACE_TEST',
        })
      })

      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'T_NEW',
        key: 'template',
        value: {
          value_text: 'true',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })

      // Negative assertion: NO `create_block` IPC fired for the page
      // (would indicate the legacy bypass path crept back in).
      const legacyCreateBlockPageCalls = mockedInvoke.mock.calls.filter(
        ([cmd, args]) =>
          cmd === 'create_block' && (args as { blockType?: string }).blockType === 'page',
      )
      expect(legacyCreateBlockPageCalls).toHaveLength(0)
      expect(useUndoStore.getState().passedOver).toBe(true)
    })

    // `create_page_in_space` resolves an existing title to that page,
    // so stamping the returned id would silently convert an ordinary page
    // into a template (and drop it from agenda queries).
    it('refuses to create when the space already holds a page with that title', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: 'P_EXISTING' }
        return emptyPage
      })

      render(<TemplatesView />)

      const input = await screen.findByPlaceholderText('New template name...')
      await user.type(input, 'My Template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      const reason = 'A page titled "My Template" already exists in this space'
      await waitFor(() => expect(input).toHaveAccessibleDescription(reason))
      expect(input).toBeInvalid()
      expect(input).toHaveValue('My Template')
      await user.type(input, '2')
      expect(screen.queryByText(reason)).not.toBeInTheDocument()
      expect(input).toBeValid()
      const commands = mockedInvoke.mock.calls.map(([cmd]) => cmd)
      expect(commands).not.toContain('create_page_in_space')
      expect(commands).not.toContain('set_property')
    })

    // Another case or a trailing space is the same name, which the
    // create would resolve to the ordinary page.
    it('refuses to create when the space holds the title in another spelling', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'resolve_page_title') return { title: 'My Template ', page_id: 'P_EXISTING' }
        return emptyPage
      })

      render(<TemplatesView />)

      const input = await screen.findByPlaceholderText('New template name...')
      await user.type(input, 'my template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      const reason = 'A page titled "my template" already exists in this space'
      await waitFor(() => expect(input).toHaveAccessibleDescription(reason))
      expect(input).toBeInvalid()
      expect(input).toHaveValue('my template')
      await user.type(input, '2')
      expect(screen.queryByText(reason)).not.toBeInTheDocument()
      expect(input).toBeValid()
      const commands = mockedInvoke.mock.calls.map(([cmd]) => cmd)
      expect(commands).not.toContain('create_page_in_space')
      expect(commands).not.toContain('set_property')
    })

    // A template IS a page: `list_all_pages_in_space`, the query that
    // fills the `[[` picker's cache, has no template filter, so a warm cache
    // that lacks this row is simply wrong about the space.
    it("publishes an 'added' event before the template property is set", async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: null }
        if (cmd === 'create_page_in_space') return 'T_NEW'
        if (cmd === 'set_property') {
          return {
            id: 'T_NEW',
            block_type: 'page',
            content: 'My Template',
            parent_id: null,
            position: null,
            deleted_at: null,
          }
        }
        return emptyPage
      })

      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TemplatesView />)

        const input = await screen.findByPlaceholderText('New template name...')
        await user.type(input, 'My Template')
        await user.click(screen.getByRole('button', { name: /create template/i }))

        await waitFor(() =>
          expect(changes).toEqual([
            {
              kind: 'added',
              entity: 'page',
              id: 'T_NEW',
              name: 'My Template',
              spaceId: 'SPACE_TEST',
            },
          ]),
        )
      } finally {
        unsubscribe()
      }
    })

    // The page exists the moment `create_page_in_space` commits; the
    // `template` property is a second, separate write. If it fails the row is
    // still an ordinary page in the space, so the cache must still know.
    it("publishes the 'added' event even when the template property write fails", async () => {
      const user = userEvent.setup()
      const mockedToastError = vi.mocked(toast.error)
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'query_by_property') return emptyPage
        if (cmd === 'list_blocks') return emptyPage
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: null }
        if (cmd === 'create_page_in_space') return 'T_NEW'
        if (cmd === 'set_property') throw new Error('property fail')
        return emptyPage
      })

      const changes: NameChange[] = []
      const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
      try {
        render(<TemplatesView />)

        const input = await screen.findByPlaceholderText('New template name...')
        await user.type(input, 'My Template')
        await user.click(screen.getByRole('button', { name: /create template/i }))

        await waitFor(() => {
          expect(mockedToastError).toHaveBeenCalledWith('Failed to create template')
        })
        expect(changes).toEqual([
          {
            kind: 'added',
            entity: 'page',
            id: 'T_NEW',
            name: 'My Template',
            spaceId: 'SPACE_TEST',
          },
        ])
      } finally {
        unsubscribe()
      }
    })

    it('opens the new template, also with a search typed that would hide it', async () => {
      const user = userEvent.setup()
      stubTemplates({
        query_by_property: (args) =>
          (args['request'] as { key: string }).key === 'template'
            ? { ...emptyPage, items: [makeBlockRow(makeTemplate('T1', 'One'))] }
            : emptyPage,
        create_page_in_space: () => 'T_NEW',
        record_page_open: () => null,
        set_property: () => ({ ...makeBlockRow({ id: 'T_NEW' }), op_refs: [] }),
      })
      render(<TemplatesView />)
      await user.type(await screen.findByRole('textbox', { name: t('templates.search') }), 'one')
      await user.type(screen.getByPlaceholderText('New template name...'), 'My Template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      await waitFor(() =>
        expect(selectPageStack(useTabsStore.getState())).toEqual([
          { pageId: 'T_NEW', title: 'My Template' },
        ]),
      )
      // The side pane asks the store for its heading.
      expect(useResolveStore.getState().resolveTitle('T_NEW')).toBe('My Template')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
    })

    it('shows error toast and preserves input when create_page_in_space fails', async () => {
      const user = userEvent.setup()
      const mockedToastError = vi.mocked(toast.error)
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'query_by_property') return emptyPage
        if (cmd === 'list_blocks') return emptyPage
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: null }
        if (cmd === 'create_page_in_space') throw new Error('backend fail')
        return emptyPage
      })

      render(<TemplatesView />)

      const input = (await screen.findByPlaceholderText('New template name...')) as HTMLInputElement
      await user.type(input, 'My Template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('Failed to create template')
      })
      // Input preserved on error
      expect(input.value).toBe('My Template')
    })

    it('shows error toast and creates nothing when the title lookup fails', async () => {
      const user = userEvent.setup()
      const mockedToastError = vi.mocked(toast.error)
      stubTemplates({
        resolve_page_title: () => {
          throw new Error('lookup fail')
        },
      })

      render(<TemplatesView />)

      const input = (await screen.findByPlaceholderText('New template name...')) as HTMLInputElement
      await user.type(input, 'My Template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('Failed to create template')
      })
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
      expect(input.value).toBe('My Template')
    })

    it('shows error toast and preserves input when setProperty fails', async () => {
      const user = userEvent.setup()
      const mockedToastError = vi.mocked(toast.error)
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'query_by_property') return emptyPage
        if (cmd === 'list_blocks') return emptyPage
        if (cmd === 'resolve_page_title') return { title: 'My Template', page_id: null }
        if (cmd === 'create_page_in_space') return 'T_NEW'
        if (cmd === 'set_property') throw new Error('property fail')
        return emptyPage
      })

      render(<TemplatesView />)

      const input = (await screen.findByPlaceholderText('New template name...')) as HTMLInputElement
      await user.type(input, 'My Template')
      await user.click(screen.getByRole('button', { name: /create template/i }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith('Failed to create template')
      })
      // Input preserved on error (setProperty failure)
      expect(input.value).toBe('My Template')
    })
  })
})
