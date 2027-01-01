/**
 * A task row just pressed stays in its place, drawn as the press left it, and
 * so do the rows around it, until two seconds after the last press: the next
 * press is aimed at what stands there now. Then the lists show what they have
 * read since, all together. Every list of tasks follows this one hold: its rows
 * come through `useRowsInPlace`, and draw what `usePressedRow` says. Any other
 * press holds them too, until its click: a row read again between the pointer
 * going down and coming up would take the click of the one that stood there.
 */

import { useState, useSyncExternalStore } from 'react'

import { type BlockRow, commands } from '@/lib/bindings'
import { subscribeToBlockPropertyEvents } from '@/lib/block-property-events'
import { logger } from '@/lib/logger'

/** How long after the last press the rows stand still. */
export const HOLD_MS = 2000
/** How long after the pointer went up a click still comes: a tap's is a task of its own. */
const CLICK_MS = 100

/** What a press changes of a row. */
type Pressed = Partial<Pick<BlockRow, 'todo_state' | 'priority'>>

/** One press and those before it whose rows still stand. The next press makes a new one. */
interface Hold {
  pressed: ReadonlyMap<string, Pressed>
  writing: boolean
  /** A write was refused: what is drawn is not all stored. */
  refused: boolean
}

let hold: Hold | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let stopListening: (() => void) | null = null
const subscribers = new Set<() => void>()

function notify(): void {
  for (const callback of subscribers) callback()
}

const NONE_PRESSED: Hold['pressed'] = new Map()

function holdForPointer(): void {
  if (hold?.writing) return
  // For as long as a press whose end never arrives, as one that left the window.
  startTimer()
  if (hold !== null) return
  hold = { pressed: NONE_PRESSED, writing: false, refused: false }
  notify()
}

function releaseForPointer(ms: number): void {
  if (hold?.pressed !== NONE_PRESSED) return
  clearTimeout(timer)
  timer = setTimeout(releaseRows, ms)
}

/** Once every handler of the click has run. */
const releaseAfterClick = (): void => releaseForPointer(0)
const releaseWithoutClick = (): void => releaseForPointer(CLICK_MS)

const POINTER_LISTENERS = {
  pointerdown: holdForPointer,
  pointerup: releaseWithoutClick,
  pointercancel: releaseWithoutClick,
  click: releaseAfterClick,
}

function subscribe(callback: () => void): () => void {
  if (subscribers.size === 0) {
    for (const [type, listener] of Object.entries(POINTER_LISTENERS))
      document.addEventListener(type, listener, { capture: true })
  }
  subscribers.add(callback)
  return () => {
    subscribers.delete(callback)
    if (subscribers.size > 0) return
    for (const [type, listener] of Object.entries(POINTER_LISTENERS))
      document.removeEventListener(type, listener, { capture: true })
  }
}

/** Let the rows go where they belong now, as for a change that is meant to move one. */
export function releaseRows(): void {
  if (hold === null) return
  clearTimeout(timer)
  stopListening?.()
  stopListening = null
  hold = null
  notify()
}

function startTimer(): void {
  clearTimeout(timer)
  timer = setTimeout(releaseRows, HOLD_MS)
}

/** Draw the pressed rows as they are stored: an undo, a peer or a refused write changed one. */
async function readPressed(): Promise<void> {
  const held = hold
  // The answer to a write on its way brings a read of its own.
  if (held === null || held.writing) return
  const pressed = new Map(held.pressed)
  let changed = false
  try {
    for (const [id, drawn] of held.pressed) {
      const row = await commands.getBlock(id)
      if (row.status !== 'ok') continue
      const { todo_state, priority } = row.data
      const stored: Pressed = {
        ...('todo_state' in drawn && { todo_state }),
        ...('priority' in drawn && { priority }),
      }
      if (stored.todo_state === drawn.todo_state && stored.priority === drawn.priority) continue
      pressed.set(id, stored)
      changed = true
    }
  } catch (err) {
    logger.warn('pressed-rows', 'reading the pressed rows failed', undefined, err)
  }
  if (!changed || hold !== held) return
  held.pressed = pressed
  startTimer()
  notify()
}

/**
 * Draw `change` on row `id` in every list, hold the lists still, and `write` it,
 * which answers whether it is stored. Writes answer in the order of their presses.
 */
export async function pressRow(
  id: string,
  change: Pressed,
  write: () => Promise<boolean>,
): Promise<void> {
  clearTimeout(timer)
  stopListening ??= subscribeToBlockPropertyEvents(() => void readPressed())
  const pressed = new Map(hold?.pressed)
  pressed.set(id, { ...pressed.get(id), ...change })
  const held: Hold = { pressed, writing: true, refused: hold?.refused ?? false }
  hold = held
  notify()
  let written = false
  try {
    written = await write()
  } finally {
    if (!written && hold !== null) hold.refused = true
    if (hold === held) {
      held.writing = false
      startTimer()
      if (held.refused) await readPressed()
    }
  }
}

/** What the presses on row `id` made of it, over what its list last read. */
export function pressedRow(id: string | null | undefined): Pressed | undefined {
  return id ? hold?.pressed.get(id) : undefined
}

/** `pressedRow` for a component that draws the row. */
export function usePressedRow(id: string | null | undefined): Pressed | undefined {
  return useSyncExternalStore(subscribe, () => pressedRow(id))
}

/** `usePressedRow` for a list that draws its rows itself, by id. */
export function usePressedRows(): Hold['pressed'] {
  return useSyncExternalStore(subscribe, () => hold?.pressed ?? NONE_PRESSED)
}

/**
 * `rows` as they stood at the press, while the lists are held. `list` names what
 * they are the rows of: another day or filter shows its own at once, as does a
 * list opened after the press, or not read yet then (`undefined`). Keep the
 * identity of `rows` stable.
 */
export function useRowsInPlace<T>(rows: T, list: string): T {
  const held = useSyncExternalStore(subscribe, () => hold)
  const [shown, setShown] = useState({ rows, list, held })
  const wasRead = shown.list === list && shown.rows !== undefined
  if (held !== null && shown.held !== held && wasRead) return shown.rows
  if (shown.rows !== rows || shown.list !== list || shown.held !== held) {
    setShown({ rows, list, held })
  }
  return rows
}
