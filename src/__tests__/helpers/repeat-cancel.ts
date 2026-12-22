import { act, renderHook, waitFor } from '@testing-library/react'

import { type RepeatCancel, useRepeatCancelQuestion } from '@/lib/repeat-cancel'

/** Wait for the question a cancelled repeating task asks, and answer it; `null` dismisses it. */
export async function answerRepeatCancel(answer: RepeatCancel | null): Promise<void> {
  const { result, unmount } = renderHook(() => useRepeatCancelQuestion())
  await waitFor(() => {
    if (result.current === null) throw new Error('no question was asked')
  })
  await act(async () => result.current?.answer(answer))
  unmount()
}
