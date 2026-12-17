import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { logger } from '@/lib/logger'

// The chunk fails to load (offline, stale deploy): the crash screen must
// still render and the failed preload must be logged, not swallowed.
vi.mock('@/components/dialogs/BugReportDialog', () => {
  throw new Error('chunk load failed')
})

function Boom(): React.ReactElement {
  throw new Error('render boom')
}

describe('ErrorBoundary — bug-report chunk preload failure', () => {
  it('logs the failed preload and still shows the crash screen', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )

    expect(screen.getByRole('button', { name: /Report this crash/i })).toBeInTheDocument()
    await vi.waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        'ErrorBoundary',
        'BugReportDialog preload failed',
        undefined,
        expect.anything(),
      )
    })
  })

  it('has no a11y violations on the crash screen', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { container } = render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
