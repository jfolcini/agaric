/**
 * The writes that show before their command answers and hold the page's undo:
 * an undo pressed on what one shows takes it back, and a redo repeats it.
 * The backend is the tauri mock.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { answerInvokeFromMock, deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useBlockActionOrchestration } from '@/components/block-tree/use-block-action-orchestration'
import { setTodoStateOnBlocks } from '@/components/block-tree/use-block-multi-select'
import { cyclePriorityOnBlocks } from '@/components/block-tree/use-block-properties'
import { applyContentEdit } from '@/components/block-tree/use-block-slash-commands/helpers'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'
import { useSlashCommandStructural } from '@/components/block-tree/use-block-slash-commands/useSlashCommandStructural'
import {
  useBlockTreeEventListeners,
  type UseBlockTreeEventListenersOptions,
} from '@/components/block-tree/use-block-tree-event-listeners'
import { seedCanvas } from '@/components/canvas/__tests__/canvas-fixtures'
import { beginGesture, commitGesture, type Gesture } from '@/components/canvas/commit'
import { CanvasStore } from '@/components/canvas/engine/store'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockAttachments } from '@/hooks/useBlockAttachments'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
import { useListStyleSyntax } from '@/hooks/useListStyleSyntax'
import { usePageAliases } from '@/hooks/usePageAliases'
import { setPageIcon } from '@/hooks/usePageIcons'
import { useSaveImageProperty } from '@/hooks/useSaveImageProperty'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { AttachmentRow, OpRef, PropertyRow } from '@/lib/bindings'
import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import { listStyleFromRows, setListStyle } from '@/lib/list-style'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import type { MountedBlocks } from '@/lib/zoom-scope'
import { __resetBlockCommandBus, dispatchBlockCommand } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { MAX_COALESCED_UNDO_REFS, MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'
import { holdUndo, holdUndoWhile, undoHolds } from '@/stores/undo-holds'

const mockedInvoke = vi.mocked(invoke)
const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const FIRST = SEED_IDS.BLOCK_GS_1
const SECOND = SEED_IDS.BLOCK_GS_2
const NEW_ID = '01SPTNEW000000000000000001'

type PageStore = ReturnType<typeof createPageBlockStore>

async function loadedPage(): Promise<PageStore> {
  const page = createPageBlockStore(PAGE)
  await page.getState().load()
  return page
}

const storedRows = async () =>
  (await loadedPage()).getState().blocks.map((b) => [b.id, b.parent_id, b.content] as const)

const WRITES: Array<[string, string, (page: PageStore) => Promise<unknown>]> = [
  ['createBelow', 'create_block', (page) => page.getState().createBelow(FIRST, 'new', NEW_ID)],
  ['edit', 'edit_block', (page) => page.getState().edit(FIRST, 'edited')],
  ['remove', 'delete_block', (page) => page.getState().remove(SECOND)],
  ['splitOff', 'split_block', (page) => page.getState().splitOff(FIRST, 'a', 'b', NEW_ID)],
  ['splitBlock', 'create_block', (page) => page.getState().splitBlock(FIRST, 'one\n\ntwo')],
  ['mergeInto', 'merge_blocks', (page) => page.getState().mergeInto(SECOND, FIRST, 'merged')],
  ['indent (optimisticWrite)', 'move_block', (page) => page.getState().indent(SECOND)],
]

beforeEach(async () => {
  vi.clearAllMocks()
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useUndoStore.setState({ pages: new Map() })
  useUndoStore.getState().beginVisit(PAGE)
  __resetBlockCommandBus()
})

/** Make `command`, or its calls that `picks` names, answer only when the returned function is called. */
function holdBack(command: string, picks = (_: InvokeArgs) => true): () => void {
  const answer = mockedInvoke.getMockImplementation() as typeof invoke
  const gate = deferred<void>()
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      {
        [command]: async (args: InvokeArgs) => {
          if (picks(args)) await gate.promise
          return answer(command, args)
        },
      },
      { fallback: (cmd, args) => answer(cmd, args as InvokeArgs) },
    ),
  )
  return () => gate.resolve()
}

