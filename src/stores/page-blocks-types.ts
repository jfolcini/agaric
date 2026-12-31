/**
 * Types for the per-page block store, apart so the core, the reducers and the
 * move core can share `PageBlockState` without an import cycle.
 */

import type {
  BlockRow,
  OpRef,
  PageSourceReport,
  PasteInput,
  PasteSplice,
  WithOps,
} from '@/lib/bindings'
import type { FlatBlock } from '@/lib/tree-utils'

export type { FlatBlock }

/**
 * Options for `PageBlockState.remove`. `undoable: false` marks housekeeping
 * the user did not ask for (the leaked-empty-block cleanup): the delete
 * still appends its op, syncs and lands in Trash, but the undo store is not
 * told, so it neither takes the next Ctrl+Z nor drops a pending Ctrl+Y. Trash
 * is its recovery. A block made in this session goes by undoing what made it
 * instead, and its steps leave the undo store. Every user-initiated delete keeps
 * the default.
 */
export interface DeleteBlockOptions {
  /** Default `true`; `false` is housekeeping. */
  undoable?: boolean
  /**
   * The ops that made the block, which are undone instead of a delete: a Ctrl+Z with nothing else
   * to undo takes the newest op of the visit, and would bring back a block a delete took.
   */
  madeBy?: OpRef[] | undefined
}

/**
 * What `PageBlockState.removeMany` did. `failed` holds the roots it did not
 * delete: the chunk the backend refused and every chunk after it.
 * `affectedPageIds` (the pages the cascade took) and `opRefs` come from the
 * chunks that committed.
 */
export interface RemoveManyResult {
  failed: string[]
  affectedPageIds: string[]
  opRefs: OpRef[]
}

/** What the resolve path needs to heal or roll back a provisional move. */
export interface ProvisionalMoveHandle {
  /** The moved block's id. */
  blockId: string
  /** `blocks`/`blocksById` before the splice: the exact rollback target. */
  prevBlocks: FlatBlock[]
  prevById: Map<string, FlatBlock>
  /** The `blocks` the splice produced, for the reference-equality checks. */
  provBlocks: FlatBlock[]
  /** The moved block's flat index and parent after the splice. */
  provIndex: number
  provParent: string | null
}

/** A page after a structural write. */
export interface SplicedBlocks {
  blocks: FlatBlock[]
}

/**
 * One write of `PageBlockState.optimisticWrite`: what shows before the command
 * answers, the command, and what follows its answer.
 *
 * `patch` sets fields of the block; a refused command puts back what they
 * replaced while the block still holds them. `splice` rearranges the page; a
 * refused command puts the page back whole if nothing else wrote it since,
 * and reloads it otherwise. With neither, nothing shows before the answer.
 */
export type OptimisticWrite<Answer, Result> = {
  /** The command. A rejection rolls the write back, then runs `failed`. */
  send: () => Promise<Answer>
  /** After the rollback: what to tell the user, and the write's result. */
  failed: (err: unknown) => Result | Promise<Result>
} & (
  | {
      patch?: Partial<FlatBlock>
      /** After the answer, with loads released: it may load. */
      commit: (answer: Answer) => Result | Promise<Result>
    }
  | {
      splice: (state: PageBlockState) => SplicedBlocks
      commit: (answer: Answer, spliced: ProvisionalMoveHandle) => Result | Promise<Result>
    }
)

export interface PageBlockState {
  /** Ordered flat-tree of blocks for this page (depth-annotated). */
  blocks: FlatBlock[]
  /**
   * Id index over `blocks`, which stays the truth for order. Every write that
   * changes the array writes a new Map, so selector subscribers fire.
   */
  blocksById: Map<string, FlatBlock>
  /** The root parent ID for this page. */
  rootParentId: string | null
  loading: boolean
  /** The last load failed with no blocks held: the page is not known to be empty. */
  loadFailed: boolean
  /**
   * Loads that brought a snapshot in (failed or superseded ones do not count).
   * A reload keeps rows mounted, so what the tree reads beside the
   * blocks, their properties, is re-read when this moves.
   */
  completedLoads: number

  /**
   * The true descendant count when the backend truncated the page at
   * `PAGE_SUBTREE_MAX_BLOCKS`, else `null`. The cap orders by a flat
   * (position, id) key, so a child whose parent row was cut is dropped from
   * `blocks`; this is the only honest signal of that loss.
   */
  truncatedTotal: number | null

  /**
   * The focused block a reload kept at its pre-reload text, because the fresh
   * text differed while its editor held uncommitted text, with
   * the text kept. Leaving it without typing reloads it.
   */
  staleFocusedBlock: { id: string; content: FlatBlock['content'] } | null

