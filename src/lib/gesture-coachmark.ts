/**
 * The gestures a phone teaches once (`GestureCoachMark`): whether they were
 * seen, and the signal that brings them, the first line written.
 */

import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

/** On `window`: a line with text was saved, and the gestures are still to be shown. */
export const LINE_WRITTEN_EVENT = 'agaric:lineWritten'

/** Tell the App shell that `text` was saved in a line, while the gestures are unseen. */
export function announceLineWritten(text: string): void {
  if (text.trim() === '' || readPreference(PREFERENCES.gestureCoachmarkSeen)) return
  window.dispatchEvent(new CustomEvent(LINE_WRITTEN_EVENT))
}

/** Persist the dismissal so the gestures never come back by themselves. */
export function markGestureCoachMarkSeen(): void {
  writePreference(PREFERENCES.gestureCoachmarkSeen, true)
}
