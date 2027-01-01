/**
 * The task checkbox — the one drawing of a task's state, in a block and in the
 * task rows and query results — and the button that sets it.
 */

import { Check, X } from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { ShortcutKeys } from '@/components/common/ShortcutKeys'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import { useLongPress } from '@/hooks/useLongPress'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { stopContextMenu } from '@/lib/browser-menu'
import { haptic } from '@/lib/haptics'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { shouldReduceMotion } from '@/lib/preferences'
import {
  clickedTaskState,
  isTodoState,
  TASK_STATE_LABEL_KEYS,
  TASK_STATES,
  type TodoState,
} from '@/lib/task-states'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'
import { cn } from '@/lib/utils'

interface CheckboxStyle {
  className: string
  testId?: string
  /** Drawn at render, so a module that only imports this one draws no icon it does not show. */
  icon?: () => React.ReactNode
}

/**
 * A state's dot: a circle at the centre of the box's inner square, drawn as an
 * SVG that fills it, so it stays round and centred at any font size and pixel
 * ratio, where a box sized in `em` is snapped to whole pixels off centre.
 */
function TaskDot({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 12 12" className={cn('size-full', className)} aria-hidden="true">
      <circle cx="6" cy="6" r="3" fill="currentColor" />
    </svg>
  )
}

const EMPTY_STYLE: CheckboxStyle = {
  className: 'task-checkbox-empty border-muted-foreground/40 transition-colors',
  testId: 'task-checkbox-empty',
}

const TASK_CHECKBOX_STYLES: Record<string, CheckboxStyle> = {
  DONE: {
    className: 'task-checkbox-done border-task-done bg-task-done flex items-center justify-center',
    testId: 'task-checkbox-done',
    icon: () => <Check className="size-[0.75em] text-task-done-foreground" />,
  },
  DOING: {
    className:
      'task-checkbox-doing border-task-doing bg-task-doing/20 flex items-center justify-center',
    testId: 'task-checkbox-doing',
    icon: () => <TaskDot className="text-task-doing" />,
  },
  CANCELLED: {
    // CANCELLED is visually "closed but not completed" — muted grey with an X glyph.
    className:
      'task-checkbox-cancelled border-task-cancelled bg-task-cancelled/20 flex items-center justify-center',
    testId: 'task-checkbox-cancelled',
    icon: () => <X className="size-[0.75em] text-task-cancelled" />,
  },
  TODO: {
    className: 'task-checkbox-todo border-muted-foreground',
    testId: 'task-checkbox-todo',
  },
  _custom: {
    className:
      'task-checkbox-custom border-task-custom bg-task-custom/20 flex items-center justify-center',
    icon: () => <TaskDot className="text-task-custom" />,
  },
  _empty: EMPTY_STYLE,
}

export function TaskCheckbox({ state }: { state: string | null | undefined }) {
  const key = !state ? '_empty' : TASK_CHECKBOX_STYLES[state] ? state : '_custom'
  const style = TASK_CHECKBOX_STYLES[key] ?? EMPTY_STYLE
  return (
    <div
      className={cn(
        'task-checkbox size-[1em] shrink-0 rounded-[4px] border-2 coarse:size-[1.125em]',
        style.className,
      )}
      data-testid={style.testId}
    >
      {style.icon?.()}
    </div>
  )
}

/** The four states, the current one marked: a menu at the checkbox, on a phone a bottom sheet. */
function TaskStateMenu({
  buttonRef,
  todoState,
  onPick,
  onClose,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>
  todoState: string
  onPick: (state: TodoState) => void
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  // The editor, when the menu opened over the block being edited.
  const [focusedBefore] = useState(() => document.activeElement)
  const picked = useRef<TodoState | null>(null)
  const label = t('block.taskStateMenu')
  const content = {
    'data-editor-portal': '',
    onCloseAutoFocus: (e: Event) => {
      e.preventDefault()
      const back = focusedBefore === document.body ? buttonRef.current : focusedBefore
      if (back instanceof HTMLElement) back.focus()
      // Only now: the question a repeating task asks gives the focus back to what has it as it opens.
      if (picked.current !== null) onPick(picked.current)
    },
  }
  const onOpenChange = (open: boolean) => {
    if (!open) onClose()
  }
  const rows = (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label={label}>
      {TASK_STATES.map((state) => (
        <li key={state}>
          <PopoverMenuItem
            checked={state === todoState}
            aria-current={state === todoState ? 'true' : undefined}
            onClick={() => {
              if (state !== todoState) picked.current = state
            }}
          >
            <TaskCheckbox state={state} />
            {state}
          </PopoverMenuItem>
        </li>
      ))}
    </ul>
  )
  return (
    <span hidden {...menuEvents(onClose)}>
      {phoneLayout ? (
        <MenuSheet open onOpenChange={onOpenChange} title={label} {...content}>
          {rows}
        </MenuSheet>
      ) : (
        <Popover open onOpenChange={onOpenChange}>
          <PopoverAnchor virtualRef={buttonRef as React.RefObject<HTMLButtonElement>} />
          <MenuPopoverContent align="start" className="w-40" aria-label={label} {...content}>
            {rows}
          </MenuPopoverContent>
        </Popover>
      )}
    </span>
  )
}

/**
 * The menu's events reach the row the checkbox is in through the React tree,
 * and are not the row's. A click anywhere in it closes it: on a state, and on a
 * sheet's scrim, whose own close waits for the click at the document.
 */
function menuEvents(onClose: () => void) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  return {
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation()
      onClose()
    },
    onKeyDown: stopRowKeys,
    onContextMenu: stopContextMenu,
    // A prevented press starts no hold in a list row (`NewTabTarget`).
    onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
    onTouchStart: stop,
    onTouchMove: stop,
  }
}

