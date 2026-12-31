/**
 * The side pane, beside the real `ViewDispatcher` as `App` mounts
 * it: the pane opens on a page and closes by its button, by Escape, with its
 * space and with its page, and a crash on one side of the divider stays there.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SidePane } from '@/components/layout/SidePane'
import { ViewDispatcher } from '@/components/pages/ViewDispatcher'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import { t } from '@/lib/i18n'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/components/pages/PageEditor', () => ({
  PageEditor: ({ pageId }: { pageId: string }) => {
    if (pageId === 'BROKEN') throw new Error('the view blew up')
    return <div data-testid={`page-editor-${pageId}`} />
  },
}))
vi.mock('@/components/pages/PageReader', () => ({
  PageReader: ({ pageId }: { pageId: string }) => {
    if (pageId === 'BROKEN') throw new Error('the pane blew up')
    return <div data-testid={`page-reader-${pageId}`} />
  },
}))
vi.mock('@/components/pages/TaggedItemsSection', () => ({
  TaggedItemsSection: ({ tagId, tagName }: { tagId: string; tagName: string }) => (
    <div data-testid={`tagged-${tagId}`}>{tagName}</div>
  ),
}))
vi.mock('@/components/JournalPage', () => ({ JournalPage: () => null }))
vi.mock('@/components/PageBrowser', () => ({ PageBrowser: () => null }))
vi.mock('@/components/AdvancedQuery/AdvancedQueryView', () => ({ AdvancedQueryView: () => null }))
vi.mock('@/components/graph/GraphView', () => ({ GraphView: () => null }))
vi.mock('@/components/history/HistoryView', () => ({ HistoryView: () => null }))
vi.mock('@/components/SearchPanel', () => ({ SearchPanel: () => null }))
vi.mock('@/components/pages/SettingsView', () => ({ SettingsView: () => null }))
vi.mock('@/components/TagsView', () => ({ TagsView: () => null }))
vi.mock('@/components/templates/TemplatesView', () => ({ TemplatesView: () => null }))
vi.mock('@/components/TrashView', () => ({ TrashView: () => null }))

let phoneWidth = false
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => phoneWidth }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => false }))

const onClosed = vi.fn()

function Shell({ viewPage }: { viewPage: string }): React.ReactElement {
  const pane = useSidePane()
  return (
    <>
      {['PANE_PAGE', 'OTHER_PAGE', 'BROKEN', 'A_TAG'].map((id) => (
        <button key={id} type="button" onClick={() => pane?.open(id)}>
          {`open ${id}`}
        </button>
      ))}
      <main>
        <ViewDispatcher
          currentView="page-editor"
          activePage={{ pageId: viewPage, title: viewPage }}
          onPageSelect={vi.fn()}
          navigateToPage={vi.fn()}
        />
      </main>
      <SidePane onClosed={onClosed} />
    </>
  )
}

function renderShell(viewPage = 'VIEW_PAGE') {
  return render(
    <SidePaneProvider>
      <Shell viewPage={viewPage} />
    </SidePaneProvider>,
  )
}

function queryPane(): HTMLElement | null {
  return screen.queryByRole('complementary')
}

async function openInPane(user: ReturnType<typeof userEvent.setup>, id: string) {
  await user.click(screen.getByRole('button', { name: `open ${id}` }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      get_block: ({ blockId }) =>
        makeBlockRow({ id: String(blockId), block_type: blockId === 'A_TAG' ? 'tag' : 'page' }),
    }),
  )
  phoneWidth = false
  useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
  useResolveStore.getState().clearAllForSpace('SPACE_A')
  useResolveStore.getState().set('PANE_PAGE', 'Pane page', false)
  // React and the boundary both log the deliberate render errors.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SidePane — opening and closing', () => {
  it('is absent until a page is opened in it, then shows that page under its title', async () => {
    const user = userEvent.setup()
    renderShell()
    expect(queryPane()).not.toBeInTheDocument()

    await openInPane(user, 'PANE_PAGE')

    const pane = screen.getByRole('complementary', { name: 'Side pane: Pane page' })
    expect(within(pane).getByRole('heading', { name: 'Pane page' })).toBeInTheDocument()
    expect(within(pane).getByTestId('page-reader-PANE_PAGE')).toBeInTheDocument()
    expect(screen.getByTestId('page-editor-VIEW_PAGE')).toBeInTheDocument()
  })

  it('opening a second page replaces the first', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    await openInPane(user, 'OTHER_PAGE')

    expect(screen.getAllByRole('complementary')).toHaveLength(1)
    expect(screen.getByTestId('page-reader-OTHER_PAGE')).toBeInTheDocument()
    expect(screen.queryByTestId('page-reader-PANE_PAGE')).not.toBeInTheDocument()
  })

  it('shows what a tag is on, in place of the blocks its page never has', async () => {
    const user = userEvent.setup()
    useResolveStore.getState().set('A_TAG', 'harbour', false)
    renderShell()
    await openInPane(user, 'A_TAG')

    expect(await screen.findByTestId('tagged-A_TAG')).toHaveTextContent('harbour')
    expect(screen.queryByTestId('page-reader-A_TAG')).not.toBeInTheDocument()
  })

  it('the close button closes it and reports the close', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    await user.click(screen.getByRole('button', { name: 'Close side pane' }))

    expect(queryPane()).not.toBeInTheDocument()
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('page-editor-VIEW_PAGE')).toBeInTheDocument()
  })

  it('stays open when its title is clicked with Shift, which opens a page in the pane', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    await user.keyboard('{Shift>}')
    await user.click(screen.getByRole('button', { name: 'Pane page' }))

    expect(queryPane()).toBeInTheDocument()
  })

  it('Escape closes it from inside the pane only', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    // Focus is still on the opener, outside the pane.
    await user.keyboard('{Escape}')
    expect(queryPane()).toBeInTheDocument()
    expect(onClosed).not.toHaveBeenCalled()

    screen.getByRole('separator', { name: 'Resize side pane' }).focus()
    await user.keyboard('{Escape}')

    expect(queryPane()).not.toBeInTheDocument()
    expect(onClosed).toHaveBeenCalledTimes(1)
  })

  it('a switch of space closes it, and switching back does not reopen it', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })
    expect(queryPane()).not.toBeInTheDocument()

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
    })
    expect(queryPane()).not.toBeInTheDocument()
  })

  it.each([
    ['trashed', (id: string) => useResolveStore.getState().markDeleted('SPACE_A', [id])],
    [
      'moved to another space',
      (id: string) => useResolveStore.getState().markMovedOut('SPACE_A', [id]),
    ],
  ])('its page %s closes it, and another page so removed does not', async (_how, remove) => {
    useResolveStore.getState().set('OTHER_PAGE', 'Other page', false)
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'PANE_PAGE')

    act(() => remove('OTHER_PAGE'))
    expect(queryPane()).toBeInTheDocument()

    act(() => remove('PANE_PAGE'))
    expect(queryPane()).not.toBeInTheDocument()
  })

  it('does not stay open on a page already known to be trashed', async () => {
    useResolveStore.getState().set('PANE_PAGE', 'Pane page', true)
    const user = userEvent.setup()
    renderShell()

    await openInPane(user, 'PANE_PAGE')

    expect(queryPane()).not.toBeInTheDocument()
  })

  it('a phone layout has no pane', async () => {
    phoneWidth = true
    const user = userEvent.setup()
    renderShell()

    await openInPane(user, 'PANE_PAGE')

    expect(queryPane()).not.toBeInTheDocument()
  })

  it('the divider widens and narrows the pane by arrow key, within its limits', async () => {
    localStorage.removeItem('agaric:sidePaneShare')
    const user = userEvent.setup()
    const { unmount } = renderShell()
    await openInPane(user, 'PANE_PAGE')
    const divider = screen.getByRole('separator', { name: 'Resize side pane' })
    expect(divider).toHaveAttribute('aria-valuenow', '35')

    divider.focus()
    await user.keyboard('{ArrowLeft}')
    expect(divider).toHaveAttribute('aria-valuenow', '37')
    expect(screen.getByRole('complementary')).toHaveStyle({ width: '37%' })

    await user.keyboard('{ArrowRight>20/}')
    expect(divider).toHaveAttribute('aria-valuenow', '20')

    await user.keyboard('{ArrowLeft>25/}')
    expect(divider).toHaveAttribute('aria-valuenow', '60')

    // The next start opens it as wide.
    unmount()
    renderShell()
    await openInPane(user, 'PANE_PAGE')
    expect(screen.getByRole('complementary')).toHaveStyle({ width: '60%' })
  })
})

describe('SidePane — a crash stays on its side of the divider', () => {
  it('a crash in the pane leaves the view, and the pane its close button', async () => {
    const user = userEvent.setup()
    renderShell()

    await openInPane(user, 'BROKEN')

    const pane = screen.getByRole('complementary')
    expect(await within(pane).findByRole('alert')).toHaveTextContent(t('errorBoundary.dataSafe'))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByTestId('page-editor-VIEW_PAGE')).toBeInTheDocument()

    await user.click(within(pane).getByRole('button', { name: 'Close side pane' }))
    expect(queryPane()).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a crash in the view leaves the pane', async () => {
    const user = userEvent.setup()
    renderShell('BROKEN')
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errorBoundary.dataSafe'))

    await openInPane(user, 'PANE_PAGE')

    const pane = screen.getByRole('complementary')
    expect(within(pane).getByTestId('page-reader-PANE_PAGE')).toBeInTheDocument()
    expect(within(pane).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('alert')).toHaveTextContent(
      t('errorBoundary.dataSafe'),
    )
  })

  it('the next page opened in a crashed pane renders, not the panel', async () => {
    const user = userEvent.setup()
    renderShell()
    await openInPane(user, 'BROKEN')
    await screen.findByRole('alert')

    await openInPane(user, 'PANE_PAGE')

    expect(screen.getByTestId('page-reader-PANE_PAGE')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('SidePane — accessibility', () => {
  it.each(['PANE_PAGE', 'BROKEN'])('has no a11y violations showing %s', async (id) => {
    const user = userEvent.setup()
    const { container } = renderShell()
    await openInPane(user, id)

    expect(await axe(container)).toHaveNoViolations()
  })
})
