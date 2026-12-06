import type React from 'react'

import type { IssueState } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const LABEL_KEYS: Record<IssueState, string> = {
  issue_open: 'link.issueState.issueOpen',
  issue_in_progress: 'link.issueState.issueInProgress',
  issue_completed: 'link.issueState.issueCompleted',
  issue_not_planned: 'link.issueState.issueNotPlanned',
  issue_duplicate: 'link.issueState.issueDuplicate',
  issue_closed: 'link.issueState.issueClosed',
  pr_draft: 'link.issueState.prDraft',
  pr_open: 'link.issueState.prOpen',
  pr_merged: 'link.issueState.prMerged',
  pr_closed: 'link.issueState.prClosed',
}

export function issueStateLabel(state: IssueState): string {
  return i18n.t(LABEL_KEYS[state])
}

/**
 * The glyph of an issue's or pull request's state. Its shape and colour are CSS
 * keyed on `data-issue-state` (index.css), which the editor's link decoration
 * (`issue-status-icon.ts`) draws from too. Decorative: the caller names the state.
 */
export function IssueStateIcon({
  state,
  className,
}: {
  state: IssueState
  className?: string
}): React.ReactElement {
  return (
    <span
      className={cn('issue-state-icon', className)}
      data-issue-state={state}
      aria-hidden="true"
    />
  )
}
