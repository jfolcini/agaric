/**
 * The batched issue-status loader and the hooks over it: one
 * `fetch_issue_statuses` per flush window, chunks of at most 100 URLs, no IPC for
 * a host Integrations does not enable, and the integrations list read from the
 * cache that `prefetchIntegrations` / `refreshIntegrations` fill.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  mockInvokeCommands,
  type TypedInvokeHandler,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import {
  _resetIssueStatusBatchForTest,
  configuredIntegrations,
  integrationsQueryKey,
  issueStatusHostEnabled,
  loadIssueStatus,
  prefetchIntegrations,
  refreshIntegrations,
  useIntegrationsQuery,
  useIssueStatus,
} from '@/hooks/useIssueStatus'
import type { Integration, IssueState, IssueStatus } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

const mockedInvoke = vi.mocked(invoke)

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'octocat',
}
const GITHUB_NO_TOKEN: Integration = { ...GITHUB, has_token: false, account: null }
const GITLAB: Integration = {
  host: 'gitlab.com',
  provider: 'gitlab',
  has_token: false,
  account: null,
}

const ISSUE = 'https://github.com/acme/app/issues/1'
const PULL = 'https://github.com/acme/app/pull/2'
const MR = 'https://gitlab.com/acme/app/-/merge_requests/3'

function status(url: string, state: IssueState): IssueStatus {
  return { url, state, title: null }
}

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/** Answers like the backend: the known statuses among the URLs asked, nothing for the rest. */
function answerFrom(known: readonly IssueStatus[]): TypedInvokeHandler<'fetch_issue_statuses'> {
  return ({ urls }) => known.filter((s) => (urls as string[]).includes(s.url))
}

/** The `urls` of every `fetch_issue_statuses` call, in call order. */
function statusCalls(): string[][] {
  return mockedInvoke.mock.calls
    .filter(([command]) => command === 'fetch_issue_statuses')
    .map(([, args]) => (args as { urls: string[] }).urls)
}

function configure(integrations: Integration[]): void {
  queryClient.setQueryData(integrationsQueryKey, integrations)
}

