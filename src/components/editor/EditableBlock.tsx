/**
 * EditableBlock — wrapper that switches between static div and TipTap editor.
 *
 * When focused: mounts the roving TipTap instance.
 * When not focused: renders StaticBlock (plain div).
 * On blur: serializes, compares, flushes if dirty, auto-splits on \n.
 */

import type { TFunction } from 'i18next'
import React, { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { BlockAttachments } from '@/components/editor/BlockAttachments'
import { EditorSurfaceContext } from '@/components/editor/editor-surface-context'
import { useListMarker } from '@/components/editor/ListMarkerContext'
import { StaticBlock } from '@/components/editor/StaticBlock'
import { useFileDrop } from '@/components/editor/useFileDrop'
import { getActiveEditor } from '@/editor/active-editor'
import { clearHistory } from '@/editor/clear-history'
import { type TextPoint, textPointAtClick, type TextSpan } from '@/editor/click-caret'
import { blockLinkToken } from '@/editor/markdown-common'
import { parse } from '@/editor/markdown-serializer'
import { carriesText, droppedText, pasteData, pastedFiles } from '@/editor/pasted-input'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { offerUndo } from '@/hooks/undo-message'
import { useDebouncedContentCommit } from '@/hooks/useDebouncedContentCommit'
import { useDraftAutosave } from '@/hooks/useDraftAutosave'
import { useEditorBlur } from '@/hooks/useEditorBlur'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { useScrollIntoViewOnFocus } from '@/hooks/useScrollIntoViewOnFocus'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { attachmentRef } from '@/lib/attachment-ref'
import { FILE_DROP_RING } from '@/lib/file-drag'
import { extractFileInfo, isAttachmentAllowed } from '@/lib/file-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { carriesPage, droppedPageId } from '@/lib/page-drag'
import { reportIpcError } from '@/lib/report-ipc-error'
import { dropDraft } from '@/lib/unsaved-edits'
import { cn } from '@/lib/utils'
import { attachFile } from '@/stores/attach-file'
import { useBlockStore } from '@/stores/blocks'
import {
  forEachPageStore,
  type PageBlockState,
  usePageBlockStore,
  usePageBlockStoreApi,
} from '@/stores/page-blocks'
import { pictureInserted } from '@/stores/removed-pictures'
import { latestUndoEntry } from '@/stores/undo'
import { holdUndoWhile } from '@/stores/undo-holds'
import { runUnmountFlush, textToSave } from '@/stores/unmount-flush'

/** The kinds a link appended to a block's text stays inside of. */
const LINKABLE_BLOCKS: ReadonlySet<string> = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
])

/**
 * Whether a page dropped on the block may be linked at its end. A fence, `$$`,
 * table or rule would take the link into its syntax and break; a query or an
 * embed draws no drop target (`StaticBlock`).
 */
function takesPageLink(content: string): boolean {
  const last = parse(content).content?.at(-1)
  return last === undefined || LINKABLE_BLOCKS.has(last.type)
}

/**
 * The words dragged from the line being edited, as a copy of them has them, and taken from it for a
 * `cut`; null for a drag from elsewhere.
 */
function draggedWords(type: 'copy' | 'cut'): DataTransfer | null {
  const view = getActiveEditor()?.view
  if (view == null || view.dragging === null || view.state.selection.empty) return null
  const clipboardData = new DataTransfer()
  view.dom.dispatchEvent(
    new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }),
  )
  return clipboardData
}

/**
 * Unmount the roving editor from the given block and persist its content.
 * Runs the shared post-unmount decision chain (`runUnmountFlush`) to
 * choose between split / checkbox-marker fold / inline-property commit / plain
 * edit. Returns the changed markdown, or null if unchanged.
 *
 * Drops the previous block's `block_drafts` row here. This
 * function is the programmatic-move path (auto-mount effect + `handleFocus`,
 * and the leave of a view unmounted with no blur: `BlockTree`, the canvas's
 * card editor), which does NOT go through `useEditorBlur`'s `discardDraft()`.
 * Without the delete a debounced draft row left behind by the previous block
 * survives to the next boot, where `flush_all_drafts` replays it as an
 * `edit_block` op — potentially clobbering newer content.
 *
 * The delete waits for the save's answer, and a failed save keeps the row:
 * the store has written it with the text that failed (`markUnsaved`), and
 * `dropDraft` leaves the row of a block whose text is not saved.
 */
