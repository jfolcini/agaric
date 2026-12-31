/**
 * A message that offers *Undo* for a write, on the real Toaster and the real undo store over the
 * tauri-mock backend: when it goes, what its Undo takes back, and what it says when it cannot.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { Toaster } from '@/components/ui/sonner'
import { offerPropertyBack, offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import type { OpRef } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { properties, SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('sonner', async (importActual) => await importActual<typeof import('sonner')>())

const { PAGE_QUICK_NOTES: PAGE, BLOCK_GS_1: BLOCK, BLOCK_GS_2: OTHER, SPACE_PERSONAL } = SEED_IDS

const textOf = (blockId: string) =>
  (dispatch('get_block', { blockId }) as { content: string }).content

interface WithOps {
  op_refs: OpRef[]
}

const write = (blockId: string, toText: string) =>
  (dispatch('edit_block', { blockId, toText }) as WithOps).op_refs

const messages = () => [
  ...document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-removed="false"]'),
]
const said = () => messages().map((el) => el.querySelector('[data-title]')?.textContent)
/** Sooner than the message goes by itself, which would hide one that is not taken away. */
const SOON = { timeout: 2_000 }
const pressUndo = async () =>
  await userEvent.click(within(messages()[0] as HTMLElement).getByRole('button', { name: 'Undo' }))

/** `blockId` rewritten to `text` away from its page, recorded, with a message that undoes it. */
async function writeAndOffer(blockId: string, text: string): Promise<OpRef[]> {
  const refs = write(blockId, text)
  await act(async () => {
    recordOffPage([PAGE], refs)
    offerUndo(`Wrote ${text}`, refs, () => void takeBack([PAGE], refs))
  })
  await waitFor(() => expect(said()).toContain(`Wrote ${text}`))
  return refs
}

beforeEach(async () => {
  await answerInvokeFromMock(vi.mocked(invoke))
  useUndoStore.setState({ pages: new Map(), undone: new Set() })
  useSpaceStore.setState({ currentSpaceId: SPACE_PERSONAL })
  render(<Toaster />)
})

/** Sonner draws a message on the next timer turn, and takes one off from the next frame on. */
const sonnerSettles = () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

afterEach(async () => {
  // It loses a dismissal that comes before the message is drawn.
  await sonnerSettles()
  act(() => void toast.dismiss())
  await waitFor(() => expect(messages()).toHaveLength(0))
})

describe('a message that offers Undo for a write (#8019)', () => {
  it('goes once the write is undone another way', async () => {
    const before = textOf(BLOCK)
    await writeAndOffer(BLOCK, 'one')
    await act(() => performPageUndo(PAGE))
    expect(textOf(BLOCK)).toBe(before)
    await waitFor(() => expect(said()).not.toContain('Wrote one'), SOON)
  })

  it('stays while a later write is undone, and takes back its own alone', async () => {
    const [before, other] = [textOf(BLOCK), textOf(OTHER)]
    await writeAndOffer(BLOCK, 'one')
    const later = write(OTHER, 'two')
    recordOffPage([PAGE], later)
    await act(() => performPageUndo(PAGE))
    expect(textOf(OTHER)).toBe(other)
    await sonnerSettles()
    expect(said()).toContain('Wrote one')
    recordOffPage([PAGE], write(OTHER, 'three'))

    const own = messages().find((el) => el.textContent?.includes('Wrote one')) as HTMLElement
    await userEvent.click(within(own).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(textOf(BLOCK)).toBe(before))
    expect(textOf(OTHER)).toBe('three')
    await waitFor(() => expect(said()).not.toContain('Wrote one'), SOON)
    expect(said()).toContain('Undone')
    // The later write is still the page's to undo.
    await act(() => performPageUndo(PAGE))
    expect(textOf(OTHER)).toBe(other)
  })

  it('offers Redo while the write is the page’s newest', async () => {
    const before = textOf(BLOCK)
    await writeAndOffer(BLOCK, 'one')
    await pressUndo()
    await waitFor(() => expect(textOf(BLOCK)).toBe(before))
    await waitFor(() => {
      expect(messages()).toHaveLength(1)
      expect(
        within(messages()[0] as HTMLElement).getByRole('button', { name: 'Redo' }),
      ).toBeInTheDocument()
    })
  })

  it('says so when a write older than another cannot be taken back', async () => {
    const refs = await writeAndOffer(BLOCK, 'one')
    recordOffPage([PAGE], write(OTHER, 'two'))
    dispatch('delete_block', { blockId: BLOCK })
    let undone: boolean | undefined
    await act(async () => {
      undone = await takeBack([PAGE], refs)
    })
    expect(undone).toBe(false)
    await waitFor(() => expect(said()).toContain('Undo failed'))
  })

  it('leaves a property alone that was given a new value since it was removed', async () => {
    const key = 'context'
    const set = (value_text: string) =>
      (dispatch('set_property', { blockId: BLOCK, key, value: { value_text } }) as WithOps).op_refs
    const held = () => properties.get(BLOCK)?.get(key)?.['value_text']
    set('old')
    const removed = (dispatch('delete_property', { blockId: BLOCK, key }) as WithOps).op_refs
    recordOffPage([PAGE], removed)
    act(() => offerPropertyBack(PAGE, BLOCK, key, removed))
    recordOffPage([PAGE], set('new'))
    await waitFor(() => expect(messages()).toHaveLength(1))

    await pressUndo()

    await waitFor(() => expect(said()).toContain(t('undo.stale')))
    expect(held()).toBe('new')
  })

  it('leaves a due date alone that was set again since it was removed', async () => {
    const set = (value: string | null) =>
      (dispatch('set_property_batch', { blockIds: [BLOCK], key: 'due_date', value }) as WithOps)
        .op_refs
    const due = () => (dispatch('get_block', { blockId: BLOCK }) as { due_date: string }).due_date
    set('2026-03-05')
    const removed = set(null)
    recordOffPage([PAGE], removed)
    act(() => offerPropertyBack(PAGE, BLOCK, 'due_date', removed))
    recordOffPage([PAGE], set('2026-04-01'))
    await waitFor(() => expect(messages()).toHaveLength(1))

    await pressUndo()

    await waitFor(() => expect(said()).toContain(t('undo.stale')))
    expect(due()).toBe('2026-04-01')
  })

  it('records nothing for a write without ops or without a page', () => {
    recordOffPage([PAGE], [])
    recordOffPage([], [{ device_id: 'dev', seq: 1 }])
    expect(useUndoStore.getState().pages.size).toBe(0)
  })
})
