/**
 * Block mode's formatting toolbar (`FormattingToolbar`) for page mode's
 * document, in the view's toolbar slot (`useViewToolbar`) where block
 * mode's shows, while the document is edited (`PageModeEditor`). Its editor
 * commands (the marks, links, refs, tags, the table, a line break, undo) act on page mode's
 * editor as they act on the roving one. Its block commands go through the
 * block command bus, which page mode answers while its editor is the one in
 * use (`registerFocusedCommandTarget`), with the commands its block menu,
 * chips and keys already run, after the save:
 *
 * - Turn into and a callout's type: on every block the selection touches, so
 *   a block's style (text, a heading, a list, code) stays one of them.
 * - The task button: TODO on every block the selection touches, none once all
 *   of them are tasks.
 * - Priority, the date pickers, properties, the query builder and the emoji
 *   picker: on the caret's block, as page mode's keys and slash menu run them.
 *
 * Indent and Outdent, on the bar on touch, run Tab's and Shift+Tab's commands on
 * page mode's editor: the blocks the selection touches.
 *
 * Discard is left off: page mode saves as it goes, with no edit to throw away.
 * The task button's tooltip says what it does here: Ctrl+Enter cycles the task.
 *
 * On touch the bar ends with the block-menu button (`BlockMenuButton`), which
 * opens the block menu as a click on the grip does, on the caret's block, or on the selection
 * when it spans blocks: a phone has no pointer to bring the grip, no right
 * click and no menu key, and a hold in the text selects it.
 */

import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import type React from 'react'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { type StoreApi, useStore } from 'zustand'

import { FormattingToolbar } from '@/components/FormattingToolbar'
import { useViewToolbar, VIEW_TOOLBAR_CLASS } from '@/components/FormattingToolbar/view-toolbar'
import { getActiveEditor } from '@/editor/active-editor'
import { selectedBlockIds, shownOf } from '@/editor/page-mode/page-block-actions'
import { GRIP_MENU, type GripMenuDetail } from '@/editor/page-mode/page-gutter'
import { indentBlocks, outdentBlocks } from '@/editor/page-mode/page-keys'
import type { PageLists } from '@/editor/page-mode/page-lists'
import { caretBlockId, selectionTodo } from '@/editor/page-mode/page-tasks'
import type { PickerItem } from '@/editor/SuggestionList'
import { useIsTouch } from '@/hooks/useIsTouch'
import type { ListStyle } from '@/lib/list-style'
import { CALLOUT_COMMANDS, SLASH_COMMANDS, TURN_INTO_COMMANDS } from '@/lib/slash-commands'
import {
  type BlockCommandHandler,
  type BlockCommandName,
  registerFocusedCommandTarget,
} from '@/stores/block-command-bus'
import type { PageBlockState } from '@/stores/page-blocks'

/** The session's commands the toolbar's block commands run. */
export interface PageToolbarActions {
  setTodo: (ids: string[], state: string | null) => void
  setListStyle: (id: string, style: ListStyle) => void
  cyclePriority: (id: string) => void
  cyclePriorities: (ids: string[]) => void
  openDatePicker: (id: string, mode: 'due' | 'schedule') => void
  openDatesPicker: (ids: string[], mode: 'due' | 'schedule') => void
  openDateLinkPicker: () => void
  openPropertyDrawer: (id: string) => void
  /** Run a slash item on blocks `ids`, once they are saved. */
  turnInto: (ids: string[], item: PickerItem) => void
  /** Run a slash item on the caret's block. */
  command: (item: PickerItem) => void
}

const TIPS = { 'toolbar.todoToggle': 'pageMode.todoToggleTip' }

const ITEMS = new Map(
  [...SLASH_COMMANDS, ...TURN_INTO_COMMANDS, ...CALLOUT_COMMANDS].map((item) => [item.id, item]),
)

/** Open the block menu below `anchor` on the caret's block, as the grip opens its block's. */
function openBlockMenu(editor: Editor, anchor: HTMLElement): void {
  const blockId = caretBlockId(editor.state)
  if (blockId === null) return
  editor.view.dom.dispatchEvent(
    new CustomEvent<GripMenuDetail>(GRIP_MENU, { detail: { blockId, grip: anchor } }),
  )
}

