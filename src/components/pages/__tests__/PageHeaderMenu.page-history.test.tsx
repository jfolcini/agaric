/**
 * The page menu's *Page history* row: offered only when the header
 * passes `onOpenHistory`, and sits with Undo and Redo.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import type { PageHeaderMenuProps } from '@/components/pages/PageHeaderMenu'
import { PageHeaderMenu } from '@/components/pages/PageHeaderMenu'
import { t } from '@/lib/i18n'

const noop = () => {}

const props: PageHeaderMenuProps = {
  canRedo: false,
  kebabOpen: true,
  isTemplate: false,
  isJournalTemplate: false,
  align: 'end',
  onClosed: vi.fn(),
  onUndo: noop,
  onRedo: noop,
  onOpenOutline: noop,
  onShowInGraph: noop,
  hasIcon: false,
  onSetIcon: noop,
  onRemoveIcon: noop,
  onKebabOpenChange: noop,
  onAddAlias: noop,
  onAddTag: noop,
  onOpenProperties: noop,
  onToggleTemplate: noop,
  onToggleJournalTemplate: noop,
  onExport: noop,
  onCopyAppLink: noop,
  onDeleteRequest: noop,
}

function openMenu(overrides: Partial<PageHeaderMenuProps> = {}) {
  const view = render(<PageHeaderMenu {...props} {...overrides} />)
  return { ...view, menu: screen.getByRole('menu', { name: t('pageHeader.pageActions') }) }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PageHeaderMenu — Page history', () => {
  it('opens the page history when the row is chosen', async () => {
    const user = userEvent.setup()
    const onOpenHistory = vi.fn()
    const { menu } = openMenu({ onOpenHistory })

    await user.click(within(menu).getByRole('menuitem', { name: t('pageHeader.pageHistory') }))

    expect(onOpenHistory).toHaveBeenCalledOnce()
  })

  it('is reached by ArrowDown straight after Open outline, in the View section', async () => {
    const user = userEvent.setup()
    const { menu } = openMenu({ onOpenHistory: vi.fn() })
    const view = within(menu).getByRole('group', { name: t('pageHeader.sectionView') })
    const outline = within(view).getByRole('menuitem', { name: t('pageHeader.openOutline') })
    await waitFor(() => {
      expect(within(menu).getByRole('menuitem', { name: 'Add alias' })).toHaveFocus()
    })
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(outline).toHaveFocus()

    await user.keyboard('{ArrowDown}')

    expect(within(view).getByRole('menuitem', { name: t('pageHeader.pageHistory') })).toHaveFocus()
  })

  it('is not offered without a handler', () => {
    const { menu } = openMenu()

    expect(
      within(menu).queryByRole('menuitem', { name: t('pageHeader.pageHistory') }),
    ).not.toBeInTheDocument()
  })

  it('has no a11y violations with the row shown', async () => {
    const { container } = openMenu({ onOpenHistory: vi.fn() })

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