it.each(WRITES)('an undo pressed before %s answered takes it back', async (_, command, write) => {
  const page = await loadedPage()
  const before = await storedRows()
  const answer = holdBack(command)

  const written = write(page)
  const undone = useUndoStore.getState().undo(PAGE)
  answer()
  await Promise.all([written, undone])
  expect(await storedRows()).toEqual(before)

  await useUndoStore.getState().redo(PAGE)
  expect(await storedRows()).not.toEqual(before)
})

it.each([
  ['the icon of the page', PAGE, 'icon', () => setPageIcon(PAGE, '🌱')],
  [
    'the caption of a picture',
    FIRST,
    'image_caption',
    async (page: PageStore) => {
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(PageBlockContext.Provider, { value: page }, children)
      const { result } = renderHook(() => useSaveImageProperty(FIRST), { wrapper })
      await result.current('image_caption', 'The lake')
    },
  ],
] as const)('an undo pressed before %s was saved takes it back', async (_, blockId, key, write) => {
  const stored = () =>
    (dispatch('get_properties', { blockId }) as PropertyRow[]).some((row) => row.key === key)
  const page = await loadedPage()
  await page.getState().edit(SECOND, 'before it')
  const answer = holdBack('set_property')

  const written = write(page)
  const undone = useUndoStore.getState().undo(PAGE)
  answer()
  await Promise.all([written, undone])
  expect(stored()).toBe(false)
  expect((await storedRows()).find(([id]) => id === SECOND)?.[2]).toBe('before it')

  await useUndoStore.getState().redo(PAGE)
  expect(stored()).toBe(true)
})

it.each([
  ['a deleted file', 'delete_attachment', []],
  ['a file’s new name', 'rename_attachment', ['renamed.txt']],
] as const)('an undo pressed before %s was saved takes it back', async (_, command, written) => {
  const { id } = dispatch('add_attachment_with_bytes', {
    blockId: FIRST,
    filename: 'notes.txt',
    mimeType: 'text/plain',
    bytes: btoa('a note'),
  }) as { id: string }
  const names = () =>
    (dispatch('list_attachments', { blockId: FIRST }) as AttachmentRow[]).map((f) => f.filename)
  const page = await loadedPage()
  await page.getState().edit(SECOND, 'before it')
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(PageBlockContext.Provider, { value: page }, children)
  const { result } = renderHook(() => useBlockAttachments(FIRST), { wrapper })
  const answer = holdBack(command)

  await act(async () => {
    const saved =
      command === 'delete_attachment'
        ? result.current.handleDeleteAttachment(id)
        : result.current.handleRenameAttachment(id, 'renamed.txt')
    const undone = useUndoStore.getState().undo(PAGE)
    answer()
    await Promise.all([saved, undone])
  })
  expect(names()).toEqual(['notes.txt'])
  expect((await storedRows()).find(([rowId]) => rowId === SECOND)?.[2]).toBe('before it')

  await useUndoStore.getState().redo(PAGE)
  expect(names()).toEqual(written)
})

it.each([
  ['the tidying of a blank line', { undoable: false }],
  ['a delete by hand', {}],
])('%s of a block an undo has just taken back is no error', async (_, options) => {
  const page = await loadedPage()
  const before = await storedRows()
  await page.getState().createBelow(FIRST, '', NEW_ID)
  // Taken back in the backend; the store shows the block until it loads again.
  await useUndoStore.getState().undo(PAGE)
  expect(page.getState().blocksById.has(NEW_ID)).toBe(true)

  await page.getState().remove(NEW_ID, options)
  expect(page.getState().blocks.map((b) => b.id)).toEqual(before.map(([id]) => id))
  expect(toast.error).not.toHaveBeenCalled()

  await useUndoStore.getState().redo(PAGE)
  expect((await storedRows()).map(([id]) => id)).toContain(NEW_ID)
})

it('an undo of a blank line as it is tidied away takes back the change before it', async () => {
  const page = await loadedPage()
  const before = await storedRows()
  await page.getState().edit(FIRST, 'edited')
  await page.getState().splitOff(FIRST, 'edited', '', NEW_ID)
  await page.getState().indent(NEW_ID)
  expect(page.getState().blocksById.get(NEW_ID)?.parent_id).toBe(FIRST)

  const tidied = page.getState().remove(NEW_ID, { undoable: false })
  expect(await useUndoStore.getState().undo(PAGE)).toMatchObject({ changeType: 'edit_block' })
  await tidied
  expect(await storedRows()).toEqual(before)
  expect(entries()).toEqual([])

  await useUndoStore.getState().redo(PAGE)
  expect((await storedRows()).map(([id, , content]) => [id, content])).toEqual(
    before.map(([id, , content]) => [id, id === FIRST ? 'edited' : content]),
  )
  expect(toast.error).not.toHaveBeenCalled()
})

