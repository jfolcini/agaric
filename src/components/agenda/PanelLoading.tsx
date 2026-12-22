/**
 * A day panel's first read, before it knows whether it has a row: nothing to
 * see, but not empty, so the task column does not say "No tasks here." yet.
 */

import type React from 'react'

export function PanelLoading(): React.ReactElement {
  return <span hidden data-testid="panel-loading" />
}
