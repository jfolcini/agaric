import { act, renderHook } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { trackShownListStyles } from '@/__tests__/helpers/shown-list-styles'
import { stepToNextDay, treeHasLines } from '@/components/block-tree/day-edges'
import { useBlockActionOrchestration } from '@/components/block-tree/use-block-action-orchestration'
import { parse, serialize } from '@/editor/markdown-serializer'
import { setSelectionProbe } from '@/editor/pm-selection-probe'
import { announce } from '@/lib/announcer'
import { commands } from '@/lib/bindings'
import { newBlockId } from '@/lib/block-id'
import { logLatencySample } from '@/lib/latency-sample'
import type { ListStyle } from '@/lib/list-style'
import { clearListStyle, setListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import type { FlatBlock } from '@/lib/tree-utils'
import type { MountedBlocks } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/latency-sample', () => ({ logLatencySample: vi.fn() }))
// The id Enter mints for the block it creates, which the `createBelow` double answers with.
vi.mock('@/lib/block-id', () => ({ newBlockId: vi.fn(() => 'NEW_1') }))
vi.mock('@/editor/markdown-serializer', () => ({
  parse: vi.fn((s: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }],
  })),
  serialize: vi.fn(() => 'content'),
}))
// The restructure handlers' post-flush remount baseline is gated on the
// SHARED `shouldSplitOnBlur` predicate. The file-level `parse` mock above always
// yields a single-paragraph doc, so the real predicate could never report a
// split here; this stands in for it. Defaults to `false`, leaving every other
// test in this file on the verbatim-capture path it already asserts.
const mockShouldSplitOnBlur = vi.fn((_md: string) => false)
vi.mock('@/editor/content-delta', async (importActual) => ({
  ...(await importActual<typeof import('@/editor/content-delta')>()),
  shouldSplitOnBlur: (...args: unknown[]) => mockShouldSplitOnBlur(...(args as [string])),
}))
vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

// The two property writers the keyboard grain reaches, spied
// on over their real bodies, which show the style before the write; the
// durable re-queried effect is pinned by `e2e/list-style-keyboard.spec.ts`.
vi.mock('@/lib/list-style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/list-style')>()
  return {
    ...actual,
    setListStyle: vi.fn(actual.setListStyle),
    clearListStyle: vi.fn(actual.clearListStyle),
  }
})
const setProperty = vi.spyOn(commands, 'setProperty')
const deleteProperty = vi.spyOn(commands, 'deleteProperty')

/**
 * The page's property batch as the keyboard reads it (`listStyleOf`): the
 * styles shown on it, a refused write's put back, as `BatchPropertiesProvider`
 * does.
 */
let shownStyles: Map<string, ListStyle>
let stopShowing: () => void

const mockedAnnounce = vi.mocked(announce)
const mockedLoggerWarn = vi.mocked(logger.warn)
const mockedSetListStyle = vi.mocked(setListStyle)
const mockedClearListStyle = vi.mocked(clearListStyle)

type OrchestrationParams = Parameters<typeof useBlockActionOrchestration>[0]
type Orchestration = ReturnType<typeof useBlockActionOrchestration>
type PageStoreState = ReturnType<typeof pageStore.getState>

/**
 * The hook's `collapsedVisible` is brand-gated (`MountedBlocks`), so a
 * caller cannot hand a command path the un-zoomed page list. These tests build
 * plain fixtures rather than running the real `useBlockZoom` derivation, so
 * they stand in for it here.
 *
 * Deliberately a file-local helper: the brand's whole point is that production
 * code has no reachable way to mint one, so this must not become a shared,
 * importable export.
 */
const mountScoped = (blocks: readonly FlatBlock[]): MountedBlocks => blocks as MountedBlocks

/** The editor holds a block stored as `stored`; unmounting gives `typed` and forgets `stored`. */
function unmountsTo(params: OrchestrationParams, stored: string, typed: string | null): void {
  params.rovingEditor.storedMarkdown = stored
  params.rovingEditor.unmount = vi.fn(() => {
    params.rovingEditor.storedMarkdown = ''
    return typed
  })
}

// A REAL per-page store: the remount baseline reads `blocksById` after
// the flush, so a stub Map would pin the helper against itself rather than
// against the store the split actually writes to.
let pageStore: ReturnType<typeof createPageBlockStore>

function makeDefaultParams(
  overrides?: Partial<Omit<OrchestrationParams, 'collapsedVisible'>> & {
    collapsedVisible?: FlatBlock[]
  },
) {
  const { collapsedVisible: collapsedVisibleOverride, ...rest } = overrides ?? {}
  return {
    focusedBlockId: 'B' as string | null,
    collapsedVisible: mountScoped(
      collapsedVisibleOverride ?? [
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
        makeBlock({ id: 'C', depth: 0, content: 'Charlie' }),
      ],
    ),
    revealLast: () => null,
    // Full flat tree (default mirrors collapsedVisible; tests of a
    // block with children override this with a tree that has them).
    blocks: [
      makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
      makeBlock({ id: 'C', depth: 0, content: 'Charlie' }),
    ],
    rovingEditor: {
      editor: null as null,
      // #976 f22 — `mount` updates `activeBlockId` to mirror the real roving
      // editor, so the post-merge cursor guard (which checks
      // `activeBlockId === <merge target>`) behaves as it does in production.
      activeBlockId: null as string | null,
      mount: vi.fn(function (this: { activeBlockId: string | null }, id: string) {
        this.activeBlockId = id
      }),
      unmount: vi.fn(() => null as string | null),
      getMarkdown: vi.fn(() => null as string | null),
      originalMarkdown: '' as string,
      splitAtCaret: vi.fn(() => null as { before: string; after: string; atStart: boolean } | null),
      storedMarkdown: '' as string,
      readAsTyped: vi.fn(),
      markCommitted: vi.fn(),
    },
    listStyleOf: (id: string) => shownStyles.get(id) ?? 'none',
    // The live focus, which Enter's failure path reads to see whether the user moved on.
    setFocused: vi.fn((id: string | null) => {
      useBlockStore.setState({ focusedBlockId: id })
    }),
    setSelected: vi.fn(),
    handleFlush: vi.fn(() => null as string | null),
    pageStore,
    remove: vi.fn(async () => {}),
    moveBlocks: vi.fn(async () => {}),
    splitOff: vi.fn<OrchestrationParams['splitOff']>(async () => true),
    mergeInto: vi.fn<OrchestrationParams['mergeInto']>(async () => true),
    indent: vi.fn(async () => true),
    dedent: vi.fn(async () => true),
    moveUp: vi.fn(async () => true),
    moveDown: vi.fn(async () => true),
    createBelow: vi.fn(async () => 'NEW_1' as string | null),
    createAbove: vi.fn(async () => 'NEW_1' as string | null),
    isFoldedParent: (_id: string) => false,
    discardDraft: vi.fn(),
    t: vi.fn((key: string) => key) as unknown as TFunction,
    ...rest,
  }
}

/** What a restructured block remounts with here, where no editor holds a selection. */
const NOTHING_HELD = { cursorPlacement: undefined }

function deferredMerge() {
  let resolve!: (v: boolean) => void
  const promise = new Promise<boolean>((res) => {
    resolve = res
  })
  return { mergeInto: vi.fn<OrchestrationParams['mergeInto']>(() => promise), resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockShouldSplitOnBlur.mockReturnValue(false)
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ loading: false })
  // The live focus the default params' `focusedBlockId` stands for.
  useBlockStore.setState({ focusedBlockId: 'B' })
  setProperty.mockResolvedValue({ status: 'ok', data: { op_refs: [] } as never })
  deleteProperty.mockResolvedValue({ status: 'ok', data: { op_refs: [] } as never })
  ;({ shown: shownStyles, stop: stopShowing } = trackShownListStyles())
})

afterEach(() => {
  stopShowing()
})

describe('useBlockActionOrchestration handleFocusPrev', () => {
  it('focuses previous block', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusPrev()
    })

    expect(params.handleFlush).toHaveBeenCalledOnce()
    expect(params.setFocused).toHaveBeenCalledWith('A')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith('A', 'Alpha', { cursorPlacement: 'end' })
  })

  it.each([
    ['up', 'handleFocusPrev', 'B4', 'B1'],
    ['down', 'handleFocusNext', 'B1', 'B4'],
    ['up to one that starts the page', 'handleFocusPrev', 'B1', 'B0'],
    ['down to one that ends the page', 'handleFocusNext', 'B4', 'B5'],
  ] as const)('steps %s over embeds', (_way, step, from, to) => {
    const embed = '{{embed ((01ARZ3NDEKTSV4RRFFQ69G5FAV))}}'
    const params = makeDefaultParams({
      focusedBlockId: from,
      collapsedVisible: [embed, 'One', embed, embed, 'Four', embed].map((content, i) =>
        makeBlock({ id: `B${i}`, depth: 0, content }),
      ),
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current[step](0)
    })

    expect(params.setFocused).toHaveBeenCalledExactlyOnceWith(to)
  })

  it('announces the block being edited', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusPrev()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('announce.editingBlock')
  })

  it('does nothing when at first block, the editor kept unsaved', () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusPrev()
    })

    expect(params.setFocused).not.toHaveBeenCalled()
    // Saving unmounts the editor, which empties it: with no block to step onto
    // the block would be left focused and blank (a held ArrowLeft / ArrowUp).
    expect(params.handleFlush).not.toHaveBeenCalled()
  })

  it('announces empty block for block with no content', () => {
    const params = makeDefaultParams({
      focusedBlockId: 'B',
      collapsedVisible: [
        makeBlock({ id: 'A', depth: 0, content: '' }),
        makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
      ],
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusPrev()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('announce.editingBlock')
  })
})

describe('useBlockActionOrchestration handleFocusNext', () => {
  it('focuses next block', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusNext()
    })

    expect(params.handleFlush).toHaveBeenCalledOnce()
    expect(params.setFocused).toHaveBeenCalledWith('C')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith('C', 'Charlie', {
      cursorPlacement: 'start',
    })
  })

  it('does nothing when at last block, the editor kept unsaved', () => {
    const params = makeDefaultParams({ focusedBlockId: 'C' })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleFocusNext()
    })

    expect(params.setFocused).not.toHaveBeenCalled()
    // As at the first block: a held ArrowRight / ArrowDown must not blank it.
    expect(params.handleFlush).not.toHaveBeenCalled()
  })

  // `collapsedVisible` is the MOUNTED list; at the mount cap ArrowDown
  // used to dead-end with rows still below it.
  describe('at the mount boundary', () => {
    it('reveals and focuses the first row past the mount cap', () => {
      const hidden = makeBlock({ id: 'D', depth: 0, content: 'Delta' })
      const revealNextMounted = vi.fn(() => hidden as FlatBlock | null)
      const params = makeDefaultParams({ focusedBlockId: 'C', revealNextMounted })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      act(() => {
        result.current.handleFocusNext()
      })

      expect(revealNextMounted).toHaveBeenCalledTimes(1)
      expect(params.setFocused).toHaveBeenCalledWith('D')
      expect(params.rovingEditor.mount).toHaveBeenCalledWith('D', 'Delta', {
        cursorPlacement: 'start',
      })
    })

    it('stays a no-op at the true last row (nothing left to reveal)', () => {
      const revealNextMounted = vi.fn(() => null)
      const params = makeDefaultParams({ focusedBlockId: 'C', revealNextMounted })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      act(() => {
        result.current.handleFocusNext()
      })

      expect(revealNextMounted).toHaveBeenCalledTimes(1)
      expect(params.setFocused).not.toHaveBeenCalled()
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
      expect(params.handleFlush).not.toHaveBeenCalled()
    })

    it('does not reveal while mounted rows remain below the focused one', () => {
      const revealNextMounted = vi.fn(() => null)
      const params = makeDefaultParams({ focusedBlockId: 'B', revealNextMounted })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      act(() => {
        result.current.handleFocusNext()
      })

      expect(revealNextMounted).not.toHaveBeenCalled()
      expect(params.setFocused).toHaveBeenCalledWith('C')
    })
  })
})

