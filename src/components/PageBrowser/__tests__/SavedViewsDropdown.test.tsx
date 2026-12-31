/**
 * Tests for `SavedViewsDropdown` — list/apply/delete UI for
 * named Pages-view snapshots, slotted into `PageBrowserHeader`.
 *
 * Follows the `AgendaSortGroupControls.test.tsx` precedent for a
 * Popover + MenuPopoverContent + PopoverMenuItem dropdown: `screen`-based
 * queries (Radix Portals to `document.body`, so `screen` — which searches
 * the whole document — finds portaled content even though RTL's returned
 * `container` does not), `aria-current` for the active item, and an
 * `axe(container)` a11y check on the closed (at-rest) state, matching the
 * existing precedent's scope. In addition to that precedent, this file also
 * runs `axe(document.body)` once the popover is open, since `axe(container)` alone would silently
 * skip the portaled menu content entirely.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { playExitAnimations } from '@/__tests__/helpers/exit-animation'
import {
  SavedViewsDropdown,
  type SavedViewsDropdownProps,
} from '@/components/PageBrowser/SavedViewsDropdown'
import { t } from '@/lib/i18n'
import type { SavedPagesView } from '@/lib/saved-pages-views'

function makeView(overrides: Partial<SavedPagesView> = {}): SavedPagesView {
  return {
    id: 'view-1',
    name: 'My view',
    sort: 'alphabetical',
    filters: [],
    ...overrides,
  }
}

type Props = SavedViewsDropdownProps<SavedPagesView>

function makeProps(overrides: Partial<Props> = {}): Props {
  return {
    views: [],
    activeView: null,
    onApply: vi.fn(),
    onDelete: vi.fn(),
    onSaveCurrentView: vi.fn(async () => null),
    changedView: null,
    onSaveChanges: vi.fn(),
    ...overrides,
  }
}

describe('SavedViewsDropdown', () => {
  it('offers to save the changes in the view they were made to, unless the list has nothing to save', async () => {
    const user = userEvent.setup()
    const view = makeView({ name: 'My view' })
    const onSaveChanges = vi.fn()
    const props = makeProps({ views: [view], changedView: view, onSaveChanges })
    const name = t('pageBrowser.savedViews.saveChanges', { name: 'My view' })
    const { rerender } = render(<SavedViewsDropdown {...props} />)

    await user.click(screen.getByTestId('saved-views-trigger'))
    const menu = await screen.findByTestId('saved-views-menu')
    expect(within(menu).getAllByRole('button')[0]).toHaveAccessibleName(name)
    await user.click(within(menu).getByRole('button', { name }))
    expect(onSaveChanges).toHaveBeenCalledWith(view)

    rerender(<SavedViewsDropdown {...props} canSaveCurrentView={false} />)
    await user.click(screen.getByTestId('saved-views-trigger'))
    await screen.findByTestId('saved-views-menu')
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('renders a trigger button showing the generic label when no view is active', () => {
    render(<SavedViewsDropdown {...makeProps()} />)
    expect(screen.getByTestId('saved-views-trigger')).toHaveTextContent('Saved views')
  })

  it('renders the active view name on the trigger when a view matches', () => {
    const view = makeView({ name: 'Active view' })
    render(<SavedViewsDropdown {...makeProps({ views: [view], activeView: view })} />)
    expect(screen.getByTestId('saved-views-trigger')).toHaveTextContent('Active view')
  })

  it('shows the empty-state message when there are no saved views', async () => {
    const user = userEvent.setup()
    render(<SavedViewsDropdown {...makeProps()} />)

    await user.click(screen.getByTestId('saved-views-trigger'))

    expect(await screen.findByText('No saved views yet')).toBeInTheDocument()
  })

  it('lists every saved view by name', async () => {
    const user = userEvent.setup()
    const views = [makeView({ id: 'a', name: 'Alpha' }), makeView({ id: 'b', name: 'Beta' })]
    render(<SavedViewsDropdown {...makeProps({ views })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))

    const menu = await screen.findByTestId('saved-views-menu')
    expect(within(menu).getByText('Alpha')).toBeInTheDocument()
    expect(within(menu).getByText('Beta')).toBeInTheDocument()
  })

  it('marks the active view with aria-current and a Check icon, others without', async () => {
    const user = userEvent.setup()
    const active = makeView({ id: 'a', name: 'Alpha' })
    const other = makeView({ id: 'b', name: 'Beta' })
    render(<SavedViewsDropdown {...makeProps({ views: [active, other], activeView: active })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))

    const applyActive = await screen.findByRole('button', { name: 'Apply view Alpha' })
    const applyOther = screen.getByRole('button', { name: 'Apply view Beta' })
    expect(applyActive).toHaveAttribute('aria-current', 'true')
    expect(applyOther).not.toHaveAttribute('aria-current')
    expect(applyActive.lastElementChild).toHaveClass('lucide-check')
    expect(applyOther.querySelector('svg')).toBeNull()
  })

  it('calls onApply and closes the popover when a view is clicked', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn()
    const view = makeView({ name: 'Alpha' })
    render(<SavedViewsDropdown {...makeProps({ views: [view], onApply })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))
    await user.click(await screen.findByRole('button', { name: 'Apply view Alpha' }))

    expect(onApply).toHaveBeenCalledWith(view)
    expect(screen.queryByTestId('saved-views-menu')).not.toBeInTheDocument()
  })

  it('calls onDelete without applying when the delete button is clicked', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    const onApply = vi.fn()
    const view = makeView({ name: 'Alpha' })
    render(<SavedViewsDropdown {...makeProps({ views: [view], onDelete, onApply })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))
    await user.click(await screen.findByRole('button', { name: 'Delete view Alpha' }))

    expect(onDelete).toHaveBeenCalledWith(view)
    expect(onApply).not.toHaveBeenCalled()
  })

  it('opens the SaveViewDialog from "Save current view…" and forwards the confirmed name', async () => {
    const user = userEvent.setup()
    const onSaveCurrentView = vi.fn(async () => null)
    render(<SavedViewsDropdown {...makeProps({ onSaveCurrentView })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))
    await user.click(await screen.findByTestId('saved-views-save-current'))

    expect(await screen.findByTestId('save-view-dialog')).toBeInTheDocument()

    await user.type(screen.getByRole('textbox', { name: /name/i }), 'New view')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(onSaveCurrentView).toHaveBeenCalledWith('New view')
  })

  describe('a view’s own menu', () => {
    const views = [makeView({ id: 'a', name: 'Alpha' }), makeView({ id: 'b', name: 'Beta' })]
    const openActionsOfAlpha = async () => {
      const user = userEvent.setup()
      const renderViewActions = (view: SavedPagesView) => <p>Rows of {view.name}</p>
      render(<SavedViewsDropdown {...makeProps({ views, renderViewActions })} />)
      await user.click(screen.getByTestId('saved-views-trigger'))
      await user.click(await screen.findByRole('button', { name: 'Actions for Alpha' }))
      expect(screen.getByText('Rows of Alpha')).toBeInTheDocument()
      return user
    }

    it('goes back to the ⋯ that opened it', async () => {
      const user = await openActionsOfAlpha()
      await user.click(screen.getByRole('button', { name: t('pageBrowser.savedViews.back') }))
      expect(screen.getByRole('button', { name: 'Actions for Alpha' })).toHaveFocus()
    })

    it('on a phone Back leaves it for the views, then the menu', async () => {
      const width = window.innerWidth
      window.innerWidth = 390
      onTestFinished(() => {
        window.innerWidth = width
      })
      const user = await openActionsOfAlpha()
      // A phone's Back is an Escape (`useAndroidBack`).
      await user.keyboard('{Escape}')
      expect(screen.queryByText('Rows of Alpha')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Actions for Alpha' })).toHaveFocus()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId('saved-views-menu')).not.toBeInTheDocument())
    })

    it('stays while the menu fades out, and is gone when it opens again', async () => {
      playExitAnimations()
      const user = await openActionsOfAlpha()
      await user.keyboard('{Escape}')
      expect(screen.getByTestId('saved-views-menu')).toHaveAttribute('data-state', 'closed')
      expect(screen.getByText('Rows of Alpha')).toBeInTheDocument()
      await user.click(screen.getByTestId('saved-views-trigger'))
      expect(screen.queryByText('Rows of Alpha')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Actions for Alpha' })).toBeInTheDocument()
    })
  })

  it('has no a11y violations at rest (closed popover)', async () => {
    const view = makeView()
    const { container } = render(<SavedViewsDropdown {...makeProps({ views: [view] })} />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with the popover open (portaled menu content)', async () => {
    const user = userEvent.setup()
    const views = [makeView({ id: 'a', name: 'Alpha' }), makeView({ id: 'b', name: 'Beta' })]
    render(<SavedViewsDropdown {...makeProps({ views, activeView: views[0] ?? null })} />)

    await user.click(screen.getByTestId('saved-views-trigger'))
    await screen.findByTestId('saved-views-menu')

    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })
})
