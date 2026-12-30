/**
 * useBlockActions — context-backed registry of per-block action callbacks.
 *
 * BlockTree drilled 14 callbacks down through BlockListRenderer →
 * SortableBlockWrapper → SortableBlock and ultimately into
 * BlockGutterControls / BlockInlineControls / BlockContextMenu /
 * EditableBlock. Every layer in that chain just forwarded the same
 * functions verbatim, which made every signature change a multi-file
 * Mechanical edit and obscured what each layer actually used.
 *
 * `BlockActionsProvider` publishes the bag of callbacks once (at the
 * BlockTree boundary). Any descendant in the chain reads what it needs
 * via `useBlockActions()` instead of accepting a long list of props.
 *
 * Outside a provider (e.g. isolated component tests that pass callbacks
 * directly), the hook returns an empty object — consumers fall back to
 * any explicit prop or behave as if no callback was wired up. This keeps
 * existing test fixtures working while letting new code skip the boilerplate.
 */

import type { ReactElement, ReactNode } from 'react'
import { createContext, useContext } from 'react'

import type { TextPoint } from '@/editor/click-caret'
import type { OpenLinkInNewTab } from '@/hooks/useOpenInBackgroundTab'
import type { OpRef } from '@/lib/bindings'
import type { BlockTypeToken } from '@/lib/block-type-convert'
import type { PriorityStep } from '@/lib/priority-levels'
import type { TodoState } from '@/lib/task-states'
import type { SelectionMoveKind } from '@/lib/tree-utils'

/**
 * Per-block action callbacks consumed by SortableBlock's subcomponents.
 *
 * Every entry is optional and explicitly nullable so callers can pass
 * either an omitted key or `undefined` when wiring partial subsets
 * (the codebase runs with `exactOptionalPropertyTypes`). Components
 * that read from this context use truthiness checks
 * (e.g. `actions.onDelete && ...`) to gate UI affordances, matching
 * the pre-context "is the prop set?" behaviour.
 */
