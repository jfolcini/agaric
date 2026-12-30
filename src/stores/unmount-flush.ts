/**
 * The shared post-`unmount()` decision chain: a split, else the task
 * marker, inline properties and tags written as text that the edit typed, all
 * committed on one leave as page mode does, else a plain edit. Every
 * unmount-triggered save (`useEditorBlur`, EditableBlock's `persistUnmount`,
 * `useBlockFlush`) goes through it, so one user action cannot fold a marker on
 * one path and save it verbatim on another.
 *
 * The chain acts only on what the edit added: each branch compares
 * `changed` with `loaded`, the content the editor mounted with (or last
 * committed). A block loaded with several paragraphs, a `key:: value` line or
 * a task marker (from Source, import or paste) keeps them after a typo fix;
 * the same shapes typed in are split, extracted or folded. Tags written as text
 * are the exception: import, paste and Source read every `#name` as a tag, so
 * the flush does too. `classifyUnmountFlush` is the decision alone, shared with
 * the debounced commit, which must skip exactly the edits this chain would not
 * save as a plain edit.
 *
 * Caller hooks: `invokeSync` wraps the synchronous split and edit calls (the
 * blur path's `flushSync`), the other branches' first text write included.
 * `onWillSplit` fires just before `splitBlock`, to capture state before the
 * split lands. `dedupe` skips a text write byte-identical to one already issued;
 * the other branches always run, as their processing has not happened
 * on the early raw copy.
 */

import { shouldSplitOnBlur } from '@/editor/content-delta'
import { parse } from '@/editor/markdown-parse'
import { processCheckboxSyntax } from '@/lib/block-utils'
import {
  type InlinePropertyLine,
  isInlinePropertyKey,
  parseInlineProperties,
  stripPropertyLines,
} from '@/lib/inline-property-parse'
import { scanNameTokens, type TagToken } from '@/lib/name-tokens'
import type { TodoState } from '@/lib/task-states'
import { unsavedEdit } from '@/lib/unsaved-edits'
import {
  bumpFlushSeq,
  commitCheckboxState,
  commitInlineProperties,
  commitTypedTags,
  type PageBlockStoreLike,
  readFlushSeq,
} from '@/stores/inline-property-commit'
import { trackPageFlush } from '@/stores/page-blocks'
import type { PageBlockState } from '@/stores/page-blocks-types'
import { useSpaceStore } from '@/stores/space'

// Saves that land only once an IPC answers (the split, checkbox and property
// branches, a paste into the block), by block id. Until then a
// new block can be blank with its task state or property not yet stored, so
// the empty-block cleanup awaits this (`settlePendingSaves`) rather than
// delete under the commit.
const pendingSaves = new Map<string, Promise<unknown>>()

/** Register `outcome` as a save of `blockId` that lands only once an IPC answers. */
export function trackPendingSave<T>(blockId: string, outcome: Promise<T>): Promise<T> {
  pendingSaves.set(blockId, outcome)
  // By identity, so a newer save that replaced this entry is kept.
  const settled = () => {
    if (pendingSaves.get(blockId) === outcome) pendingSaves.delete(blockId)
  }
  void outcome.then(settled, settled)
  return outcome
}

/** Resolves once no save of `blockId` that lands only once an IPC answers is in flight. */
export async function settlePendingSaves(blockId: string): Promise<void> {
  for (let pending = pendingSaves.get(blockId); pending; pending = pendingSaves.get(blockId)) {
    await pending
  }
}

export type UnmountFlushResult =
  | { kind: 'split' | 'edit'; outcome: Promise<boolean> | void }
  | { kind: 'checkbox' | 'property' | 'tag'; outcome: Promise<boolean> }

/** The first of split, task marker, property line and tag the edit introduced, else a plain edit. */
export type UnmountFlushClassification =
  | { kind: 'split' | 'property' | 'tag' | 'edit' }
  | { kind: 'checkbox'; cleanContent: string; todoState: TodoState }

