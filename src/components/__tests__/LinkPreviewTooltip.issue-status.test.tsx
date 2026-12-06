/**
 * The issue or pull-request state in the link preview: the tooltip names it,
 * prefers the provider's title where the page gave none, and drops the
 * "(not found)" tag for a page the anonymous fetch could not read while the
 * token could.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { integrationsQueryKey, _resetIssueStatusBatchForTest } from '@/hooks/useIssueStatus'
import type { LinkPreviewState } from '@/hooks/useLinkPreview'
import type { Integration, IssueStatus, LinkMetadata } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

const mockUseLinkPreview = vi.fn<(container: unknown) => LinkPreviewState>()

vi.mock('@/hooks/useLinkPreview', () => ({
  useLinkPreview: (container: unknown) => mockUseLinkPreview(container),
}))
vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({ x: 50, y: 120 }),
  flip: vi.fn(() => ({})),
  shift: vi.fn(() => ({})),
}))

import { LinkPreviewTooltip } from '@/components/LinkPreviewTooltip'

const mockedInvoke = vi.mocked(invoke)

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'me',
}
const ISSUE = 'https://github.com/o/private/issues/3'
const PAGE: LinkMetadata = {
  url: ISSUE,
  title: 'Parser drops the last line · Issue #3',
  favicon_url: null,
  description: null,
  fetched_at: 1704067200000,
  auth_required: false,
  not_found: false,
}

function hover(metadata: LinkMetadata | null, isLoading = false) {
  mockUseLinkPreview.mockReturnValue({
    url: ISSUE,
    metadata,
    anchorRect: new DOMRect(50, 100, 150, 20),
    isLoading,
  })
  return render(<LinkPreviewTooltip container={document.createElement('div')} />)
}

function answerStatus(status: Omit<IssueStatus, 'url'> | null): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      fetch_issue_statuses: () => (status === null ? [] : [{ url: ISSUE, ...status }]),
    }),
  )
}

async function stateLine(): Promise<HTMLElement> {
  return screen.findByTestId('link-preview-issue-state')
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetIssueStatusBatchForTest()
  queryClient.setQueryData(integrationsQueryKey, [GITHUB])
  answerStatus({ state: 'issue_in_progress', title: 'Parser drops the last line' })
})

describe('LinkPreviewTooltip with an issue status', () => {
  it('names the state, with its icon, under the page title', async () => {
    hover(PAGE)
    const line = await stateLine()
    expect(line).toHaveTextContent(t('link.issueState.issue_in_progress'))
    expect(line.querySelector('[data-issue-state]')?.getAttribute('data-issue-state')).toBe(
      'issue_in_progress',
    )
    const tooltip = screen.getByTestId('link-preview-tooltip')
    expect(within(tooltip).getByText('Parser drops the last line · Issue #3')).toBeInTheDocument()
  })

  it('shows the provider’s title, and no not-found tag, for a page only the token can read', async () => {
    hover({ ...PAGE, title: null, not_found: true })
    await stateLine()
    const tooltip = screen.getByTestId('link-preview-tooltip')
    expect(within(tooltip).getByText('Parser drops the last line')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-not-found-tag')).not.toBeInTheDocument()
    expect(within(tooltip).queryByText(ISSUE)).not.toBeInTheDocument()
  })

  it('shows the provider’s title in place of the address behind a sign-in page', async () => {
    hover({ ...PAGE, title: 'Sign in to GitHub', auth_required: true })
    await stateLine()
    const tooltip = screen.getByTestId('link-preview-tooltip')
    expect(within(tooltip).getByText('Parser drops the last line')).toBeInTheDocument()
    expect(within(tooltip).queryByText(ISSUE)).not.toBeInTheDocument()
  })

  it('falls back to the address when neither the page nor the provider has a title', async () => {
    answerStatus({ state: 'pr_draft', title: null })
    hover({ ...PAGE, title: null })
    expect(await stateLine()).toHaveTextContent(t('link.issueState.pr_draft'))
    expect(screen.getByText(ISSUE)).toBeInTheDocument()
  })

  it('names the state while the page is still loading', async () => {
    hover(null, true)
    expect(await stateLine()).toHaveTextContent(t('link.issueState.issue_in_progress'))
  })

  it('keeps the not-found tag and shows no state for a link with no status', async () => {
    answerStatus(null)
    hover({ ...PAGE, title: null, not_found: true })
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('fetch_issue_statuses', { urls: [ISSUE] })
    })
    expect(screen.getByTestId('link-preview-not-found-tag')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-issue-state')).not.toBeInTheDocument()
  })

  it('shows the plain preview, and logs, when reading the status fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ fetch_issue_statuses: () => Promise.reject(new Error('offline')) }),
    )
    hover({ ...PAGE, title: null, not_found: true })
    await waitFor(() => {
      expect(warn).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByTestId('link-preview-not-found-tag')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-issue-state')).not.toBeInTheDocument()
    warn.mockRestore()
  })

  it('has no a11y violations', async () => {
    const { container } = hover(PAGE)
    await stateLine()
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
