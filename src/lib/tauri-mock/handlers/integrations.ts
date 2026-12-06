/**
 * Settings › GitHub & GitLab and the issue statuses it unlocks.
 *
 * The backend probes the provider before it saves a token and asks GitHub or
 * GitLab for statuses over the network; the mock has no network, so a token is
 * accepted unless it is the literal `'bad-token'`, and statuses come from
 * `SEED_ISSUE_STATUSES`. Like the backend, it answers only for URLs on a
 * configured host, and github.com cannot be configured without a token.
 */

import type { Integration, IntegrationProvider } from '@/lib/bindings'
import { compareUtf8Bytes } from '@/lib/sqlite-collation'
import { type TypedHandlers, validationRejection } from '@/lib/tauri-mock/handlers/shared'
import { integrations, SEED_ISSUE_STATUSES } from '@/lib/tauri-mock/seed'

const MOCK_ACCOUNT = 'mock-user'
const REJECTED_TOKEN = 'bad-token'
const MAX_URLS_PER_CALL = 100
/** A lowercase host name with an optional port: no scheme, path or spaces. */
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/
const UNFIT_TOKEN_CHAR = /[\s\p{Cc}]/u

function sortedIntegrations(): Integration[] {
  return [...integrations.values()].toSorted(
    (a, b) =>
      Number(a.provider !== 'github') - Number(b.provider !== 'github') ||
      compareUtf8Bytes(a.host, b.host),
  )
}

export const integrationsHandlers = {
  list_integrations: () => sortedIntegrations(),

  set_integration: (args) => {
    const a = args as { host: string; provider: IntegrationProvider; token: string | null }
    const { host, provider } = a
    const token = a.token?.trim() ?? null
    if (!HOST.test(host)) {
      throw validationRejection(`"${host}" is not a host name; enter it as gitlab.example.org`)
    }
    if (provider === 'github' && host !== 'github.com') {
      throw validationRejection('GitHub works with github.com only')
    }
    if (provider === 'github' && token === null) {
      throw validationRejection('GitHub needs a token to show issue status')
    }
    if (token === '') throw validationRejection('the token is empty')
    if (token !== null && UNFIT_TOKEN_CHAR.test(token)) {
      throw validationRejection('the token must not contain spaces or line breaks')
    }
    if (token === REJECTED_TOKEN) {
      throw validationRejection(`${provider === 'github' ? 'GitHub' : host} rejected this token`)
    }
    const integration: Integration = {
      host,
      provider,
      has_token: token !== null,
      account: token === null ? null : MOCK_ACCOUNT,
    }
    integrations.set(host, integration)
    return integration
  },

  remove_integration: (args) => {
    integrations.delete((args as { host: string }).host)
    return null
  },

  fetch_issue_statuses: (args) => {
    const { urls } = args as { urls: string[] }
    if (urls.length > MAX_URLS_PER_CALL) {
      throw validationRejection(`at most ${MAX_URLS_PER_CALL} URLs per call, got ${urls.length}`)
    }
    return SEED_ISSUE_STATUSES.filter(
      (s) => urls.includes(s.url) && integrations.has(new URL(s.url).host),
    )
  },
} satisfies Pick<
  TypedHandlers,
  'list_integrations' | 'set_integration' | 'remove_integration' | 'fetch_issue_statuses'
>
