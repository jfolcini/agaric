/**
 * Cut and paste of a block selection. Copy is
 * `use-block-tree-keyboard-shortcuts.ts`; a paste in a block's editor is
 * `html-paste.ts` and `paste-into-block.ts`.
 *
 * Every mounted tree (journal week and stream) runs these listeners over the
 * one GLOBAL selection, so only the tree that owns the last selected id acts: a
 * cut takes the whole selection across every mounted page, and a paste lands
 * once, below the selection's last block. With nothing selected, a paste on the
 * one page shown goes below its last block. With a block being edited both keys
 * are the editor's.
 *
 * The clipboard plugin reads text alone, so a paste takes the web view's own
 * `paste` event, which carries the HTML too. Where the key brings none (a web
 * view that pastes only into an editor, a rebound shortcut) and from a menu,
 * the clipboard is read instead. Over highlighted text a paste takes the same ways, and replaces it
 * (`BlockCopy.pasteOver`).
 */

import { useEffect } from 'react'
import type { StoreApi } from 'zustand'

import { reportCopyFailed, selectionByPage } from '@/components/block-tree/copy-blocks'
import type { BlockCopy } from '@/components/block-tree/use-block-copy'
import { processFileAttachments } from '@/components/editor/EditableBlock'
import { parseUsableHtmlBody } from '@/editor/clipboard-html'
import { pastedFiles, pastedInput, takePictures } from '@/editor/pasted-input'
import { offerUndo } from '@/hooks/undo-message'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { lastCopied, readText } from '@/lib/clipboard'
import { copyInFlight, holdPastesUntil } from '@/lib/copy-in-flight'
import { filesOnClipboard, isReadingPaste } from '@/lib/gtk-clipboard'
import { t } from '@/lib/i18n'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isWebKitGtk } from '@/lib/platform'
import { isOverlayOpen, isPageCovered } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'
import { latestUndoEntry, type UndoStackEntry } from '@/stores/undo'

/** Long enough for a web view that sends the key round by its menu to bring its `paste`. */
const PASTE_EVENT_WAIT_MS = 100

interface ClipboardContent {
  html: string
  plain: string
  files: File[]
}

const isEmpty = ({ html, plain, files }: ClipboardContent): boolean =>
  html === '' && plain === '' && files.length === 0

/**
 * The clipboard's HTML and text, or a picture, or its text alone where the web view gives no more.
 * Rejects where that leaves nothing: the plugin has one answer for an empty clipboard and a picture.
 */
export async function readClipboard(): Promise<ClipboardContent> {
  let refused = false
  try {
    const items = await navigator.clipboard.read()
    const read = async (type: string): Promise<string> => {
      const item = items.find((candidate) => candidate.types.includes(type))
      return item === undefined ? '' : (await item.getType(type)).text()
    }
    const [html, plain] = await Promise.all([read('text/html'), read('text/plain')])
    // As `pastedFiles` has it: the text of a program that puts a picture beside it is what is pasted.
    for (const item of parseUsableHtmlBody(html) === null ? items : []) {
      const type = item.types.find((candidate) => candidate.startsWith('image/'))
      if (type === undefined) continue
      const name = `image.${type.slice('image/'.length)}`
      return { html, plain, files: [new File([await item.getType(type)], name, { type })] }
    }
    if (html !== '' || plain !== '') return { html, plain, files: [] }
  } catch (err) {
    logger.debug('block-clipboard', 'clipboard.read unavailable; reading text', { err })
    refused = true
  }
  const text = readText()
  // Even where the text is refused: `xclip` answers for it with the picture it holds.
  const files = await filesOnClipboard(await text.catch(() => ''))
  if (files !== null) return { html: '', plain: '', files }
  const plain = await text
  const copied = lastCopied()
  // A copy of ours, its HTML with it, so that it pastes as the blocks it holds.
  if (copied !== null && copied.html !== '' && plain === copied.documentText) {
    return { html: copied.html, plain: copied.text, files: [] }
  }
  // On Linux the backend has said that there is no picture.
  if (plain === '' && refused && !isWebKitGtk()) throw new Error('clipboard.read refused')
  return { html: '', plain, files: [] }
}