it('a blank line that a redo made is tidied away with its step', async () => {
  const page = await loadedPage()
  await page.getState().createBelow(FIRST, '', NEW_ID)
  await useUndoStore.getState().undo(PAGE)
  await useUndoStore.getState().redo(PAGE)
  await page.getState().load()
  expect(entries()).toHaveLength(1)

  await page.getState().remove(NEW_ID, { undoable: false })
  expect(entries()).toEqual([])
  expect((await storedRows()).map(([id]) => id)).not.toContain(NEW_ID)
})

it('a line written in and emptied keeps its steps as it is tidied away, and an undo brings its text back', async () => {
  const page = await loadedPage()
  // Every change is late enough, and one elsewhere is between, for the emptying to be its own step.
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += UNDO_GROUP_WINDOW_MS + 1))
  onTestFinished(() => clock.mockRestore())
  await page.getState().createBelow(FIRST, '', NEW_ID)
  await page.getState().edit(NEW_ID, 'important')
  await page.getState().edit(FIRST, 'edited')
  await page.getState().edit(NEW_ID, '')
  await page.getState().remove(NEW_ID, { undoable: false })
  expect((await storedRows()).map(([id]) => id)).not.toContain(NEW_ID)

  await useUndoStore.getState().undo(PAGE)
  expect((await storedRows()).find(([id]) => id === NEW_ID)?.[2]).toBe('important')
})

it('a line that was there before keeps its steps when it is tidied away', async () => {
  const page = await loadedPage()
  await page.getState().edit(SECOND, '')
  await page.getState().edit(FIRST, 'edited')
  const steps = entries()
  expect(steps.flatMap(({ refs }) => refs)).toHaveLength(2)

  await page.getState().remove(SECOND, { undoable: false })
  expect(entries()).toEqual(steps)
  expect((await storedRows()).map(([id]) => id)).not.toContain(SECOND)
})

const translate = ((key: string) => key) as unknown as TFunction

const entries = () => useUndoStore.getState().pages.get(PAGE)?.undoStack ?? []

/** `text` typed in `FIRST`, and not saved yet. */
function typeInFirst(page: PageStore, text: string): void {
  page.setState((s) => ({
    blocks: s.blocks.map((b) => (b.id === FIRST ? { ...b, content: text } : b)),
  }))
}

/** The roving editor on `FIRST`, which holds it as stored. */
function editorOnFirst(page: PageStore) {
  const markdown = page.getState().blocksById.get(FIRST)?.content ?? ''
  return { editor: null, activeBlockId: FIRST, storedMarkdown: markdown, mount: vi.fn() }
}

function slashHeading(page: PageStore): Promise<unknown> {
  const rovingEditor = editorOnFirst(page)
  const ctx = { blockId: FIRST, rootParentId: PAGE, pageStore: page, rovingEditor, t: translate }
  return applyContentEdit(ctx as unknown as SlashCommandContext, '## a heading', 'failed')
}

function moveCard(): Promise<unknown> {
  const { pageId, ids } = seedCanvas([['Card', '[0,0,240,120]']])
  const card = { id: ids[0] ?? '', x: 0, y: 0, w: 240, h: 120 }
  const store = new CanvasStore()
  store.reconcile([card])
  const gesture = beginGesture(store, [card.id]) as Gesture
  store.place([{ ...card, x: 200 }])
  // The canvas is a page of its own; its undo is what the caller presses.
  pressed = pageId
  return commitGesture(store, pageId, gesture, 'canvas.moveFailed')
}