/** The `key:: value` lines of `changed` whose key `loaded` did not already carry. */
export function addedInlineProperties(loaded: string, changed: string): InlinePropertyLine[] {
  const added = parseInlineProperties(changed)
  if (added.length === 0) return added
  const loadedKeys = new Set(parseInlineProperties(loaded).map((prop) => prop.key))
  return added.filter((prop) => !loadedKeys.has(prop.key))
}

/**
 * What the flush does with `changed`, given the block was loaded as `loaded`:
 * the first branch whose shape the edit introduced, else a plain edit. The
 * flush commits that shape and every later one the edit also typed.
 */
export function classifyUnmountFlush(loaded: string, changed: string): UnmountFlushClassification {
  if (shouldSplitOnBlur(changed, loaded)) return { kind: 'split' }
  const { cleanContent, todoState } = processCheckboxSyntax(changed)
  if (todoState && !processCheckboxSyntax(loaded).todoState) {
    return { kind: 'checkbox', cleanContent, todoState }
  }
  if (addedInlineProperties(loaded, changed).length > 0) return { kind: 'property' }
  if (tagsWrittenAsText(changed).length > 0) return { kind: 'tag' }
  return { kind: 'edit' }
}

/**
 * The `#name` and `#[[name]]` tokens `content` holds as text, which import,
 * paste and Source read as tags; none when it holds a code block, which they
 * never read for names.
 */
export function tagsWrittenAsText(content: string): TagToken[] {
  const tags = scanNameTokens(content).filter((token): token is TagToken => token.kind === 'tag')
  if (tags.length === 0) return tags
  return parse(content).content?.some((node) => node.type === 'codeBlock') ? [] : tags
}

/**
 * What leaving a block saves: `changed`, the editor's text where it differs from its baseline
 * `base`. With a save of another text unanswered or failed the baseline has not moved, so text put
 * back to `base` reads as unchanged, and is saved over that one.
 */
export function textToSave(
  changed: string | null,
  base: string,
  blockId: string,
  pageStore: { getState: () => Pick<PageBlockState, 'blocksById' | 'editInFlight'> } | undefined,
): string | null {
  if (changed !== null || !pageStore) return changed
  const { blocksById, editInFlight } = pageStore.getState()
  if (!editInFlight(blockId) && unsavedEdit(blockId) === undefined) return null
  return (blocksById.get(blockId)?.content ?? base) === base ? null : base
}

export interface UnmountFlushDeps {
  blockId: string
  /** The content the editor mounted with, or last committed; read before `unmount()` resets it. */
  loaded: string
  /** The unmounted content; callers check `unmount()` did not return null. */
  changed: string
  /**
   * The editor's `storedMarkdown`, read before `unmount()` resets it: the
   * writes are rebased from it when the block holds another text by then.
   */
  base: string
  edit: (
    blockId: string,
    content: string,
    options?: { baseText?: string },
  ) => Promise<boolean> | void
  splitBlock: (
    blockId: string,
    content: string,
    options?: { baseText?: string },
  ) => Promise<boolean> | void
  rootParentId: string | null
  /** Needed only for the checkbox branch's optimistic write. */
  pageStore?: PageBlockStoreLike | undefined
  /** Wraps each branch's synchronous store call. Default: plain call. */
  invokeSync?: <T>(fn: () => T) => T
  /** Fires just before `splitBlock` in the split branch. */
  onWillSplit?: () => void
  /** Skips the first text write when it matches. */
  dedupe?: { content: string; outcome: Promise<boolean> | void } | undefined
}