  /**
   * The page's empty first block while BlockTree is creating it, resolving to
   * its id once it is in the store, or to `null` if it never got there. An
   * "Add block" meanwhile takes that block instead of adding a second.
   */
  seeding: Promise<string | null> | null

  /** `state.blocksById.get(id)`. */
  getBlockById: (id: string) => FlatBlock | undefined

  /**
   * Make `load()` wait until the returned function is called, for a write
   * `optimisticWrite` does not fit (a row appended once its create answers, a
   * bulk write) while its command is in flight: a snapshot read before the
   * command commits would lack or revert it, and a load that began before
   * this call reads again.
   */
  holdLoads: () => () => void

  /**
   * An optimistic write to block `blockId`. Writes to one block run one at a
   * time, and `plan` runs when its turn comes, on the state the write
   * before it left: it returns the write, or `{ skip }` with the result when
   * there is nothing to send. Loads wait from the write until its command
   * answers.
   */
  optimisticWrite: <Answer, Result>(
    blockId: string,
    plan: (state: PageBlockState) => OptimisticWrite<Answer, Result> | { skip: Result },
  ) => Promise<Result>

  /** Load the full block subtree from the backend. */
  load: () => Promise<void>

  /**
   * Create a block below `afterBlockId`, after the blocks under it, or with
   * `firstChild` first among them; resolves its id, or `null` on failure.
   * The row is in the store when the call returns, so a caller that passes
   * `blockId` can focus it before the create answers.
   */
  createBelow: (
    afterBlockId: string,
    content?: string,
    blockId?: string,
    firstChild?: boolean,
  ) => Promise<string | null>
  /** Create an empty block `blockId` right above `beforeBlockId`, as `createBelow` does below. */
  createAbove: (beforeBlockId: string, blockId: string) => Promise<string | null>
  /**
   * Edit a block's content; `false` when the write failed and was told. The
   * text of a failed write stays in the block as not saved (`unsaved-edits`),
   * as typed text must; `revertOnFailure` puts the block's text back instead,
   * for a change that is no one's typing. `merge: false` makes the edit
   * an undo entry of its own, as a paste is, instead of joining the block's
   * typing session. `undoGroup` joins the edit to the entry of earlier edits
   * with the same key, whatever block they changed (a replace-all); with
   * `merge: false` it starts that entry. `baseText` is the text an editor
   * started from: when the block holds another text by then (a peer's edit the
   * editor never showed), the backend replays the editor's change on it, and
   * the store takes the text it wrote. An edit sent while a save of the block is
   * unanswered goes out after the answer, replayed from that save's text if it
   * was stored.
   */
  edit: (
    blockId: string,
    content: string,
    options?: {
      merge?: boolean
      undoGroup?: string
      baseText?: string | undefined
      revertOnFailure?: boolean
    },
  ) => Promise<boolean>
  /**
   * Show `content` in the block and write it after the block's unanswered
   * saves. `baseText` as for `edit`. Rejects when the write failed, leaving the
   * text shown for the caller to take back.
   */
  sendText: (blockId: string, content: string, baseText: string) => Promise<WithOps<BlockRow>>
  /**
   * Resolves once the block's create and every save of its text (`edit`,
   * `sendText`, `splitOff`, or `mergeInto` into it) is answered, a resend after
   * `pool_busy` included: an `edit`'s undo entry is pushed by then.
   */
  whenEditsSettle: (blockId: string) => Promise<void>
  /** Whether a save of `blockId`'s text is still unanswered. */
  editInFlight: (blockId: string) => boolean
  /**
   * Delete a block and its subtree; `options` default to a user-initiated delete.
   * The ops it took: none when it failed, which it says, or when the block was already gone.
   */
  remove: (blockId: string, options?: DeleteBlockOptions) => Promise<OpRef[]>
  /**
   * Delete the selection roots `ids` and their subtrees, in chunks of the
   * backend's id cap sent one after another, stopping at the first refused
   * chunk. Only committed chunks leave the store, each its own undo entry, so
   * one Ctrl+Z stays within what `undo_ops` takes. A block nested in another
   * listed block must not be listed (`computeSelectionRoots`). Shows no toast:
   * the caller says what failed. `name` names the step for an undo's message, and
   * keeps it apart from what was done just before.
   */
  removeMany: (ids: readonly string[], name?: string) => Promise<RemoveManyResult>

  /**
   * Split `markdown` with newlines into blocks: the first line edits the
   * original, the rest are created below. `true` only when the plan fully
   * committed (a noop included), so the blur path can gate its draft discard.
   * `baseText` as for `edit`.
   */
  splitBlock: (
    blockId: string,
    markdown: string,
    options?: { baseText?: string },
  ) => Promise<boolean>