/**
 * A task's checkbox: in a block, and in the task rows and query results, which
 * draw a task's state with this same control. A click ticks or unticks
 * (`clickedTaskState`); a right-click, a hold on touch, or Shift+F10 or the menu
 * key on the focused checkbox opens the menu of all states.
 */
export function TaskMarkerButton({
  blockId,
  todoState,
  textId,
  tabIndex,
  onSetTodo,
}: {
  blockId: string
  todoState: string
  /** The element holding the task's text, so each checkbox is announced with its own. */
  textId?: string | undefined
  /** For a list with one row in the Tab order, whose other checkboxes leave it too. */
  tabIndex?: number
  onSetTodo?: ((blockId: string, state: TodoState) => void | Promise<void>) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Set by the tick itself, not by the state: a row that scrolls into view or a
  // change from elsewhere draws a ticked box with nothing moving.
  const [ticked, setTicked] = useState(false)
  const [lastState, setLastState] = useState(todoState)
  if (todoState !== lastState) {
    setLastState(todoState)
    // An Undo while the check is drawn ends the drawing, so a Redo does not start it again.
    if (todoState !== 'DONE') setTicked(false)
  }
  const setTodo = (state: TodoState) => {
    setTicked(state === 'DONE' && !shouldReduceMotion())
    void onSetTodo?.(blockId, state)
  }
  const longPress = useLongPress({
    delay: LONG_PRESS_DELAY,
    onLongPress: () => {
      haptic('tick')
      setMenuOpen(true)
    },
  })
  const clicked = clickedTaskState(todoState)
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={buttonRef}
            id={id}
            type="button"
            tabIndex={tabIndex}
            // The 44 px target is invisible (`touch-hit-area`): as a 44 px box it
            // pushed the text away and hung the box below its line.
            className={cn(
              'task-marker flex flex-shrink-0 items-center justify-center p-0.5 focus-ring-visible active:scale-95 touch-hit-area hover:[&>.task-checkbox]:inset-shadow-[0_0_0_1em_color-mix(in_oklch,var(--foreground)_10%,transparent)]',
              ticked && 'task-ticked',
            )}
            onAnimationEnd={(e) => {
              if (e.animationName === 'icon-draw') setTicked(false)
            }}
            data-testid="task-marker"
            // Keep editor focus on click (see collapse-toggle note).
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setTodo(clicked)}
            {...longPress}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse') return
              // A list row's own hold menu (`NewTabTarget`) gives way to a prevented press.
              e.preventDefault()
              longPress.onPointerDown(e)
            }}
            // A slide from the checkbox swipes a block's row; once the hold opened the menu it does not.
            onTouchMove={(e) => {
              if (menuOpen) e.stopPropagation()
            }}
            // The release of the hold that opened the menu is no tap.
            onTouchEnd={(e) => {
              if (menuOpen && e.cancelable) e.preventDefault()
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenuOpen(true)
            }}
            // A list row opens its block on Enter or Space; this key is the checkbox's.
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
              if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                e.preventDefault()
                e.stopPropagation()
                setMenuOpen(true)
              }
            }}
            aria-label={isTodoState(todoState) ? t(TASK_STATE_LABEL_KEYS[todoState]) : todoState}
            aria-labelledby={textId && `${textId} ${id}`}
            // Only while it is open, which keeps the tooltip shut: a click opens no menu.
            {...(menuOpen && { 'aria-haspopup': 'dialog', 'aria-expanded': true })}
          >
            <TaskCheckbox state={todoState} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {clicked === 'DONE' ? (
            <Trans
              i18nKey="block.taskCompleteTip"
              values={{ state: todoState }}
              components={{ keys: <ShortcutKeys keys={getShortcutKeys('cycleTaskState')} /> }}
            />
          ) : (
            t('block.taskReopenTip', { state: todoState })
          )}
        </TooltipContent>
      </Tooltip>
      {menuOpen && (
        <TaskStateMenu
          buttonRef={buttonRef}
          todoState={todoState}
          onPick={setTodo}
          onClose={() => setMenuOpen(false)}
        />
      )}
    </>
  )
}