describe('the arrow keys at the edge of a journal day', () => {
  /** An editor in Monday, and Tuesday's tree, whose lines hear the caret. */
  function twoDays() {
    const panel = document.createElement('div')
    panel.setAttribute('role', 'tabpanel')
    panel.innerHTML =
      '<div data-day-page="SUN"></div><div data-day-page="MON"></div><div data-day-page="TUE"></div>'
    document.body.append(panel)
    const [sunday, tuesday] = [vi.fn(), vi.fn()]
    const taken = [treeHasLines('SUN', sunday), treeHasLines('TUE', tuesday)]
    onTestFinished(() => {
      panel.remove()
      for (const take of taken) take()
    })
    const editor = new Editor({
      element: panel.children[1] as HTMLElement,
      extensions: [Document, Paragraph, Text],
    })
    onTestFinished(() => editor.destroy())
    return { sunday, tuesday, rovingEditor: { ...makeDefaultParams().rovingEditor, editor } }
  }

  it('go on into the days beside, once what is edited is saved', () => {
    const { sunday, tuesday, rovingEditor } = twoDays()
    const params = makeDefaultParams({ focusedBlockId: 'C', rovingEditor })
    const { result, rerender } = renderHook((over: Partial<typeof params>) =>
      useBlockActionOrchestration({ ...params, ...over }),
    )
    act(() => result.current.handleFocusNext(12))
    expect(tuesday).toHaveBeenCalledExactlyOnceWith('first', 12)
    expect(params.handleFlush).toHaveBeenCalledOnce()
    act(() => result.current.handleFocusPrev(12))
    expect(sunday).not.toHaveBeenCalled()

    rerender({ focusedBlockId: 'A' })
    act(() => result.current.handleFocusPrev())
    expect(sunday).toHaveBeenCalledExactlyOnceWith('last', undefined)
  })

  it('make a new line first under code that ends the day', async () => {
    const { tuesday, rovingEditor } = twoDays()
    vi.mocked(parse).mockReturnValueOnce({ type: 'doc', content: [{ type: 'codeBlock' }] })
    const params = makeDefaultParams({ focusedBlockId: 'C', rovingEditor })
    const { result } = renderHook(() => useBlockActionOrchestration(params))
    await act(async () => result.current.handleFocusNext(12))
    expect(params.createBelow).toHaveBeenCalledOnce()
    expect(tuesday).not.toHaveBeenCalled()
  })

  it.each([
    ['first', 'A', 'start'],
    ['last', 'C', 'end'],
  ] as const)('come in on the %s line', (line, id, cursorPlacement) => {
    twoDays()
    pageStore.setState({ rootParentId: 'WED' })
    const params = makeDefaultParams({ focusedBlockId: null })
    renderHook(() => useBlockActionOrchestration(params))
    const panel = document.querySelector('[role="tabpanel"]') as Element
    panel.insertAdjacentHTML(
      line === 'first' ? 'beforeend' : 'afterbegin',
      '<p data-day-page="WED"></p>',
    )
    const from = document.querySelector(`[data-day-page="${line === 'first' ? 'TUE' : 'SUN'}"]`)
    act(() => stepToNextDay(from as Element, line === 'first' ? 1 : -1, undefined, vi.fn()))
    expect(params.setFocused).toHaveBeenCalledExactlyOnceWith(id)
    expect(params.rovingEditor.mount).toHaveBeenCalledWith(id, expect.any(String), {
      cursorPlacement,
    })
  })
})

describe('useBlockActionOrchestration handleDeleteBlock', () => {
  it('deletes focused block and focuses previous', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
    })

    expect(params.rovingEditor.unmount).toHaveBeenCalled() // no-args by contract
    expect(params.remove).toHaveBeenCalledWith('B')
    expect(params.setFocused).toHaveBeenCalledWith('A')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockDeleted')
  })

  it('focuses next block when deleting first block', () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
    })

    expect(params.setFocused).toHaveBeenCalledWith('B')
  })

  it('prevents deletion of last remaining block', () => {
    const params = makeDefaultParams({
      collapsedVisible: [makeBlock({ id: 'A' })],
      focusedBlockId: 'A',
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
    })

    expect(params.remove).not.toHaveBeenCalled()
    expect(params.t).toHaveBeenCalledWith('blockTree.cannotDeleteLastBlock')
  })

  it('does nothing when focusedBlockId is null', () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
    })

    expect(params.remove).not.toHaveBeenCalled()
  })

  it('sets focused to null when single block after delete', () => {
    const params = makeDefaultParams({
      collapsedVisible: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })],
      focusedBlockId: 'B',
    })

    params.remove = vi.fn(async () => {
      // The branded projection is readonly; simulate the store's
      // removal by re-deriving it rather than splicing in place.
      params.collapsedVisible = mountScoped(params.collapsedVisible.slice(0, 1))
    })

    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
    })

    expect(params.setFocused).toHaveBeenCalledWith('A')
  })

  // DeleteBlockOpts.cursorPlacement was documented + passed by the
  // key-rule table but silently dropped; it now reaches mount() so the caret
  // lands at the END of the previous block after a Backspace-delete.
  it('forwards the cursorPlacement hint to mount when focusing the previous block', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock({ cursorPlacement: 'end' })
    })

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('A', 'Alpha', {
      cursorPlacement: 'end',
    })
  })

  it('puts the caret at the start of the next block when the first one is deleted', () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock({ cursorPlacement: 'end' })
    })

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('B', 'Beta', {
      cursorPlacement: 'start',
    })
  })

  // The roving editor holds only the focused block's OWN text, so a
  // blank parent reads as "empty" and Backspace routes here instead of to the
  // merge path. Without a reparent the store (and the backend cascade behind
  // it) takes the whole subtree down with the block; when the parent is
  // collapsed nothing on screen warns that more than one row is going.
  //
  // These cases drive a tiny mutable model of the store so the assertion is on
  // re-queried tree state (each child's `parent_id`), not on a spy: `remove`
  // cascades to descendants the way `page-blocks-reducers.remove` +
  // `delete_block` do, and `moveBlocks` reparents.
  describe('reparents children on delete (#4958)', () => {
    function modelStore(params: ReturnType<typeof makeDefaultParams>, tree: FlatBlock[]) {
      params.moveBlocks = vi.fn(async (ids: string[], newParentId: string | null) => {
        for (const block of tree) {
          if (ids.includes(block.id)) block.parent_id = newParentId
        }
      })
      params.remove = vi.fn(async (id: string) => {
        const doomed = new Set([id])
        // Transitive closure over parent_id — the backend's cascade soft-delete.
        for (let grew = true; grew;) {
          grew = false
          for (const block of tree) {
            const parent = block.parent_id ?? null
            if (parent !== null && doomed.has(parent) && !doomed.has(block.id)) {
              doomed.add(block.id)
              grew = true
            }
          }
        }
        const survivors = tree.filter((block) => !doomed.has(block.id))
        tree.length = 0
        tree.push(...survivors)
      })
    }

    const blankParentTree = (): FlatBlock[] => [
      makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 0, content: '' }),
      makeBlock({ id: 'B1', depth: 1, content: 'B-one', parent_id: 'B' }),
      makeBlock({ id: 'B2', depth: 1, content: 'B-two', parent_id: 'B' }),
    ]

    it('keeps a COLLAPSED blank parent’s children, reparented onto the previous block', async () => {
      const params = makeDefaultParams()
      const tree = blankParentTree()
      params.blocks = tree
      // B is collapsed: its children never reach the visible projection, so
      // one Backspace would silently take two hidden rows with it.
      params.collapsedVisible = mountScoped([
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: '' }),
      ])
      modelStore(params, tree)

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      })

      expect(tree.map((b) => b.id)).toEqual(['A', 'B1', 'B2'])
      expect(tree.filter((b) => b.parent_id === 'A').map((b) => b.id)).toEqual(['B1', 'B2'])
      expect(params.setFocused).toHaveBeenCalledWith('A')
    })

    it('keeps an EXPANDED blank parent’s children too (plan reads the full tree)', async () => {
      const params = makeDefaultParams()
      const tree = blankParentTree()
      params.blocks = tree
      // Expanded: the children are visible rows, so `collapsedVisible` — and
      // with it the post-delete focus target — differs from the collapsed case.
      params.collapsedVisible = mountScoped(blankParentTree())
      modelStore(params, tree)

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      })

      expect(tree.map((b) => b.id)).toEqual(['A', 'B1', 'B2'])
      expect(tree.filter((b) => b.parent_id === 'A').map((b) => b.id)).toEqual(['B1', 'B2'])
    })

    it('refuses the delete when a blank parent has no row above to adopt its children', async () => {
      const params = makeDefaultParams({ focusedBlockId: 'B' })
      const tree = [
        makeBlock({ id: 'B', depth: 0, content: '' }),
        makeBlock({ id: 'B1', depth: 1, content: 'B-one', parent_id: 'B' }),
        makeBlock({ id: 'C', depth: 0, content: 'Charlie' }),
      ]
      params.blocks = tree
      params.collapsedVisible = mountScoped([
        makeBlock({ id: 'B', depth: 0, content: '' }),
        makeBlock({ id: 'C', depth: 0, content: 'Charlie' }),
      ])
      modelStore(params, tree)

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      })

      expect(tree.map((b) => b.id)).toEqual(['B', 'B1', 'C'])
      expect(params.remove).not.toHaveBeenCalled()
      expect(params.moveBlocks).not.toHaveBeenCalled()
      // A refusal the user cannot see is indistinguishable from a dead
      // Backspace key, so it says why in a toast, as the neighbouring
      // last-block bail does; the toaster's live region voices it.
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.cannotDeleteParentAtTop')
      expect(mockedAnnounce).not.toHaveBeenCalled()
    })

    // `BlockTree` hands the hook a `moveBlocks` wrapper that re-reads the tree
    // and THROWS when a child did not land under the new parent, so a failed
    // reparent must not be followed by the remove that would cascade onto it.
    it('does not remove the block when the reparent fails', async () => {
      const params = makeDefaultParams()
      const tree = blankParentTree()
      params.blocks = tree
      params.collapsedVisible = mountScoped([
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: '' }),
      ])
      modelStore(params, tree)
      params.moveBlocks = vi.fn(async () => {
        throw new Error('reparent incomplete')
      })

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      })

      expect(tree.map((b) => b.id)).toEqual(['A', 'B', 'B1', 'B2'])
      expect(params.remove).not.toHaveBeenCalled()
      expect(mockedLoggerWarn).toHaveBeenCalled()
    })

    it('does NOT reparent when the deleted block is childless', async () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      await act(async () => {
        result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      })

      expect(params.moveBlocks).not.toHaveBeenCalled()
      expect(params.remove).toHaveBeenCalledWith('B')
    })
  })

  it('does not delete when delete is already in progress', () => {
    const params = makeDefaultParams()
    // Make remove block so the delete stays in flight within the same synchronous act
    let removeCallCount = 0
    params.remove = vi.fn(async () => {
      removeCallCount++
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleDeleteBlock()
      result.current.handleDeleteBlock()
    })

    expect(removeCallCount).toBe(1)
  })
})

describe('useBlockActionOrchestration handleIndent', () => {
  it('flushes and indents focused block', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    // R6: announce now fires on the action's resolution, so flush
    // microtasks (await act) before asserting the SR announcement.
    await act(async () => {
      result.current.handleIndent()
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.indent).toHaveBeenCalledWith('B')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockIndented')
  })

  it('does nothing when focusedBlockId is null', () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleIndent()
    })

    expect(params.indent).not.toHaveBeenCalled()
  })
})

/**
 * The post-flush remount baseline.
 *
 * A multi-block capture makes `handleFlush` take `runUnmountFlush`'s split
 * branch: `splitBlock` truncates the source to line 1 (synchronously, before
 * its first `await`) and creates siblings for the rest. Remounting the FULL
 * capture handed the editor the pre-split text as its new baseline, so the next
 * keystroke re-committed lines 2..N that already existed as siblings.
 *
 * `handleFlush` is the injected mock here, so it stands in for the split by
 * writing line 1 to the store the way the real reducer does.
 */
describe('useBlockActionOrchestration remount baseline after a split flush (#4957)', () => {
  const CAPTURE = 'line1 typed\n\nline2\n\nline3'

  // `planSplit` reads and writes real Markdown.
  beforeEach(async () => {
    const real = await vi.importActual<typeof import('@/editor/markdown-serializer')>(
      '@/editor/markdown-serializer',
    )
    const [fakeParse, fakeSerialize] = [
      vi.mocked(parse).getMockImplementation(),
      vi.mocked(serialize).getMockImplementation(),
    ]
    vi.mocked(parse).mockImplementation(real.parse)
    vi.mocked(serialize).mockImplementation(real.serialize)
    onTestFinished(() => {
      if (fakeParse) vi.mocked(parse).mockImplementation(fakeParse)
      if (fakeSerialize) vi.mocked(serialize).mockImplementation(fakeSerialize)
    })
  })

  function makeSplitParams({ capture = CAPTURE, splits = true } = {}) {
    mockShouldSplitOnBlur.mockImplementation((md: string) => splits && md === capture)
    // The split makes the blocks after it first: the store holds the old text meanwhile.
    pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: 'line1' })] })
    return makeDefaultParams({
      rovingEditor: {
        ...makeDefaultParams().rovingEditor,
        activeBlockId: 'B',
        getMarkdown: vi.fn(() => capture as string | null),
      },
      handleFlush: vi.fn(() => capture as string | null),
    })
  }

  it.each([
    ['handleIndent', (keys: Orchestration) => keys.handleIndent()],
    ['handleIndentById', (keys: Orchestration) => keys.handleIndentById('B')],
    ['handleMoveUp', (keys: Orchestration) => keys.handleMoveUp()],
  ])('%s remounts the first part as typed', async (_name, press) => {
    const params = makeSplitParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => press(result.current))

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('B', 'line1 typed', NOTHING_HELD)
  })

  it('remounts the capture verbatim when the flush did not split', async () => {
    const params = makeSplitParams({ capture: 'one\n\ntwo', splits: false })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleIndent()
    })

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('B', 'one\n\ntwo', NOTHING_HELD)
  })

  it('remounts the capture when the block is not in this page store (#4550 embed)', async () => {
    const params = makeSplitParams()
    // The flush returns without splitting for a foreign block; model that by
    // leaving the store without the row.
    params.handleFlush = vi.fn(() => {
      pageStore.setState({ blocks: [] })
      return null as string | null
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleIndent()
    })

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('B', CAPTURE, NOTHING_HELD)
  })
})

