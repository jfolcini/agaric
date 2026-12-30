/**
 * PageSourceToolbar — the block editor's toolbar on *Edit as Markdown*:
 * the same buttons, frame and overflow, each doing what the
 * buffer does for it (`source-toolbar-actions`), plus the block-menu button
 * (`BlockMenuButton`). On touch it also carries Save and Cancel, so a
 * phone with no keyboard can finish (X9).
 */

import type { Command } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import { Minus, X } from 'lucide-react'
import type React from 'react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BlockDatePicker } from '@/components/block-tree/BlockDatePicker'
import { QueryBuilderModal } from '@/components/dialogs/QueryBuilderModal'
import { BlockContextMenu } from '@/components/editor/BlockContextMenu'
import { EmojiPickerDialog } from '@/components/EmojiPicker'
import {
  BLOCK_MENU,
  BLOCK_MENU_ITEMS,
  BlockMenuButton,
} from '@/components/FormattingToolbar/BlockMenuButton'
import {
  buildConfigByKey,
  buildToolbarItems,
  type ToolbarItemGroups,
} from '@/components/FormattingToolbar/items'
import { renderCyclePriority, renderDateMenu } from '@/components/FormattingToolbar/MetadataGroup'
import {
  renderFormatButton,
  renderTurnIntoButton,
} from '@/components/FormattingToolbar/RefsAndBlocksGroup'
import {
  type RenderMode,
  renderConfigButton,
  toolbarPressHandlers,
} from '@/components/FormattingToolbar/shared'
import {
  createDateButtons,
  createHistoryButtons,
  createMarkToggles,
  createRefsAndBlocks,
  createStructureButtons,
  createTaskButtons,
  type ToolbarButtonConfig,
} from '@/components/FormattingToolbar/toolbar-config'
import { ToolbarFrame } from '@/components/FormattingToolbar/ToolbarFrame'
import {
  SOURCE_MARKS,
  SOURCE_TOOLBAR_ACTIONS,
  SOURCE_TOOLBAR_MENUS,
  type SourceDialog,
  type SourceToolbarContext,
  sourceBlockActions,
  sourceMenuRows,
} from '@/components/pages/source-toolbar-actions'
import { Button } from '@/components/ui/button'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import {
  blockAtCursor,
  blockProperty,
  blockTaskState,
  blockTypeOf,
  insertQuery,
  insertText,
  type SourceBlock,
  setBlockProperty,
  setBlockText,
  toggleWrap,
  turnInto,
} from '@/editor/source-buffer-blocks'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useRovingTabindex } from '@/hooks/useRovingTabindex'
import type { ToolbarItem } from '@/hooks/useToolbarOverflow'
import type { BlockTypeToken } from '@/lib/block-type-convert'
import { formatDate } from '@/lib/date-utils'
import { TURN_INTO_OPTIONS, turnIntoTypeKey } from '@/lib/slash-commands'

const SAVE = 'action.save'
/** The buffer's Cancel, its own: the block editor's toolbar has no discard (#6541). */
const CANCEL = 'toolbar.discard'
const CANCEL_BUTTON: ToolbarButtonConfig = {
  icon: X,
  label: CANCEL,
  tip: 'toolbar.discardTip',
  priority: 30,
  action: () => undefined,
}
const OWN_ACTIONS: Readonly<Record<string, (context: SourceToolbarContext) => void>> = {
  [CANCEL]: ({ cancel }) => cancel(),
}

export interface PageSourceToolbarProps {
  editor: Editor
  pageId: string
  saving: boolean
  nothingToSave: boolean
  onSave: () => void
  onCancel: () => void
}

/** The block menu, open on the block the cursor was in, below its button. */
interface OpenMenu {
  block: SourceBlock
  position: { x: number; y: number }
}

/**
 * The block editor's buttons the buffer does, in its order and priorities,
 * then the buffer's own: the block menu, and on touch Save.
 */
function sourceItems(groups: ToolbarItemGroups, isTouch: boolean): ToolbarItem[] {
  const shown = buildToolbarItems(groups, { touch: isTouch }).filter(
    (item) =>
      item.kind === 'separator' ||
      item.key in SOURCE_TOOLBAR_ACTIONS ||
      SOURCE_TOOLBAR_MENUS.has(item.key) ||
      item.key === CANCEL,
  )
  // On a phone, Cancel is the buffer's discard and stays on the bar beside Save,
  // and so does New line, the one line break a phone's keyboard cannot type.
  // `buildToolbarItems` builds the items afresh, so they are this call's to change.
  if (isTouch) {
    for (const item of shown) {
      if (item.key === CANCEL) item.group = 4
      if (item.key === CANCEL || item.key === 'toolbar.newLine') item.priority = 100
    }
  }
  const ordered = [
    ...shown.filter((item) => item.group !== 4),
    ...BLOCK_MENU_ITEMS,
    ...shown.filter((item) => item.group === 4),
  ]
  return isTouch ? [...ordered, { kind: 'button', key: SAVE, group: 4, priority: 100 }] : ordered
}

