/**
 * useEditorBlur — extracted blur-handling hook for the roving TipTap editor.
 *
 * Implements the 5-step guard chain:
 *   1. No active block -> bail
 *   2. Stale blur (editor moved to a different block) -> bail
 *   3. Early-persist for newly created (empty) blocks
 *   4. Portal / transient-UI guard (`focusStaysInEditor`, which page mode's
 *      toolbar shares), and the window losing the focus: save, keep editing
 *   5. Unmount -> save-or-split -> discard draft -> clear focus. A blur by a
 *      mouse press saves at once but unmounts and clears focus only once that
 *      press ends.
 *
 * Extracted from EditableBlock for testability and reuse.
 */

import type React from 'react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { flushSync } from 'react-dom'
import type { StoreApi } from 'zustand'

import { computeLeaveDelta, shouldSplitOnBlur } from '@/editor/content-delta'
import { focusStaysInEditor } from '@/editor/editor-portal'
import type { DocNode } from '@/editor/types'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { logger } from '@/lib/logger'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { runUnmountFlush, textToSave } from '@/stores/unmount-flush'

/**
 * A primary mouse or pen button is down. Its press blurs the editor on
 * mousedown, before the release is hit-tested; a touch tap blurs only after
 * its release, so it never holds the swap.
 */
let primaryPressDown = false
/** What the press that is down holds back, as the editor-to-static swap. */
let heldBack: (() => void)[] = []
/** A press is down, or has ended and not yet let go of what it held back. */
let pressHolds = false
const pressHoldsListeners = new Set<() => void>()

/** Runs `change` once the press that is down has ended, or at once: it may move what is pressed. */
export function afterPress(change: () => void): void {
  if (primaryPressDown) heldBack.push(change)
  else change()
}

function setPressHolds(holds: boolean): void {
  pressHolds = holds
  for (const listener of pressHoldsListeners) listener()
}

function subscribeToPressHolds(listener: () => void): () => void {
  pressHoldsListeners.add(listener)
  return () => pressHoldsListeners.delete(listener)
}

/**
 * `value`, or while a press is down what it was when the press began: drawing the new one could
 * move the pressed button from under the press, which then gets no click. `value` keeps its
 * identity until it changes.
 */
export function useHeldDuringPress<T>(value: T): T {
  const holds = useSyncExternalStore(subscribeToPressHolds, () => pressHolds)
  const [shown, setShown] = useState(value)
  if (holds) return shown
  if (shown !== value) setShown(value)
  return value
}

function endPress(): void {
  primaryPressDown = false
  // The release's mouseup and click run later in this same task. Changing the
  // page in the next one lets their handlers see the layout and focus the press saw.
  for (const change of heldBack) setTimeout(change)
  heldBack = []
}

window.addEventListener(
  'pointerdown',
  (e) => {
    primaryPressDown = e.button === 0 && e.pointerType !== 'touch'
    if (!primaryPressDown) return
    setPressHolds(true)
    afterPress(() => setPressHolds(false))
  },
  true,
)
// A press ends in a release (outside the window too: the browser delivers it to
// the page that took the press), a cancel, a native drag, a context menu that
// swallows the release, or the window losing focus. `dragstart` because
// WebKitGTK ends a native drag with neither `pointercancel` nor `pointerup`.
for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu']) {
  window.addEventListener(type, endPress, true)
}
window.addEventListener('blur', endPress)

/** Draws the save at once, but not where a dialog took the focus: React is drawing it, and `flushSync` only warns. */
function drawSave(related: Element | null): <T>(write: () => T) => T {
  return related?.closest('[role="dialog"], [role="alertdialog"]') ? (write) => write() : flushSync
}

