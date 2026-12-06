import type React from 'react'

import type { IssueState } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export function issueStateLabel(state: IssueState): string {
  return i18n.t(`link.issueState.${state}`)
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