describe('useBlockActionOrchestration handleDedent', () => {
  it('flushes and dedents focused block', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleDedent()
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.dedent).toHaveBeenCalledWith('B')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockDedented')
  })
})

describe('useBlockActionOrchestration handleIndentById/handleDedentById', () => {
  it('flushes, indents, and announces a successful context-menu action', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleIndentById('C')
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.indent).toHaveBeenCalledWith('C')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockIndented')
    expect(params.rovingEditor.mount).not.toHaveBeenCalled()
  })

  it('preserves focused editor content while dedenting by id', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'Unsaved focused content')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleDedentById('B')
    })

    expect(params.dedent).toHaveBeenCalledWith('B')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith(
      'B',
      'Unsaved focused content',
      NOTHING_HELD,
    )
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockDedented')
  })

  it('announces failure when indent by id is a no-op', async () => {
    const params = makeDefaultParams({ indent: vi.fn(async () => false) })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleIndentById('A')
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('announce.moveFailed')
  })

  it('logs and announces failure when dedent by id rejects', async () => {
    const error = new Error('dedent failed')
    const params = makeDefaultParams({
      dedent: vi.fn(async () => {
        throw error
      }),
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleDedentById('A')
    })

    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'useBlockActionOrchestration',
      'dedent by id failed',
      { blockId: 'A' },
      error,
    )
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.moveFailed')
  })
})

describe('useBlockActionOrchestration handleMoveUp/Down', () => {
  it('flushes and moves block up', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveUp()
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.moveUp).toHaveBeenCalledWith('B')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockMovedUp')
  })

  it('flushes and moves block down', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveDown()
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.moveDown).toHaveBeenCalledWith('B')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockMovedDown')
  })

  it('handleMoveUp does nothing when focusedBlockId is null', () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleMoveUp()
    })

    expect(params.moveUp).not.toHaveBeenCalled()
  })
})

describe('useBlockActionOrchestration handleMoveUpById/DownById', () => {
  it('flushes, moves, and announces a successful move up by id', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveUpById('C')
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.moveUp).toHaveBeenCalledWith('C')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockMovedUp')
  })

  it('flushes, moves, and announces a successful move down by id', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveDownById('A')
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.moveDown).toHaveBeenCalledWith('A')
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockMovedDown')
  })

  it('preserves focused editor content while moving up by id', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'Unsaved focused content')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveUpById('B')
    })

    expect(params.rovingEditor.getMarkdown).toHaveBeenCalled() // no-args by contract
    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.moveUp).toHaveBeenCalledWith('B')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith(
      'B',
      'Unsaved focused content',
      NOTHING_HELD,
    )
  })

  it('announces failure and retains logger metadata when move down by id rejects', async () => {
    const error = new Error('move failed')
    const params = makeDefaultParams({
      moveDown: vi.fn(async () => {
        throw error
      }),
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveDownById('A')
    })

    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'useBlockActionOrchestration',
      'moveDown by id failed',
      { blockId: 'A' },
      error,
    )
    expect(mockedAnnounce).toHaveBeenCalledWith('announce.moveFailed')
  })
})

// ── scrollIntoView after keyboard move ───────────────────────────

describe('useBlockActionOrchestration  scrollIntoView', () => {
  let scrollSpy: ReturnType<typeof vi.spyOn>
  let blockEl: HTMLDivElement

  beforeEach(() => {
    scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    blockEl = document.createElement('div')
    blockEl.setAttribute('data-block-id', 'B')
    document.body.append(blockEl)
  })

  afterEach(() => {
    scrollSpy.mockRestore()
    if (blockEl.parentNode) blockEl.parentNode.removeChild(blockEl)
  })

  it('scrolls the moved block into view after handleMoveUp resolves', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveUp()
      // Flush the moveUp promise chain so .then(() => scrollBlockIntoView) fires.
      await Promise.resolve()
    })

    // The rAF callback runs asynchronously; wait for scrollIntoView to be invoked.
    await vi.waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
    })
  })

  it('scrolls the moved block into view after handleMoveDown resolves', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveDown()
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
    })
  })

  it('scrolls the moved block into view after handleMoveUpById resolves', async () => {
    // Create a second block element for the id-addressed path.
    const otherEl = document.createElement('div')
    otherEl.setAttribute('data-block-id', 'C')
    document.body.append(otherEl)

    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveUpById('C')
    })

    await vi.waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
    })

    if (otherEl.parentNode) otherEl.parentNode.removeChild(otherEl)
  })

  it('scrolls the moved block into view after handleMoveDownById resolves', async () => {
    const otherEl = document.createElement('div')
    otherEl.setAttribute('data-block-id', 'A')
    document.body.append(otherEl)

    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveDownById('A')
    })

    await vi.waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
    })

    if (otherEl.parentNode) otherEl.parentNode.removeChild(otherEl)
  })

  it('announces failure and does not scroll when handleMoveUpById is a no-op', async () => {
    const params = makeDefaultParams({ moveUp: vi.fn(async () => false) })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMoveUpById('B')
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('announce.moveFailed')
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('does NOT scroll when moveUp rejects', async () => {
    const moveUp = vi.fn(async () => {
      throw new Error('move failed')
    })
    const params = makeDefaultParams({ moveUp })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveUp()
      // Flush both the rejection and the chained .catch microtask.
      await Promise.resolve()
      await Promise.resolve()
    })

    // Give rAF a chance to fire — it should not be scheduled because .catch ran.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })

    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('does not crash when the DOM node is missing (block virtualised away)', async () => {
    // Remove the pre-seeded element so querySelector returns null.
    if (blockEl.parentNode) blockEl.parentNode.removeChild(blockEl)

    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleMoveUp()
      await Promise.resolve()
    })

    // Let rAF fire — scrollIntoView should be no-op'd by `?.`.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })

    expect(scrollSpy).not.toHaveBeenCalled()
  })
})

const CARRIES = {
  'a property': ['getProperties', [{ key: 'effort' }]],
  'a tag': ['listTagsForBlock', ['T']],
  'a file': ['listAttachments', [{}]],
  'a link to it': ['getBacklinks', { items: [{}] }],
} as const

/** The backend's answers about the blocks: nothing for each, but for what `ids` carry. */
function carrying(what: keyof typeof CARRIES | null = null, ids: readonly string[] = []): void {
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  for (const [command, data] of Object.values(CARRIES)) {
    const nothing = Array.isArray(data) ? [] : { items: [] }
    const carried = what !== null && CARRIES[what][0] === command
    vi.spyOn(commands, command).mockImplementation(
      async (id: string) =>
        ({ status: 'ok', data: carried && ids.includes(id) ? data : nothing }) as never,
    )
  }
}

describe('useBlockActionOrchestration handleMergeWithNext', () => {
  /** The editor holds B as `text`; the caret at its end. */
  function atEndOfB(text: string, overrides: Parameters<typeof makeDefaultParams>[0] = {}) {
    const params = makeDefaultParams(overrides)
    pageStore.setState({ blocks: params.blocks as FlatBlock[] })
    const setTextSelection = vi.fn()
    ;(params.rovingEditor as { editor: unknown }).editor = {
      isEmpty: text === '',
      schema: { nodeFromJSON: () => ({}) },
      commands: { setTextSelection },
    }
    params.rovingEditor.getMarkdown = vi.fn(() => text)
    unmountsTo(params, 'Beta', text === 'Beta' ? null : text)
    const { result } = renderHook(() => useBlockActionOrchestration(params))
    const press = () => act(async () => result.current.handleMergeWithNext())
    return { params, press, setTextSelection }
  }
  const rows = (next: Partial<FlatBlock>) => [
    makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
    makeBlock({ id: 'C', depth: 0, content: 'Charlie', ...next }),
  ]
  const page = (next: Partial<FlatBlock>) => ({ collapsedVisible: rows(next), blocks: rows(next) })

  it('joins the next line to this one, as typed, and keeps the caret here', async () => {
    const { params, press } = atEndOfB('Beta typed', page({ content: '# Charlie' }))

    await press()

    expect(params.mergeInto).toHaveBeenCalledExactlyOnceWith('C', 'B', 'Beta typedCharlie', {
      baseText: 'Beta',
    })
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta typedCharlie')
    expect(params.setFocused).not.toHaveBeenCalled()
  })

  /** B, stored empty too, over C, under Z; the caret in B. */
  function inEmptyB(next: Partial<FlatBlock> = {}, line: Partial<FlatBlock> = {}) {
    const blocks = [
      makeBlock({ id: 'Z', depth: 0, content: 'Zero', parent_id: 'PAGE_1' }),
      makeBlock({ id: 'B', depth: 0, content: '', parent_id: 'PAGE_1', ...line }),
      makeBlock({ id: 'C', depth: 0, content: 'Charlie', parent_id: 'PAGE_1', ...next }),
      makeBlock({ id: 'D', depth: 1, content: 'Delta', parent_id: 'B' }),
    ].slice(0, next.parent_id === 'B' ? 4 : 3)
    const setFocused = vi.fn((id: string | null) => useBlockStore.setState({ focusedBlockId: id }))
    return atEndOfB('', { collapsedVisible: blocks, blocks, setFocused })
  }

  it('goes to the start of the first sub-item of an empty line, which takes its place over the others', async () => {
    carrying()
    const { params, press } = inEmptyB({ parent_id: 'B', depth: 1, due_date: '2027-01-15' })

    await press()

    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(vi.mocked(params.moveBlocks).mock.calls).toEqual([
      [['C'], 'PAGE_1', 1],
      [['D'], 'C', 0],
    ])
    expect(params.remove).toHaveBeenCalledExactlyOnceWith('B')
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('C', 'Charlie', {
      cursorPlacement: 'start',
    })
  })

  it('gives the next line the checkbox of an empty one, whose task was made on a day', async () => {
    const setTodo = vi
      .spyOn(commands, 'setTodoState')
      .mockResolvedValue({ status: 'ok', data: { op_refs: [] } as never })
    carrying()
    vi.spyOn(commands, 'getProperties').mockResolvedValue({
      status: 'ok',
      data: [{ key: 'created_at' }] as never,
    })
    const { params, press } = inEmptyB({ due_date: '2027-01-15' }, { todo_state: 'TODO' })

    await press()

    expect(params.remove).toHaveBeenCalledExactlyOnceWith('B')
    expect(setTodo.mock.calls.map(([id, state]) => [id, state])).toEqual([['C', 'TODO']])
  })

  it('joins the next line to an empty one that alone carries something', async () => {
    carrying('a link to it', ['B'])
    const { params, press } = inEmptyB()

    await press()

    expect(params.remove).not.toHaveBeenCalled()
    expect(params.mergeInto).toHaveBeenCalledExactlyOnceWith('C', 'B', 'Charlie', {
      baseText: 'Beta',
    })
  })

  it.each([
    { both: 'carry something', next: {}, ids: ['B', 'C'] },
    { both: 'carry something, the next one a date', next: { due_date: '2027-01-15' }, ids: ['B'] },
  ])(
    'leaves an empty line and the next where they $both, the checkbox too',
    async ({ next, ids }) => {
      const setTodo = vi.spyOn(commands, 'setTodoState')
      carrying('a property', ids)
      const { params, press } = inEmptyB({ todo_state: 'TODO', ...next })

      await press()

      for (const write of [params.remove, params.mergeInto, params.rovingEditor.unmount, setTodo]) {
        expect(write).not.toHaveBeenCalled()
      }
    },
  )

  it('leaves a line that a word was composed in before the answer, and takes one left away', async () => {
    for (const [meanwhile, removed] of [
      ['composed', []],
      ['left', [['B']]],
    ] as const) {
      carrying()
      const { params, press } = inEmptyB()
      vi.spyOn(commands, 'getProperties').mockImplementation(async () => {
        if (meanwhile === 'left') useBlockStore.setState({ focusedBlockId: 'Z' })
        else params.rovingEditor.getMarkdown = vi.fn(() => 'word')
        return { status: 'ok', data: [] }
      })
      await press()
      expect(vi.mocked(params.remove).mock.calls).toEqual(removed)
      expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
      expect(params.setFocused).not.toHaveBeenCalled()
      useBlockStore.setState({ focusedBlockId: 'B' })
    }
  })

  it('joins nothing to the page’s last line, nor code, a table, a divider or a folded line', async () => {
    const actual = await vi.importActual<typeof import('@/editor/markdown-serializer')>(
      '@/editor/markdown-serializer',
    )
    const mocked = vi.mocked(parse).getMockImplementation() as typeof parse
    vi.mocked(parse).mockImplementation(actual.parse)
    onTestFinished(() => void vi.mocked(parse).mockImplementation(mocked))
    const cases = [
      atEndOfB('Beta', { collapsedVisible: rows({}).slice(0, 1), blocks: rows({}).slice(0, 1) }),
      atEndOfB('Beta', page({ content: '```\ncode\n```' })),
      atEndOfB('Beta', page({ content: '| a |\n| --- |\n| 1 |' })),
      atEndOfB('Beta', page({ content: '---' })),
      atEndOfB('```\ncode\n```', page({})),
      atEndOfB('Beta', { ...page({}), isFoldedParent: (id: string) => id === 'C' }),
    ]
    for (const { params, press } of cases) {
      await press()
      expect(params.mergeInto).not.toHaveBeenCalled()
      expect(params.remove).not.toHaveBeenCalled()
      expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
    }
  })

  it('takes a task’s checkbox off first, then joins it', async () => {
    const setTodoState = vi
      .spyOn(commands, 'setTodoState')
      .mockResolvedValue({ status: 'ok', data: { op_refs: [] } as never })
    const { params, press } = atEndOfB('Beta', page({ todo_state: 'TODO' }))

    await press()
    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('C', null, false)
    expect(params.mergeInto).not.toHaveBeenCalled()

    await press()
    expect(params.mergeInto).toHaveBeenCalledExactlyOnceWith('C', 'B', 'BetaCharlie', {
      baseText: 'Beta',
    })
  })

  it('takes an empty line away and goes to the start of the next, whole', async () => {
    carrying()
    const { params, press } = atEndOfB('', page({ todo_state: 'TODO' }))

    await press()

    expect(params.remove).toHaveBeenCalledExactlyOnceWith('B')
    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('C', 'Charlie', {
      cursorPlacement: 'start',
    })
  })

  it('a failed join gives the line back with what was typed at the join', async () => {
    const { params, press } = atEndOfB('Beta', {
      ...page({}),
      mergeInto: vi.fn<OrchestrationParams['mergeInto']>(async () => {
        params.rovingEditor.unmount = vi.fn(() => 'Beta and Charlie')
        return false
      }),
    })

    await press()

    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta and ')
  })
})