/** What page mode does for each block command the toolbar sends. */
export function pageToolbarCommands(
  editor: Editor,
  actions: React.RefObject<PageToolbarActions>,
  pageStore: StoreApi<PageBlockState>,
): Partial<Record<BlockCommandName, BlockCommandHandler>> {
  const onSelected = (itemId: string): void => {
    const item = ITEMS.get(itemId)
    if (item !== undefined) actions.current.turnInto(selectedBlockIds(editor.state), item)
  }
  const onCaret = (itemId: string) => (): void => {
    const item = ITEMS.get(itemId)
    if (item !== undefined) actions.current.command(item)
  }
  const openDate =
    (mode: 'due' | 'schedule') =>
    (id: string): void => {
      const ids = shownOf(editor.state, selectedBlockIds(editor.state))
      if (ids.length > 1) actions.current.openDatesPicker(ids, mode)
      else actions.current.openDatePicker(id, mode)
    }
  const typeOf = (detail: unknown): string | undefined =>
    (detail as { type?: string } | undefined)?.type
  return {
    TURN_INTO_BLOCK: (_id, detail) => onSelected(`turn-${typeOf(detail)}`),
    INSERT_CALLOUT: (_id, detail) => onSelected(`callout-${typeOf(detail) ?? 'info'}`),
    INSERT_DIVIDER: onCaret('divider'),
    TOGGLE_TODO_STATE: () => {
      const ids = shownOf(editor.state, selectedBlockIds(editor.state))
      const { blocksById } = pageStore.getState()
      actions.current.setTodo(
        ids,
        selectionTodo(ids, (id) => blocksById.get(id)?.todo_state),
      )
    },
    CYCLE_PRIORITY: (id) => {
      const ids = shownOf(editor.state, selectedBlockIds(editor.state))
      if (ids.length > 1) actions.current.cyclePriorities(ids)
      else actions.current.cyclePriority(id)
    },
    OPEN_DATE_PICKER: () => actions.current.openDateLinkPicker(),
    OPEN_DUE_DATE_PICKER: openDate('due'),
    OPEN_SCHEDULED_DATE_PICKER: openDate('schedule'),
    OPEN_BLOCK_PROPERTIES: (id) => actions.current.openPropertyDrawer(id),
    OPEN_QUERY_BUILDER: onCaret('query'),
    OPEN_EMOJI_PICKER: onCaret('emoji'),
    ATTACH_FILE: onCaret('attach'),
  }
}

interface PageToolbarProps {
  editor: Editor
  actions: React.RefObject<PageToolbarActions>
  lists: PageLists
  pageStore: StoreApi<PageBlockState>
  /** Whether the block menu is open, which its button on touch shows. */
  blockMenuOpen: boolean
  /** Focus left the bar, or a menu it opened, for `related`. */
  onBlur: (related: Element | null) => void
}

export function PageToolbar({
  editor,
  actions,
  lists,
  pageStore,
  blockMenuOpen,
  onBlur,
}: PageToolbarProps): null {
  const isTouch = useIsTouch()
  useEffect(
    () =>
      registerFocusedCommandTarget(
        () => {
          if (getActiveEditor() !== editor) return null
          // After Ctrl+A the caret is in no block.
          return caretBlockId(editor.state) ?? (selectedBlockIds(editor.state)[0] as string)
        },
        pageToolbarCommands(editor, actions, pageStore),
      ),
    [editor, actions, pageStore],
  )
  const caretId = useEditorState({
    editor,
    selector: ({ editor: ed }) => (ed === null || ed.isDestroyed ? null : caretBlockId(ed.state)),
  })
  const subscribe = useCallback(
    (listener: () => void) => (caretId === null ? () => {} : lists.subscribe(caretId, listener)),
    [lists, caretId],
  )
  const listStyle = useSyncExternalStore(subscribe, () =>
    caretId === null ? 'none' : lists.shownStyleOf(caretId),
  )
  const priority = useStore(pageStore, (s) =>
    caretId === null ? null : (s.blocksById.get(caretId)?.priority ?? null),
  )
  useViewToolbar(
    <FormattingToolbar
      editor={editor}
      currentPriority={priority}
      listStyle={listStyle}
      onTurnIntoCode={() => {
        for (const id of selectedBlockIds(editor.state)) actions.current.setListStyle(id, 'none')
      }}
      tips={TIPS}
      className={VIEW_TOOLBAR_CLASS}
      blockMenu={
        isTouch
          ? { open: blockMenuOpen, onOpen: (anchor) => openBlockMenu(editor, anchor) }
          : undefined
      }
      indent={{
        onIndent: () => indentBlocks(editor.state, editor.view.dispatch, editor.view),
        onOutdent: () => outdentBlocks(editor.state, editor.view.dispatch, editor.view),
      }}
    />,
    onBlur,
  )
  return null
}
