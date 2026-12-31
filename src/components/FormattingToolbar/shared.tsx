/**
 * Shared primitives for the `FormattingToolbar` decomposition.
 *
 * Extracted from the orchestrator so each per-group renderer file can
 * lean on the same shortcut lookup, render-mode union, and config-driven
 * button renderer without re-exporting types through the orchestrator.
 *
 * Nothing in here owns state; all functions are pure given their args.
 */

import type { Editor } from '@tiptap/react'
import type React from 'react'

import type { ToolbarButtonConfig } from '@/components/FormattingToolbar/toolbar-config'
import { MARK_TOGGLE_SHORTCUT_IDS } from '@/components/FormattingToolbar/toolbar-config'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Kbd } from '@/components/ui/kbd'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { isSuggestionPopupVisible } from '@/editor/use-block-keyboard'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { getShortcutKeys } from '@/lib/keyboard-config'

/** Render mode for each toolbar item. */
export type RenderMode = 'inline' | 'overflow' | 'sentinel'

/**
 * Toolbar button label key → keyboard-config shortcut id. The button's
 * tooltip shows the binding the catalog holds now, so it follows a user's
 * rebinding; a button absent here shows its name alone.
 */
export const TOOLBAR_SHORTCUT_IDS: Record<string, string> = {
  ...MARK_TOGGLE_SHORTCUT_IDS,
  'toolbar.newLine': 'insertLineBreak',
  'toolbar.insertDate': 'openDatePicker',
  'toolbar.todoToggle': 'cycleTaskState',
  'toolbar.properties': 'openPropertiesDrawer',
  'toolbar.undo': 'undoLastPageOp',
  'toolbar.redo': 'redoLastUndoneOp',
}

/** `IconButton`'s `shortcut` for a toolbar button: its current binding, or none. */
export function toolbarShortcut(label: string): { shortcut?: string } {
  const id = TOOLBAR_SHORTCUT_IDS[label]
  const keys = id ? getShortcutKeys(id) : ''
  return keys ? { shortcut: keys } : {}
}

/** A menu row's shortcut, as its button's tooltip on the bar shows it; none without a keyboard. */
function RowShortcut({ label }: { label: string }): React.ReactElement | null {
  const keyboardHints = useKeyboardHints()
  const { shortcut } = toolbarShortcut(label)
  if (shortcut === undefined || !keyboardHints) return null
  return <Kbd keys={shortcut} tone="muted" className="ml-auto" aria-hidden="true" />
}

/**
 * Pointer + keyboard activation handlers for toolbar/menu buttons. Every
 * primary press is `preventDefault`ed on `pointerdown`, so the editor keeps its
 * focus and selection through it; right/middle click stay inert.
 *
 * - A mouse acts on `pointerdown`.
 * - A finger acts on its release, through the click the browser sends after it,
 *   unless the press showed the button's name:
 *   an `IconButton` held past the long-press delay opens its tooltip, which
 *   Radix marks on the trigger (`data-state="…-open"`), and that release does
 *   nothing, so learning a name never applies it. A control with no
 *   name to show acts however long the press. A press the browser takes for a
 *   scroll is cancelled and does nothing.
 * - The `click` fallback acts only for keyboard-generated clicks (Enter/Space
 *   dispatch one with `detail === 0`) and a finger's release, so a pointer press
 *   never double-fires.
 *
 * A finger acts on the release's click rather than the release itself: acting
 * on the release put the action's result (Block actions' sheet, Delete at its
 * foot) under the finger before that click landed, which then hit it.
 */
/** Buttons a finger has lifted from, waiting for that release's click. */
const fingerLifted = new WeakSet<HTMLButtonElement>()

export function toolbarPressHandlers(
  action: (button: HTMLButtonElement) => void,
): Pick<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'onPointerDown' | 'onPointerUp' | 'onClick'
> {
  return {
    onPointerDown: (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      fingerLifted.delete(e.currentTarget)
      if (e.pointerType !== 'touch') action(e.currentTarget)
    },
    onPointerUp: (e) => {
      if (e.pointerType !== 'touch') return
      if (e.currentTarget.dataset['state']?.endsWith('open')) return
      fingerLifted.add(e.currentTarget)
    },
    onClick: (e) => {
      if (e.detail === 0 || fingerLifted.delete(e.currentTarget)) action(e.currentTarget)
    },
  }
}

