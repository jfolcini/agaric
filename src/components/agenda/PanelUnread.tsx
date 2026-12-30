/**
 * A day panel that has no row but may not be empty, since its read is still in
 * flight or failed: nothing to see, but not empty, so the task column does not
 * say "No tasks from other pages.".
 */

import type React from 'react'

export function PanelUnread(): React.ReactElement {
  return <span hidden data-testid="panel-unread" />
}
