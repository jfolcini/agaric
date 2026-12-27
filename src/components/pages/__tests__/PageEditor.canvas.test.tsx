/**
 * PageEditor on a canvas page: a page whose `canvas` marker is set opens as a canvas in
 * place of its outline, the switch's Blocks shows the outline for the visit, and nothing is
 * written on the way. Through the real canvas and switch over the mock backend; the block tree
 * and the rest of the header are stubbed.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { deferred } from '@/__tests__/helpers/invoke'
import {
  SCOPE,
  seedCanvas,
  seedPlainPage,
  sizeCanvasViewport,
} from '@/components/canvas/__tests__/canvas-fixtures'
import type { EditModeSwitchProps } from '@/components/pages/EditModeSwitch'
import { PageEditor } from '@/components/pages/PageEditor'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { PREFERENCES, removePreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

/** Every `autoCreateFirstBlock` the block tree was rendered with. */
let autoCreate: boolean[] = []
vi.mock('@/components/editor/BlockTree', () => ({
  BlockTree: (props: { autoCreateFirstBlock?: boolean }) => {
    autoCreate.push(props.autoCreateFirstBlock ?? true)
    return <div data-testid="block-tree" />
  },
}))

interface HeaderProps {
  editMode?: EditModeSwitchProps['mode']
  onEditModeChange?: EditModeSwitchProps['onChange']
  canvasView?: EditModeSwitchProps['canvas']
}
vi.mock('@/components/pages/PageHeader', async () => {
  const { EditModeSwitch } = await import('@/components/pages/EditModeSwitch')
  return {
    PageHeader: (props: HeaderProps) =>
      props.onEditModeChange ? (
        <EditModeSwitch
          mode={props.editMode ?? 'blocks'}
          onChange={props.onEditModeChange}
          canvas={props.canvasView}
        />
      ) : null,
  }
})
vi.mock('@/components/pages/ReferencingSections', () => ({ ReferencingSections: () => null }))
vi.mock('@/components/backlinks/LinkedReferences', () => ({
  LinkedReferences: () => <div data-testid="linked-references" />,
}))
vi.mock('@/components/backlinks/UnlinkedReferences', () => ({ UnlinkedReferences: () => null }))
vi.mock('@/components/pages/PagesTreeSection', () => ({ PagesTreeSection: () => null }))

const radio = (name: string) => screen.getByRole('radio', { name })
const canvas = () => screen.queryByRole('application')
const cardTexts = () => screen.queryAllByTestId('canvas-card').map((el) => el.textContent)

let restoreViewport = (): void => {}

beforeEach(() => {
  restoreViewport = sizeCanvasViewport()
  autoCreate = []
  removePreference(PREFERENCES.editMode)
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useBlockStore.setState({ focusedBlockId: null })
  useNavigationStore.setState({ selectedBlockId: null })
  vi.mocked(invoke).mockImplementation(async (cmd, args) => dispatch(cmd, args))
})

afterEach(() => restoreViewport())

