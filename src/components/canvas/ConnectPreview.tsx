/**
 * ConnectPreview — what a connect drag shows (#7214): the line from the pressed dot and, over a
 * card, that card marked as the target. Drawn above the cards, and written to by
 * `useConnectSession` frame by frame, not rendered.
 */

import type React from 'react'

export interface ConnectPreviewProps {
  ref: React.Ref<HTMLDivElement>
}

export function ConnectPreview({ ref }: ConnectPreviewProps): React.ReactElement {
  return (
    <div ref={ref} hidden aria-hidden="true" className="pointer-events-none absolute top-0 left-0">
      <svg className="absolute top-0 left-0 overflow-visible text-primary" width="1" height="1">
        <path
          data-part="line"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeDasharray="6 4"
          data-testid="canvas-connect-preview"
        />
        <path data-part="heads" fill="currentColor" />
      </svg>
      {/* Dashed and set off the card, so it does not read as the selection's solid ring. */}
      <div
        data-part="target"
        hidden
        className="absolute top-0 left-0 rounded-lg outline-2 outline-offset-4 outline-primary outline-dashed"
        data-testid="canvas-connect-target"
      />
    </div>
  )
}