function enterInATask(page: PageStore): Promise<void> {
  page.setState((s) => ({
    blocks: s.blocks.map((b) => (b.id === FIRST ? { ...b, todo_state: 'TODO' } : b)),
  }))
  const { blocks } = page.getState()
  const rovingEditor = {
    editor: null,
    activeBlockId: FIRST,
    mount: vi.fn(),
    unmount: vi.fn(),
    getMarkdown: () => 'a task',
    splitAtCaret: () => null,
  }
  const { result } = renderHook(() =>
    useBlockActionOrchestration({
      ...page.getState(),
      focusedBlockId: FIRST,
      collapsedVisible: blocks as unknown as MountedBlocks,
      revealLast: () => null,
      rovingEditor: rovingEditor as unknown as RovingEditorHandle,
      listStyleOf: () => 'none',
      setFocused: vi.fn(),
      setSelected: vi.fn(),
      handleFlush: vi.fn(),
      pageStore: page,
      discardDraft: vi.fn(),
      isFoldedParent: () => false,
      t: translate,
    }),
  )
  return result.current.handleEnterSave()
}

/** The page an undo is pressed on. */
let pressed: string = PAGE

// Their undo is only seen going out: the mock logs no op for some of these writes, and others
// keep what they show outside the page's rows.
const SENT: Array<[string, string, (page: PageStore) => unknown]> = [
  ['cyclePriorityOnBlocks', 'set_property_batch', (p) => cyclePriorityOnBlocks(p, PAGE, [FIRST])],
  [
    'setTodoStateOnBlocks',
    'set_todo_state_batch',
    (p) => setTodoStateOnBlocks(p, PAGE, [FIRST, SECOND], 'TODO', translate),
  ],
  ['a slash heading', 'edit_block', slashHeading],
  ['a canvas gesture', 'set_canvas_properties', moveCard],
  [
    'a typed checkbox',
    'set_todo_state',
    (pageStore) => {
      const params = { focusedBlockId: FIRST, rootParentId: PAGE, pageStore, t: translate }
      const { result } = renderHook(() => useCheckboxSyntax(params))
      act(() => result.current('TODO'))
    },
  ],
]

it.each(SENT)(
  'an undo pressed before %s answered is sent after its entry is pushed',
  async (_, command, write) => {
    const page = await loadedPage()
    pressed = PAGE
    const answer = holdBack(command)
    const written = write(page)
    const undone = useUndoStore.getState().undo(pressed)
    const sent = () =>
      mockedInvoke.mock.calls
        .map(([cmd]) => (cmd.startsWith('undo_') ? 'undo' : cmd))
        .filter((cmd) => cmd === 'undo' || cmd === command)
    await vi.waitFor(() => expect(sent()).toEqual([command]))

    answer()
    await act(async () => {
      await Promise.all([written, undone])
    })
    expect(sent()).toEqual([command, 'undo'])
  },
)

it('an undo pressed while Enter in a task makes the next one takes back the block and its task, for a redo', async () => {
  const page = await loadedPage()
  const before = await storedRows()
  const answer = holdBack('create_block')
  const entered = enterInATask(page)
  const undone = useUndoStore.getState().undo(PAGE)
  answer()
  await Promise.all([entered, undone])
  expect(await storedRows()).toEqual(before)

  await useUndoStore.getState().redo(PAGE)
  expect(await storedRows()).not.toEqual(before)
})

it('an undo of the page waits for a write on a page not known, too', async () => {
  const held = holdUndo(null)
  expect(undoHolds(PAGE)).toHaveLength(1)
  held()
  expect(undoHolds(PAGE)).toEqual([])
})

it('an undo of a change over two pages waits for a newer one still being saved on the other', async () => {
  const warned = vi.spyOn(toast, 'warning')
  const OTHER = SEED_IDS.PAGE_QUICK_NOTES
  const both = [{ device_id: 'd', seq: 1 }]
  const { onNewAction, undo } = useUndoStore.getState()
  await holdUndoWhile(PAGE, async () => onNewAction(PAGE, both), [OTHER])

  const saved = holdUndo(OTHER)
  const undone = undo(PAGE)
  onNewAction(OTHER, [{ device_id: 'd', seq: 2 }], undefined, { merge: false })
  saved()

  expect(await undone).toBeNull()
  expect(warned.mock.calls.map(([message]) => message)).toEqual([
    'Undo the newer change on the other page first',
  ])
  expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd.startsWith('undo_'))).toEqual([])
})