describe('PageEditor on a canvas page (#7214)', () => {
  it('opens as a canvas, full width, with nothing below it, and passes axe', async () => {
    const { pageId } = seedCanvas([['Alpha', '[0,0,240,120]'], ['Beta']])
    const { container } = render(<PageEditor pageId={pageId} title="Board" />)

    expect(
      await screen.findByRole('application', { name: t('canvas.label', { title: 'Board' }) }),
    ).toBeInTheDocument()
    expect(cardTexts()).toEqual(['Alpha', 'Beta'])
    expect(radio(t('pageMode.canvas'))).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    expect(screen.queryByTestId('linked-references')).not.toBeInTheDocument()
    expect(container.querySelector('.page-editor')).not.toHaveClass('max-w-reading')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('holds the outline’s first block until the marker is read', async () => {
    const pageId = seedPlainPage('Plain')
    const marker = deferred<null>()
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'get_properties') await marker.promise
      return dispatch(cmd, args)
    })
    render(<PageEditor pageId={pageId} title="Plain" />)

    // The page's type is in: without the marker the tree would be told to make a block here.
    await waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenCalledWith('get_block', expect.anything()),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(new Set(autoCreate)).toEqual(new Set([false]))

    await act(async () => marker.resolve(null))
    await waitFor(() => expect(autoCreate.at(-1)).toBe(true))
  })

  it('Blocks shows the outline until the page is left; Canvas brings the cards back', async () => {
    const user = userEvent.setup()
    const { pageId } = seedCanvas([['Alpha'], ['Beta']])
    const other = seedPlainPage('Plain')
    const { container, rerender } = render(<PageEditor pageId={pageId} title="Board" />)
    await screen.findByRole('application')

    await user.click(radio(t('pageMode.blocks')))
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(radio(t('pageMode.blocks'))).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('linked-references')).toBeInTheDocument()
    expect(container.querySelector('.page-editor')).toHaveClass('max-w-reading')

    await user.click(radio(t('pageMode.canvas')))
    expect(await screen.findByRole('application')).toBeInTheDocument()
    expect(cardTexts()).toEqual(['Alpha', 'Beta'])
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()

    // The outline was the visit's choice: another page and back, and the canvas opens.
    await user.click(radio(t('pageMode.blocks')))
    await screen.findByTestId('block-tree')
    rerender(<PageEditor pageId={other} title="Plain" />)
    await waitFor(() => expect(autoCreate.at(-1)).toBe(true))
    expect(screen.queryByRole('radio', { name: t('pageMode.canvas') })).not.toBeInTheDocument()
    rerender(<PageEditor pageId={pageId} title="Board" />)
    expect(await screen.findByRole('application')).toBeInTheDocument()
  })

  it('a navigation to a card opens the canvas on it, though the blocks are in before the marker', async () => {
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[400,0,240,120]'],
    ])
    const [, beta = ''] = ids
    const marker = deferred<null>()
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'get_properties') await marker.promise
      return dispatch(cmd, args)
    })
    useNavigationStore.setState({ selectedBlockId: beta })
    render(<PageEditor pageId={pageId} title="Board" />)

    // The outline's tree has read the page; the page may still be a canvas, so it waits.
    await act(() => getPageStore(pageId)?.getState().load())
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(useNavigationStore.getState().selectedBlockId).toBe(beta)

    await act(async () => marker.resolve(null))
    expect(await screen.findByRole('treeitem', { name: 'Beta', selected: true })).toBeVisible()
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()
    // Selected, not opened for editing.
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('Open in Blocks view on a card’s menu shows the outline on that block', async () => {
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[400,0,240,120]'],
    ])
    const [, beta = ''] = ids
    const { container } = render(<PageEditor pageId={pageId} title="Board" />)
    const viewport = await screen.findByRole('application')
    act(() => viewport.focus())
    fireEvent.keyDown(viewport, { key: 'Tab', code: 'Tab' })
    fireEvent.keyDown(viewport, { key: 'Tab', code: 'Tab' })
    expect(screen.getByRole('treeitem', { name: 'Beta', selected: true })).toBeVisible()
    fireEvent.keyDown(viewport, { key: 'F10', shiftKey: true })

    fireEvent.click(screen.getByRole('button', { name: t('canvas.openInOutline') }))

    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(radio(t('pageMode.blocks'))).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe(beta))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('a page without the marker opens as its outline, with no Canvas to choose', async () => {
    const pageId = seedPlainPage('Plain')
    render(<PageEditor pageId={pageId} title="Plain" />)

    await waitFor(() => expect(autoCreate.at(-1)).toBe(true))
    expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: t('pageMode.canvas') })).not.toBeInTheDocument()
  })

  it('opens as the outline when the page’s properties cannot be read', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { pageId } = seedCanvas([['Alpha']])
    vi.mocked(invoke).mockImplementation(async (cmd, args) =>
      cmd === 'get_properties' ? Promise.reject(new Error('disk gone')) : dispatch(cmd, args),
    )
    render(<PageEditor pageId={pageId} title="Board" />)

    await waitFor(() => expect(autoCreate.at(-1)).toBe(true))
    expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
  })
})