export function PageSourceToolbar({
  editor,
  pageId,
  saving,
  nothingToSave,
  onSave,
  onCancel,
}: PageSourceToolbarProps): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const [formatOpen, setFormatOpen] = useState(false)
  const [turnIntoOpen, setTurnIntoOpen] = useState(false)
  const [dateMenuOpen, setDateMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<{ kind: SourceDialog; block: SourceBlock | null } | null>(
    null,
  )
  const [menu, setMenu] = useState<OpenMenu | null>(null)

  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const block = ed === null ? null : blockAtCursor(ed.state)
      return {
        canUndo: ed?.can().undo() ?? false,
        canRedo: ed?.can().redo() ?? false,
        hasBlock: block !== null,
        priority:
          ed === null || block === null ? null : blockProperty(ed.state.doc, block, 'priority'),
      }
    },
  })

  const run = (command: Command): void => {
    command(editor.state, editor.view.dispatch)
    editor.view.focus()
  }

  const context = (): SourceToolbarContext => ({
    editor,
    run,
    block: blockAtCursor(editor.state),
    openDialog: (kind) => setDialog({ kind, block: blockAtCursor(editor.state) }),
    cancel: onCancel,
  })
  // The bar's buttons are built once; each press reads the props of the render it is in.
  const latest = useRef(context)
  useLayoutEffect(() => {
    latest.current = context
  })

  // The block editor's buttons, icons, labels and priorities, doing the buffer's action.
  const groups = useMemo((): ToolbarItemGroups => {
    const swap = (configs: ToolbarButtonConfig[]) =>
      configs.map((config) => ({
        ...config,
        action: () =>
          (SOURCE_TOOLBAR_ACTIONS[config.label] ?? OWN_ACTIONS[config.label])?.(latest.current()),
      }))
    return {
      refsAndBlocks: swap(createRefsAndBlocks(editor)),
      structureButtons: swap(createStructureButtons(editor)),
      taskButtons: swap(createTaskButtons()),
      dateButtons: swap(createDateButtons()),
      historyButtons: swap([...createHistoryButtons(editor, isTouch), CANCEL_BUTTON]),
    }
  }, [editor, isTouch])
  const configByKey = useMemo(() => buildConfigByKey(groups), [groups])
  const items = useMemo(() => sourceItems(groups, isTouch), [groups, isTouch])

  const openBlockMenu = (anchor: HTMLElement): void => {
    const block = blockAtCursor(editor.state)
    if (block === null) return
    const rect = anchor.getBoundingClientRect()
    setMenu({ block, position: { x: rect.left, y: rect.bottom } })
  }

  const closeMenu = (): void => {
    setMenu(null)
    editor.view.focus()
  }

  const pickDate = (day: Date | undefined): void => {
    const open = dialog
    setDialog(null)
    if (day === undefined || open === null) return
    const date = formatDate(day)
    if (open.kind === 'date') run(insertText(`[[${date}]]`))
    else if (open.block !== null) {
      run(setBlockProperty(open.block, open.kind === 'due' ? 'due_date' : 'scheduled_date', date))
    }
  }

  const saveQuery = (expression: string): void => {
    const block = dialog?.block ?? null
    setDialog(null)
    if (block !== null) run(insertQuery(block, `{{query ${expression}}}`))
  }

  const renderItem = (
    item: ToolbarItem,
    mode: RenderMode,
    closeOverflow: () => void,
  ): React.ReactElement | null => {
    const after = mode === 'overflow' ? closeOverflow : undefined
    switch (item.key) {
      case 'toolbar.format': {
        return renderFormatButton({
          editor,
          mode,
          t,
          open: formatOpen,
          setOpen: setFormatOpen,
          menu: <SourceFormatMenu editor={editor} run={run} />,
        })
      }
      case 'toolbar.turnInto': {
        return renderTurnIntoButton({
          editor,
          mode,
          t,
          open: turnIntoOpen,
          setOpen: setTurnIntoOpen,
          menu: (
            <SourceTurnIntoMenu
              editor={editor}
              run={run}
              onClose={() => {
                setTurnIntoOpen(false)
                closeOverflow()
              }}
            />
          ),
        })
      }
      case 'toolbar.cyclePriority': {
        return renderCyclePriority({
          mode,
          t,
          currentPriority: state.priority,
          onAfterOverflowAction: closeOverflow,
          onCycle: () => SOURCE_TOOLBAR_ACTIONS[item.key]?.(context()),
        })
      }
      case 'toolbar.date': {
        return renderDateMenu({
          editor,
          mode,
          t,
          open: dateMenuOpen,
          setOpen: setDateMenuOpen,
          dates: groups.dateButtons,
          onOverflowClose: closeOverflow,
        })
      }
      case BLOCK_MENU: {
        return (
          <BlockMenuButton
            mode={mode}
            disabled={!state.hasBlock}
            open={menu !== null}
            onOpen={(anchor) => {
              openBlockMenu(anchor)
              after?.()
            }}
          />
        )
      }
      case SAVE: {
        return (
          <Button size="sm" disabled={saving || nothingToSave} {...toolbarPressHandlers(onSave)}>
            {t(SAVE)}
          </Button>
        )
      }
      default: {
        if (isTouch && item.key === CANCEL) {
          return (
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              {...toolbarPressHandlers(onCancel)}
            >
              {t('action.cancel')}
            </Button>
          )
        }
        const config = configByKey.get(item.key)
        if (config === undefined) return null
        return renderConfigButton(config, state, mode, t, after)
      }
    }
  }

  const { doc } = editor.state
  return (
    <>
      <ToolbarFrame
        editor={editor}
        items={items}
        renderItem={renderItem}
        label={t('toolbar.formatting')}
        testId="page-source-toolbar"
        className="sticky top-[calc(var(--recents-foot)-var(--pane-gutter))] z-10 bg-background"
      />
      {menu !== null && (
        <BlockContextMenu
          // A block the save has yet to create has no id: its actions act on its
          // line, and the rows that read the id are left out for it.
          blockId={menu.block.id ?? ''}
          position={menu.position}
          onClose={closeMenu}
          actions={sourceBlockActions(run, menu.block)}
          actionIds={sourceMenuRows(menu.block)}
          selectedBlockIds={[]}
          pageRefId={pageId}
          todoState={blockTaskState(doc, menu.block)}
          priority={blockProperty(doc, menu.block, 'priority')}
          activeBlockType={blockTypeOf(doc, menu.block)}
        />
      )}
      {(dialog?.kind === 'date' || dialog?.kind === 'due' || dialog?.kind === 'schedule') && (
        <BlockDatePicker mode={dialog.kind} onSelect={pickDate} onClose={() => setDialog(null)} />
      )}
      <EmojiPickerDialog
        open={dialog?.kind === 'emoji'}
        onOpenChange={(open) => {
          if (!open) setDialog(null)
        }}
        onSelect={(char) => run(insertText(char))}
      />
      <QueryBuilderModal
        open={dialog?.kind === 'query'}
        onOpenChange={(open) => {
          if (!open) setDialog(null)
        }}
        onSave={saveQuery}
      />
    </>
  )
}