  /**
   * Enter inside a block's text, as one `split_block` command and one undo
   * entry: `blockId` keeps `before` and `newId` is created below it holding
   * `after`. Both are in the store when the call returns, and a write naming
   * either waits for the command. `baseText` as for `edit`. `false` when the
   * command failed: the store is as it was and the failure is toasted.
   */
  splitOff: (
    blockId: string,
    before: string,
    after: string,
    newId: string,
    options?: { baseText?: string },
  ) => Promise<boolean>

  /**
   * Merge `blockId` into `intoId`, as one `merge_blocks` command and one undo
   * entry: `intoId` takes `mergedText` and the children of `blockId`, which is
   * deleted. The store shows it when the call returns, and an edit of `intoId`
   * waits for the command. `baseText` is `intoId`'s text as the caller knew
   * it, as for `edit`. `false` when the command failed, as for `splitOff`.
   */
  mergeInto: (
    blockId: string,
    intoId: string,
    mergedText: string,
    options?: { baseText?: string },
  ) => Promise<boolean>

  /**
   * Move a block to sibling slot `newIndex` (0 = first) under the same parent,
   * splicing locally without a `load()`. `false` when the move failed (toasted,
   * rolled back) or the block is not loaded.
   */
  reorder: (blockId: string, newIndex: number) => Promise<boolean>

  /**
   * Move a block under a new parent at sibling slot `newIndex`, splicing
   * optimistically when the target is loaded and outside its subtree, else
   * reloading. `false` when the move failed (toasted, rolled back).
   */
  moveToParent: (blockId: string, newParentId: string | null, newIndex: number) => Promise<boolean>

  /**
   * Move the selection roots `ids` under `newParentId`, landing contiguously
   * from slot `newIndex` in their document order, in one `move_blocks_batch`
   * transaction. A block nested in another moved block must not
   * be listed (`computeSelectionRoots`); it travels with its ancestor. `false`
   * when the batch failed (toasted, nothing moved).
   */
  moveBlocks: (ids: string[], newParentId: string | null, newIndex: number) => Promise<boolean>

  /**
   * Make a block the last child of its previous sibling. `true` when the move
   * committed, `false` on a no-op or a failure (toasted), so callers announce
   * accurately.
   */
  indent: (blockId: string) => Promise<boolean>
  /** Move a block up one level, after its parent. Success as for `indent`. */
  dedent: (blockId: string) => Promise<boolean>

  /** Move a block up among its siblings, or out before its parent as the first child. Success as for `indent`. */
  moveUp: (blockId: string) => Promise<boolean>
  /** Move a block down among its siblings, or out after its parent as the last child. Success as for `indent`. */
  moveDown: (blockId: string) => Promise<boolean>

  /**
   * Paste clipboard text (an HTML paste's as Document text) after
   * `anchorBlockId`, as one `paste_blocks` command and one undo entry, then
   * reload. Resolves the pasted content ids in document order,
   * empty when the anchor is not on this page or the command failed (toasted).
   *
   * With a `splice` the paste is made at the caret in the anchor's text, and
   * the backend decides where the blocks go. An anchor that became the first
   * pasted block is the first id; any other is none of them.
   *
   * `onPasted` runs before the reload, with the paste's undo entry pushed and
   * the anchor's new text, or `null` when the paste left it as it was.
   */
  pasteBlocks: (
    anchorBlockId: string,
    input: PasteInput,
    splice?: PasteSplice,
    onPasted?: (content: string | null) => void,
  ) => Promise<string[]>

  /**
   * Copy `blockId` and its subtree right after it, as one `duplicate_block`
   * command and one undo entry, then reload. A block not on this page is a
   * no-op; a failure toasts.
   */
  duplicateBlock: (blockId: string) => Promise<void>

  /**
   * Save the page edited as its source, as one `apply_page_source` command and
   * one undo entry, then reload. `source` is the buffer in the Document
   * dialect, `lineIds` the block id each line carries, `baseSource` the
   * `get_page_buffer` source it was loaded from; `merge` folds in what changed
   * since instead of refusing a stale base. Rejects with the backend's error
   * untouched (no toast), so the caller can tell `RequiresRefresh` from a
   * buffer it must fix.
   */
  applyPageSource: (
    source: string,
    baseSource: string,
    merge: boolean,
    lineIds: Array<string | null>,
  ) => Promise<PageSourceReport>

  /**
   * Append a backend-returned row at depth 0 without re-fetching the page. No
   * IPC and no undo notification: the calling create path owns both.
   */
  appendBlock: (row: BlockRow) => void
}