it('an undo of a change over two pages takes nothing once its page has a newer one', async () => {
  const OTHER = SEED_IDS.PAGE_QUICK_NOTES
  const { onNewAction, undo } = useUndoStore.getState()
  const both = [{ device_id: 'd', seq: 1 }]
  await holdUndoWhile(PAGE, async () => onNewAction(PAGE, both), [OTHER])

  const saved = holdUndo(OTHER)
  const undone = undo(PAGE)
  onNewAction(PAGE, [{ device_id: 'd', seq: 2 }], undefined, { merge: false })
  saved()

  expect(await undone).toBeNull()
  expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd.startsWith('undo_'))).toEqual([])
})

it('a redo of a change over two pages waits for a newer one still being saved on the other', async () => {
  const OTHER = SEED_IDS.PAGE_QUICK_NOTES
  const { onNewAction, undo, redo } = useUndoStore.getState()
  const page = await loadedPage()
  await holdUndoWhile(PAGE, async () => {
    await page.getState().edit(FIRST, 'edited')
  }, [OTHER])
  expect(await undo(PAGE)).not.toBeNull()

  const saved = holdUndo(OTHER)
  const redone = redo(PAGE)
  onNewAction(OTHER, [{ device_id: 'd', seq: 2 }], undefined, { merge: false })
  saved()

  expect(await redone).toBeNull()
  expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd.startsWith('redo_'))).toEqual([])
})

it('an undo pressed before an alias change answered is sent after its entry is pushed', async () => {
  const { result } = renderHook(() => usePageAliases(PAGE, translate))
  await act(async () => undefined)
  const sent = () =>
    mockedInvoke.mock.calls.map(([cmd]) => cmd).filter((cmd) => /^undo_|^set_page_a/.test(cmd))
  const pressBeforeAnswer = async (change: () => void) => {
    mockedInvoke.mockClear()
    const answer = holdBack('set_page_aliases')
    act(change)
    const undone = useUndoStore.getState().undo(PAGE)
    expect(sent()).toEqual(['set_page_aliases'])
    answer()
    await act(async () => {
      await undone
    })
    expect(sent()).toEqual(['set_page_aliases', expect.stringMatching(/^undo_/)])
  }

  act(() => result.current.setAliasInput('start'))
  await pressBeforeAnswer(() => result.current.handleAddAlias())
  await pressBeforeAnswer(() => result.current.handleRemoveAlias('start'))
})

/** The handler a slash menu item runs, as `useBlockSlashCommands` picks it. */
function slashCommand(id: string): (page: PageStore, typed?: string) => void {
  return (pageStore, typed) => {
    const { result } = renderHook(() => useSlashCommandStructural())
    const { exact, prefix } = result.current
    const handler = exact[id] ?? prefix.find(([start]) => id.startsWith(start))?.[1]
    const rovingEditor = editorOnFirst(pageStore)
    if (typed !== undefined) typeInFirst(pageStore, typed)
    const ctx = { blockId: FIRST, rootParentId: PAGE, pageStore, rovingEditor, t: translate }
    void handler?.(ctx as unknown as SlashCommandContext, { id, label: id })
  }
}

function busCommand(
  ...command: Parameters<typeof dispatchBlockCommand>
): (page: PageStore, typed?: string) => void {
  return (pageStore, typed) => {
    const options = {
      focusedBlockId: FIRST,
      rootParentId: PAGE,
      pageStore,
      rovingEditor: editorOnFirst(pageStore),
      t: translate,
    }
    if (typed !== undefined) typeInFirst(pageStore, typed)
    renderHook(() =>
      useBlockTreeEventListeners(options as unknown as UseBlockTreeEventListenersOptions),
    )
    useBlockStore.setState({ focusedBlockId: FIRST })
    dispatchBlockCommand(...command)
  }
}

/** `answer` later than writes join one undo entry by their time, as on a slow device. */
function answerAfterTheWindow(answer: () => void): void {
  const late = Date.now() + UNDO_GROUP_WINDOW_MS + 1
  const clock = vi.spyOn(Date, 'now').mockReturnValue(late)
  onTestFinished(() => clock.mockRestore())
  answer()
}

const KIND_CHANGES: Array<[string, (page: PageStore) => void]> = [
  ['/h1', slashCommand('h1')],
  ['/callout', slashCommand('callout')],
  ['/turn-quote', slashCommand('turn-quote')],
  ['Turn into in the toolbar', busCommand('TURN_INTO_BLOCK', { type: 'quote' })],
  ['Callout in the toolbar', busCommand('INSERT_CALLOUT', { type: 'tip' })],
]

