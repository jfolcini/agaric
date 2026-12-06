/**
 * The mock's Settings › GitHub & GitLab commands: `set_integration` saves any
 * token but `'bad-token'` under the account `'mock-user'` (the backend probes
 * the provider instead), `list_integrations` never returns a token, and
 * `fetch_issue_statuses` answers from `SEED_ISSUE_STATUSES` for configured hosts
 * only.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import type { Integration, IntegrationProvider, IssueStatus } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_ISSUE_STATUSES, seedBlocks } from '@/lib/tauri-mock/seed'

function set(host: string, provider: IntegrationProvider, token: string | null): Integration {
  return dispatch('set_integration', { host, provider, token }) as Integration
}

function list(): Integration[] {
  return dispatch('list_integrations', {}) as Integration[]
}

function statuses(urls: string[]): IssueStatus[] {
  return dispatch('fetch_issue_statuses', { urls }) as IssueStatus[]
}

function validation(message: string): unknown {
  return expect.objectContaining({ kind: 'validation', message })
}

const SEEDED_URLS = SEED_ISSUE_STATUSES.map((s) => s.url)
const onHost = (host: string) => SEED_ISSUE_STATUSES.filter((s) => new URL(s.url).host === host)

beforeEach(() => {
  seedBlocks()
})

describe('set_integration (mock)', () => {
  it('saves a host under the mock account and lists it without its token', () => {
    expect(set('github.com', 'github', ' ghp_secret ')).toEqual({
      host: 'github.com',
      provider: 'github',
      has_token: true,
      account: 'mock-user',
    })
    expect(set('gitlab.com', 'gitlab', null)).toEqual({
      host: 'gitlab.com',
      provider: 'gitlab',
      has_token: false,
      account: null,
    })

    expect(list()).toEqual([
      { host: 'github.com', provider: 'github', has_token: true, account: 'mock-user' },
      { host: 'gitlab.com', provider: 'gitlab', has_token: false, account: null },
    ])
    expect(JSON.stringify(list())).not.toContain('ghp_secret')
  })

  it('replaces what a host had when it is saved again', () => {
    set('gitlab.com', 'gitlab', 'glpat-1')
    set('gitlab.com', 'gitlab', null)

    expect(list()).toEqual([
      { host: 'gitlab.com', provider: 'gitlab', has_token: false, account: null },
    ])
  })

  it.each([
    ['github.com', 'github', 'GitHub rejected this token'],
    ['gitlab.com', 'gitlab', 'gitlab.com rejected this token'],
  ] as const)('rejects bad-token on %s and saves nothing', (host, provider, message) => {
    expect(() => set(host, provider, 'bad-token')).toThrow(validation(message))
    expect(list()).toEqual([])
  })

  it.each([
    ['another host', 'gitlab.com', 'ghp_x', 'GitHub works with github.com only'],
    ['no token', 'github.com', null, 'GitHub needs a token to show issue status'],
    ['a blank token', 'github.com', '   ', 'the token is empty'],
  ])('rejects GitHub with %s', (_name, host, token, message) => {
    expect(() => set(host, 'github', token)).toThrow(validation(message))
    expect(list()).toEqual([])
  })

  it.each([
    'GitLab.com',
    'https://gitlab.com',
    'gitlab.com/group',
    ' gitlab.com',
    '',
    'gitlab:port',
  ])('rejects the host %j', (host) => {
    expect(() => set(host, 'gitlab', null)).toThrow(
      validation(`"${host}" is not a host name; enter it as gitlab.example.org`),
    )
    expect(list()).toEqual([])
  })

  it.each([
    ['   ', 'the token is empty'],
    ['glpat one', 'the token must not contain spaces or line breaks'],
    ['glpat\u0007', 'the token must not contain spaces or line breaks'],
  ])('rejects the token %j', (token, message) => {
    expect(() => set('gitlab.com', 'gitlab', token)).toThrow(validation(message))
    expect(list()).toEqual([])
  })
})

describe('list_integrations (mock)', () => {
  it('lists github.com first, then the gitlab hosts in byte order', () => {
    set('gitlab:8443', 'gitlab', null)
    set('gitlab.lan', 'gitlab', null)
    set('github.com', 'github', 'ghp_x')
    set('gitlab.com', 'gitlab', null)

    expect(list().map((i) => i.host)).toEqual([
      'github.com',
      'gitlab.com',
      'gitlab.lan',
      'gitlab:8443',
    ])
  })
})

describe('remove_integration (mock)', () => {
  it('forgets the host and keeps the others', () => {
    set('github.com', 'github', 'ghp_x')
    set('gitlab.com', 'gitlab', null)

    expect(dispatch('remove_integration', { host: 'github.com' })).toBeNull()
    expect(list().map((i) => i.host)).toEqual(['gitlab.com'])
  })
})

describe('fetch_issue_statuses (mock)', () => {
  it('answers nothing while no host is configured', () => {
    expect(statuses(SEEDED_URLS)).toEqual([])
  })

  it('answers for a configured host only: gitlab without a token, github.com only once it has one', () => {
    set('gitlab.com', 'gitlab', null)
    expect(() => set('github.com', 'github', null)).toThrow(
      validation('GitHub needs a token to show issue status'),
    )
    expect(statuses(SEEDED_URLS)).toEqual(onHost('gitlab.com'))

    set('github.com', 'github', 'ghp_x')
    expect(statuses(SEEDED_URLS)).toEqual(SEED_ISSUE_STATUSES)

    dispatch('remove_integration', { host: 'gitlab.com' })
    expect(statuses(SEEDED_URLS)).toEqual(onHost('github.com'))
  })

  it('answers only the urls asked', () => {
    set('github.com', 'github', 'ghp_x')
    const [first] = onHost('github.com')
    if (!first) throw new Error('the seed has no github.com status')

    expect(statuses([first.url, 'https://github.com/agaric-demo/notes/issues/999'])).toEqual([
      first,
    ])
  })

  it('rejects more than 100 urls and accepts 100', () => {
    set('github.com', 'github', 'ghp_x')
    const urls = Array.from(
      { length: 101 },
      (_, i) => `https://github.com/agaric-demo/notes/issues/${i + 1}`,
    )

    expect(() => statuses(urls)).toThrow(validation('at most 100 URLs per call, got 101'))
    expect(statuses(urls.slice(0, 100))).toEqual(
      onHost('github.com').filter((s) => urls.slice(0, 100).includes(s.url)),
    )
  })
})

describe('seedBlocks', () => {
  it('clears the integrations', () => {
    set('github.com', 'github', 'ghp_x')

    seedBlocks()

    expect(list()).toEqual([])
    expect(statuses(SEEDED_URLS)).toEqual([])
  })
})
