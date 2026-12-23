import { act, renderHook, waitFor } from '@testing-library/react'

import { type NestedRenamePlan, useNestedRenameQuestion } from '@/lib/nested-rename'

/** Wait for the question about what stands under a renamed name, answer it, and return what it showed. */
export async function answerNestedRename(rename: boolean): Promise<NestedRenamePlan> {
  const { result, unmount } = renderHook(() => useNestedRenameQuestion())
  const question = await waitFor(() => {
    if (result.current === null) throw new Error('no question was asked')
    return result.current
  })
  await act(async () => question.answer(rename))
  unmount()
  return { renames: question.renames, taken: question.taken, spaced: question.spaced }
}