it.each(KIND_CHANGES)(
  'an undo pressed between the text and the list style %s writes takes back both',
  async (_, change) => {
    await setListStyle(FIRST, 'bullet')
    const page = await loadedPage()
    const before = await storedRows()
    const answer = holdBack('delete_property')

    change(page)
    await vi.waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: FIRST,
        key: 'listStyle',
      }),
    )
    expect(await storedRows()).not.toEqual(before)
    const undone = useUndoStore.getState().undo(PAGE)
    answerAfterTheWindow(answer)
    await undone

    expect(await storedRows()).toEqual(before)
    const properties = dispatch('get_properties', { blockId: FIRST }) as PropertyRow[]
    expect(listStyleFromRows(properties)).toBe('bullet')
  },
)

it('one undo takes back /h2 alone, and the next the typing it saved, however late the answer', async () => {
  const written = '## typed'
  const page = await loadedPage()
  const before = await storedRows()
  const answer = holdBack('edit_block', (args) => (args as { toText: string }).toText === written)
  slashCommand('h2')(page, 'typed')
  // The typing is stored; the command's own write, sent after it, is not answered yet.
  await vi.waitFor(() => expect(entries()).toHaveLength(1))
  answerAfterTheWindow(answer)
  await Promise.all(undoHolds(PAGE))
  expect((await storedRows()).find(([id]) => id === FIRST)?.[2]).toBe(written)

  await useUndoStore.getState().undo(PAGE)
  expect((await storedRows()).find(([id]) => id === FIRST)?.[2]).toBe('typed')
  await useUndoStore.getState().undo(PAGE)
  expect(await storedRows()).toEqual(before)
})

it.each([
  ['/divider', slashCommand('divider')],
  ['the toolbar’s divider', busCommand('INSERT_DIVIDER')],
])('one undo takes back both blocks of %s, however late the answer', async (_, command) => {
  const page = await loadedPage()
  const before = await storedRows()
  // The block below the rule, whose create goes out after the rule's.
  const answer = holdBack('create_block', (args) => (args as { content: string }).content === '')
  command(page)
  await vi.waitFor(() => expect(entries()).toHaveLength(1))
  answerAfterTheWindow(answer)
  await Promise.all(undoHolds(PAGE))
  const texts = (await storedRows()).map(([, , text]) => text)
  expect(texts.slice(1, 3)).toEqual(['---', ''])
  expect(texts).toHaveLength(before.length + 2)

  await useUndoStore.getState().undo(PAGE)
  expect(await storedRows()).toEqual(before)
})

it('one undo takes back the text and the list style the editor’s undo gave back, however late the answer', async () => {
  // Saved as a heading, which took its style off.
  dispatch('edit_block', { blockId: FIRST, toText: '## a heading' })
  const page = await loadedPage()
  const before = await storedRows()
  onTestFinished(
    registerActiveDraftFlush(FIRST, async () => {
      await page.getState().edit(FIRST, 'given back')
    }),
  )
  const answer = holdBack('set_property')
  busCommand('RESTORE_LIST_STYLE', { style: 'bullet' })(page)
  await vi.waitFor(() =>
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', expect.anything()),
  )
  answerAfterTheWindow(answer)
  await Promise.all(undoHolds(PAGE))
  expect(await storedRows()).not.toEqual(before)

  await useUndoStore.getState().undo(PAGE)
  expect(await storedRows()).toEqual(before)
  const properties = dispatch('get_properties', { blockId: FIRST }) as PropertyRow[]
  expect(listStyleFromRows(properties)).toBe('none')
})

it('a paste made while a command runs stays an entry of its own', async () => {
  const clock = vi.spyOn(Date, 'now')
  onTestFinished(() => clock.mockRestore())
  const write = (seq: number, merge = true) => {
    clock.mockReturnValue(seq * (UNDO_GROUP_WINDOW_MS + 1))
    useUndoStore.getState().onNewAction(PAGE, [{ device_id: 'D', seq }], undefined, { merge })
  }
  await holdUndoWhile(PAGE, async () => {
    write(1)
    write(2, false)
    write(3)
    write(4)
  })
  expect(entries().map(({ refs }) => refs?.map(({ seq }) => seq))).toEqual([[3, 4], [2], [1]])
})