describe('useBlockActionOrchestration handleMergeWithPrev', () => {
  it.each([
    { as: 'as it was typed', stored: 'Beta', typed: 'Beta typed', merged: 'AlphaBeta typed' },
    { as: 'as stored when nothing was typed', stored: 'Beta', typed: null, merged: 'AlphaBeta' },
    { as: 'as nothing when it holds no text', stored: null, typed: null, merged: 'Alpha' },
  ])('merges with previous block, $as', async ({ stored, typed, merged }) => {
    const params = makeDefaultParams({
      collapsedVisible: [
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: stored }),
      ],
    })
    params.rovingEditor.unmount = vi.fn(() => typed)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', merged, { baseText: 'Alpha' })
    // The delete is `merge_blocks`' own, not a second write from the hook.
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.setFocused).toHaveBeenCalledWith('A')
  })

  describe('right after an Enter at the start', () => {
    /** B holds text; Enter at its start puts N above it, with `above` in it; Backspace follows. */
    async function enterAbove(above: Partial<FlatBlock> = {}, created?: Promise<string | null>) {
      const setTodo = vi
        .spyOn(commands, 'setTodoState')
        .mockResolvedValue({ status: 'ok', data: { op_refs: [] } } as never)
      const block = makeBlock({ id: 'B', depth: 0, content: 'Beta', due_date: '2027-01-15' })
      const params = makeDefaultParams({ blocks: [block], collapsedVisible: [block] })
      pageStore.setState({ blocks: [block] })
      params.rovingEditor.getMarkdown = vi.fn(() => 'Beta')
      params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: '', after: 'Beta', atStart: true }))
      params.remove = vi.fn(async (id: string) => {
        pageStore.setState((s) => ({ blocks: s.blocks.filter((b) => b.id !== id) }))
      })
      if (created) params.createAbove = vi.fn(() => created)
      const hook = renderHook((p: OrchestrationParams) => useBlockActionOrchestration(p), {
        initialProps: params as OrchestrationParams,
      })
      await act(async () => {
        const done = hook.result.current.handleEnterSave()
        if (!created) await done
      })
      const blocks = [makeBlock({ id: 'NEW_1', depth: 0, content: '', ...above }), block]
      pageStore.setState({ blocks })
      hook.rerender({ ...params, blocks, collapsedVisible: mountScoped(blocks) })
      params.rovingEditor.unmount = vi.fn(() => null)
      return {
        params,
        blocks,
        setTodo,
        hook,
        press: () => hook.result.current.handleMergeWithPrev(),
      }
    }

    it('takes the line away and leaves the block and its editor as they are', async () => {
      const { params, press } = await enterAbove()
      await act(press)
      expect(params.remove).toHaveBeenCalledExactlyOnceWith('NEW_1')
      expect(params.mergeInto).not.toHaveBeenCalled()
      expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
    })

    it('gives the block the checkbox the line had', async () => {
      const { params, press, setTodo } = await enterAbove({ todo_state: 'TODO' })
      await act(press)
      expect(params.remove).toHaveBeenCalledExactlyOnceWith('NEW_1')
      expect(setTodo.mock.calls.map(([id, state]) => [id, state])).toEqual([['B', 'TODO']])
      expect(pageStore.getState().blocksById.get('B')).toMatchObject({
        todo_state: 'TODO',
        due_date: '2027-01-15',
      })
    })

    it('gives the block the list style the line had, in one undo step with it', async () => {
      const { params, press } = await enterAbove()
      const ref = { device_id: 'D', seq: 7 }
      setProperty.mockResolvedValue({ status: 'ok', data: { op_refs: [ref] } as never })
      const onNewAction = vi.spyOn(useUndoStore.getState(), 'onNewAction')
      shownStyles.set('NEW_1', 'ordered')
      await act(press)
      expect(params.remove).toHaveBeenCalledExactlyOnceWith('NEW_1')
      expect(shownStyles.get('B')).toBe('ordered')
      expect(onNewAction).toHaveBeenCalledExactlyOnceWith('PAGE_1', [ref])
    })

    it.each([
      {
        what: 'goes to the line when it was given a date',
        above: { due_date: '2027-02-01' },
        joined: 0,
      },
      {
        what: 'joins the line when it was given text by a sync',
        above: { content: 'synced' },
        joined: 1,
      },
    ])('$what', async ({ above, joined }) => {
      const { params, press } = await enterAbove(above)
      await act(press)
      expect(params.remove).not.toHaveBeenCalled()
      expect(params.mergeInto).toHaveBeenCalledTimes(joined)
      expect(params.setFocused).toHaveBeenLastCalledWith('NEW_1')
    })

    it('logs a line that stays, and leaves the block without its checkbox', async () => {
      const { params, blocks, hook, press, setTodo } = await enterAbove({ todo_state: 'TODO' })
      const remove = vi.fn(async () => {
        throw new Error('still present')
      })
      hook.rerender({ ...params, remove, blocks, collapsedVisible: mountScoped(blocks) })
      await act(press)
      expect(setTodo).not.toHaveBeenCalled()
      expect(mockedLoggerWarn).toHaveBeenCalledExactlyOnceWith(
        'useBlockActionOrchestration',
        'Failed to take the empty line away',
        { blockId: 'NEW_1' },
        expect.any(Error),
      )
    })

    it.each([
      { meanwhile: 'nothing else', act: () => undefined, taken: 1 },
      {
        meanwhile: 'Escape',
        act: () => useBlockStore.setState({ focusedBlockId: null }),
        taken: 1,
      },
      {
        meanwhile: 'an arrow into the line',
        act: () => useBlockStore.setState({ focusedBlockId: 'NEW_1' }),
        taken: 0,
      },
      {
        meanwhile: 'words typed in the line',
        act: () =>
          pageStore.setState((s) => ({
            blocks: s.blocks.map((b) => (b.id === 'NEW_1' ? { ...b, content: 'words' } : b)),
          })),
        taken: 0,
      },
      {
        meanwhile: 'a block moved under the line',
        act: () =>
          pageStore.setState((s) => ({
            blocks: s.blocks.map((b) => (b.id === 'B' ? { ...b, parent_id: 'NEW_1' } : b)),
          })),
        taken: 0,
      },
    ])(
      'waits for the line to be made, and takes it $taken times after $meanwhile',
      async ({ act: meanwhile, taken }) => {
        let make: (id: string) => void = () => undefined
        const created = new Promise<string | null>((resolve) => {
          make = resolve
        })
        const { params, press } = await enterAbove({}, created)
        let pressed: Promise<void> | undefined
        act(() => {
          pressed = press()
        })
        expect(params.remove).not.toHaveBeenCalled()
        act(() => meanwhile())
        make('NEW_1')
        await act(async () => pressed)
        expect(params.remove).toHaveBeenCalledTimes(taken)
        expect(params.mergeInto).not.toHaveBeenCalled()
      },
    )
  })

  describe('under an empty line that was there before', () => {
    const answer = (data: unknown) => ({ status: 'ok', data }) as never
    function under(rows: FlatBlock[], focusedBlockId = 'B') {
      carrying()
      pageStore.setState({ blocks: rows })
      const params = makeDefaultParams({ focusedBlockId, blocks: rows, collapsedVisible: rows })
      params.rovingEditor.unmount = vi.fn(() => null)
      return { params, ...renderHook(() => useBlockActionOrchestration(params)) }
    }
    const line = (id: string, content: string, over: Partial<FlatBlock> = {}) =>
      makeBlock({ id, depth: 0, content, parent_id: 'PAGE_1', ...over })

    it.each(['handleMergeWithPrev', 'handleMergeById'] as const)(
      '%s takes the line away and leaves the block, its editor and its date',
      async (merge) => {
        const { params, result } = under([
          line('A', ' '),
          line('B', 'Beta', { due_date: '2027-01-15' }),
        ])
        await act(async () => result.current[merge]('B'))
        expect(params.remove).toHaveBeenCalledExactlyOnceWith('A')
        expect(params.moveBlocks).not.toHaveBeenCalled()
        expect(params.mergeInto).not.toHaveBeenCalled()
        expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
      },
    )

    it('puts a block the line holds in its place, over the others it holds', async () => {
      const { params, result } = under([
        line('Z', 'Zero'),
        line('A', ''),
        line('B', 'Beta', { parent_id: 'A', depth: 1 }),
        line('C', 'sub', { parent_id: 'B', depth: 2 }),
        line('D', 'next', { parent_id: 'A', depth: 1 }),
      ])
      await act(async () => result.current.handleMergeWithPrev())
      expect(vi.mocked(params.moveBlocks).mock.calls).toEqual([
        [['B'], 'PAGE_1', 1],
        [['D'], 'B', 1],
      ])
      expect(params.remove).toHaveBeenCalledExactlyOnceWith('A')
    })

    it.each(Object.keys(CARRIES) as (keyof typeof CARRIES)[])(
      'joins a line that alone carries %s, and stays apart where both do, the caret in the line',
      async (what) => {
        const alone = under([line('A', ''), line('B', 'Beta')])
        carrying(what, ['A'])
        await act(async () => alone.result.current.handleMergeWithPrev())
        expect(alone.params.mergeInto).toHaveBeenCalledExactlyOnceWith('B', 'A', 'Beta', {
          baseText: '',
        })

        const both = under([line('A', ''), line('B', 'Beta')])
        carrying(what, ['A', 'B'])
        useBlockStore.setState({ focusedBlockId: 'B' })
        await act(async () => both.result.current.handleMergeWithPrev())
        await act(async () => both.result.current.handleMergeById('B'))
        expect(both.params.mergeInto).not.toHaveBeenCalled()
        expect(both.params.handleFlush).toHaveBeenCalledTimes(2)
        expect(vi.mocked(both.params.setFocused).mock.calls).toEqual([['A'], ['A']])
        expect(both.params.rovingEditor.mount).toHaveBeenLastCalledWith('A', '', {
          cursorPlacement: 'end',
        })
        for (const { params } of [alone, both]) expect(params.remove).not.toHaveBeenCalled()
      },
    )

    it('leaves the caret with a word begun before the answer that both carry something', async () => {
      const { params, result } = under([line('A', ''), line('B', 'Beta')])
      carrying('a file', ['A', 'B'])
      params.rovingEditor.getMarkdown = vi.fn(() => 'WoBeta').mockReturnValueOnce('Beta')
      await act(async () => result.current.handleMergeWithPrev())
      expect(params.setFocused).not.toHaveBeenCalled()
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
      expect(params.mergeInto).not.toHaveBeenCalled()
    })

    it('gives the block the list style, all the line carries', async () => {
      const { params, result } = under([line('A', ''), line('B', 'Beta')])
      shownStyles.set('A', 'bullet')
      vi.spyOn(commands, 'getProperties').mockResolvedValue(answer([{ key: 'listStyle' }]))
      await act(async () => result.current.handleMergeWithPrev())
      expect(params.remove).toHaveBeenCalledExactlyOnceWith('A')
      expect(shownStyles.get('B')).toBe('bullet')
    })

    it('does nothing when the caret has left the block before the answer', async () => {
      const { params, result } = under([line('A', ''), line('B', 'Beta'), line('C', 'Gamma')])
      vi.spyOn(commands, 'getProperties').mockImplementation(async () => {
        useBlockStore.setState({ focusedBlockId: 'C' })
        return answer([{ key: 'effort' }])
      })
      await act(async () => result.current.handleMergeWithPrev())
      expect(params.remove).not.toHaveBeenCalled()
      expect(params.mergeInto).not.toHaveBeenCalled()
    })
  })

  // #921 f2 — a plain string concat would re-parse the current block's leading
  // block-marker (`- `, `# `, `> `, `1. `) as a NEW construct appended to the
  // previous paragraph. The merge must strip that leading marker so the text
  // joins inline.
  it('strips a leading list marker so merged content does not become a list item', async () => {
    const params = makeDefaultParams()
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: 'foo' }),
      makeBlock({ id: 'B', depth: 0, content: '- bar' }),
    ])
    params.rovingEditor.unmount = vi.fn(() => '- bar')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    // No leading "- " / list structure carried into the merged content.
    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'foobar', { baseText: 'foo' })
    const merged = vi.mocked(params.mergeInto).mock.calls[0]?.[2] as string
    expect(merged).not.toMatch(/^- /)
    expect(merged).not.toContain('- bar')
  })

  it('strips a leading heading marker on merge', async () => {
    const params = makeDefaultParams()
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: 'foo' }),
      makeBlock({ id: 'B', depth: 0, content: '# h' }),
    ])
    params.rovingEditor.unmount = vi.fn(() => '# h')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'fooh', { baseText: 'foo' })
  })

  it('leaves plain (marker-free) content as a simple concat', async () => {
    const params = makeDefaultParams()
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: 'foo' }),
      makeBlock({ id: 'B', depth: 0, content: 'bar' }),
    ])
    params.rovingEditor.unmount = vi.fn(() => 'bar')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'foobar', { baseText: 'foo' })
  })

  it('does nothing when at first block', async () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).not.toHaveBeenCalled()
  })

  it('does nothing when focusedBlockId is null', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).not.toHaveBeenCalled()
  })

  it('re-mounts editor on merge failure', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.rovingEditor.mount).toHaveBeenCalledWith('B', 'Beta')
    // The store toasts a failed `merge_blocks`; a second toast here would double it.
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  // Keys typed at the join while `merge_blocks` was in flight go back
  // with the block, unsaved against the text the store put back.
  it('a failed merge gives the block back with what was typed at the join', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: 'Beta' })] })
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi
      .fn<() => string | null>()
      .mockReturnValueOnce('Beta')
      .mockReturnValueOnce('Alpha and Beta')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', ' and Beta')
    expect(params.rovingEditor.markCommitted).toHaveBeenCalledExactlyOnceWith('Beta')
  })

  it('a failed merge edited away from the join gives the block back as it was, and logs', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: 'Beta' })] })
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi
      .fn<() => string | null>()
      .mockReturnValueOnce('Beta')
      .mockReturnValueOnce('AlphaBet')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta')
    expect(params.rovingEditor.markCommitted).not.toHaveBeenCalled()
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      'useBlockActionOrchestration',
      'typing after a failed merge was dropped',
      { blockId: 'B' },
    )
  })

  it('a merge that fails after the user moved on leaves the focus where it is and saves what they typed', async () => {
    const edit = vi.fn<PageStoreState['edit']>(async () => true)
    pageStore.setState({ edit })
    const params = makeDefaultParams()
    unmountsTo(params, 'Beta', 'Beta typed')
    let answer: (ok: boolean) => void = () => undefined
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    let merge: Promise<void> = Promise.resolve()
    act(() => {
      merge = result.current.handleMergeWithPrev()
    })
    useBlockStore.setState({ focusedBlockId: 'C' })
    await act(async () => {
      answer(false)
      await merge
    })

    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    expect(params.rovingEditor.mount).not.toHaveBeenCalledWith('B', 'Beta typed')
    expect(useBlockStore.getState().focusedBlockId).toBe('C')
    expect(edit).toHaveBeenCalledExactlyOnceWith('B', 'Beta typed', { baseText: 'Beta' })
  })

  // ------------------------------------------------------------------------
  // Backspace-merge of a block that HAS CHILDREN keeps the children:
  // `merge_blocks` moves them onto the merge target in the same transaction
  // as the delete, so the hook sends the one merge and moves nothing.
  // ------------------------------------------------------------------------
  describe('merges a block with children (#1342)', () => {
    it('merges an expanded parent with one mergeInto and moves no children itself', async () => {
      const params = makeDefaultParams()
      // Source B (focused, expanded) has two children B1, B2; the previous
      // VISIBLE block is A's child A1, so the text merges there.
      params.blocks = [
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'A1', depth: 1, content: 'A-one', parent_id: 'A' }),
        makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
        makeBlock({ id: 'B1', depth: 1, content: 'B-one', parent_id: 'B' }),
        makeBlock({ id: 'B2', depth: 1, content: 'B-two', parent_id: 'B' }),
      ]
      params.collapsedVisible = mountScoped(params.blocks)
      // Focus the source B (flat index 2), not the A1 row above it.
      params.focusedBlockId = 'B'
      params.rovingEditor.unmount = vi.fn(() => 'Beta')

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        await result.current.handleMergeWithPrev()
      })

      expect(params.mergeInto).toHaveBeenCalledTimes(1)
      expect(params.mergeInto).toHaveBeenCalledWith('B', 'A1', 'A-oneBeta', {
        baseText: 'A-one',
      })
      expect(params.moveBlocks).not.toHaveBeenCalled()
      expect(params.remove).not.toHaveBeenCalled()
      expect(params.setFocused).toHaveBeenCalledWith('A1')
    })

    it('handleMergeById merges a block with children the same way', async () => {
      const params = makeDefaultParams({ focusedBlockId: null })
      params.blocks = [
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
        makeBlock({ id: 'B1', depth: 1, content: 'B-one', parent_id: 'B' }),
        makeBlock({ id: 'B2', depth: 1, content: 'B-two', parent_id: 'B' }),
      ]
      params.collapsedVisible = mountScoped([
        makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
      ])

      const { result } = renderHook(() => useBlockActionOrchestration(params))
      await act(async () => {
        await result.current.handleMergeById('B')
      })

      expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'AlphaBeta', { baseText: 'Alpha' })
      expect(params.moveBlocks).not.toHaveBeenCalled()
      expect(params.remove).not.toHaveBeenCalled()
    })
  })

  // The caret goes to the join before the merge lands, so keys typed
  // while it is in flight go there instead of into an unmounted editor.
  it('puts the caret at the join on the merge target before the merge answers', async () => {
    const atEndTo = vi.fn(() => 6)
    setSelectionProbe({ atStartFrom: () => 1, atEndTo })
    onTestFinished(() => setSelectionProbe(null))
    const setTextSelection = vi.fn()
    const focus = vi.fn()
    const liveEditor = {
      schema: { nodeFromJSON: (doc: unknown) => ({ of: doc }) },
      state: { doc: {}, selection: { from: 1 } },
      commands: { setTextSelection },
      view: { focus },
    } as unknown as NonNullable<
      Parameters<typeof useBlockActionOrchestration>[0]['rovingEditor']['editor']
    >
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    ;(params.rovingEditor as { editor: unknown }).editor = liveEditor
    let answer: (ok: boolean) => void = () => undefined
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    let merge: Promise<void> = Promise.resolve()
    act(() => {
      merge = result.current.handleMergeWithPrev()
    })
    expect(params.rovingEditor.mount).toHaveBeenCalledWith('A', 'AlphaBeta')
    expect(params.setFocused).toHaveBeenCalledWith('A')
    // The end of all the line above held, not of its first paragraph.
    expect(atEndTo).toHaveBeenCalledExactlyOnceWith({ of: parse('Alpha') })
    expect(setTextSelection).toHaveBeenCalledExactlyOnceWith(6)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'AlphaBeta', { baseText: 'Alpha' })

    await act(async () => {
      answer(true)
      await merge
    })
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.rovingEditor.mount).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Store failure CONTRACT: pageStore.mergeInto() RESOLVES `false` on failure
// (it puts both blocks back and toasts internally) — it NEVER rejects. The
// boolean is the only failure signal production emits, so the hook must give
// the merged-away block back on `false`.
// ---------------------------------------------------------------------------
describe('merge honors mergeInto() resolving false (store contract)', () => {
  it('handleMergeWithPrev gives the source block back when mergeInto resolves false', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).toHaveBeenCalledTimes(1)
    expect(params.remove).not.toHaveBeenCalled()
    // Failure cleanup gives the source block back with its captured content.
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta')
    expect(params.setFocused).toHaveBeenLastCalledWith('B')
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('handleMergeWithPrev moves and deletes nothing when mergeInto resolves false', async () => {
    const params = makeDefaultParams()
    params.blocks = [
      makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
      makeBlock({ id: 'B1', depth: 1, content: 'B-one', parent_id: 'B' }),
    ]
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 0, content: 'Beta' }),
    ])
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.moveBlocks).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
  })

  it('handleMergeById does not focus the target when mergeInto resolves false', async () => {
    const params = makeDefaultParams()
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.mergeInto).toHaveBeenCalledTimes(1)
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.setFocused).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })
})

