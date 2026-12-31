/**
 * useCardEditor — a canvas's one roving editor, which moves between its cards as
 * `BlockTree`'s moves between its rows. The card it is on is the app's focused block, so the
 * editor's own blur saves the text and ends the edit (`useEditorBlur`), as in an outline.
 *
 * The keymap stays attached with every outline action inert, as on a block another tree owns
 * (`INERT_BLOCK_KEYBOARD_CALLBACKS`): detached, ProseMirror's own Enter would add a paragraph,
 * which the save turns into a second block. A card is one block, so Enter breaks the line.
 *
 * A paste that makes blocks in an outline (`HtmlPaste`) is lines of the card's text here, for the
 * same reason, without the signs of headings, lists and quotes, which could never be read as such.
 *
 * It takes only what editing text and the `[[`, `#` and `((` pickers need: a typed `- `, `1. ` or
 * `[ ] ` stays text, as a card gives its block no list style or task state. New cards come from
 * here too (`useNewCard`), as their edit decides whether they stay.
 *
 * A link or tag in a card, edited or not, is followed as an outline's is (`useBlockNavigateToLink`):
 * another page opens, and a block of this page is the canvas's navigation target, its card selected
 * and centred rather than edited.
 */

import type { Transaction } from '@tiptap/pm/state'
import {
  createElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { useBlockNavigateToLink } from '@/components/block-tree/use-block-navigate-to-link'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import type { CanvasStore } from '@/components/canvas/engine/store'
import type { CanvasController } from '@/components/canvas/engine/useCanvasController'
import type { CardEditing } from '@/components/canvas/engine/useCanvasGestures'
import { useNewCard } from '@/components/canvas/useNewCard'
import { persistUnmount } from '@/components/editor/EditableBlock'
import { useLazyRovingEditor } from '@/components/editor/useLazyRovingEditor'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import { pageAnchors } from '@/editor/anchor-block'
import type { TextPoint } from '@/editor/click-caret'
import type { PasteBlocksDetail } from '@/editor/extensions/html-paste'
import { parseLine } from '@/editor/markdown-serializer'
import type { PageModeState } from '@/editor/page-mode/use-page-mode'
import { pasteFiles } from '@/editor/pasted-input'
import { closesFence, documentFenceOpener } from '@/editor/source-buffer-document'
import type { InlineNode } from '@/editor/types'
import {
  type BlockKeyboardCallbacks,
  INERT_BLOCK_KEYBOARD_CALLBACKS,
  useBlockKeyboard,
} from '@/editor/use-block-keyboard'
import { useFocusOnMount } from '@/editor/use-focus-on-mount'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import type { NavigateToPageFn } from '@/lib/block-events'
import { stripBlockMarker } from '@/lib/block-type-convert'
import { registerFocusedCommandTarget } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { saveUnsavedEdits, usePageBlockStoreApi } from '@/stores/page-blocks'
import type { EditorSurfaceComponent, EditorSurfaceProps } from '@/types/editor-surface'

/** Where a view of the page puts its open editor, for a switch of views to save first. */
export type OpenEditorRef = PageModeState['editorRef']

export interface CardEditor extends CardEditing {
  rovingEditor: RovingEditorHandle
  /** The editor's runtime, rendered once under a provider of `surface`. */
  host: ReactNode
  surface: EditorSurfaceComponent | null
  /** Follow the link to block or page `id` from a card. */
  navigate: (id: string) => void
  /** The same, the page opened by `openPage`: in another tab or the side pane. */
  navigateTo: (id: string, openPage: NavigateToPageFn) => Promise<void>
}

const NUMBERED = /^\d+\./
const SIGN = /^[-+]\s/
const SIGNED_AMOUNT = /^[-+]\s+\p{Sc}?\s*\d/u
const CALLOUT = /^\s*>\s\[!/

/** `line` without what puts it in a quote, the indent after that kept; itself in none. */
const unquoted = (line: string): string =>
  CALLOUT.test(line) ? stripBlockMarker(line.trimStart()) : line.replace(/^(\s*)>(?:\s|$)/, '$1')

/**
 * A line of Markdown without what makes it a heading or a list item. Its indent stays, and what
 * says something as text too: a numbered item's number, a task's box, and with `signed` a `-` or `+`.
 */
function unmarked(line: string, signed: boolean): string {
  const text = line.trimStart()
  if (NUMBERED.test(text) || (signed && SIGN.test(text))) return line
  return line.slice(0, line.length - text.length) + stripBlockMarker(text)
}

/**
 * For each of `lines`, whether it is in a list with an amount after a `-` or `+`, which may be the
 * amount's sign: every item keeps its own there, so that the list still reads as one.
 */
function inSignedList(lines: readonly string[]): boolean[] {
  let list = 0
  const listOf = lines.map((line) => (/^\S/.test(line) && !SIGN.test(line) ? ++list : list))
  const signed = new Set(listOf.filter((_, at) => SIGNED_AMOUNT.test(lines[at]?.trimStart() ?? '')))
  return listOf.map((of) => signed.has(of))
}

/**
 * What ends the code or display math `line` opens, in a list item too, or null if it opens none.
 * Math that no line of `rest` ends with its closing sign is a line of text.
 */
function verbatimEnd(line: string, rest: readonly string[]): ((line: string) => boolean) | null {
  const fence = documentFenceOpener(line)
  if (fence !== null) return (later) => closesFence(later, fence)
  const text = stripBlockMarker(line.trimStart())
  // The second is how chat assistants write it.
  for (const [open, close] of [
    ['$$', '$$'],
    ['\\[', '\\]'],
  ] as const) {
    const ends = (later: string): boolean => later.trimEnd().endsWith(close)
    const opens = text.startsWith(open) && !text.slice(open.length).includes(close)
    if (opens && rest.some(ends)) return ends
  }
  return null
}

/**
 * `text` as one block's inline content: each line's inline Markdown, a line break between lines. The
 * lines of code and of display math keep every sign but that of a quote around them.
 */
function asLines(text: string): InlineNode[] {
  const nodes: InlineNode[] = []
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const signed = inSignedList(lines.map(unquoted))
  let verbatim: { ends: (line: string) => boolean; quoted: boolean } | null = null
  for (const [at, line] of lines.entries()) {
    if (at > 0) nodes.push({ type: 'hardBreak' })
    const inner = unquoted(line)
    if (verbatim === null) {
      // A backslash before the next line is the mark of the break between them.
      const words = at < lines.length - 1 ? inner.replace(/(?<!\\)\\$/, '') : inner
      nodes.push(...parseLine(unmarked(words, signed[at] === true)))
      const ends = verbatimEnd(inner, lines.slice(at + 1))
      if (ends !== null) verbatim = { ends, quoted: inner !== line }
      continue
    }
    const kept = verbatim.quoted ? inner : line
    nodes.push(...parseLine(kept))
    if (verbatim.ends(kept)) verbatim = null
  }
  return nodes
}

export function useCardEditor(
  store: CanvasStore,
  {
    viewportRef,
    reveal,
    followCaret,
  }: Pick<CanvasController, 'viewportRef' | 'reveal' | 'followCaret'>,
  openEditorRef: OpenEditorRef | undefined,
  onNavigateToPage: NavigateToPageFn | undefined,
): CardEditor {
  const { t } = useTranslation()
  const pageStore = usePageBlockStoreApi()
  const resolve = useBlockResolve()
  const save = useRef((): null => null)
  const noEditor = useRef<RovingEditorHandle | null>(null)
  const { handleNavigate, handleNavigateRef } = useBlockNavigateToLink({
    rovingEditorRef: noEditor,
    handleFlushRef: save,
    pageStore,
    load: () => pageStore.getState().load(),
    setFocused: (id) => useNavigationStore.getState().setSelectedBlockId(id),
    rootParentId: pageStore.getState().rootParentId,
    onNavigateToPage,
    t,
  })
  const [navigate] = useState(() => (id: string) => void handleNavigateRef.current(id))
  const onTagClick = useTagClickHandler()
  const { rovingEditor, editorHost, editorSurface } = useLazyRovingEditor({
    resolveBlockTitle: resolve.resolveBlockTitle,
    resolveBlockStatus: resolve.resolveBlockStatus,
    resolveTagName: resolve.resolveTagName,
    resolveTagStatus: resolve.resolveTagStatus,
    searchTags: resolve.searchTags,
    searchPages: resolve.searchPages,
    searchBlockRefs: resolve.searchBlockRefs,
    onCreatePage: resolve.onCreatePage,
    onCreateTag: resolve.onCreateTag,
    ...pageAnchors(() => pageStore.getState().rootParentId),
    onNavigate: navigate,
    onTagClick,
    listInputRules: false,
  })
  // The toolbar's block buttons send commands only an outline answers, and a card only
  // shows its task state, priority and dates.
  const surface = useMemo<EditorSurfaceComponent | null>(
    () =>
      editorSurface &&
      ((props: EditorSurfaceProps) =>
        createElement(editorSurface, { ...props, blockCommands: false })),
    [editorSurface],
  )
  const handle = useRef(rovingEditor)
  useLayoutEffect(() => {
    handle.current = rovingEditor
  })
  // A link followed from the card being edited leaves it saved, by the blur that saves it anywhere.
  useLayoutEffect(() => {
    save.current = () => {
      const open = handle.current.editor
      if (open?.isFocused === true) open.view.dom.blur()
      return null
    }
  }, [])

  // A view change taken while a card is edited unmounts the canvas with no blur: the card is left
  // here, as `BlockTree` leaves its row, while the editor is alive. A card is one block, so the
  // split is an edit, as in its `EditableBlock`.
  const leaveOnUnmount = useEffectEvent(() => {
    const id = rovingEditor.activeBlockId
    const { edit, rootParentId } = pageStore.getState()
    if (id !== null) persistUnmount(rovingEditor, id, edit, edit, rootParentId, pageStore)
    // After the leave: the card it saves is not sent a second time.
    if (rootParentId !== null) saveUnsavedEdits(rootParentId, pageStore)
  })
  useLayoutEffect(() => () => leaveOnUnmount(), [])

  // Published on focus, as `BlockTree` publishes its own: app-level editor access finds the
  // editor the user is in.
  const { editor } = rovingEditor
  useEffect(() => {
    if (editor === null) return
    const publish = (): void => setActiveEditor(editor, handle.current)
    if (editor.isFocused) publish()
    editor.on('focus', publish)
    return () => {
      editor.off('focus', publish)
      if (getActiveEditor() === editor) setActiveEditor(null)
    }
  }, [editor])

  // ProseMirror asks for the caret in sight after a key: the canvas has no scroll, so the camera goes.
  const follow = useEffectEvent((transaction: Transaction) => {
    if (transaction.scrolledIntoView) followCaret()
  })
  useEffect(() => {
    if (editor === null) return
    const onTransaction = (e: { transaction: Transaction }): void => follow(e.transaction)
    editor.on('transaction', onTransaction)
    return () => void editor.off('transaction', onTransaction)
  }, [editor])

  useEffect(() => {
    if (editor === null) return
    return registerFocusedCommandTarget(
      () => (getActiveEditor() === editor ? handle.current.activeBlockId : null),
      {
        PASTE_BLOCKS: (_blockId, detail) => {
          const { input, pictures = [] } = detail as PasteBlocksDetail
          editor.commands.insertContent(asLines(input.text))
          pasteFiles(editor.view.dom, pictures)
        },
      },
    )
  }, [editor])

  const focused = useBlockStore((s) => s.focusedBlockId)
  const editingId = focused !== null && store.cards.has(focused) ? focused : null
  useFocusOnMount(rovingEditor, editingId)

  const keys = useMemo<BlockKeyboardCallbacks>(
    () => ({
      ...INERT_BLOCK_KEYBOARD_CALLBACKS,
      onEnterSave: () => {
        editor?.commands.setHardBreak()
      },
      // The editor's blur saves and ends the edit; the card stays selected, the canvas focused.
      onEscapeSave: () => viewportRef.current?.focus({ preventScroll: true }),
    }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- editingId is the trigger: the editor's DOM moves into that card, and `useBlockKeyboard` listens on its parent, attaching again only when a callback changes
    [editor, viewportRef, editingId],
  )
  useBlockKeyboard(editor, keys)

  useEffect(() => {
    if (openEditorRef === undefined || editingId === null) return
    openEditorRef.current = {
      // The blur saves, as a press that already took the focus has. A load that read before the
      // save landed would show the old text, and page mode opens on that load.
      flush: async () => {
        const open = handle.current.editor
        if (open?.isFocused === true) open.view.dom.blur()
        await pageStore.getState().whenEditsSettle(editingId)
        return true
      },
      cursor: () => null,
    }
    return () => {
      openEditorRef.current = null
    }
  }, [openEditorRef, editingId, pageStore])

  const begin = (id: string, caret?: TextPoint | null): void => {
    const block = pageStore.getState().blocksById.get(id)
    if (block === undefined) return
    const content = block.content ?? ''
    store.select([id])
    reveal(id)
    useBlockStore.getState().setFocused(id)
    // An editor still on another card is moved by the card itself, which saves that one first
    // (`EditableBlock`).
    if (handle.current.activeBlockId === null) {
      handle.current.mount(id, content, { cursorPlacement: caret ?? 'end' })
    }
  }

  const { create, createConnected } = useNewCard(store, viewportRef, handle, begin)

  return {
    rovingEditor,
    host: editorHost,
    surface,
    navigate,
    navigateTo: handleNavigate,
    editingId,
    begin,
    create,
    createConnected,
    caretToEnd: () => {
      if (editor === null) return
      editor.commands.focus('end')
      // A caret key ProseMirror has not read yet moves only the DOM's caret, so its selection is
      // still at the end and `focus` sets nothing; it writes the DOM on the next frame, which the
      // late `selectionchange` can beat and so keep the key's caret. This writes it now.
      editor.view.focus()
    },
  }
}
