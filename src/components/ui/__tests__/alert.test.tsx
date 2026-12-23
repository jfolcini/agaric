import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

describe('Alert', () => {
  it.each([
    ['info', 'status', 'lucide-info'],
    ['warning', 'status', 'lucide-triangle-alert'],
    ['error', 'alert', 'lucide-circle-alert'],
    ['note', 'status', 'lucide-sticky-note'],
  ] as const)('the %s tone is announced as %s, in its own tint and icon', (tone, role, icon) => {
    render(<Alert tone={tone}>The page was cut</Alert>)
    const box = screen.getByRole(role)
    expect(box).toHaveTextContent('The page was cut')
    expect(box).toHaveClass(
      `bg-alert-${tone}`,
      `border-alert-${tone}-border`,
      `text-alert-${tone}-foreground`,
    )
    expect(box.querySelectorAll('svg')).toHaveLength(1)
    expect(box.querySelector('svg')).toHaveClass(icon)
  })

  it('reads title, body, then action', () => {
    render(
      <Alert tone="error" title="Could not load" action={<Button variant="alert">Retry</Button>}>
        Your notes are safe
      </Alert>,
    )
    expect(screen.getByRole('alert').textContent).toBe('Could not loadYour notes are safeRetry')
  })

  it('is no live region with live={false}', () => {
    render(
      <Alert tone="error" live={false}>
        3 rows
      </Alert>,
    )
    expect(screen.getByText('3 rows')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sm is a line of small text', () => {
    render(
      <Alert tone="info" size="sm">
        Pick a page to link
      </Alert>,
    )
    expect(screen.getByRole('status')).toHaveClass('text-xs', 'py-1.5')
    expect(screen.getByRole('status')).not.toHaveClass('text-sm', 'p-3')
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <Alert tone="warning" title="Out of date" action={<Button variant="alert">Rebuild</Button>}>
        Some lists are behind
      </Alert>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