/** Run the fake clock inside `act`, so the renders it causes land before the next assertion. */
async function settle(ms = 50): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetIssueStatusBatchForTest()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('loadIssueStatus', () => {
  it('asks once, when the window closes, for every url asked within it', async () => {
    stubInvoke({
      fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open'), status(MR, 'pr_draft')]),
    })

    const first = loadIssueStatus(ISSUE)
    await vi.advanceTimersByTimeAsync(29)
    const second = loadIssueStatus(MR)
    const again = loadIssueStatus(ISSUE)
    const unknown = loadIssueStatus(PULL)
    expect(statusCalls()).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(statusCalls()).toEqual([[ISSUE, MR, PULL]])
    await expect(Promise.all([first, second, again, unknown])).resolves.toEqual([
      status(ISSUE, 'issue_open'),
      status(MR, 'pr_draft'),
      status(ISSUE, 'issue_open'),
      null,
    ])

    const later = loadIssueStatus(MR)
    await vi.advanceTimersByTimeAsync(30)
    expect(statusCalls()).toEqual([[ISSUE, MR, PULL], [MR]])
    await expect(later).resolves.toEqual(status(MR, 'pr_draft'))
  })

  it('splits more than 100 urls into calls of at most 100, and answers every url', async () => {
    const urls = Array.from(
      { length: 250 },
      (_, i) => `https://github.com/acme/app/issues/${i + 1}`,
    )
    stubInvoke({
      fetch_issue_statuses: ({ urls: asked }) =>
        (asked as string[]).map((url) => status(url, 'issue_open')),
    })

    const answers = Promise.all(urls.map((url) => loadIssueStatus(url)))
    await vi.advanceTimersByTimeAsync(30)

    expect(statusCalls()).toEqual([urls.slice(0, 100), urls.slice(100, 200), urls.slice(200)])
    expect((await answers).map((s) => s?.url)).toEqual(urls)
  })

  it('answers null and warns when the call fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const cause = new Error('backend down')
    stubInvoke({ fetch_issue_statuses: () => Promise.reject(cause) })

    const answers = Promise.all([loadIssueStatus(ISSUE), loadIssueStatus(MR)])
    await vi.advanceTimersByTimeAsync(30)

    await expect(answers).resolves.toEqual([null, null])
    expect(warn).toHaveBeenCalledWith(
      'useIssueStatus',
      'reading issue statuses failed',
      { count: 2 },
      cause,
    )
  })

  it('a batch left unflushed by an earlier test neither joins nor stalls the next one', async () => {
    void loadIssueStatus(PULL)
    // Leaving fake timers drops the batch's timer without ever firing it.
    vi.useRealTimers()
    _resetIssueStatusBatchForTest()
    vi.useFakeTimers()
    stubInvoke({ fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open')]) })

    const answer = loadIssueStatus(ISSUE)
    await vi.advanceTimersByTimeAsync(30)

    expect(statusCalls()).toEqual([[ISSUE]])
    await expect(answer).resolves.toEqual(status(ISSUE, 'issue_open'))
  })
})

describe('issueStatusHostEnabled', () => {
  const gitlabOnPort: Integration = { ...GITLAB, host: 'gitlab.lan:8443' }

  it.each([
    ['github.com with a token', ISSUE, [GITHUB], true],
    ['github.com without a token', ISSUE, [GITHUB_NO_TOKEN], false],
    ['a gitlab host without a token', MR, [GITLAB], true],
    ['a host Integrations does not list', MR, [GITHUB], false],
    ['a gitlab host on its port', 'https://gitlab.lan:8443/a/b/-/issues/1', [gitlabOnPort], true],
    ['the same host on another port', 'https://gitlab.lan/a/b/-/issues/1', [gitlabOnPort], false],
    ['an href that is not a url', 'not a url', [GITHUB], false],
  ])('%s', (_name, href, integrations, expected) => {
    expect(issueStatusHostEnabled(href, integrations)).toBe(expected)
  })
})

describe('useIssueStatus', () => {
  it('links on configured hosts share one call and show their own status', async () => {
    configure([GITHUB, GITLAB])
    stubInvoke({
      fetch_issue_statuses: answerFrom([
        status(ISSUE, 'issue_in_progress'),
        status(MR, 'pr_merged'),
      ]),
    })

    const { result } = renderHook(() => [
      useIssueStatus(ISSUE),
      useIssueStatus(PULL),
      useIssueStatus(MR),
    ])
    await settle()

    expect(statusCalls()).toEqual([[ISSUE, PULL, MR]])
    expect(result.current).toEqual([
      status(ISSUE, 'issue_in_progress'),
      null,
      status(MR, 'pr_merged'),
    ])
  })

  // Nothing is stubbed: any IPC, `list_integrations` included, fails the test.
  it.each([
    ['nothing is loaded', null],
    ['github.com has no token', [GITHUB_NO_TOKEN]],
  ])('asks nothing and shows nothing when %s', async (_name, integrations) => {
    if (integrations) configure(integrations)

    const { result } = renderHook(() => [
      useIssueStatus(ISSUE),
      useIssueStatus(MR),
      useIssueStatus(null),
    ])
    await settle(100)

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(result.current).toEqual([null, null, null])
  })
})

describe('refreshIntegrations', () => {
  it('a link on a host just added starts asking', async () => {
    configure([])
    const { result } = renderHook(() => useIssueStatus(ISSUE))
    await settle()
    expect(result.current).toBeNull()

    stubInvoke({
      list_integrations: () => [GITHUB],
      fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open')]),
    })
    await act(async () => {
      const refreshed = refreshIntegrations()
      await vi.advanceTimersByTimeAsync(50)
      await refreshed
    })
    await settle()

    expect(result.current).toEqual(status(ISSUE, 'issue_open'))
    expect(statusCalls()).toEqual([[ISSUE]])
  })

  it('a shown link asks again and shows the new state', async () => {
    configure([GITHUB])
    stubInvoke({ fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open')]) })
    const { result } = renderHook(() => useIssueStatus(ISSUE))
    await settle()
    expect(result.current).toEqual(status(ISSUE, 'issue_open'))

    stubInvoke({
      list_integrations: () => [GITHUB],
      fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_completed')]),
    })
    await act(async () => {
      const refreshed = refreshIntegrations()
      await vi.advanceTimersByTimeAsync(50)
      await refreshed
    })
    await settle()

    expect(result.current).toEqual(status(ISSUE, 'issue_completed'))
    expect(statusCalls()).toEqual([[ISSUE], [ISSUE]])
  })

  it('a link on a host just removed shows nothing', async () => {
    configure([GITHUB])
    stubInvoke({ fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open')]) })
    const { result } = renderHook(() => useIssueStatus(ISSUE))
    await settle()
    expect(result.current).toEqual(status(ISSUE, 'issue_open'))

    // Still answering ISSUE, so only the host check can hide its status.
    stubInvoke({
      list_integrations: () => [],
      fetch_issue_statuses: answerFrom([status(ISSUE, 'issue_open')]),
    })
    await act(async () => {
      const refreshed = refreshIntegrations()
      await vi.advanceTimersByTimeAsync(50)
      await refreshed
    })
    await settle()

    expect(result.current).toBeNull()
  })

  it('rejects with the error when the list cannot be read', async () => {
    const cause = new Error('integrations file unreadable')
    stubInvoke({ list_integrations: () => Promise.reject(cause) })

    await expect(refreshIntegrations()).rejects.toBe(cause)
  })
})

describe('prefetchIntegrations', () => {
  it('fills the cache links read, and it outlives a stretch with no link shown', async () => {
    stubInvoke({ list_integrations: () => [GITHUB, GITLAB] })

    await prefetchIntegrations()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(configuredIntegrations()).toEqual([GITHUB, GITLAB])
  })

  it('logs and resolves when the list cannot be read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const cause = new Error('integrations file unreadable')
    stubInvoke({ list_integrations: () => Promise.reject(cause) })

    await expect(prefetchIntegrations()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(
      'useIssueStatus',
      'listing the integrations failed',
      undefined,
      cause,
    )
    expect(configuredIntegrations()).toEqual([])
  })
})

describe('useIntegrationsQuery', () => {
  it('fetches the list itself', async () => {
    stubInvoke({ list_integrations: () => [GITLAB] })

    const { result } = renderHook(() => useIntegrationsQuery())
    await settle()

    expect(result.current.data).toEqual([GITLAB])
  })

  it('exposes a failed list as the query error', async () => {
    const cause = new Error('integrations file unreadable')
    stubInvoke({ list_integrations: () => Promise.reject(cause) })

    const { result } = renderHook(() => useIntegrationsQuery())
    await settle()

    expect(result.current.error).toBe(cause)
  })
})