/** Bring `ids` into view, the first of them last, so that one shows if not all fit. */
function scrollToPasted(ids: readonly string[]): void {
  requestAnimationFrame(() => {
    for (const id of [ids.at(-1), ids[0]]) {
      document.querySelector(`[data-block-id="${id}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  })
}

/** Take back the paste that left `entry`, if it is still the page's latest undo entry. */
async function undoPaste(pageId: string, entry: UndoStackEntry): Promise<void> {
  if (latestUndoEntry(pageId) === entry) await performPageUndo(pageId)
  else notify(t('block.pasteUndoStale'))
}

/**
 * Paste `clipboard` below `anchorId`, or in its place if it is empty, and select what it made. Its
 * files, and the pictures its HTML holds, are attached to the last block of it.
 */
async function pasteBelow(anchorId: string, clipboard: ClipboardContent): Promise<void> {
  // The rest of a clipboard with files only describes them (`pastedFiles`).
  const hasFiles = clipboard.files.length > 0
  const taken = hasFiles ? null : takePictures(clipboard.html, clipboard.plain)
  const files = taken?.pictures ?? clipboard.files
  const input = taken && (await pastedInput(taken.html, taken.plain))
  if (input === null && files.length === 0) return
  let store: StoreApi<PageBlockState> | undefined
  forEachPageStore((_pageId, candidate) => {
    if (storeOwnsBlock(candidate, anchorId)) store = candidate
  })
  if (store === undefined) return
  const editing = useBlockStore.getState().focusedBlockId
  await flushActiveDraft()
  const { blocksById, createBelow, pasteBlocks, rootParentId: pageId } = store.getState()
  const isBlank = blocksById.get(anchorId)?.content === ''
  let entry: UndoStackEntry | undefined
  let ids: string[]
  if (input === null) {
    const id = isBlank ? anchorId : await createBelow(anchorId)
    ids = id === null ? [] : [id]
  } else {
    const splice = isBlank ? { before: '', after: '' } : undefined
    ids = await pasteBlocks(anchorId, input, splice, () => {
      // Not after the reload, which waits for other writes: their entries land on the paste's.
      if (pageId !== null) entry = latestUndoEntry(pageId)
    })
  }
  const last = ids.at(-1)
  if (last === undefined) return
  await processFileAttachments(files, pageId, last, t, { editor: null, activeBlockId: null })
  // Attached files are steps of their own, on top of the paste's.
  if (pageId !== null && entry !== undefined && files.length === 0) {
    const pasted = entry
    offerUndo(t('block.pastedBlocks', { count: ids.length }), pasted.refs ?? [], () => {
      void undoPaste(pageId, pasted)
    })
  }
  // Not over a block the user went on to edit meanwhile.
  if (useBlockStore.getState().focusedBlockId !== editing) return
  useBlockStore.getState().setSelected(ids)
  scrollToPasted(ids)
}

export function reportPasteFailure(err: unknown): void {
  // `pasteBlocks` toasts its own failures; this is the clipboard's.
  logger.warn('block-clipboard', 'paste failed', undefined, err)
  notify.error(t('error.pasteBlocksFailed'))
}

/** Paste what the clipboard holds below `anchorId`, and select it. */
export async function pasteFromClipboard(anchorId: string): Promise<void> {
  try {
    await copyInFlight()
    await pasteBelow(anchorId, await readClipboard())
  } catch (err) {
    reportPasteFailure(err)
  }
}

/** `clipboard`, for an editor's paste. */
function asDataTransfer({ html, plain, files }: ClipboardContent): DataTransfer {
  const data = new DataTransfer()
  if (html !== '') data.setData('text/html', html)
  if (plain !== '') data.setData('text/plain', plain)
  for (const file of files) data.items.add(file)
  return data
}

/** The trees mounted: a paste with nothing selected needs one page to go on. */
let mountedTrees = 0

/** `rootId`: the page, or the block it is zoomed into, whose last block takes a paste with nothing selected. */
export function useBlockPaste(
  pageStore: StoreApi<PageBlockState>,
  rootId: string | null,
  copy: BlockCopy['copy'],
  pasteOver: BlockCopy['pasteOver'],
): void {
  useEffect(() => {
    mountedTrees += 1
    return () => {
      mountedTrees -= 1
    }
  }, [])
  useEffect(() => {
    /**
     * The selection, if this tree's page holds its last block, empty if nothing is selected and this
     * is the one page; null too where `event` is a field's or a window's, or then a menu's.
     */
    const ownSelection = (event: Event): string[] | null => {
      const { focusedBlockId, selectedBlockIds } = useBlockStore.getState()
      if (focusedBlockId !== null || isEditableTarget(event.target) || isPageCovered()) return null
      if (selectedBlockIds.length === 0 && mountedTrees === 1 && !isOverlayOpen()) return []
      return storeOwnsBlock(pageStore, selectedBlockIds.at(-1) ?? null) ? selectedBlockIds : null
    }
    const anchorOf = (selected: readonly string[]): string | undefined =>
      selected.length === 0
        ? pageStore.getState().blocks.findLast((block) => block.parent_id === rootId)?.id
        : (selectionByPage(pageStore, selected).at(-1)?.roots.at(-1) ?? selected.at(-1))

    let readInstead: ReturnType<typeof setTimeout> | undefined
    const readUnlessPasted = (paste: () => Promise<void>): void => {
      clearTimeout(readInstead)
      readInstead = setTimeout(() => {
        if (!isReadingPaste()) void paste().catch(reportPasteFailure)
      }, PASTE_EVENT_WAIT_MS)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      const isCut = matchesShortcutBinding(e, 'cutBlocks')
      if (!isCut && !matchesShortcutBinding(e, 'pasteBlocks')) return
      const selected = ownSelection(e)
      if (!isCut && !isPageCovered() && pasteOver(e.target) !== null) {
        readUnlessPasted(async () => {
          await copyInFlight()
          const clipboard = await readClipboard()
          if (isEmpty(clipboard)) return
          await pasteOver(null)?.(asDataTransfer(clipboard))
        })
        return
      }
      if (selected === null) return
      if (isCut) {
        if (selected.length === 0) return
        e.preventDefault()
        // Held down, it would go on to the block this cut selects.
        if (e.repeat) return
        holdPastesUntil(copy(selected, true)).catch(reportCopyFailed)
        return
      }
      readUnlessPasted(async () => {
        await copyInFlight()
        // A cut that was under way has selected another block.
        const { focusedBlockId, selectedBlockIds } = useBlockStore.getState()
        // One of highlighted words has put the caret in a block, whose editor takes this paste.
        if (focusedBlockId !== null) return
        const anchor = anchorOf(selectedBlockIds.length > 0 ? selectedBlockIds : selected)
        if (anchor !== undefined) await pasteFromClipboard(anchor)
      })
    }
    const onPaste = (e: ClipboardEvent): void => {
      const selected = ownSelection(e)
      const clipboard = {
        html: e.clipboardData?.getData('text/html') ?? '',
        plain: e.clipboardData?.getData('text/plain') ?? '',
        files: e.clipboardData === null ? [] : pastedFiles(e.clipboardData),
      }
      if (isEmpty(clipboard)) return
      const over = isPageCovered() ? null : pasteOver(e.target)
      if (over !== null) {
        e.preventDefault()
        if (copyInFlight() !== null) return
        clearTimeout(readInstead)
        void over(asDataTransfer(clipboard)).catch(reportPasteFailure)
        return
      }
      if (selected === null) return
      const anchor = anchorOf(selected)
      if (anchor === undefined) return
      e.preventDefault()
      // Its clipboard is from before the copy: `readInstead` waits for that one.
      if (copyInFlight() !== null) return
      clearTimeout(readInstead)
      void pasteBelow(anchor, clipboard).catch(reportPasteFailure)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('paste', onPaste)
    return () => {
      clearTimeout(readInstead)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('paste', onPaste)
    }
  }, [pageStore, rootId, copy, pasteOver])
}