export function persistUnmount(
  re: RovingEditorHandle,
  prevId: string,
  editFn: (id: string, content: string) => Promise<boolean> | void,
  splitBlockFn: (id: string, content: string) => Promise<boolean> | void,
  rootParentId: string | null,
  pageStore: ReturnType<typeof usePageBlockStoreApi>,
): string | null {
  // Read BEFORE `unmount()` resets it: the flush classifies the edit against
  // the content the editor was mounted with.
  const loaded = re.originalMarkdown
  const base = re.storedMarkdown
  const changed = textToSave(re.unmount(), base, prevId, pageStore)
  if (changed === null) {
    // Unchanged: no op appended → existing committed content is canonical.
    void dropDraft(prevId)
    return changed
  }
  // Programmatic focus moves (Enter-to-create, auto-mount) are a
  // first-class save path, so property-bearing content (and a
  // pasted-then-blurred checkbox marker) must route through the SHARED
  // post-unmount decision chain here exactly like the blur and
  // imperative-flush paths (see unmount-flush.ts). Every branch bumps the
  // block's flush sequence token so a stale in-flight async save cannot
  // clobber this newer one.
  const { outcome } = runUnmountFlush({
    blockId: prevId,
    loaded,
    changed,
    base,
    edit: editFn,
    splitBlock: splitBlockFn,
    rootParentId,
    pageStore,
  })
  void Promise.resolve(outcome)
    .catch((err: unknown) => {
      // Store actions resolve false rather than reject; treat an escaped
      // rejection as a failed save (keep the row — the safe direction).
      logger.warn(
        'EditableBlock',
        'edit/split outcome rejected during programmatic unmount',
        { prevId },
        err,
      )
      return false as const
    })
    .then((ok) => {
      if (ok !== false) void dropDraft(prevId)
    })
  return changed
}

/**
 * Shared attachment-processing loop used by both handleDrop and handlePaste.
 * Validates MIME + size, reads the file to bytes, calls
 * `addAttachmentWithBytes` (backend is the sole writer), and
 * shows success/error toasts.
 *
 * Inline-image wiring: when a pasted/dropped file is an IMAGE and the
 * block's editor is currently mounted (`rovingEditor`), the new attachment is
 * also inserted as an INLINE image node — `![filename](attachment:<id>)` —
 * referencing the attachment by id. The bytes never live in the markdown; only
 * the ref does, and `GatedImage` resolves it back to the bytes at render time.
 * Non-image files (and images dropped while no editor is mounted) keep the
 * existing block-attachment behaviour.
 */
/** Files smaller than this show no progress toast — the IPC round-trip is fast enough. */
const ATTACH_PROGRESS_THRESHOLD_BYTES = 1_048_576 // 1 MB

/** What the clipboard, or a paste from it, calls every picture: it says nothing of this one. */
const MADE_UP_NAME = /^(?:image\.[^.]+|pasted-\d+)$/

/** Whether a file's resolved MIME type is an image (drives inline insertion). */
function isImageMime(mimeType: string): boolean {
  return mimeType.startsWith('image/')
}

/** Undo a broken link's removal while it is still the page's latest undo entry. */
async function undoBrokenLinkRemoval(pageId: string, entry: unknown, t: TFunction): Promise<void> {
  if (latestUndoEntry(pageId) !== entry) {
    notify(t('editor.brokenLinkUndoStale'))
    return
  }
  await performPageUndo(pageId)
}

