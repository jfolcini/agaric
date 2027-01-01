import { fireEvent } from '@testing-library/react'

/** Whether a key pressed on `target` reaches the window, where the app hears its own shortcuts. */
export function keyReachesWindow(target: Element, init: KeyboardEventInit): boolean {
  let reached = false
  const hear = () => {
    reached = true
  }
  window.addEventListener('keydown', hear)
  fireEvent.keyDown(target, init)
  window.removeEventListener('keydown', hear)
  return reached
}

/** Ctrl+Q, which quits the app while typing too. */
export const CTRL_Q = { key: 'q', ctrlKey: true }