export interface BlockActions {
  onNavigate?: ((id: string) => void) | undefined
  /** Open a `[[link]]` or `((ref))` target's page in a background tab; unset on mobile. */
  onOpenLinkInNewTab?: OpenLinkInNewTab | undefined
  /** In a tree, resolves to the ops it took: none when it failed and said so. */
  onDelete?: ((blockId: string) => void | Promise<void | OpRef[]>) | undefined
  onIndent?: ((blockId: string) => void | Promise<void>) | undefined
  onDedent?: ((blockId: string) => void | Promise<void>) | undefined
  onMoveUp?: ((blockId: string) => void | Promise<void>) | undefined
  onMoveDown?: ((blockId: string) => void | Promise<void>) | undefined
  onMerge?: ((blockId: string) => void | Promise<void>) | undefined
  onToggleTodo?: ((blockId: string) => void | Promise<void>) | undefined
  /** Set the task state, as the block's checkbox and its menu do. */
  onSetTodo?: ((blockId: string, state: TodoState) => void | Promise<void>) | undefined
  onTogglePriority?: ((blockId: string, next?: PriorityStep) => void | Promise<void>) | undefined
  onToggleCollapse?: ((blockId: string) => void) | undefined
  onShowHistory?: ((blockId: string) => void) | undefined
  onShowProperties?: ((blockId: string, key?: string) => void) | undefined
  /** Open the emoji picker, the block open for typing at `at`, else at its end; where the cursor is in one already open. */
  onInsertEmoji?: ((blockId: string, at?: TextPoint) => void) | undefined
  /** Open the due or scheduled date picker for this block, beside `anchor`, its date chip. */
  onOpenDatePicker?:
    | ((blockId: string, mode: 'due' | 'schedule', anchor?: HTMLElement) => void)
    | undefined
  /** Set the block's due date, or clear it with `null`. */
  onSetDueDate?: ((blockId: string, date: string | null) => void | Promise<void>) | undefined
  onZoomIn?: ((blockId: string) => void) | undefined
  onSelect?: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined
  /** #264 — convert a block to another block type ("Turn into ▸"); `calloutType` picks a callout's variant. */
  onTurnInto?:
    | ((blockId: string, blockType: BlockTypeToken, calloutType?: string) => void | Promise<void>)
    | undefined
  /**
   * Duplicate a block and its subtree, inserting the copy
   * immediately after the original at the same depth. Implemented in BlockTree
   * by serializing the subtree to indented markdown and pasting it after the
   * original (reusing the existing copy/paste-outline store ops), so no new
   * store op is required.
   */
  onDuplicate?: ((blockId: string) => void) | undefined
  /**
   * Fix 6 — batch delete of the active multi-selection (BlockTree's
   * `handleBatchDelete`: confirm dialog + undo toast). Read by the long-press /
   * right-click context menu when it opens on a block that is part of a
   * multi-selection so "Delete N selected" applies to the whole selection.
   */
  onBatchDelete?: (() => void) | undefined
  /** Set one task state (none to clear) on the whole selection, as block mode's batch toolbar does. */
  onBatchSetTodo?: ((state: string | null) => void | Promise<void>) | undefined
  /** Indent, outdent or move the selected blocks `ids` once, on their roots, a run of siblings per batch. */
  onBatchMove?: ((ids: string[], kind: SelectionMoveKind) => void | Promise<void>) | undefined
  /** Copy the blocks `ids`, the menu's one block or the selection, with everything under them; `cut` deletes them. Whether there was anything to copy. */
  onCopy?: ((ids: string[], cut: boolean) => Promise<boolean>) | undefined
  /** Paste the clipboard after a block. */
  onPaste?: ((blockId: string) => void | Promise<void>) | undefined
  /** Ask which page the blocks `ids` go to: the menu's one block, or the selection. */
  onMoveToPage?: ((ids: string[]) => void) | undefined
  /** Turn a block into a page of its own, which it links to. */
  onTurnIntoPage?: ((blockId: string) => void | Promise<void>) | undefined
  /** Step each of the selected blocks `ids` to its next priority, in batch writes. */
  onBatchCyclePriority?: ((ids: string[]) => void | Promise<void>) | undefined
  /** Step each selected block of `ids` to its next task state, as one undo step. */
  onBatchCycleTodo?: ((ids: string[]) => void | Promise<void>) | undefined
  /** `onTurnInto` on all the selected blocks `ids`, as one undo step. */
  onBatchTurnInto?:
    | ((ids: string[], blockType: BlockTypeToken, calloutType?: string) => void | Promise<void>)
    | undefined
  /** Fold or unfold those of the selected blocks `ids` that can. */
  onBatchToggleCollapse?: ((ids: string[], fold: boolean) => void) | undefined
}

const BlockActionsContext = createContext<BlockActions | null>(null)

interface ProviderProps {
  /** The action bag to publish to descendants. */
  value: BlockActions
  children: ReactNode
}

/**
 * Publish the action bag to descendants. The `value` reference should be
 * memoised by the caller so subscribers don't re-render unnecessarily.
 */
export function BlockActionsProvider({ value, children }: ProviderProps): ReactElement {
  return <BlockActionsContext.Provider value={value}>{children}</BlockActionsContext.Provider>
}

/**
 * Read the published action bag. Returns an empty object when used
 * outside a `BlockActionsProvider`, so component code can safely call
 * `actions.onDelete?.(id)` or `if (actions.onZoomIn) ...` without
 * additional null-checks for the registry itself.
 */
export function useBlockActions(): BlockActions {
  return useContext(BlockActionsContext) ?? EMPTY_ACTIONS
}

/** Stable empty object so consumers get a referentially-stable fallback. */
const EMPTY_ACTIONS: BlockActions = Object.freeze({})