it('a command run on several blocks is one entry, apart from the typing just before it', async () => {
  const write = (seq: number, opens: boolean) =>
    useUndoStore.getState().onNewAction(PAGE, [{ device_id: 'D', seq }], undefined, { opens })
  await holdUndoWhile(PAGE, async () => {
    write(1, false)
    write(2, true)
    write(3, true)
    write(4, true)
  })
  write(5, true)
  expect(entries().map(({ refs }) => refs?.map(({ seq }) => seq))).toEqual([[5], [2, 3, 4], [1]])
})

it('one action on two pages is one entry of the first, and later work on the other its own', async () => {
  const clock = vi.spyOn(Date, 'now')
  onTestFinished(() => clock.mockRestore())
  const write = (pageId: string, seq: number) => {
    clock.mockReturnValue(seq * (UNDO_GROUP_WINDOW_MS + 1))
    useUndoStore.getState().onNewAction(pageId, [{ device_id: 'D', seq }])
  }
  const seqs = (pageId: string) =>
    useUndoStore
      .getState()
      .pages.get(pageId)
      ?.undoStack.map(({ refs }) => refs?.map(({ seq }) => seq))
  const { promise, resolve } = deferred<void>()
  const longer = holdUndoWhile(PAGE, () => promise)
  await holdUndoWhile(PAGE, async () => {
    write(PAGE, 1)
    write('OTHER', 2)
    expect(undoHolds('OTHER')).toHaveLength(1)
  }, ['OTHER'])
  expect(undoHolds('OTHER')).toHaveLength(0)
  write('OTHER', 3)
  write(PAGE, 4)
  resolve()
  await longer
  write(PAGE, 5)
  expect(seqs(PAGE)).toEqual([[5], [1, 2, 4]])
  expect(seqs('OTHER')).toEqual([[3]])

  // The entry of an action over two pages is on both; the page's own earlier ones stay below it.
  useUndoStore.setState(({ pages }) => ({
    pages: new Map(
      [...pages].map(([id, page]) => [
        id,
        { ...page, redoStack: [{ device_id: 'D', seq: 0 }], redoGroupSizes: [1] },
      ]),
    ),
  }))
  await holdUndoWhile(PAGE, async () => {
    write('OTHER', 6)
    write(PAGE, 7)
  }, ['OTHER'])
  expect(seqs(PAGE)).toEqual([[6, 7], [5], [1, 2, 4]])
  expect(seqs('OTHER')).toEqual([[6, 7], [3]])
  for (const id of [PAGE, 'OTHER'])
    expect(useUndoStore.getState().pages.get(id)).toMatchObject({
      redoStack: [],
      redoGroupSizes: [],
    })
})

