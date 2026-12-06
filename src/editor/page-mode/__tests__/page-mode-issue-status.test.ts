/**
 * Page mode draws an external link's issue or pull-request state as block mode
 * does (`issue-status-icon.test.ts`), in every block of its one document, and
 * a status arriving is no edit to save.
 */

import { invoke } from '@tauri-apps/api/core'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  blockId,
  openPage,
  type Row,
  rowsOf,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { integrationsQueryKey } from '@/hooks/useIssueStatus'
import type { Integration, IssueStatus } from '@/lib/bindings'
import { queryClient } from '@/lib/query-client'

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'me',
}
const PR = 'https://github.com/o/r/pull/7'
const ISSUE = 'https://github.com/o/r/issues/3'

let ed: Editor

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  queryClient.setQueryData(integrationsQueryKey, [GITHUB])
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      get_issue_statuses: ({ urls }) =>
        (urls as string[]).map((url): IssueStatus => ({
          url,
          state: url === PR ? 'pr_open' : 'issue_completed',
          title: null,
        })),
    }),
  )
})

afterEach(() => {
  ed.destroy()
  // A status request still waiting for its batch would never go out, nor would any after it.
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
})

describe('page mode', () => {
  it('draws each block’s link state from one request, and leaves the document as it was', async () => {
    const rows: Row[] = [
      [blockId(1), 0, `see [a pull](${PR})`],
      [blockId(2), 1, `and [an issue](${ISSUE})`],
    ]
    ed = openPage(rows)
    const updates = vi.fn()
    ed.on('update', updates)
    const before = ed.state.doc
    await vi.advanceTimersByTimeAsync(100)
    const drawn = [...ed.view.dom.querySelectorAll('a.external-link [data-issue-state]')].map(
      (el) => `${el.getAttribute('data-issue-state')}:${el.textContent}`,
    )
    expect(drawn).toEqual(['pr_open:a pull', 'issue_completed:an issue'])
    expect(vi.mocked(invoke).mock.calls).toEqual([['get_issue_statuses', { urls: [PR, ISSUE] }]])
    expect(ed.state.doc).toBe(before)
    expect(rowsOf(ed.state.doc)).toEqual(rows)
    expect(updates).not.toHaveBeenCalled()
  })
})