// The menu's merge keeps the editor unmounted until it lands, so it reads as empty.
describe('keys pressed while the menu merges a block', () => {
  function merging() {
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    const deferred = deferredMerge()
    params.mergeInto = deferred.mergeInto
    const { result } = renderHook(() => useBlockActionOrchestration(params))
    let merge!: Promise<void>
    act(() => {
      merge = result.current.handleMergeById('C')
    })
    const land = () =>
      act(async () => {
        deferred.resolve(true)
        await merge
      })
    return { params, result, land }
  }

  it('Enter waits for the merge, then acts once', async () => {
    const { params, result, land } = merging()

    await act(async () => result.current.handleEnterSave())
    expect(params.createBelow).not.toHaveBeenCalled()

    await land()
    expect(params.createBelow).toHaveBeenCalledTimes(1)
  })

  it('Backspace on the emptied editor deletes nothing, then or later', async () => {
    const { params, result, land } = merging()

    act(() => result.current.handleDeleteBlock({ cursorPlacement: 'end' }))
    await land()

    expect(params.remove).not.toHaveBeenCalled()
  })

  it('a second merge from the menu is ignored', async () => {
    const { params, result, land } = merging()

    await act(async () => result.current.handleMergeById('B'))
    await land()

    expect(params.mergeInto).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Backspace-at-start against a VERBATIM previous block (code fence, table,
// math block, divider): a textual join corrupts the construct ('```js\ncode\n```'
// + 'text' re-parses as an unclosed fence that swallows the text). The merge
// must be a conservative no-op join: keep both blocks, move the caret only.
// ---------------------------------------------------------------------------
describe('merge into a verbatim previous block is a no-op join', () => {
  const CODE_FENCE = '```js\ncode\n```'
  const DIVIDER = '---'

  const paragraphDoc = (s: string) => ({
    type: 'doc' as const,
    content: [{ type: 'paragraph' as const, content: [{ type: 'text' as const, text: s }] }],
  })

  beforeEach(() => {
    vi.mocked(parse).mockImplementation((s: string) => {
      if (s === CODE_FENCE) {
        return {
          type: 'doc',
          content: [
            {
              type: 'codeBlock',
              attrs: { language: 'js' },
              content: [{ type: 'text', text: 'code' }],
            },
          ],
        } as ReturnType<typeof parse>
      }
      if (s === DIVIDER) {
        return {
          type: 'doc',
          content: [{ type: 'horizontalRule' }],
        } as ReturnType<typeof parse>
      }
      return paragraphDoc(s) as ReturnType<typeof parse>
    })
  })

  afterEach(() => {
    vi.mocked(parse).mockImplementation((s: string) => paragraphDoc(s) as ReturnType<typeof parse>)
  })

  it('code-fence prev: flushes the current block and focuses prev with caret at end', async () => {
    const params = makeDefaultParams()
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: CODE_FENCE }),
      makeBlock({ id: 'B', depth: 0, content: 'text' }),
    ])
    params.blocks = [...params.collapsedVisible]
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    // No textual join, no delete — the fence would swallow the text.
    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
    // Current typing is persisted, then focus moves to the fence block.
    expect(params.handleFlush).toHaveBeenCalled()
    expect(params.setFocused).toHaveBeenCalledWith('A')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith('A', CODE_FENCE, {
      cursorPlacement: 'end',
    })
  })

  it('divider prev: horizontalRule last node also suppresses the join', async () => {
    const params = makeDefaultParams()
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: DIVIDER }),
      makeBlock({ id: 'B', depth: 0, content: 'text' }),
    ])
    params.blocks = [...params.collapsedVisible]
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
  })

  it('handleMergeById no-ops against a verbatim prev without unmounting the editor', async () => {
    const params = makeDefaultParams({ focusedBlockId: 'B' })
    params.collapsedVisible = mountScoped([
      makeBlock({ id: 'A', depth: 0, content: CODE_FENCE }),
      makeBlock({ id: 'B', depth: 0, content: 'text' }),
    ])
    params.blocks = [...params.collapsedVisible]
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('B')
    })

    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
  })

  it('paragraph prev still merges normally', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'AlphaBeta', { baseText: 'Alpha' })
  })
})