/** What ends `arrowsGoTo` for a menu that has it. */
const arrowsEnd = new WeakMap<HTMLElement, () => void>()

/**
 * While `menu` is open and the text has the focus, Down and Up go to the menu's
 * first and last row instead of moving the caret.
 */
function arrowsGoTo(menu: HTMLElement, editor: Editor): void {
  const listen = (e: KeyboardEvent): void => {
    // It is closed while it fades out.
    if (menu.dataset['state'] !== 'open') return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    // The words an input method offers, and an open `[[` or `/` list, have the arrows first.
    if (e.isComposing || isSuggestionPopupVisible()) return
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !editor.view.hasFocus()) return
    const stops = [...menu.querySelectorAll('button')].filter((b) => !b.disabled && b.tabIndex >= 0)
    e.preventDefault()
    e.stopPropagation()
    stops.at(e.key === 'ArrowDown' ? 0 : -1)?.focus()
  }
  document.addEventListener('keydown', listen, true)
  arrowsEnd.set(menu, () => document.removeEventListener('keydown', listen, true))
}

/**
 * Whether a menu of the toolbar takes the focus as it opens: not from the text, whose caret keeps a
 * mark set for what is typed next, but from the button a key pressed, or no key would reach its rows.
 * While the text has it, the up and down arrows go to the rows.
 */
export function toolbarMenuFocus(editor: Editor): (e: Event) => void {
  return (e) => {
    if (!editor.view.hasFocus()) return
    e.preventDefault()
    arrowsGoTo(e.currentTarget as HTMLElement, editor)
  }
}

/**
 * What closing a toolbar menu does, on the menu's content: the caret stays in
 * the text. No menu has a Radix trigger, so a closed one leaves the focus it
 * held nowhere, and the editor takes it unless the row pressed gave it to a
 * dialog, or a menu still open below holds it. Escape closes an open menu alone;
 * the editor, which kept the focus, would take the same key as leaving the block.
 * A closed menu hears the key too while it fades out, and leaves it to the editor.
 */
export function toolbarMenuClose(
  editor: Editor,
  open: boolean,
): {
  onEscapeKeyDown: (e: KeyboardEvent) => void
  onCloseAutoFocus: (e: Event) => void
} {
  return {
    onEscapeKeyDown: (e) => {
      if (open) e.stopPropagation()
    },
    onCloseAutoFocus: (e) => {
      e.preventDefault()
      arrowsEnd.get(e.currentTarget as HTMLElement)?.()
      if (document.activeElement === document.body && !editor.isDestroyed) editor.view.focus()
    },
  }
}

/**
 * Render a config-driven button. In `inline` and `sentinel` modes the
 * button is icon-only (matches the existing toolbar). In `overflow`
 * mode the button widens into a list row with icon, label and shortcut,
 * matching `CodeLanguageSelector` so the 44 px touch floor is honoured.
 */
export function renderConfigButton(
  btn: ToolbarButtonConfig,
  state: Record<string, unknown>,
  mode: RenderMode,
  t: (key: string) => string,
  onAfterAction?: () => void,
): React.ReactElement {
  const isActive = btn.activeKey ? (state[btn.activeKey] as boolean) : false
  const disabled = btn.disabledWhenFalse ? !state[btn.disabledWhenFalse] : undefined

  if (mode === 'overflow') {
    return (
      <PopoverMenuItem
        aria-label={t(btn.label)}
        aria-pressed={btn.activeKey ? isActive : undefined}
        disabled={disabled}
        checked={isActive}
        {...toolbarPressHandlers(() => {
          btn.action()
          onAfterAction?.()
        })}
      >
        <btn.icon />
        <span className="flex-1">{t(btn.label)}</span>
        <RowShortcut label={btn.label} />
      </PopoverMenuItem>
    )
  }

  const common = {
    variant: 'ghost',
    size: 'icon-xs',
    'aria-pressed': btn.activeKey ? isActive : undefined,
    disabled,
    ...toolbarPressHandlers(btn.action),
  } as const
  // The sentinel is only measured, and a tooltip adds no width.
  if (mode === 'sentinel') {
    return (
      <Button {...common} aria-label={t(btn.label)}>
        <btn.icon />
      </Button>
    )
  }
  return (
    <IconButton
      {...common}
      tooltip={t(btn.tip)}
      ariaLabel={t(btn.label)}
      {...toolbarShortcut(btn.label)}
    >
      <btn.icon />
    </IconButton>
  )
}