export async function processFileAttachments(
  files: File[],
  pageId: string | null,
  blockId: string,
  t: TFunction,
  rovingEditor: Pick<RovingEditorHandle, 'editor' | 'activeBlockId'>,
  earlier?: readonly Promise<void>[],
): Promise<void> {
  for (const file of files) {
    const info = await extractFileInfo(file)
    const allowed = isAttachmentAllowed(info.filename, info.mimeType, info.sizeBytes)
    if (!allowed.ok) {
      notify.error(t(allowed.reason, allowed.i18nContext))
      continue
    }
    const showProgress = info.sizeBytes >= ATTACH_PROGRESS_THRESHOLD_BYTES
    const progressToastId = showProgress
      ? notify.loading(t('blockTree.attachingFileMessage', { filename: info.filename }))
      : undefined
    try {
      const attached = { filename: info.filename, mimeType: info.mimeType, blob: file }
      // An image becomes an INLINE image node referencing the attachment
      // by id, but only while THIS block's editor is the mounted one (so the
      // node lands in the doc the user is editing, not a stale/other block). A
      // non-image, or an image dropped onto an unmounted block, stays a plain
      // block attachment.
      await attachFile(
        pageId,
        blockId,
        attached,
        (row) => {
          const { editor, activeBlockId } = rovingEditor
          if (!isImageMime(info.mimeType) || editor === null || activeBlockId !== blockId)
            return false
          // The upload took its time: whoever went on to the title or a dialog keeps the keyboard.
          const chain = focusIsFree() ? editor.chain().focus() : editor.chain()
          const alt = MADE_UP_NAME.test(info.filename) ? '' : info.filename
          chain.insertImage({ src: attachmentRef(row.id), alt }).run()
          pictureInserted(blockId, row)
          return true
        },
        earlier,
      )
      if (progressToastId !== undefined) notify.dismiss(progressToastId)
      notify.success(t('blockTree.attachedFileMessage', { filename: info.filename }))
    } catch (err) {
      if (progressToastId !== undefined) notify.dismiss(progressToastId)
      reportIpcError('EditableBlock', 'blockTree.attachFileFailed', err, t, {
        blockId,
        filename: info.filename,
      })
    }
  }
}

/** Attach files dropped on the block or pasted into it, after the words typed before them. */
export async function attachToBlock(
  files: File[],
  pageId: string | null,
  blockId: string,
  rovingEditor: RovingEditorHandle,
  t: TFunction,
): Promise<void> {
  if (files.length === 0) return
  await flushActiveDraft()
  await processFileAttachments(files, pageId, blockId, t, rovingEditor)
}

/**
 * `land` puts the words just taken from the line being edited in a line of `pageId`: saved together,
 * so that one undo takes them back to where they were.
 */
async function moveWords(
  pageId: string | null,
  rovingEditorRef: React.RefObject<RovingEditorHandle>,
  land: () => void,
): Promise<void> {
  const from = useBlockStore.getState().focusedBlockId ?? ''
  const otherPages: string[] = []
  forEachPageStore((id, store) => {
    if (id !== pageId && store.getState().blocksById.has(from)) otherPages.push(id)
  })
  const undoGroup = `drag:${performance.now()}`
  const write = async () => {
    await flushActiveDraft(undoGroup)
    land()
    await flushActiveDraft(undoGroup)
    const { editor, storedMarkdown, getMarkdown } = rovingEditorRef.current
    // The editor's own step would take the words from here alone.
    if (editor !== null && getMarkdown() === storedMarkdown) clearHistory(editor)
  }
  await holdUndoWhile(pageId, write, otherPages)
}

interface EditableBlockProps {
  blockId: string
  /** The id its text takes, static or edited, which the row's controls are named by. */
  textId?: string | undefined
  content: string
  isFocused: boolean
  rovingEditor: RovingEditorHandle
  /** Called when the user clicks a block-link chip to navigate. */
  onNavigate?: ((id: string) => void) | undefined
  /** Resolve a block/page ULID → display title. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** Resolve a tag ULID → display name. */
  resolveTagName?: ((id: string) => string) | undefined
  /** Check whether a linked block is active or deleted. */
  resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Check whether a referenced tag is active or deleted. */
  resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Ctrl+Click / Shift+Click selection callback. */
  onSelect?: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined
  /** The text stays one block however many paragraphs it holds: a surface with no place for the
   * blocks a split would add (a canvas card). */
  oneBlock?: boolean | undefined
}