// The by-id handlers sit in the rows' context: they must keep their identity
// across a focus move and still treat the block focused NOW as the live one.
describe('useBlockActionOrchestration by-id handlers read focus at call time', () => {
  function renderFocusedOnAThenC(params: ReturnType<typeof makeDefaultParams>) {
    const hook = renderHook((p: typeof params) => useBlockActionOrchestration(p), {
      initialProps: params,
    })
    const before = hook.result.current
    hook.rerender({ ...params, focusedBlockId: 'C' })
    return { before, after: hook.result.current }
  }

  it.each([
    ['handleIndentById', 'indent'],
    ['handleDedentById', 'dedent'],
    ['handleMoveUpById', 'moveUp'],
    ['handleMoveDownById', 'moveDown'],
  ] as const)('%s remounts the block focused since it was created', async (handler, op) => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    params.rovingEditor.getMarkdown = vi.fn(() => 'Unsaved Charlie')
    const { before, after } = renderFocusedOnAThenC(params)

    expect(after[handler]).toBe(before[handler])
    await act(async () => {
      await before[handler]('C')
    })

    expect(params[op]).toHaveBeenCalledWith('C')
    expect(params.rovingEditor.mount).toHaveBeenCalledWith('C', 'Unsaved Charlie', NOTHING_HELD)
  })

  it('handleMergeById unmounts the block focused since it was created', async () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    params.rovingEditor.unmount = vi.fn(() => 'Edited Charlie')
    const { before, after } = renderFocusedOnAThenC(params)

    expect(after.handleMergeById).toBe(before.handleMergeById)
    await act(async () => {
      await before.handleMergeById('C')
    })

    expect(params.rovingEditor.unmount).toHaveBeenCalled() // no-args by contract
    expect(params.mergeInto).toHaveBeenCalledWith('C', 'B', 'BetaEdited Charlie', {
      baseText: 'Beta',
    })
  })
})

describe('useBlockActionOrchestration handleMergeById', () => {
  it('leaves the text being edited in another block alone', async () => {
    const params = makeDefaultParams({ focusedBlockId: 'A' })
    params.rovingEditor.unmount = vi.fn(() => 'Edited Alpha')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
    expect(params.mergeInto).toHaveBeenCalledWith('C', 'B', 'BetaCharlie', { baseText: 'Beta' })
  })

  it('merges block by id with previous', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.mergeInto).toHaveBeenCalledWith('C', 'B', 'BetaCharlie', { baseText: 'Beta' })
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.setFocused).toHaveBeenCalledWith('B')
  })

  it('merges into the block above it now, not the one above it when it was rendered', async () => {
    const params = makeDefaultParams()
    const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))
    params.collapsedVisible = mountScoped(
      params.collapsedVisible.filter((block) => block.id !== 'B'),
    )
    rerender()

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.mergeInto).toHaveBeenCalledWith('C', 'A', 'AlphaCharlie', { baseText: 'Alpha' })
  })

  it('does nothing for first block', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('A')
    })

    expect(params.mergeInto).not.toHaveBeenCalled()
  })

  it('unmounts editor when merging focused block', async () => {
    const params = makeDefaultParams({ focusedBlockId: 'C' })
    params.rovingEditor.unmount = vi.fn(() => 'Edited Charlie')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.rovingEditor.unmount).toHaveBeenCalled() // no-args by contract
    expect(params.mergeInto).toHaveBeenCalledWith('C', 'B', 'BetaEdited Charlie', {
      baseText: 'Beta',
    })
  })

  it('a failed mergeInto gives the focused block its editor back and deletes nothing', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'C', depth: 0, content: 'Charlie' })] })
    const params = makeDefaultParams({ focusedBlockId: 'C' })
    params.rovingEditor.unmount = vi.fn(() => 'Edited Charlie')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeById('C')
    })

    expect(params.mergeInto).toHaveBeenCalledTimes(1)
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('C', 'Edited Charlie')
    // Unsaved: leaving the block saves the edit the failed merge carried.
    expect(params.rovingEditor.markCommitted).toHaveBeenCalledExactlyOnceWith('Charlie')
    expect(params.setFocused).not.toHaveBeenCalled()
  })

  it.each([
    { merge: 'lands', merged: true, typed: 'Beta typed', saves: [] },
    {
      merge: 'fails',
      merged: false,
      typed: 'Beta typed',
      saves: [['B', 'Beta typed', { baseText: 'Beta' }]],
    },
    { merge: 'fails', merged: false, typed: null, saves: [] },
  ])(
    'leaves the user in the block they moved to while it ran when it $merge, and saves what they had typed: $saves',
    async (row) => {
      const edit = vi.fn<PageStoreState['edit']>(async () => true)
      pageStore.setState({ edit })
      const params = makeDefaultParams()
      unmountsTo(params, 'Beta', row.typed)
      const answer = deferredMerge()
      params.mergeInto = answer.mergeInto
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      let merge: Promise<void> = Promise.resolve()
      act(() => {
        merge = result.current.handleMergeById('B')
      })
      useBlockStore.setState({ focusedBlockId: 'C' })
      await act(async () => {
        answer.resolve(row.merged)
        await merge
      })

      expect(params.setFocused).not.toHaveBeenCalled()
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
      expect(edit.mock.calls).toEqual(row.saves)
    },
  )
})

