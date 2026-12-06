/**
 * The issue or pull-request state a static external link shows in place of its
 * arrow, and names in its accessible name, once `useIssueStatus` knows it.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { RenderContext } from '@/components/RichContentRenderer/context'
import { renderTextInline } from '@/components/RichContentRenderer/marks/text'
import { integrationsQueryKey, _resetIssueStatusBatchForTest } from '@/hooks/useIssueStatus'
import type { Integration, IssueStatus } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

const mockedInvoke = vi.mocked(invoke)

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'me',
}
const PR = 'https://github.com/o/r/pull/7'
const ctx: RenderContext = { interactive: true }

function renderLink(href: string, label = 'Fix the parser') {
  return render(
    <>
      {renderTextInline(
        { type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] },
        'k',
        ctx,
      )}
    </>,
  )
}

function statusCalls(): unknown[][] {
  return mockedInvoke.mock.calls.filter(([command]) => command === 'fetch_issue_statuses')
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetIssueStatusBatchForTest()
  queryClient.setQueryData(integrationsQueryKey, [GITHUB])
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      fetch_issue_statuses: ({ urls }) =>
        (urls as string[])
          .filter((url) => url === PR)
          .map((url): IssueStatus => ({ url, state: 'pr_merged', title: 'Fix the parser' })),
    }),
  )
})

describe('a static external link with an issue status', () => {
  it('shows the state in the arrow’s place and names it', async () => {
    const { container } = renderLink(PR)
    const link = await screen.findByRole('link', {
      name: `Fix the parser, ${t('link.issueState.pr_merged')} ${t('link.opensInNewTab')}`,
    })
    const icon = link.querySelector('[data-issue-state]')
    expect(icon?.getAttribute('data-issue-state')).toBe('pr_merged')
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    // The icon takes the arrow's slot, so the label does not move.
    expect(link.querySelector('svg')).toBeNull()
    expect(icon?.className).toContain('absolute')
    expect(link.className).toContain('pe-[calc(0.8em+0.125rem)]')
    expect(link.textContent).toBe('Fix the parser')
    expect(container.querySelectorAll('[data-issue-state]')).toHaveLength(1)
    expect(statusCalls()).toEqual([['fetch_issue_statuses', { urls: [PR] }]])
  })

  it('keeps the arrow and the plain name until a status is known', async () => {
    renderLink('https://github.com/o/r/issues/404')
    await waitFor(() => {
      expect(statusCalls()).toHaveLength(1)
    })
    const link = screen.getByRole('link', { name: `Fix the parser ${t('link.opensInNewTab')}` })
    expect(link.querySelector('svg.lucide-arrow-up-right')).not.toBeNull()
    expect(link.querySelector('[data-issue-state]')).toBeNull()
  })

  it('asks for nothing on a host that is not configured', () => {
    vi.useFakeTimers()
    try {
      renderLink('https://gitlab.com/g/p/-/issues/1')
      queryClient.setQueryData(integrationsQueryKey, [])
      renderLink(PR, 'Other')
      vi.advanceTimersByTime(100)
      expect(statusCalls()).toEqual([])
      for (const link of screen.getAllByRole('link')) {
        expect(link.querySelector('svg.lucide-arrow-up-right')).not.toBeNull()
        expect(link.querySelector('[data-issue-state]')).toBeNull()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the plain link, and logs, when reading the status fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ fetch_issue_statuses: () => Promise.reject(new Error('offline')) }),
    )
    renderLink(PR)
    await waitFor(() => {
      expect(warn).toHaveBeenCalledTimes(1)
    })
    const link = screen.getByRole('link', { name: `Fix the parser ${t('link.opensInNewTab')}` })
    expect(link.querySelector('svg.lucide-arrow-up-right')).not.toBeNull()
    expect(link.querySelector('[data-issue-state]')).toBeNull()
    warn.mockRestore()
  })

  it('has no a11y violations', async () => {
    const { container } = renderLink(PR)
    await screen.findByRole('link', { name: new RegExp(t('link.issueState.pr_merged')) })
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
