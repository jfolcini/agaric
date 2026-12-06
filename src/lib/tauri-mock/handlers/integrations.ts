/**
 * Settings › Integrations and the issue statuses it unlocks.
 *
 * The backend probes the provider before it saves a token and asks GitHub or
 * GitLab for statuses over the network; the mock has no network, so a token is
 * accepted unless it is the literal `'bad-token'`, and statuses come from
 * `SEED_ISSUE_STATUSES`. Like the backend, it answers only for URLs on a
 * configured host, and for github.com only with a token.
 */

import type { Integration, IntegrationProvider } from '@/lib/bindings'
import { type TypedHandlers, validationRejection } from '@/lib/tauri-mock/handlers/shared'
import { integrations, SEED_ISSUE_STATUSES } from '@/lib/tauri-mock/seed'

const MOCK_ACCOUNT = 'mock-user'
const REJECTED_TOKEN = 'bad-token'
const MAX_URLS_PER_CALL = 100

function sortedIntegrations(): Integration[] {
  return [...integrations.values()].toSorted(
    (a, b) =>
      Number(a.provider !== 'github') - Number(b.provider !== 'github') ||
      a.host.localeCompare(b.host),
  )
}

function hostAnswers(url: string): boolean {
  let host: string
  try {
    host = new URL(url).host
  } catch {
    return false
  }
  const integration = integrations.get(host)
  return integration !== undefined && (integration.provider !== 'github' || integration.has_token)
}

export const integrationsHandlers = {
  list_integrations: () => sortedIntegrations(),

  set_integration: (args) => {
    const a = args as { host: string; provider: IntegrationProvider; token: string | null }
    const host = a.host.trim().toLowerCase()
    const token = a.token?.trim() ?? null
    if (host === '' || /[\s/]/.test(host)) {
      throw validationRejection(`"${a.host}" is not a host name; enter it as gitlab.example.org`)
    }
    if (a.provider === 'github' && host !== 'github.com') {
      throw validationRejection('GitHub works with github.com only')
    }
    if (a.provider === 'github' && !token) {
      throw validationRejection('GitHub needs a token to show issue status')
    }
    if (token === REJECTED_TOKEN) {
      throw validationRejection(`${host} rejected this token`)
    }
    const integration: Integration = {
      host,
      provider: a.provider,
      has_token: token !== null && token !== '',
      account: token ? MOCK_ACCOUNT : null,
    }
    integrations.set(host, integration)
    return integration
  },

  remove_integration: (args) => {
    integrations.delete((args as { host: string }).host)
    return null
  },

  get_issue_statuses: (args) => {
    const { urls } = args as { urls: string[] }
    if (urls.length > MAX_URLS_PER_CALL) {
      throw validationRejection(`at most ${MAX_URLS_PER_CALL} URLs per call, got ${urls.length}`)
    }
    return SEED_ISSUE_STATUSES.filter((s) => urls.includes(s.url) && hostAnswers(s.url))
  },
} satisfies Pick<
  TypedHandlers,
  'list_integrations' | 'set_integration' | 'remove_integration' | 'get_issue_statuses'
>