describe('useBlockActionOrchestration handleEnterSave', () => {
  it('flushes and creates block below', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.handleFlush).toHaveBeenCalled() // no-args by contract
    expect(params.createBelow).toHaveBeenCalledWith('B', '', 'NEW_1', false)
    expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
  })

  it('creates the block first under the focused one where firstChildOnEnter says so (#7040)', async () => {
    const params = { ...makeDefaultParams(), firstChildOnEnter: (id: string) => id === 'B' }
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).toHaveBeenCalledWith('B', '', 'NEW_1', true)
    expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
  })

  it('does nothing when focusedBlockId is null', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).not.toHaveBeenCalled()
  })

  it('gives the block Enter left back when createBelow returns null', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'Beta')
    params.createBelow = vi.fn(async () => null)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.setFocused).toHaveBeenLastCalledWith('B')
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta')
  })

  it('announces block creation on Enter', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockCreated')
  })

  // The new block is in the store once `createBelow` is called, so
  // focus moves to it then: keys typed while the create is in flight land in it.
  describe('while the create is in flight', () => {
    /** A `createBelow` whose calls all answer `id` once `answer` is called. */
    function heldCreate() {
      const answers: Array<(id: string | null) => void> = []
      const createBelow = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            answers.push(resolve)
          }),
      )
      return {
        createBelow,
        answer: (id: string | null) => {
          for (const resolve of answers) resolve(id)
        },
      }
    }

    it('focuses the new block before the create answers', async () => {
      const held = heldCreate()
      const params = makeDefaultParams({ createBelow: held.createBelow })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      let enter: Promise<void> = Promise.resolve()
      act(() => {
        enter = result.current.handleEnterSave()
      })
      expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
      expect(mockedAnnounce).not.toHaveBeenCalled()

      await act(async () => {
        held.answer('NEW_1')
        await enter
      })
      expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockCreated')
    })

    it('a second Enter creates below the block the first one focused', async () => {
      const held = heldCreate()
      vi.mocked(newBlockId).mockReturnValueOnce('NEW_1').mockReturnValueOnce('NEW_2')
      const params = makeDefaultParams({ createBelow: held.createBelow })
      const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))

      let first: Promise<void> = Promise.resolve()
      act(() => {
        first = result.current.handleEnterSave()
      })
      // What the focus change does in BlockTree: the editor mounts on the new block.
      params.rovingEditor.activeBlockId = 'NEW_1'
      params.focusedBlockId = 'NEW_1'
      rerender()
      let second: Promise<void> = Promise.resolve()
      act(() => {
        second = result.current.handleEnterSave()
      })

      expect(params.createBelow).toHaveBeenCalledTimes(2)
      expect(params.createBelow).toHaveBeenLastCalledWith('NEW_1', '', 'NEW_2', false)
      expect(params.setFocused).toHaveBeenLastCalledWith('NEW_2')
      expect(mockedLoggerWarn).not.toHaveBeenCalled()
      await act(async () => {
        held.answer('NEW_1')
        await Promise.all([first, second])
      })
    })

    // Enter, Tab, Enter: the Tab waits for the first create, by when
    // the editor is on the second new block, where the user is typing.
    it('a Tab before a second Enter indents the first new block and leaves the editor be', async () => {
      const held = heldCreate()
      vi.mocked(newBlockId).mockReturnValueOnce('NEW_1').mockReturnValueOnce('NEW_2')
      const params = makeDefaultParams({ createBelow: held.createBelow })
      const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))
      /** What BlockTree does on the focus change: the editor mounts on `id`. */
      const editorOn = (id: string) => {
        params.rovingEditor.activeBlockId = id
        params.focusedBlockId = id
        rerender()
      }

      let first: Promise<void> = Promise.resolve()
      act(() => {
        first = result.current.handleEnterSave()
      })
      editorOn('NEW_1')
      act(() => {
        result.current.handleIndent()
      })
      let second: Promise<void> = Promise.resolve()
      act(() => {
        second = result.current.handleEnterSave()
      })
      editorOn('NEW_2')
      vi.mocked(params.handleFlush).mockClear()
      await act(async () => {
        held.answer('NEW')
        await Promise.all([first, second])
      })

      expect(params.indent).toHaveBeenCalledExactlyOnceWith('NEW_1')
      expect(params.handleFlush).not.toHaveBeenCalled()
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
      expect(mockedAnnounce).toHaveBeenCalledWith('announce.blockIndented')
    })

    // A failed create puts focus back on the block Enter left, so a Tab
    // queued behind it indents that block rather than being dropped.
    it('a Tab before a failed create indents the block Enter came from', async () => {
      const held = heldCreate()
      const params = makeDefaultParams({ createBelow: held.createBelow })
      const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))

      let enter: Promise<void> = Promise.resolve()
      act(() => {
        enter = result.current.handleEnterSave()
      })
      params.rovingEditor.activeBlockId = 'NEW_1'
      params.focusedBlockId = 'NEW_1'
      rerender()
      act(() => {
        result.current.handleIndent()
      })
      expect(params.indent).not.toHaveBeenCalled()
      await act(async () => {
        held.answer(null)
        await enter
      })

      expect(params.indent).toHaveBeenCalledExactlyOnceWith('B')
    })

    // What was typed into the new block goes back with the block Enter
    // left, unsaved, so leaving it saves it as the block below.
    it('a failed create gives the block Enter left back with what was typed after it', async () => {
      pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: 'Beta' })] })
      const held = heldCreate()
      const params = makeDefaultParams({ createBelow: held.createBelow })
      params.rovingEditor.getMarkdown = vi
        .fn<() => string | null>()
        .mockReturnValueOnce('Beta')
        .mockReturnValue('milk')
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      let enter: Promise<void> = Promise.resolve()
      act(() => {
        enter = result.current.handleEnterSave()
      })
      params.rovingEditor.activeBlockId = 'NEW_1'
      await act(async () => {
        held.answer(null)
        await enter
      })

      expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'Beta\n\nmilk')
      expect(params.rovingEditor.markCommitted).toHaveBeenCalledExactlyOnceWith('Beta')
      expect(useBlockStore.getState().focusedBlockId).toBe('B')
    })

    it.each([
      { source: 'Beta', typed: '', restored: 'Beta' },
      { source: '', typed: 'milk', restored: 'milk' },
    ])(
      'a failed create from "$source" with "$typed" typed gives back "$restored"',
      async ({ source, typed, restored }) => {
        const held = heldCreate()
        const params = makeDefaultParams({ createBelow: held.createBelow })
        params.rovingEditor.getMarkdown = vi
          .fn<() => string | null>()
          .mockReturnValueOnce(source)
          .mockReturnValue(typed)
        const { result } = renderHook(() => useBlockActionOrchestration(params))

        let enter: Promise<void> = Promise.resolve()
        act(() => {
          enter = result.current.handleEnterSave()
        })
        params.rovingEditor.activeBlockId = 'NEW_1'
        await act(async () => {
          held.answer(null)
          await enter
        })

        expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', restored)
      },
    )

    it('a create that fails after the user moved on leaves the focus where it is', async () => {
      const held = heldCreate()
      const params = makeDefaultParams({ createBelow: held.createBelow })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      let enter: Promise<void> = Promise.resolve()
      act(() => {
        enter = result.current.handleEnterSave()
      })
      useBlockStore.setState({ focusedBlockId: 'C' })
      await act(async () => {
        held.answer(null)
        await enter
      })

      expect(params.setFocused).toHaveBeenLastCalledWith('NEW_1')
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
      expect(useBlockStore.getState().focusedBlockId).toBe('C')
    })
  })

  it('does not announce when createBelow returns null', async () => {
    const params = makeDefaultParams()
    params.createBelow = vi.fn(async () => null)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  // Enter splits the block at the caret.
  it('splits at caret: before-text stays, after-text seeds the new block', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.storedMarkdown = 'helloworld'
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello',
      after: 'world',
      atStart: false,
    }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    // One `split_block`: the current block keeps the before-caret text and the
    // new block is created WITH the after-caret text, rebased on what the
    // block held when the editor took it.
    expect(params.splitOff).toHaveBeenCalledTimes(1)
    expect(params.splitOff).toHaveBeenCalledWith('B', 'hello', 'world', 'NEW_1', {
      baseText: 'helloworld',
    })
    expect(params.createBelow).not.toHaveBeenCalled()
    expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
    // The legacy whole-block flush path must NOT run on a mid-text split.
    expect(params.handleFlush).not.toHaveBeenCalled()
  })

  it('caret at end (after === "") uses the legacy empty-block path', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: 'hello', after: '', atStart: false }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.handleFlush).toHaveBeenCalled()
    expect(params.createBelow).toHaveBeenCalledWith('B', '', 'NEW_1', false)
  })

  // Store contract (#730 family): splitOff() RESOLVES false on failure — it
  // never rejects, and the store has already put the block back whole. The
  // hook gives the user the unsplit text and writes nothing to compensate.
  it('a failed splitOff restores the full content and deletes nothing', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'hello world')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello ',
      after: 'world',
      atStart: false,
    }))
    params.splitOff = vi.fn<OrchestrationParams['splitOff']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.splitOff).toHaveBeenCalledTimes(1)
    expect(params.createBelow).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
    // The user keeps their complete, unsplit text editable.
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'hello world')
    expect(params.setFocused).toHaveBeenLastCalledWith('B')
  })

  // Keys typed into the split-off block before `split_block` failed
  // go back into the block at the split point.
  it('a failed splitOff gives the block back with what was typed at the split', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: 'hello world' })] })
    let answer: (ok: boolean) => void = () => undefined
    const edit = vi.fn<PageStoreState['edit']>(async () => true)
    pageStore.setState({ edit })
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'hello world')
    params.rovingEditor.getMarkdown = vi
      .fn<() => string | null>()
      .mockReturnValueOnce('hello world')
      .mockReturnValue('big world')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello ',
      after: 'world',
      atStart: false,
    }))
    params.splitOff = vi.fn<OrchestrationParams['splitOff']>(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    let enter: Promise<void> = Promise.resolve()
    act(() => {
      enter = result.current.handleEnterSave()
    })
    params.rovingEditor.activeBlockId = 'NEW_1'
    await act(async () => {
      answer(false)
      await enter
    })

    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', 'hello big world')
    expect(params.rovingEditor.markCommitted).toHaveBeenCalledExactlyOnceWith('hello world')
    // The editor holds the text again; leaving it saves it.
    expect(edit).not.toHaveBeenCalled()
  })

  // Rejoined halves need not read as the text they came from: a mark spanning
  // the caret closes in one and opens in the other.
  it.each([
    { typed: 'hello world', to: 'C', saves: [['B', 'hello world', { baseText: 'hello' }]] },
    { typed: null, to: 'C', saves: [] },
    { typed: 'hello world', to: 'B', saves: [] },
  ])(
    'a splitOff that fails once the user moved on to $to saves the $typed they had typed, but not over B',
    async ({ typed, to, saves }) => {
      const edit = vi.fn<PageStoreState['edit']>(async () => true)
      pageStore.setState({ edit })
      const params = makeDefaultParams()
      params.rovingEditor.getMarkdown = vi.fn(() => 'hello world')
      params.rovingEditor.splitAtCaret = vi.fn(() => ({
        before: 'hello',
        after: 'world',
        atStart: false,
      }))
      unmountsTo(params, 'hello', typed)
      params.splitOff = vi.fn<OrchestrationParams['splitOff']>(async () => {
        // After Enter has moved the focus to the new block.
        await Promise.resolve()
        useBlockStore.setState({ focusedBlockId: to })
        return false
      })
      const { result } = renderHook(() => useBlockActionOrchestration(params))

      await act(async () => {
        await result.current.handleEnterSave()
      })

      expect(edit.mock.calls).toEqual(saves)
      expect(params.rovingEditor.mount).not.toHaveBeenCalled()
    },
  )

  it('a failed splitOff with nothing typed gives the block back as it was', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B', depth: 0, content: '**bold**' })] })
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi
      .fn<() => string | null>()
      .mockReturnValueOnce('**bold**')
      .mockReturnValue('**ld**')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: '**bo**',
      after: '**ld**',
      atStart: false,
    }))
    params.splitOff = vi.fn<OrchestrationParams['splitOff']>(async () => {
      params.rovingEditor.activeBlockId = 'NEW_1'
      return false
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', '**bold**')
    expect(params.rovingEditor.markCommitted).not.toHaveBeenCalled()
  })

  // The failure path must withdraw the exemption registered for an Enter over
  // all of a block's text, or the restored block is never cleaned up when left blank.
  it('a failed create over all the text gives it back and withdraws the empty-source exemption', async () => {
    const preserveEmptyBlockIds = { current: new Set<string>() }
    const params = makeDefaultParams({ preserveEmptyBlockIds })
    params.rovingEditor.getMarkdown = vi.fn(() => 'hello world')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: '', after: '', atStart: true }))
    let keptAtCreate = false
    params.createBelow = vi.fn<OrchestrationParams['createBelow']>(async () => {
      keptAtCreate = preserveEmptyBlockIds.current.has('B')
      return null
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(keptAtCreate).toBe(true)
    expect(preserveEmptyBlockIds.current.has('B')).toBe(false)
  })

  it('Enter at the start makes an empty block above and keeps this one, its caret at the start', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => '## Beta')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: '## ',
      after: '## Beta',
      atStart: true,
    }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createAbove).toHaveBeenCalledExactlyOnceWith('B', expect.any(String))
    expect(params.splitOff).not.toHaveBeenCalled()
    expect(params.createBelow).not.toHaveBeenCalled()
    expect(params.setFocused).not.toHaveBeenCalled()
    expect(params.rovingEditor.mount).toHaveBeenLastCalledWith('B', '## Beta', {
      cursorPlacement: 'start',
    })
  })

  // The caret-split branch unmounts the roving editor directly
  // instead of routing through `persistUnmount` (the shared cleanup every
  // OTHER programmatic block switch uses), so the departed (split-source)
  // block's persisted draft row was never cleaned up. Assert the fix:
  // `discardDraft` runs for the OLD block once `split.before` commits.
  it('discards the departed block draft after a successful caret split', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello',
      after: 'world',
      atStart: false,
    }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.discardDraft).toHaveBeenCalledWith('B')
    // Ordering matters: the draft is only stale to discard once the split
    // content is actually committed.
    const splitOrder = vi.mocked(params.splitOff).mock.invocationCallOrder[0] ?? -1
    const discardOrder = vi.mocked(params.discardDraft).mock.invocationCallOrder[0] ?? -1
    expect(splitOrder).toBeLessThan(discardOrder)
  })

  it('does not discard the draft when the split fails (block never departed)', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'hello world')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello ',
      after: 'world',
      atStart: false,
    }))
    params.splitOff = vi.fn<OrchestrationParams['splitOff']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.discardDraft).not.toHaveBeenCalled()
  })

  it('does not discard any draft on the legacy (non-split) Enter path', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.discardDraft).not.toHaveBeenCalled()
  })
})

