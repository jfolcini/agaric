/**
 * When a picture's file goes with it out of the text, on the tauri mock. What the backend spares is
 * `removed_picture_tests.rs`; the editor's part is `e2e/removed-picture.spec.ts`.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { rememberCopy, writeText } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { PageBlockStoreProvider, usePageBlockStoreApi } from '@/stores/page-blocks'
import { pictureInserted, picturesEntered, picturesLeft } from '@/stores/removed-pictures'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { undoHolds } from '@/stores/undo-holds'

const mockedInvoke = vi.mocked(invoke)
const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const LINE = SEED_IDS.BLOCK_GS_1

interface Added {
  id: string
  op_refs: { device_id: string; seq: number }[]
}

const attach = () =>
  dispatch('add_attachment_with_bytes', {
    blockId: LINE,
    filename: 'cat.png',
    mimeType: 'image/png',
    bytes: 'aGk=',
  }) as Added
const files = () =>
  (dispatch('list_attachments', { blockId: LINE }) as { id: string }[]).map((f) => f.id)
const stored = () => (dispatch('get_block', { blockId: LINE }) as { content: string }).content
const entries = () => useUndoStore.getState().pages.get(PAGE)?.undoStack ?? []

/** The page open, `LINE` edited with a picture in its text. */
async function openLine() {
  const { result } = renderHook(() => usePageBlockStoreApi(), {
    wrapper: ({ children }) => (
      <PageBlockStoreProvider pageId={PAGE}>{children}</PageBlockStoreProvider>
    ),
  })
  const picture = attach()
  const text = `![a cat](attachment:${picture.id})`
  dispatch('edit_block', { blockId: LINE, toText: text })
  await result.current.getState().load()
  picturesEntered(LINE, [picture.id])
  return { store: result.current, picture, text }
}

const settled = () => Promise.all(undoHolds(PAGE))

beforeEach(async () => {
  vi.restoreAllMocks()
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useUndoStore.setState({ pages: new Map() })
  rememberCopy({ documentText: '', html: '', text: '' })
})

describe('a picture taken out of the text', () => {
  it('goes with the edit in one undo step, also for an undo pressed at once', async () => {
    const { store, picture, text } = await openLine()

    // As a line is left: the editor first, then its save, then the key.
    picturesLeft(LINE, [])
    void store.getState().edit(LINE, 'gone')
    const undone = useUndoStore.getState().undo(PAGE)
    await undone
    expect([stored(), files()]).toEqual([text, [picture.id]])
    expect(entries()).toEqual([])

    await useUndoStore.getState().redo(PAGE)
    expect([stored(), files()]).toEqual(['gone', []])
  })

  it('stays on the clipboard until something else is copied', async () => {
    const { store, picture, text } = await openLine()
    rememberCopy({ documentText: text, html: '', text: '' })
    picturesLeft(LINE, [])
    await store.getState().edit(LINE, 'cut')
    await settled()
    expect(files()).toEqual([picture.id])

    await writeText('other').catch(() => undefined)
    picturesEntered(LINE, [picture.id])
    picturesLeft(LINE, [])
    await settled()
    expect(files()).toEqual([])
  })

  it('stays when the text without it could not be saved', async () => {
    const { store, picture } = await openLine()
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { edit_block: () => Promise.reject(new Error('disk full')) },
        { fallback: (cmd, args) => answer(cmd, args as InvokeArgs) },
      ),
    )
    picturesLeft(LINE, [])
    await store.getState().edit(LINE, 'gone')
    await settled()
    expect(files()).toEqual([picture.id])
  })

  it('waits for a slow save, as the backend spares what the saved text names', async () => {
    const { store } = await openLine()
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    let save = () => {}
    const slow = new Promise<void>((resolve) => {
      save = resolve
    })
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { edit_block: (args) => slow.then(() => answer('edit_block', args)) },
        { fallback: (cmd, args) => answer(cmd, args as InvokeArgs) },
      ),
    )
    picturesLeft(LINE, [])
    void store.getState().edit(LINE, 'gone')
    await new Promise((resolve) => setTimeout(resolve))
    save()
    await settled()
    expect([stored(), files()]).toEqual(['gone', []])
  })

  it('asks for no delete while the text still shows it', async () => {
    const { store, text } = await openLine()
    picturesLeft(LINE, [])
    await store.getState().edit(LINE, `${text} at noon`)
    await settled()
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain('delete_removed_pictures')
  })

  it('stays, logged, when its delete fails, and undo goes on', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const { store, picture, text } = await openLine()
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { delete_removed_pictures: () => Promise.reject(new Error('disk full')) },
        { fallback: (cmd, args) => answer(cmd, args as InvokeArgs) },
      ),
    )
    picturesLeft(LINE, [])
    await store.getState().edit(LINE, 'gone')
    await useUndoStore.getState().undo(PAGE)
    expect([stored(), files()]).toEqual([text, [picture.id]])
    expect(warn).toHaveBeenCalledWith(
      'removed-pictures',
      expect.any(String),
      { blockId: LINE },
      expect.any(Error),
    )
  })
})

it('one undo takes back a pasted picture and its file', async () => {
  const { store } = await openLine()
  const before = stored()
  const kept = files()
  const pasted = attach()
  pictureInserted(LINE, pasted)
  await store.getState().edit(LINE, `${before} ![b](attachment:${pasted.id})`)
  await waitFor(() => expect(entries()).toHaveLength(1))

  await useUndoStore.getState().undo(PAGE)
  expect([stored(), files()]).toEqual([before, kept])
})

it('a picture whose text went to another line, unsaved, keeps its file', async () => {
  const { store } = await openLine()
  const pasted = attach()
  pictureInserted(LINE, pasted)
  picturesLeft(LINE, [pasted.id])
  await store.getState().edit(LINE, 'gone')
  await settled()
  expect(files()).toContain(pasted.id)
})

it('a picture pasted and taken out in one go leaves no file', async () => {
  const { store } = await openLine()
  const kept = files()
  pictureInserted(LINE, attach())
  picturesLeft(LINE, [])
  await store.getState().edit(LINE, `${stored()} at noon`)
  await settled()
  expect(files()).toEqual(kept)
})
