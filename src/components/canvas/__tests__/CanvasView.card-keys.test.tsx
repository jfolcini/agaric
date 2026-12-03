/**
 * CanvasView and what a card can hold that takes keys of its own (#7214): a field, as an unlocked
 * embed's row is, and a dialog, as the image and PDF viewers are. The dialog is portalled out of
 * the viewport in the DOM but stays inside it in the React tree, so its keys and presses bubble
 * to the viewport's handlers. Neither may act on the canvas. `StaticBlock` is replaced by a block
 * that holds a field and portals a button.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import {
  SCOPE,
  seedCanvas,
  sizeCanvasViewport,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/components/editor/StaticBlock', () => ({
  StaticBlock: ({ content }: { content: string }) => (
    <>
      <span>{content}</span>
      <input aria-label={`Field in ${content}`} />
      {createPortal(<button type="button">{`In a dialog of ${content}`}</button>, document.body)}
    </>
  ),
}))

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }
const viewport = () => screen.getByTestId('canvas-viewport')
const selectedCount = () =>
  screen.queryAllByTestId('canvas-card').filter((el) => el.hasAttribute('data-selected')).length

let restoreViewport = (): void => {}

beforeEach(() => {
  vi.clearAllMocks()
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  withBackend()
})

afterEach(() => restoreViewport())

describe('CanvasView and a card’s own field or dialog', () => {
  it('a key in the field, or a key or a drag in the dialog, does nothing to the cards; on the canvas it does', async () => {
    const { pageId } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[400,0,240,120]'],
    ])
    const { container } = render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
    expect(await axe(container)).toHaveNoViolations()
    const inDialog = screen.getByRole('button', { name: 'In a dialog of Alpha' })
    expect(viewport().contains(inDialog)).toBe(false)
    fireEvent.pointerDown(screen.getByText('Alpha'), { ...MOUSE, buttons: 1 })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    expect(selectedCount()).toBe(1)

    // A click in the dialog is not a click on empty canvas, nor a drag in it a marquee.
    fireEvent.pointerDown(inDialog, { ...MOUSE, buttons: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(inDialog, { ...MOUSE, buttons: 1, clientX: 900, clientY: 500 })
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    fireEvent.pointerUp(inDialog, { ...MOUSE, buttons: 0 })
    expect(selectedCount()).toBe(1)
    fireEvent.keyDown(inDialog, { key: 'a', ctrlKey: true })
    expect(selectedCount()).toBe(1)
    fireEvent.keyDown(inDialog, { key: 'Delete' })
    fireEvent.keyDown(inDialog, { key: 'Escape' })
    expect(selectedCount()).toBe(1)

    // Nor is a key typed into a field in a card the canvas's.
    const field = screen.getByRole('textbox', { name: 'Field in Alpha' })
    expect(viewport().contains(field)).toBe(true)
    fireEvent.keyDown(field, { key: 'a', ctrlKey: true })
    expect(selectedCount()).toBe(1)
    fireEvent.keyDown(field, { key: 'Backspace' })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(selectedCount()).toBe(1)

    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })
    expect(selectedCount()).toBe(2)
    fireEvent.keyDown(viewport(), { key: 'Delete' })
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(0))
  })
})