interface SourceMenuProps {
  editor: Editor
  run: (command: Command) => void
}

/** Format's marks, each wrapping the selection in its markdown. */
function SourceFormatMenu({ editor, run }: SourceMenuProps) {
  const { t } = useTranslation()
  const roving = useRovingTabindex()
  const marks = useMemo(() => createMarkToggles(editor), [editor])
  return (
    <div
      ref={roving.containerRef}
      role="toolbar"
      tabIndex={-1}
      aria-label={t('toolbar.format')}
      className="flex items-center gap-0.5"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
    >
      {marks.map(({ icon, label, tip }) => {
        const wrap = SOURCE_MARKS[label]
        if (wrap === undefined) return null
        const config = { icon, label, tip, action: () => run(toggleWrap(...wrap)) }
        return <span key={label}>{renderConfigButton(config, {}, 'inline', t)}</span>
      })}
    </div>
  )
}

/** Turn into's block types and the divider, rewriting the block the cursor is in. */
function SourceTurnIntoMenu({ editor, run, onClose }: SourceMenuProps & { onClose: () => void }) {
  const { t } = useTranslation()
  const block = blockAtCursor(editor.state)
  const active = block === null ? null : blockTypeOf(editor.state.doc, block)
  const pick = (type: BlockTypeToken | 'divider'): void => {
    if (block !== null) run(type === 'divider' ? setBlockText(block, '---') : turnInto(block, type))
    onClose()
  }
  return (
    <div role="menu" aria-label={t('toolbar.turnInto')} className="flex min-w-44 flex-col gap-0.5">
      {TURN_INTO_OPTIONS.map((option) => {
        const type = option.blockType as BlockTypeToken
        return (
          <PopoverMenuItem
            key={option.id}
            role="menuitemradio"
            aria-checked={active === type ? 'true' : 'false'}
            disabled={block === null}
            checked={active === type}
            {...toolbarPressHandlers(() => pick(type))}
          >
            <option.icon />
            <span>{t(turnIntoTypeKey(option.blockType))}</span>
          </PopoverMenuItem>
        )
      })}
      <PopoverMenuItem
        role="menuitem"
        disabled={block === null}
        {...toolbarPressHandlers(() => pick('divider'))}
      >
        <Minus />
        <span>{t('toolbar.divider')}</span>
      </PopoverMenuItem>
    </div>
  )
}