export function runUnmountFlush(deps: UnmountFlushDeps): UnmountFlushResult {
  const {
    blockId,
    loaded,
    changed,
    base,
    edit,
    splitBlock,
    invokeSync = (fn) => fn(),
    onWillSplit,
    dedupe,
  } = deps

  const classified = classifyUnmountFlush(loaded, changed)

  // 1. Split: the blocks the edit added win; a marker or property line in one
  //    of them is folded when that block is next flushed.
  if (classified.kind === 'split') {
    bumpFlushSeq(blockId)
    onWillSplit?.()
    const outcome = invokeSync(() => splitBlock(blockId, changed, { baseText: base }))
    if (outcome) {
      // A new block stays blank in the store until the split has made the blocks after it.
      void trackPendingSave(blockId, outcome)
      if (deps.rootParentId !== null) trackPageFlush(deps.rootParentId, outcome)
    }
    return { kind: 'split', outcome }
  }

  // 2–4. The marker, then property lines, then tags, each on the text the one
  //      before wrote, as page mode's leave does.
  if (classified.kind !== 'edit') {
    const mySeq = bumpFlushSeq(blockId)
    const typed = commitTyped(deps, classified, mySeq, invokeSync)
    // The marker and property commits land only once their IPCs answer.
    const outcome = classified.kind === 'tag' ? typed : trackPendingSave(blockId, typed)
    if (deps.rootParentId !== null) trackPageFlush(deps.rootParentId, outcome)
    return { kind: classified.kind, outcome }
  }

  // 5. Plain edit, unless the blur's early persist of a blank block already wrote it.
  let outcome: Promise<boolean> | void
  if (dedupe && dedupe.content === changed) {
    outcome = dedupe.outcome
  } else {
    bumpFlushSeq(blockId)
    outcome = invokeSync(() => edit(blockId, changed, { baseText: base }))
  }
  if (outcome && deps.rootParentId !== null) trackPageFlush(deps.rootParentId, outcome)
  return { kind: 'edit', outcome }
}

/**
 * Commit the task marker, `key:: value` lines and tags the edit typed, in that
 * order, each on the text the one before wrote. The text they produce when
 * every write succeeds is written first, before their IPCs: the page store,
 * an editor reopened on the block and a newer save then start from it, and a
 * run that newer save supersedes has already written it. A line under a name
 * beyond a to z stays in it: the space may not have that name, and then the
 * line is text. A step whose write fails writes its text back; tags wait for saved text. Stops once a
 * newer save started. Resolves `false` only when the last text write failed.
 */
async function commitTyped(
  deps: UnmountFlushDeps,
  classified: UnmountFlushClassification,
  mySeq: number,
  invokeSync: <T>(fn: () => T) => T,
): Promise<boolean> {
  const { blockId, loaded, changed, base, edit, pageStore, rootParentId, dedupe } = deps
  // The user can switch spaces while a step saves.
  const spaceId = useSpaceStore.getState().currentSpaceId
  const folded = classified.kind === 'checkbox' ? classified.cleanContent : changed
  const added = addedInlineProperties(loaded, folded).filter(({ key }) => isInlinePropertyKey(key))
  let content = stripPropertyLines(folded, new Set(added.map((prop) => prop.lineIndex)))
  let lastWrite =
    dedupe?.content === content
      ? dedupe.outcome
      : invokeSync(() => edit(blockId, content, { baseText: base }))
  // The text each step writes is the next step's; the same text twice is one write.
  const write = (id: string, next: string): Promise<boolean> | void => {
    if (next === content) return lastWrite
    lastWrite = edit(id, next, { baseText: content })
    content = next
    return lastWrite
  }
  const current = () => readFlushSeq(blockId) === mySeq
  let ok = true
  // The text the property step reads: the marker folded once the state is set.
  let typed = changed
  if (classified.kind === 'checkbox') {
    ok = await commitCheckboxState({
      blockId,
      content: changed,
      cleanContent: folded,
      todoState: classified.todoState,
      mySeq,
      // The folded text is already written, its property lines stripped.
      edit: (id, next) => {
        typed = next
        return next === folded ? lastWrite : write(id, next)
      },
      pageStore,
      rootParentId,
    })
    if (!current()) return true
  }
  const inlineProps = addedInlineProperties(loaded, typed)
  if (inlineProps.length > 0) {
    ok = await commitInlineProperties({
      blockId,
      content: typed,
      inlineProps,
      mySeq,
      edit: write,
      pageStore,
      rootParentId,
      spaceId,
    })
    if (!current()) return true
  }
  const tags = tagsWrittenAsText(content)
  if (tags.length === 0) return ok
  return commitTypedTags({
    blockId,
    content,
    tags,
    textSaved: lastWrite,
    mySeq,
    edit: write,
    spaceId,
  })
}