export function useEditorBlur(params: {
  rovingEditor: Pick<
    RovingEditorHandle,
    | 'activeBlockId'
    | 'originalMarkdown'
    | 'storedMarkdown'
    | 'getMarkdown'
    | 'unmount'
    | 'editor'
    | 'markCommitted'
    | 'mountCount'
    | 'readAsTyped'
  >
  blockId: string
  /** Store edit — resolves `false` when the backend write failed and the
   * text stayed in the block as not saved (it never rejects). The outcome gates
   * the draft discard below. Fire-and-forget callers may return void. */
  edit: (
    blockId: string,
    content: string,
    options?: { baseText?: string },
  ) => Promise<boolean> | void
  /** Store splitBlock — same contract as `edit`: resolves `false` when any
   * of the split's writes failed (first-line edit, edit-only save, or a
   * createBelow), so the draft discard keeps the row holding the full
   * unsplit markdown. Fire-and-forget callers may return void. */
  splitBlock: (blockId: string, content: string) => Promise<boolean> | void
  setFocused: (id: string | null) => void
  /** `useDraftAutosave`'s discard. When a save was dispatched during this
   * blur, its outcome promise and the saved content are forwarded so the
   * persisted draft row is only deleted AFTER the save committed — on
   * failure the row is the last surviving copy of the typed text. */
  discardDraft: (saveOutcome?: Promise<boolean | void>) => void
  /** Page root — keys the undo entry seeded for #2675 inline property
   * commits (`useUndoStore.onNewAction`). `null` skips the seed. */
  rootParentId?: string | null
  /** Page store API — used only by the checkbox branch's optimistic
   * `todo_state` write (folding a leading task marker on blur, the
   * same way `useBlockFlush` already folds it on imperative flush). Optional:
   * callers/tests that never produce checkbox-marker content may omit it. */
  pageStore?: StoreApi<PageBlockState> | undefined
}): {
  handleBlur: (e: React.FocusEvent) => void
  /** The same, for focus leaving the view's formatting toolbar, which renders outside `wrapper`. */
  leave: (wrapper: HTMLElement, related: Element | null) => void
} {
  const {
    blockId,
    edit,
    splitBlock,
    setFocused,
    discardDraft,
    rootParentId = null,
    pageStore,
  } = params

  // Store rovingEditor in a ref to avoid stale closures — the handle's
  // object identity changes on every render.
  const rovingEditorRef = useRef(params.rovingEditor)
  // Mirrored in a dependency-array-less layout effect (not during render) so the
  // ref refreshes on every commit, before paint and before any blur event.
  useLayoutEffect(() => {
    rovingEditorRef.current = params.rovingEditor
  })

  // The swap a press holds back for this block; a block that unmounts first
  // runs it then, so no editor outlives its block.
  const pendingSwapRef = useRef<(() => void) | null>(null)
  useEffect(() => () => pendingSwapRef.current?.(), [])

  // Step 3's last write, by the document it wrote: a blur into a picker on a
  // new block runs Step 3 every time, and an unchanged document needs no
  // second write.
  const earlyPersistRef = useRef<{ doc: unknown; outcome: Promise<boolean> | void } | null>(null)

  const leave = useCallback(
    (wrapper: HTMLElement, related: Element | null) => {
      // Step 1: No active block -> bail
      if (!rovingEditorRef.current.activeBlockId) return

      // Step 2: Stale blur (editor already moved to different block) -> bail
      // If the editor has already moved to a different block (e.g.
      // handleFocus called mount on another block), this blur is stale —
      // ignore it to prevent saving the wrong block's content to this one.
      if (rovingEditorRef.current.activeBlockId !== blockId) return

      // Step 3: Early-persist for new (empty) blocks
      // For new blocks (created empty), persist any typed content before
      // checking transient UI. This prevents data loss when a popup is in
      // the DOM but the user clicked outside.
      //
      // Only early-persist when the content does NOT need splitting.
      // Multi-paragraph content must go through Step 5's splitBlock path;
      // calling edit() here with the unsplit content and then splitBlock()
      // in Step 5 would create duplicate operations.
      //
      // Track what Step 3 already persisted. The roving editor's
      // `originalMarkdown` is NOT advanced by it, so Step 5's unmount still
      // computes its delta against '' and returns the SAME content as changed.
      // Re-running edit() on it would append a second identical edit_block op
      // and fire the undo nudge twice. We remember the persisted content and
      // skip the duplicate edit() in Step 5 (while still unmounting to tear
      // down editor state / discard the draft / clear focus).
      let earlyPersisted: string | null = null
      let earlyPersistOutcome: Promise<boolean> | void = undefined
      const loaded = rovingEditorRef.current.originalMarkdown
      const prior = earlyPersistRef.current
      // The document Step 3 last wrote, which moved the stored baseline since.
      const alreadyWritten =
        prior !== null &&
        prior.doc !== undefined &&
        prior.doc === rovingEditorRef.current.editor?.state.doc
      // The stored text, not `loaded`: a block read as typed (`readAsTyped`)
      // classifies against '' but already holds its text.
      if (
        (rovingEditorRef.current.storedMarkdown === '' || alreadyWritten) &&
        rovingEditorRef.current.getMarkdown
      ) {
        const content = rovingEditorRef.current.getMarkdown()
        if (content && content !== '' && !shouldSplitOnBlur(content, loaded)) {
          if (alreadyWritten) {
            earlyPersistOutcome = prior.outcome
          } else {
            const { mountCount } = rovingEditorRef.current
            const outcome = edit(blockId, content, { baseText: '' })
            earlyPersistOutcome = outcome
            const written = { doc: rovingEditorRef.current.editor?.state.doc, outcome }
            earlyPersistRef.current = written
            // A failed write is written again on the next blur. `discardDraft`
            // logs the failure.
            const forget = () => {
              if (earlyPersistRef.current === written) earlyPersistRef.current = null
            }
            void Promise.resolve(outcome).then((ok) => {
              if (ok === false) forget()
              // The block now holds `content`: a commit sent from the older
              // baseline would be replayed on it, and the text written twice.
              // Still read as typed, so the leave folds what was typed. Not
              // once the block was left or other text was mounted.
              const re = rovingEditorRef.current
              if (ok === true && re.activeBlockId === blockId && re.mountCount === mountCount) {
                re.markCommitted(content)
                re.readAsTyped(loaded)
              }
            }, forget)
          }
          earlyPersisted = content
          // Don't return — continue to normal blur logic (unmount, setFocused, etc.)
        }
      }

      // Step 4: Don't unmount while focus stays with the editor: in a
      // portal-tagged overlay (suggestion popup, formatting toolbar, date
      // picker, …), in the wrapper (an image's collapse toggle, the toolbar),
      // or while such an overlay shows.
      if (focusStaysInEditor(wrapper, related)) {
        logger.debug('EditorBlur', 'blur prevented — focus stays with the editor', { blockId })
        return
      }

      // Another window took the focus (WebView2 and Android's WebView blur the editor then,
      // WebKit does not): the user has not left the block, and the browser gives it the
      // focus back with the window.
      if (!document.hasFocus()) {
        if (earlyPersisted === null) void flushActiveDraft()
        return
      }

      // Step 5: Unmount -> save or split -> discard draft -> clear focus.
      // `loaded` was read above, before `unmount()` resets it: the flush
      // classifies the edit against it.
      //
      // A mouse press keeps the block in edit mode until it ends:
      // leaving it now swaps the editor for the static block before the
      // release, so anything that moves under the pointer takes the click.
      // `unmount()` would empty the doc on screen, so the save reads it live,
      // compared as `unmount()` compares it (`computeLeaveDelta`). It then
      // rebases both baselines, and the deferred unmount finds nothing new.
      const re = rovingEditorRef.current
      // Read before `unmount()` and `markCommitted` replace it.
      const base = re.storedMarkdown
      const keptEditor = primaryPressDown ? re.editor : null
      let changed: string | null
      if (keptEditor) {
        const doc = keptEditor.getJSON() as DocNode
        const delta = computeLeaveDelta(re.storedMarkdown, loaded, doc)
        changed = textToSave(delta.changed ? delta.newMarkdown : null, base, blockId, pageStore)
        if (changed !== null) re.markCommitted(changed)
      } else {
        changed = textToSave(re.unmount(), base, blockId, pageStore)
      }
      // Capture the save's settlement so the draft discard can gate its
      // deleteDraft on the write actually committing (`edit` resolves false on
      // failure — it never rejects): a failed save's draft row must stay.
      //
      // The classification itself (split → checkbox → inline properties →
      // plain edit) is the SHARED chain (`runUnmountFlush`) also used
      // by `useBlockFlush` and `persistUnmount`, so a block's content is
      // folded/split/stripped identically regardless of which of the three
      // unmount triggers fired. `flushSync` wraps every text write, the
      // checkbox/property branches' first (stripped) write included, and
      // `dedupe` skips any write byte-identical to what Step 3 already
      // early-persisted.
      let saveOutcome: Promise<boolean | void> | undefined
      if (changed !== null) {
        const result = runUnmountFlush({
          blockId,
          loaded,
          changed,
          base,
          edit,
          splitBlock,
          rootParentId,
          pageStore,
          invokeSync: drawSave(related),
          dedupe:
            earlyPersisted !== null
              ? { content: earlyPersisted, outcome: earlyPersistOutcome }
              : undefined,
        })
        if (result.outcome) saveOutcome = result.outcome
      }
      // Always discard draft on blur — even when content is unchanged, a
      // stale draft from a previous autosave cycle may exist in the database.
      // The row deletion itself is deferred inside discardDraft until
      // `saveOutcome` resolves successfully (when one exists).
      discardDraft(saveOutcome)
      logger.debug('editor', 'blur', { blockId })
      if (keptEditor) {
        // The hold ends with the press, or as soon as focus leaves this block:
        // whatever moved it owns the focus from then on, even if it gives it
        // back to this block with a new editor (a cancelled drag).
        const endHold = (pressEnded: boolean) => {
          stopWatchingFocus()
          if (pendingSwapRef.current !== swap) return
          pendingSwapRef.current = null
          // Its edit was saved on the blur.
          if (rovingEditorRef.current.activeBlockId === blockId) rovingEditorRef.current.unmount()
          if (pressEnded) setFocused(null)
        }
        const swap = () => endHold(true)
        const stopWatchingFocus = useBlockStore.subscribe((state) => {
          if (state.focusedBlockId !== blockId) endHold(false)
        })
        pendingSwapRef.current = swap
        afterPress(swap)
        return
      }
      setFocused(null)
    },
    [blockId, edit, splitBlock, setFocused, discardDraft, rootParentId, pageStore],
  )
  const handleBlur = useCallback(
    (e: React.FocusEvent) =>
      leave(e.currentTarget as HTMLElement, e.relatedTarget as Element | null),
    [leave],
  )

  return { handleBlur, leave }
}