// Escape keeps the text: it saves through the same flush every
// other way out of a block takes, leaves editing, and selects the block.
describe('useBlockActionOrchestration handleEscapeSave', () => {
  it('saves through the flush, leaves editing and selects the block, with no toast', () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => 'Beta, edited')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleEscapeSave()
    })

    expect(params.handleFlush).toHaveBeenCalledTimes(1)
    expect(params.setSelected).toHaveBeenCalledWith(['B'])
    expect(params.setFocused).not.toHaveBeenCalled()
    expect(params.discardDraft).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
  })

  it('leaves a blank block without selecting it', () => {
    const params = makeDefaultParams()
    params.rovingEditor.getMarkdown = vi.fn(() => '  ')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleEscapeSave()
    })

    expect(params.handleFlush).toHaveBeenCalledTimes(1)
    expect(params.setFocused).toHaveBeenCalledWith(null)
    expect(params.setSelected).not.toHaveBeenCalled()
  })

  it('does nothing when focusedBlockId is null', () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    act(() => {
      result.current.handleEscapeSave()
    })

    expect(params.handleFlush).not.toHaveBeenCalled()
    expect(params.setSelected).not.toHaveBeenCalled()
    expect(params.setFocused).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// List continuation on Enter, strip-then-merge on Backspace
// ---------------------------------------------------------------------------

/** Params focused on B, holding `content` and showing `style`. */
function styledParams(style: ListStyle, content: string) {
  const params = makeDefaultParams()
  shownStyles.set('B', style)
  params.rovingEditor.getMarkdown = vi.fn(() => content)
  params.rovingEditor.unmount = vi.fn(() => content)
  return params
}

/** A refusal of the next `set_property` / `delete_property`. */
const refused = { status: 'error', error: { kind: 'database', message: 'ipc failed' } } as const

describe('useBlockActionOrchestration listStyle continuation (#4552 slice 3)', () => {
  it('Enter on a styled non-empty block creates the sibling with the same listStyle', async () => {
    const params = styledParams('ordered', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).toHaveBeenCalledWith('B', '', 'NEW_1', false)
    expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
    expect(mockedSetListStyle).toHaveBeenCalledTimes(1)
    expect(mockedSetListStyle).toHaveBeenCalledWith('NEW_1', 'ordered')
    expect(mockedClearListStyle).not.toHaveBeenCalled()
  })

  it('the after-caret sibling of a caret split carries the style too', async () => {
    const params = styledParams('bullet', 'Beta')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: 'Be', after: 'ta', atStart: false }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.splitOff).toHaveBeenCalledWith('B', 'Be', 'ta', 'NEW_1', { baseText: '' })
    expect(params.createBelow).not.toHaveBeenCalled()
    expect(mockedSetListStyle).toHaveBeenCalledWith('NEW_1', 'bullet')
  })

  it('Enter on a plain block writes no property', async () => {
    const params = styledParams('none', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).toHaveBeenCalledWith('B', '', 'NEW_1', false)
    expect(mockedSetListStyle).not.toHaveBeenCalled()
    expect(mockedClearListStyle).not.toHaveBeenCalled()
  })

  it('Enter on an EMPTY styled block clears the style and creates no sibling', async () => {
    const params = styledParams('ordered', '')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(mockedClearListStyle).toHaveBeenCalledTimes(1)
    expect(mockedClearListStyle).toHaveBeenCalledWith('B')
    expect(params.listStyleOf('B')).toBe('none')
    expect(params.createBelow).not.toHaveBeenCalled()
    expect(params.handleFlush).not.toHaveBeenCalled()
    // The block stays mounted and focused — the user keeps typing in it.
    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
    expect(params.setFocused).not.toHaveBeenCalled()
  })

  it('after the clear, the next Enter on the still-empty block creates a plain sibling', async () => {
    const params = styledParams('ordered', '')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
      await result.current.handleEnterSave()
    })

    expect(mockedClearListStyle).toHaveBeenCalledTimes(1)
    expect(params.createBelow).toHaveBeenCalledTimes(1)
    expect(mockedSetListStyle).not.toHaveBeenCalled()
  })

  it('a second Enter while the create is in flight still LEAVES the list', async () => {
    const answers: Array<() => void> = []
    const params = styledParams('ordered', 'Beta')
    params.createBelow = vi.fn(
      (_after: string, _content: string, id: string) =>
        new Promise<string | null>((resolve) => {
          answers.push(() => resolve(id))
        }),
    )
    const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))

    let first: Promise<void> = Promise.resolve()
    act(() => {
      first = result.current.handleEnterSave()
    })

    // The new block mounted, empty.
    params.focusedBlockId = 'NEW_1'
    params.rovingEditor.activeBlockId = 'NEW_1'
    params.rovingEditor.getMarkdown = vi.fn(() => '')
    rerender()
    let second: Promise<void> = Promise.resolve()
    act(() => {
      second = result.current.handleEnterSave()
    })
    await act(async () => {
      for (const answer of answers) answer()
      await Promise.all([first, second])
    })

    // The ordinary "double Enter to leave the list" gesture. Reading 'none'
    // here took the plain `createBelow` path instead, leaving a stray empty
    // ordered item with an unstyled block under it — which
    // `empty-block-cleanup.ts` guard 5 then keeps forever, because the stray
    // carries a `listStyle` property.
    expect(mockedClearListStyle).toHaveBeenCalledExactlyOnceWith('NEW_1')
    expect(params.createBelow).toHaveBeenCalledTimes(1)
  })

  it('a refused clear shows the block styled again, so the next Enter clears again', async () => {
    deleteProperty.mockResolvedValueOnce(refused)
    const params = styledParams('ordered', '')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })
    expect(params.listStyleOf('B')).toBe('ordered')

    await act(async () => {
      await result.current.handleEnterSave()
    })
    expect(mockedClearListStyle).toHaveBeenCalledTimes(2)
    expect(params.createBelow).not.toHaveBeenCalled()
  })

  it('a create that fails takes back the style shown on the block it was to make', async () => {
    let answer: (id: string | null) => void = () => undefined
    const params = styledParams('bullet', 'Beta')
    params.createBelow = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          answer = resolve
        }),
    )
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    let enter: Promise<void> = Promise.resolve()
    act(() => {
      enter = result.current.handleEnterSave()
    })
    expect(params.listStyleOf('NEW_1')).toBe('bullet')
    await act(async () => {
      answer(null)
      await enter
    })

    expect(params.listStyleOf('NEW_1')).toBe('none')
    expect(mockedSetListStyle).not.toHaveBeenCalled()
  })

  it('a task storing a style is keyed as a plain block: Enter writes no style', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B', content: 'Beta', todo_state: 'TODO' })] })
    vi.spyOn(commands, 'setTodoState').mockResolvedValue({
      status: 'ok',
      data: { op_refs: [] } as never,
    })
    const params = styledParams('bullet', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).toHaveBeenCalledOnce()
    expect(mockedSetListStyle).not.toHaveBeenCalled()
    expect(params.listStyleOf('NEW_1')).toBe('none')
  })

  it('a failed continuation write logs, toasts, shows the new block plain, and leaves it focused', async () => {
    setProperty.mockResolvedValueOnce(refused)
    const params = styledParams('ordered', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.setFocused).toHaveBeenCalledWith('NEW_1')
    expect(params.listStyleOf('NEW_1')).toBe('none')
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'useBlockActionOrchestration',
      'setListStyle (Enter continuation) failed',
      { blockId: 'NEW_1', style: 'ordered' },
      expect.objectContaining({ message: 'ipc failed' }),
    )
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setListStyleFailed')
  })
})

describe('useBlockActionOrchestration task continuation', () => {
  /** Block B, holding `content`, a task in `state`; `createBelow` puts its row in the store, as the store's does. */
  function taskParams(state: string, content: string) {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'Alpha' }),
        makeBlock({ id: 'B', content, todo_state: state }),
      ],
    })
    const params = styledParams('none', content)
    params.createBelow = vi.fn(async (_after: string, text = '', id = 'NEW_1') => {
      pageStore.setState((s) => ({ blocks: [...s.blocks, makeBlock({ id, content: text })] }))
      return id as string | null
    })
    params.createAbove = vi.fn((_before: string, id: string) => params.createBelow('A', '', id))
    params.splitOff = vi.fn<OrchestrationParams['splitOff']>(async (_from, _before, after, id) => {
      pageStore.setState((s) => ({ blocks: [...s.blocks, makeBlock({ id, content: after })] }))
      return true
    })
    return params
  }
  const taskOf = (id: string) => pageStore.getState().blocksById.get(id)?.todo_state ?? null
  const setTodoState = vi.spyOn(commands, 'setTodoState')

  beforeEach(() => {
    setTodoState.mockResolvedValue({ status: 'ok', data: { op_refs: [] } as never })
    vi.spyOn(commands, 'getProperty').mockResolvedValue({ status: 'ok', data: null })
  })

  it('Enter at the end of a task makes the new block an unchecked task, shown before it is written', async () => {
    const params = taskParams('DONE', 'Beta')
    let shownAtCreate: string | null = null
    const create = params.createBelow
    params.createBelow = vi.fn(async (...args: Parameters<typeof create>) => {
      const created = create(...args)
      // The create has not answered yet: what the row shows meanwhile.
      await Promise.resolve()
      shownAtCreate = taskOf('NEW_1')
      expect(setTodoState).not.toHaveBeenCalled()
      return created
    })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(shownAtCreate).toBe('TODO')
    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('NEW_1', 'TODO', false)
    expect(taskOf('NEW_1')).toBe('TODO')
    expect(taskOf('B')).toBe('DONE')
  })

  it('the after-caret block of a split is an unchecked task', async () => {
    const params = taskParams('DOING', 'Beta')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: 'Be', after: 'ta', atStart: false }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('NEW_1', 'TODO', false)
    expect(taskOf('NEW_1')).toBe('TODO')
  })

  it('Enter at the start of a task leaves its state; the block it makes above is an unchecked task', async () => {
    const params = taskParams('DONE', 'Beta')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: '', after: 'Beta', atStart: true }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('NEW_1', 'TODO', false)
    expect(taskOf('NEW_1')).toBe('TODO')
    expect(taskOf('B')).toBe('DONE')
  })

  it('Enter at the start of an unchecked task writes only the block it makes', async () => {
    const params = taskParams('TODO', 'Beta')
    params.rovingEditor.splitAtCaret = vi.fn(() => ({ before: '', after: 'Beta', atStart: true }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('NEW_1', 'TODO', false)
    expect(taskOf('B')).toBe('TODO')
  })

  it('Enter on an empty task leaves the list: no block, the state cleared', async () => {
    const params = taskParams('TODO', '')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).not.toHaveBeenCalled()
    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
    expect(setTodoState).toHaveBeenCalledExactlyOnceWith('B', null, false)
    expect(taskOf('B')).toBeNull()
  })

  it('a second Enter before the new task exists leaves the list once it does', async () => {
    const params = taskParams('TODO', 'Beta')
    let answer: () => void = () => undefined
    const answered = new Promise<void>((resolve) => {
      answer = resolve
    })
    const create = params.createBelow
    params.createBelow = vi.fn(async (...args: Parameters<typeof create>) => {
      const created = create(...args)
      await answered
      return created
    })
    const { result, rerender } = renderHook(() => useBlockActionOrchestration(params))

    let first: Promise<void> = Promise.resolve()
    act(() => {
      first = result.current.handleEnterSave()
    })
    params.focusedBlockId = 'NEW_1'
    params.rovingEditor.activeBlockId = 'NEW_1'
    params.rovingEditor.getMarkdown = vi.fn(() => '')
    rerender()
    let second: Promise<void> = Promise.resolve()
    act(() => {
      second = result.current.handleEnterSave()
    })
    await act(async () => {
      answer()
      await Promise.all([first, second])
    })

    // Cleared before the block exists, the backend would refuse it and the create's TODO win.
    expect(setTodoState.mock.calls).toEqual([
      ['NEW_1', 'TODO', false],
      ['NEW_1', null, false],
    ])
    expect(taskOf('NEW_1')).toBeNull()
    expect(params.createBelow).toHaveBeenCalledOnce()
  })

  it('a refused write takes the checkbox off the new block again', async () => {
    setTodoState.mockResolvedValue({ status: 'error', error: { kind: 'database', message: 'x' } })
    const params = taskParams('TODO', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(taskOf('NEW_1')).toBeNull()
    expect(toast.error).toHaveBeenCalledWith('blockTree.setTaskStateFailed')
  })

  it('Enter on a plain block writes no task', async () => {
    const params = styledParams('none', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(params.createBelow).toHaveBeenCalledOnce()
    expect(setTodoState).not.toHaveBeenCalled()
  })
})

describe('useBlockActionOrchestration listStyle strip-then-merge (#4552 slice 3)', () => {
  it('Backspace at the start of a styled block clears the style instead of merging', async () => {
    const params = styledParams('ordered', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(mockedClearListStyle).toHaveBeenCalledTimes(1)
    expect(mockedClearListStyle).toHaveBeenCalledWith('B')
    expect(params.listStyleOf('B')).toBe('none')
    expect(params.mergeInto).not.toHaveBeenCalled()
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
  })

  it('the second Backspace merges into the previous block', async () => {
    const params = styledParams('ordered', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
      await result.current.handleMergeWithPrev()
    })

    expect(mockedClearListStyle).toHaveBeenCalledTimes(1)
    expect(params.mergeInto).toHaveBeenCalledWith('B', 'A', 'AlphaBeta', { baseText: 'Alpha' })
    expect(params.setFocused).toHaveBeenCalledWith('A')
  })

  it('the first block of the page can leave a list too', async () => {
    const params = styledParams('bullet', 'Alpha')
    params.focusedBlockId = 'A'
    shownStyles.set('A', 'bullet')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(mockedClearListStyle).toHaveBeenCalledWith('A')
  })

  it('Backspace on an EMPTY styled block clears the style instead of deleting it', async () => {
    const params = styledParams('ordered', '')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      await Promise.resolve()
    })

    expect(mockedClearListStyle).toHaveBeenCalledWith('B')
    expect(params.remove).not.toHaveBeenCalled()
    expect(params.rovingEditor.unmount).not.toHaveBeenCalled()
  })

  it('an empty styled sole block leaves the list without the last-block toast', async () => {
    const params = styledParams('bullet', '')
    params.collapsedVisible = mountScoped([makeBlock({ id: 'B', depth: 0, content: '' })])
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      result.current.handleDeleteBlock({ cursorPlacement: 'end' })
      await Promise.resolve()
    })

    expect(mockedClearListStyle).toHaveBeenCalledWith('B')
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('a failed clear logs and toasts', async () => {
    deleteProperty.mockResolvedValueOnce(refused)
    const params = styledParams('ordered', 'Beta')
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'useBlockActionOrchestration',
      'clearListStyle failed',
      { blockId: 'B' },
      expect.objectContaining({ message: 'ipc failed' }),
    )
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.clearListStyleFailed')
  })
})

// The per-sample line a phone's measurement reads: one per Enter or
// merge, with whether the backend took it.
describe('latency samples', () => {
  it('a caret split logs one enter-split sample once the split answers', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.splitAtCaret = vi.fn(() => ({
      before: 'hello',
      after: 'world',
      atStart: false,
    }))
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(vi.mocked(logLatencySample).mock.calls.map(([action, , , ok]) => [action, ok])).toEqual([
      ['enter-split', true],
    ])
  })

  it('Enter at the end of a block logs one enter-create sample, failed when the create is', async () => {
    const params = makeDefaultParams({ createBelow: vi.fn(async () => null) })
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleEnterSave()
    })

    expect(vi.mocked(logLatencySample).mock.calls.map(([action, , , ok]) => [action, ok])).toEqual([
      ['enter-create', false],
    ])
  })

  it('a merge logs one merge sample, failed when the merge is refused', async () => {
    const params = makeDefaultParams()
    params.rovingEditor.unmount = vi.fn(() => 'Beta')
    params.mergeInto = vi.fn<OrchestrationParams['mergeInto']>(async () => false)
    const { result } = renderHook(() => useBlockActionOrchestration(params))

    await act(async () => {
      await result.current.handleMergeWithPrev()
    })

    expect(vi.mocked(logLatencySample).mock.calls.map(([action, , , ok]) => [action, ok])).toEqual([
      ['merge', false],
    ])
  })
})
