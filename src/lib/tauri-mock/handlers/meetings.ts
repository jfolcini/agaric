/**
 * Tauri mock handler -- `add_meeting` (#5364).
 *
 * #6529 — a stub: the meeting answers on the real backend only, where
 * `meeting_add.json` and the bridge's `meeting-attachments.spec.ts` pin it.
 */

import { needsRealBackend, type TypedHandlers } from '@/lib/tauri-mock/handlers/shared'

export const meetingsHandlers = {
  add_meeting: () => {
    throw needsRealBackend('add_meeting')
  },
} satisfies Pick<
  TypedHandlers,
  // A slice of one: `add_meeting_inner` has no other command.
  'add_meeting'
>