function EditableBlockInner({
  blockId,
  textId,
  content,
  isFocused,
  rovingEditor,
  onNavigate,
  resolveBlockTitle,
  resolveTagName,
  resolveBlockStatus,
  resolveTagStatus,
  onSelect,
  oneBlock,
}: EditableBlockProps): React.ReactElement {
  const setFocused = useBlockStore((s) => s.setFocused)
  // `rootParentId` is immutable for the lifetime of a per-page store,
  // so reading it once alongside the stable store actions is safe.
  // `persistUnmount`'s checkbox branch needs the store API itself (not just a
  // `.getState()` snapshot) for its optimistic `todo_state` write.
  const pageStoreApi = usePageBlockStoreApi()
  const {
    edit,
    editInFlight,
    whenEditsSettle,
    splitBlock: split,
    rootParentId,
  } = pageStoreApi.getState()
  const splitBlock = oneBlock ? edit : split
  const prioritySelector = useCallback(
    (s: PageBlockState) => s.blocksById.get(blockId)?.priority ?? null,
    [blockId],
  )
  const currentPriority = usePageBlockStore(prioritySelector)
  const wrapperRef = useRef<HTMLElement>(null)

  // Stable refs for values the auto-mount effect needs to READ but should
  // not RE-RUN when they change.  `rovingEditor` is a mutable handle whose
  // object identity changes on every render; `content` is only needed as the
  // initial value passed to `mount()` — a content change while the editor is
  // already mounted should not trigger a re-mount.
  const rovingEditorRef = useRef(rovingEditor)
  const contentRef = useRef(content)
  const editRef = useRef(edit)
  const splitBlockRef = useRef(splitBlock)
  // Same "read but don't re-run" reasoning as above — a mocked/wrapped
  // `usePageBlockStoreApi` may not be referentially stable across renders
  // (e.g. in tests), so its identity must not gate the auto-mount effect.
  const pageStoreApiRef = useRef(pageStoreApi)
  // All five mirrors are refreshed on every commit (no dep array). A LAYOUT
  // effect, not a passive one: `rovingEditorRef.current` is read from a passive
  // effect CLEANUP below (`setOnUpdate(null)`), and passive cleanups run after
  // this commit's layout effects — a passive write would change what that
  // cleanup sees.
  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
    contentRef.current = content
    editRef.current = edit
    splitBlockRef.current = splitBlock
    pageStoreApiRef.current = pageStoreApi
  })

  // ── Draft autosave + content commit: driven by the editor update signal ──
  // Both are armed by a change SIGNAL from the editor's `update` event
  // (wired below), NOT by a per-frame mirrored `liveContent` React state. The
  // signal only (re)arms the debounce timers; each serializes the live editor
  // ON DEMAND when it fires or flushes. This removes the per-keystroke
  // serialize + React commit that taxed typing latency.
  const { discardDraft, onContentChange } = useDraftAutosave(
    isFocused ? blockId : null,
    rovingEditorRef,
    editInFlight,
  )

  // Commit content to the op log on a short idle debounce (in addition
  // to blur) so concurrent same-block edits interleave through the LoroText
  // char-CRDT instead of collapsing to "later blur wins". Selection-safe: the
  // editor is uncontrolled after mount, so the store update this dispatches
  // never re-feeds the live editor or perturbs the caret.
  const { schedule: scheduleContentCommit } = useDebouncedContentCommit({
    isFocused,
    blockId,
    rovingEditorRef,
    edit,
    whenEditsSettle,
  })

  // Subscribe to the editor's `update` change signal while focused. The
  // callback fires SYNCHRONOUSLY inside ProseMirror's dispatch, but it writes no
  // React state and does no serialize — it only (re)arms the two debounce timers
  // via refs. With no render inside dispatch, a "setState → DOMObserver
  // → dispatch" feedback loop cannot form.
  useEffect(() => {
    if (!isFocused) return
    // Register whenever focused — do NOT gate on `activeBlockId === blockId`
    // here. On a block→block focus switch React runs this effect before the
    // auto-mount effect, so `activeBlockId` still points at the OLD block and
    // the newly-focused block would never register its callback (silent
    // draft-autosave loss). Block identity is enforced inside the
    // callback instead, so late/cross-block fires are ignored.
    rovingEditorRef.current.setOnUpdate(() => {
      if (rovingEditorRef.current.activeBlockId !== blockId) return
      onContentChange()
      scheduleContentCommit()
    })
    return () => {
      rovingEditorRef.current.setOnUpdate(null)
    }
  }, [isFocused, blockId, onContentChange, scheduleContentCommit])

  useScrollIntoViewOnFocus(wrapperRef, isFocused)

  // Auto-mount the roving editor when focus is set externally (e.g. via
  // PageEditor's t('action.addBlock') button or Enter-to-create) without going
  // through handleFocus.  Flushes the previous block's changes first to
  // prevent data loss — same unmount-save logic as handleFocus.
  useEffect(() => {
    const re = rovingEditorRef.current
    if (isFocused && re.activeBlockId !== blockId) {
      // Unmount from previous block if any (mirrors handleFocus logic)
      if (re.activeBlockId) {
        persistUnmount(
          re,
          re.activeBlockId,
          editRef.current,
          splitBlockRef.current,
          rootParentId,
          pageStoreApiRef.current,
        )
      }
      const { focusedSpan } = useBlockStore.getState()
      if (focusedSpan) re.mount(blockId, contentRef.current, { cursorPlacement: focusedSpan })
      else re.mount(blockId, contentRef.current)
    }
  }, [isFocused, blockId, rootParentId])

  // While this block is focused, keep the in-editor list marker in sync
  // with its listStyle + computed ordinal (from ListMarkerContext), so the
  // marker matches the read-only StaticBlock across focus and updates live when
  // the ordinal changes (e.g. a sibling is inserted above). Declared AFTER the
  // auto-mount effect so, on the commit that focuses this block, mount()'s
  // marker reset runs first and this re-sets the correct marker. The push is a
  // no-op decoration change — it never enters the serialized content.
  const listMarker = useListMarker(blockId)
  useEffect(() => {
    const re = rovingEditorRef.current
    if (isFocused && re.editor && re.activeBlockId === blockId) {
      re.updateListMarker(listMarker.style, listMarker.ordinal)
    }
    // `rovingEditor.editor` is a dep so this re-fires when the lazily-loaded
    // editor goes live (stub → live handle), pushing the marker into the
    // now-real editor after its buffered mount replays.
  }, [isFocused, blockId, listMarker.style, listMarker.ordinal, rovingEditor.editor])

  const handleFocus = useCallback(
    (id: string, caret?: TextPoint | TextSpan) => {
      // Unmount from previous block if any
      if (rovingEditorRef.current.activeBlockId && rovingEditorRef.current.activeBlockId !== id) {
        persistUnmount(
          rovingEditorRef.current,
          rovingEditorRef.current.activeBlockId,
          editRef.current,
          splitBlockRef.current,
          rootParentId,
          pageStoreApiRef.current,
        )
      } else if (rovingEditorRef.current.activeBlockId === null) {
        // Another tree's editor, kept focused through the press, leaves first:
        // its blur saves its block before this one takes the focus.
        const other = getActiveEditor()
        if (other?.isFocused === true) other.view.dom.blur()
      }
      // Mount into the new block
      logger.debug('editor', 'focus', { blockId: id })
      setFocused(id)
      if (caret === undefined) rovingEditorRef.current.mount(id, content)
      else rovingEditorRef.current.mount(id, content, { cursorPlacement: caret })
    },
    [content, setFocused, rootParentId],
  )

  // A press on this block's text while an editor sits on another block, of this
  // tree or of another day's in the journal week view, keeps that editor
  // focused until the click, whose handleFocus saves that block and moves the
  // editor here. A mouse press's blur would keep the other block in edit mode
  // until the release (`useEditorBlur`), but a tap's compat mousedown is not
  // held: the blur would render that block static at another height before the
  // click, and the tap would land on another row. A press on a chip or button
  // inside the block still moves focus, so its blur saves.
  const keepEditorUntilClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const active = rovingEditorRef.current.activeBlockId
      if (active === blockId) return
      // WebKitGTK sends no blur when a focused editor is removed, so one just left still says
      // `isFocused`: the store knows whether a block is being edited.
      const other = useBlockStore.getState().focusedBlockId !== null && getActiveEditor()?.isFocused
      if (active === null && other !== true) return
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return
      const control = (e.target as Element).closest(
        'a, button, input, select, textarea, [tabindex]',
      )
      if (control !== null && e.currentTarget.contains(control)) return
      e.preventDefault()
    },
    [blockId],
  )

  const { handleBlur, leave } = useEditorBlur({
    rovingEditor,
    blockId,
    edit,
    splitBlock,
    setFocused,
    discardDraft,
    rootParentId,
    pageStore: pageStoreApi,
  })
  // StrictMode (`npm run dev`) unmounts a new block once for a check, which takes its focused
  // editor out. React drops that blur in a real unmount; here the wrapper is gone already.
  const blurSection = (e: React.FocusEvent) => {
    if (wrapperRef.current) handleBlur(e)
  }
  const handleToolbarBlur = useCallback(
    (related: Element | null) => {
      if (wrapperRef.current) leave(wrapperRef.current, related)
    },
    [leave],
  )

  const { t } = useTranslation()

  // The edit any other change writes, so page-level undo restores the link: the
  // toast's Undo reaches it where Ctrl+Z cannot (touch, the journal). Its own
  // undo entry, so undoing it leaves the block's earlier typing in place.
  const removeBrokenLink = useCallback(
    async (contentWithoutLink: string) => {
      // The chip goes with the link; focus stays on this block's row, as
      // `BlockContextMenu` keeps it there when its trigger goes.
      document
        .querySelector<HTMLElement>(`[data-block-id="${blockId}"] [data-context-trigger="true"]`)
        ?.focus()
      if (
        !(await editRef.current(blockId, contentWithoutLink, {
          merge: false,
          baseText: content,
          revertOnFailure: true,
        }))
      )
        return
      const entry = rootParentId === null ? undefined : latestUndoEntry(rootParentId)
      const message = t('editor.brokenLinkRemoved')
      if (rootParentId === null || entry === undefined) {
        notify.success(message)
        return
      }
      const undo = () => void undoBrokenLinkRemoval(rootParentId, entry, t)
      offerUndo(message, entry.refs ?? [], undo, { kind: 'success' })
    },
    [blockId, content, rootParentId, t],
  )

  // A page dragged onto the block at rest from a list (`page-drag.ts`) is linked at its end: a
  // static block has no caret to drop at. On the block the editor is on, `BlockLink` takes the drop
  // where it lands.
  const [isPageOver, setIsPageOver] = useState(false)
  const handleStaticDragOver = useCallback(
    (e: React.DragEvent) => {
      const taken = carriesPage(e.dataTransfer)
        ? takesPageLink(content)
        : carriesText(e.dataTransfer)
      if (taken) e.preventDefault()
      if (taken && carriesPage(e.dataTransfer)) setIsPageOver(true)
    },
    [content],
  )
  const handleStaticDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsPageOver(false)
  }, [])
  const earlyDrops = useRef<(() => void)[]>([])
  useEffect(() => {
    if (rovingEditor.editor === null) return
    // `flushSync` does nothing inside an effect.
    for (const land of earlyDrops.current.splice(0)) queueMicrotask(land)
  }, [rovingEditor.editor])
  // Text or an address dropped on the block at rest opens it there and is pasted, once the editor
  // has loaded.
  const dropText = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      const dropped = droppedText(e.dataTransfer)
      if (dropped === null) return
      e.preventDefault()
      const caret = textPointAtClick(e.currentTarget, content, e.clientX, e.clientY)
      const type = e.ctrlKey || e.altKey ? 'copy' : 'cut'
      const words = draggedWords(type)
      const land = (): void => {
        const { editor } = rovingEditorRef.current
        if (editor === null) return
        // Open already, it holds what was dropped just before.
        if (rovingEditorRef.current.activeBlockId !== blockId) {
          flushSync(() => handleFocus(blockId, caret ?? undefined))
        }
        // A divider or a formula opens selected, and a paste would replace it.
        if (!editor.state.selection.empty) editor.commands.createParagraphNear()
        editor.view.focus()
        pasteData(editor.view.dom, words ?? dropped)
      }
      if (rovingEditorRef.current.editor === null) earlyDrops.current.push(land)
      else if (words !== null && type === 'cut') void moveWords(rootParentId, rovingEditorRef, land)
      else land()
    },
    [blockId, content, handleFocus, rootParentId],
  )
  const handleStaticDrop = useCallback(
    async (e: React.DragEvent<HTMLElement>) => {
      setIsPageOver(false)
      const pageId = droppedPageId(e.dataTransfer)
      if (pageId === null) dropText(e)
      if (pageId === null || !takesPageLink(content)) return
      e.preventDefault()
      const separator = content === '' || /\s$/.test(content) ? '' : ' '
      const linked = `${content}${separator}${blockLinkToken(pageId)}`
      if (!(await editRef.current(blockId, linked, { baseText: content }))) {
        logger.warn('EditableBlock', 'linking a dropped page failed', { blockId, pageId })
      }
    },
    [blockId, content, dropText],
  )

  const attachHere = useCallback(
    (files: File[]) => attachToBlock(files, rootParentId, blockId, rovingEditorRef.current, t),
    [blockId, rootParentId, t],
  )
  const { isDragOver, fileDrop } = useFileDrop(attachHere)
  const handlePaste = useCallback(
    async (e: React.ClipboardEvent) => {
      const files = pastedFiles(e.clipboardData)
      if (files.length === 0) return // No files — let TipTap handle text paste
      e.preventDefault()
      await attachHere(files)
    },
    [attachHere],
  )

  // The editing UI (EditorContent portal + toolbars) is provided by the
  // lazily-loaded editor-runtime chunk via context, so this hot render-path
  // module never statically imports @tiptap. Until the runtime has loaded AND
  // produced a live editor for this focused block, keep showing the read-only
  // StaticBlock so the block's content stays visible — the read-only → editable
  // swap is seamless (same content, same position). With idle prefetch the
  // editor is virtually always live by the time a block is focused, so in
  // practice the swap is instantaneous, exactly as before.
  const EditorSurface = useContext(EditorSurfaceContext)

  const editing = isFocused && rovingEditor.editor != null && EditorSurface != null

  return (
    <div
      className={cn('rounded-md', (isDragOver || isPageOver) && FILE_DROP_RING)}
      data-drag-over={isPageOver || undefined}
      {...fileDrop}
    >
      {editing ? (
        <section
          ref={wrapperRef}
          id={`editor-${blockId}`}
          className="block-editor rounded-md"
          data-testid="block-editor"
          data-block-id={blockId}
          onBlur={blurSection}
          onPaste={(e) => void handlePaste(e)}
        >
          {/* oxlint-disable-next-line react/static-components -- EditorSurface is a component reference READ from context (published once by useLazyRovingEditor via useState, see editor-surface-context.ts), not created here; the Compiler's heuristic can't see that a useContext() result used as a JSX tag is a stable module-scope component, not an inline definition (#4409) */}
          <EditorSurface
            editor={rovingEditor.editor}
            blockId={blockId}
            textId={textId}
            currentPriority={currentPriority ?? null}
            isDragOver={isDragOver}
            onToolbarBlur={handleToolbarBlur}
          />
        </section>
      ) : (
        <StaticBlock
          blockId={blockId}
          textId={textId}
          content={content}
          onFocus={handleFocus}
          onNavigate={onNavigate}
          resolveBlockTitle={resolveBlockTitle}
          resolveTagName={resolveTagName}
          resolveBlockStatus={resolveBlockStatus}
          resolveTagStatus={resolveTagStatus}
          onSelect={onSelect}
          onMouseDown={keepEditorUntilClick}
          onDragOver={handleStaticDragOver}
          onDragLeave={handleStaticDragLeave}
          onDrop={handleStaticDrop}
          onRemoveBrokenLink={removeBrokenLink}
        />
      )}
      <BlockAttachments
        blockId={blockId}
        content={content}
        rovingEditor={isFocused ? rovingEditor : null}
      />
    </div>
  )
}

export const EditableBlock = React.memo(EditableBlockInner)
EditableBlock.displayName = 'EditableBlock'