describe('one action over two pages', () => {
  const ref = (seq: number) => ({ device_id: 'D', seq })
  const undone = (seq: number) => ({
    reversed_op: ref(seq),
    reversed_op_type: 'edit_block',
    new_op_ref: ref(seq + 100),
    new_op_type: 'edit_block',
    is_redo: false,
    block_id: null,
    property_key: null,
  })
  const store = () => useUndoStore.getState()
  const seqs = () =>
    [PAGE, 'OTHER'].map((id) =>
      store()
        .pages.get(id)
        ?.undoStack.map(({ refs }) => refs?.map(({ seq }) => seq)),
    )
  const age = (at: number) => {
    for (const { undoStack } of store().pages.values()) for (const entry of undoStack) entry.at = at
  }

  beforeEach(async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        undo_op: ({ opRef }) => undone((opRef as OpRef).seq),
        redo_page_op: ({ undoSeq }) => undone(undoSeq as number),
      }),
    )
    store().onNewAction('THIRD', [ref(9)])
    store().onNewAction('OTHER', [ref(8)])
    age(0)
    await holdUndoWhile(PAGE, async () => store().onNewAction('OTHER', [ref(1)]), ['OTHER'])
    age(0)
  })

  it.each([
    ['above it', () => 0],
    ['merged into it', Date.now],
  ])('is not undone from one while a newer change stands %s in the other', async (_, at) => {
    age(at())
    store().onNewAction(PAGE, [ref(2)])
    const before = seqs()
    mockedInvoke.mockClear()
    expect(await store().undo('OTHER')).toBeNull()
    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(seqs()).toEqual(before)
  })

  it('that each tree writes its own page’s part of is one, until the last of them has answered', async () => {
    const answers = [deferred<void>(), deferred<void>()] as const
    const part = (page: string, other: string, at: 0 | 1, seq: number) =>
      holdUndoWhile(page, async () => {
        await answers[at].promise
        store().onNewAction(page, [ref(seq)])
      }, [other])
    const parts = [part(PAGE, 'OTHER', 0, 2), part('OTHER', PAGE, 1, 3)]
    answers[0].resolve()
    await parts[0]
    age(0)
    answers[1].resolve()
    await parts[1]
    expect(seqs()).toEqual([
      [[2, 3], [1]],
      [[2, 3], [1], [8]],
    ])
    age(0)
    store().onNewAction('OTHER', [ref(4)])
    expect(seqs()[0]).toEqual([[2, 3], [1]])
  })

  it('that opens while another runs on one of them outlasts that one', async () => {
    const answer = deferred<void>()
    const older = holdUndoWhile('OTHER', () => answer.promise)
    await holdUndoWhile(PAGE, async () => {
      store().onNewAction(PAGE, [ref(2)])
      answer.resolve()
      await older
      store().onNewAction('OTHER', [ref(3)])
    }, ['OTHER'])
    expect(seqs().map(([newest] = []) => newest)).toEqual([
      [2, 3],
      [2, 3],
    ])
  })

  it('a delete’s toast undo leaves none of it on either', async () => {
    await store().undoRefs([ref(1)])
    expect(seqs()).toEqual([[], [[8]]])
  })

  it('a redo puts it on both again, and a write on either ends the redo', async () => {
    await store().undo(PAGE)
    expect(seqs()).toEqual([[], [[8]]])
    await store().redo(PAGE)
    expect(seqs()).toEqual([[[201]], [[201], [8]]])

    await store().undo('OTHER')
    await store().undo('OTHER')
    expect(seqs()).toEqual([[], []])
    store().onNewAction('THIRD', [ref(3)])
    expect(store().canRedo('OTHER')).toBe(true)
    store().onNewAction(PAGE, [ref(4)])
    expect(store().pages.get('OTHER')).toEqual({
      undoStack: [],
      redoStack: [],
      redoGroupSizes: [],
    })
  })
})

it('one action is one entry past the cap on typing, up to what one undo can take back', async () => {
  const write = (from: number, count: number) =>
    useUndoStore.getState().onNewAction(
      PAGE,
      Array.from({ length: count }, (_, i) => ({ device_id: 'D', seq: from + i })),
    )
  await holdUndoWhile(PAGE, async () => {
    write(0, 1)
    write(1, MAX_COALESCED_UNDO_REFS)
    write(1 + MAX_COALESCED_UNDO_REFS, MAX_REVERT_OPS - MAX_COALESCED_UNDO_REFS - 1)
    write(MAX_REVERT_OPS, 1)
  })
  expect(entries().map(({ refs }) => refs?.length)).toEqual([1, MAX_REVERT_OPS])
})

/** Types `- ` at the start of `FIRST`, as the editor hands it over. */
function typedBullet(pageStore: PageStore): void {
  const { result } = renderHook(() =>
    useListStyleSyntax({ focusedBlockId: FIRST, t: translate, pageStore }),
  )
  result.current('bullet')
}

it.each([
  ['/bullet-list', slashCommand('bullet-list')],
  ['a typed list marker', typedBullet],
])(
  'one undo gives back the task that %s took off, however late the answer',
  async (_, makeList) => {
    dispatch('set_todo_state', { blockId: FIRST, state: 'TODO' })
    const page = await loadedPage()
    const answer = holdBack('set_todo_state_batch')
    makeList(page)
    await vi.waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', expect.anything()),
    )
    const undone = useUndoStore.getState().undo(PAGE)
    answerAfterTheWindow(answer)
    await undone

    const { blocksById } = (await loadedPage()).getState()
    expect(blocksById.get(FIRST)?.todo_state).toBe('TODO')
    const properties = dispatch('get_properties', { blockId: FIRST }) as PropertyRow[]
    expect(listStyleFromRows(properties)).toBe('none')
  },
)
