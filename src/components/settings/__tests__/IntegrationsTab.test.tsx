/**
 * Tests for IntegrationsTab — Settings › GitHub & GitLab.
 *
 * The backend is an in-memory integrations map behind `mockInvokeCommands`, so
 * every assertion reads what the map holds, or what the tab shows after it
 * read `list_integrations` again, never only the call shape.
 *
 * Validates:
 *  - Loading skeleton, then the intro, GitHub's token form and GitLab's empty
 *    list with gitlab.com prefilled (not once gitlab.com is listed).
 *  - Connect, Replace token and Disconnect for GitHub; Add server (with and
 *    without a token, and again to replace a token) and Remove for GitLab.
 *  - A saved token is never shown or kept in a field.
 *  - Every IPC's rejection: a rejected token shows the backend's reason next
 *    to the form that sent it; a failed remove keeps its dialog open; a failed
 *    load offers Retry.
 *  - `axe(container)` on the empty and the connected tab.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { IntegrationsTab } from '@/components/settings/IntegrationsTab'
import type { AppError, Integration, IntegrationProvider } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'

const mockedInvoke = vi.mocked(invoke)

/** The token the fake backend's provider probe refuses. */
const REJECTED_TOKEN = 'bad-token'

/** The account each token belongs to, as the provider names it. */
const ACCOUNTS: Record<string, string> = {
  ghp_secret: 'octocat',
  ghp_new: 'hubot',
  'glpat-secret': 'dev',
  'glpat-new': 'maintainer',
}

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'octocat',
}
const GITLAB_PUBLIC: Integration = {
  host: 'gitlab.com',
  provider: 'gitlab',
  has_token: false,
  account: null,
}
const GITLAB_SELF_HOSTED: Integration = {
  host: 'gitlab.example.org',
  provider: 'gitlab',
  has_token: true,
  account: 'dev',
}

/** What the fake backend holds, by host. */
let stored: Map<string, Integration>

function seed(...rows: Integration[]): void {
  stored = new Map(rows.map((row) => [row.host, row]))
}

function rejection(message: string): AppError {
  return { kind: 'validation', message: `Validation error: ${message}` }
}

/** The backend, with any command replaced by `overrides`. */
function useBackend(overrides: TypedInvokeHandlers = {}): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      list_integrations: () =>
        [...stored.values()].toSorted(
          (a, b) =>
            Number(a.provider !== 'github') - Number(b.provider !== 'github') ||
            a.host.localeCompare(b.host),
        ),
      set_integration: (args) => {
        const { host, provider, token } = args as {
          host: string
          provider: IntegrationProvider
          token: string | null
        }
        if (token === REJECTED_TOKEN) {
          return Promise.reject(rejection(`${host} rejected this token`))
        }
        const integration: Integration = {
          host,
          provider,
          has_token: token !== null,
          account: token === null ? null : (ACCOUNTS[token] ?? 'mock-user'),
        }
        stored.set(host, integration)
        return integration
      },
      remove_integration: (args) => {
        stored.delete(args['host'] as string)
        return null
      },
      ...overrides,
    }),
  )
}

/** The card under a heading; `hidden`, since an open dialog hides the tab from the a11y tree. */
function card(titleKey: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name: t(titleKey), hidden: true })
  return heading.closest('[data-slot="card"]') as HTMLElement
}
const githubCard = () => card('integrations.github.title')
const gitlabCard = () => card('integrations.gitlab.title')

async function renderLoaded() {
  const result = render(<IntegrationsTab />)
  await screen.findByRole('heading', { level: 2, name: t('integrations.github.title') })
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  seed()
  useBackend()
})

describe('IntegrationsTab', () => {
  it('shows a skeleton while loading, then the intro, the token form and no GitLab servers', async () => {
    render(<IntegrationsTab />)
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')

    await screen.findByRole('heading', { level: 2, name: t('integrations.github.title') })
    expect(screen.getByText(t('integrations.description'))).toBeInTheDocument()
    const token = within(githubCard()).getByLabelText(t('integrations.tokenLabel'))
    expect(token).toHaveAttribute('type', 'password')
    expect(token).toHaveValue('')
    expect(
      within(githubCard()).getByRole('button', { name: t('integrations.github.connect') }),
    ).toBeDisabled()
    expect(within(gitlabCard()).getByText(t('integrations.gitlab.empty'))).toBeInTheDocument()
    expect(within(gitlabCard()).getByLabelText(t('integrations.gitlab.hostLabel'))).toHaveValue(
      'gitlab.com',
    )
    expect(
      within(gitlabCard()).getByLabelText(t('integrations.gitlab.tokenLabel')),
    ).toHaveAttribute('type', 'password')
  })

  describe('GitHub', () => {
    it('Connect saves the token and the tab, read afresh, shows its account and no token', async () => {
      const user = userEvent.setup()
      const { unmount } = await renderLoaded()

      await user.type(
        within(githubCard()).getByLabelText(t('integrations.tokenLabel')),
        'ghp_secret',
      )
      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.connect') }),
      )

      expect(
        await within(githubCard()).findByText(
          t('integrations.connectedAs', { account: 'octocat' }),
        ),
      ).toBeInTheDocument()
      expect(mockedInvoke).toHaveBeenCalledWith('set_integration', {
        host: 'github.com',
        provider: 'github',
        token: 'ghp_secret',
      })
      expect(stored.get('github.com')).toEqual({
        host: 'github.com',
        provider: 'github',
        has_token: true,
        account: 'octocat',
      })
      expect(within(githubCard()).queryByLabelText(t('integrations.tokenLabel'))).toBeNull()
      expect(document.body.innerHTML).not.toContain('ghp_secret')

      unmount()
      queryClient.clear()
      await renderLoaded()
      expect(
        within(githubCard()).getByText(t('integrations.connectedAs', { account: 'octocat' })),
      ).toBeInTheDocument()
    })

    it('a token GitHub rejects shows its reason beside the GitHub form and saves nothing', async () => {
      const user = userEvent.setup()
      await renderLoaded()
      const token = within(githubCard()).getByLabelText(t('integrations.tokenLabel'))

      await user.type(token, REJECTED_TOKEN)
      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.connect') }),
      )

      const alert = await within(githubCard()).findByRole('alert')
      // The backend's reason, without its `Validation error: ` prefix.
      expect(alert.textContent).toBe('github.com rejected this token')
      expect(token).toHaveAttribute('aria-invalid', 'true')
      expect(token).toHaveAccessibleDescription('github.com rejected this token')
      expect(within(gitlabCard()).queryByRole('alert')).toBeNull()
      expect(stored.size).toBe(0)

      // Editing the token clears the stale reason.
      await user.type(token, 'x')
      expect(within(githubCard()).queryByRole('alert')).toBeNull()
    })

    it('shows a spinner on Connect and disables it while the save is pending', async () => {
      useBackend({ set_integration: () => new Promise<Integration>(() => {}) })
      const user = userEvent.setup()
      await renderLoaded()

      await user.type(within(githubCard()).getByLabelText(t('integrations.tokenLabel')), 'ghp_x')
      const connect = within(githubCard()).getByRole('button', {
        name: t('integrations.github.connect'),
      })
      await user.click(connect)

      expect(connect).toBeDisabled()
      expect(connect).toHaveAttribute('aria-busy', 'true')
      expect(connect.querySelector('.animate-spin')).not.toBeNull()
    })

    it('Replace token saves the new token in place and hands focus back to Replace token', async () => {
      seed({ ...GITHUB, account: 'old-account' })
      const user = userEvent.setup()
      await renderLoaded()
      expect(
        within(githubCard()).getByText(t('integrations.connectedAs', { account: 'old-account' })),
      ).toBeInTheDocument()

      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.replaceToken') }),
      )
      const token = within(githubCard()).getByLabelText(t('integrations.tokenLabel'))
      expect(token).toHaveFocus()
      await user.type(token, 'ghp_new')
      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.saveToken') }),
      )

      expect(
        await within(githubCard()).findByText(t('integrations.connectedAs', { account: 'hubot' })),
      ).toBeInTheDocument()
      expect(stored.get('github.com')?.account).toBe('hubot')
      expect(document.body.innerHTML).not.toContain('ghp_new')
      expect(within(githubCard()).queryByLabelText(t('integrations.tokenLabel'))).toBeNull()
      await waitFor(() => {
        expect(
          within(githubCard()).getByRole('button', {
            name: t('integrations.github.replaceToken'),
          }),
        ).toHaveFocus()
      })
    })

    it('Cancel closes the replace form, keeps the token and hands focus back', async () => {
      seed(GITHUB)
      const user = userEvent.setup()
      await renderLoaded()

      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.replaceToken') }),
      )
      await user.type(within(githubCard()).getByLabelText(t('integrations.tokenLabel')), 'ghp_no')
      await user.click(within(githubCard()).getByRole('button', { name: t('integrations.cancel') }))

      expect(within(githubCard()).queryByLabelText(t('integrations.tokenLabel'))).toBeNull()
      expect(stored.get('github.com')).toEqual(GITHUB)
      await waitFor(() => {
        expect(
          within(githubCard()).getByRole('button', {
            name: t('integrations.github.replaceToken'),
          }),
        ).toHaveFocus()
      })
    })

    it('Disconnect asks first, then forgets the token and shows the token form again', async () => {
      seed(GITHUB)
      const user = userEvent.setup()
      await renderLoaded()

      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.disconnect') }),
      )
      const dialog = await screen.findByRole('alertdialog', {
        name: t('integrations.github.disconnectTitle'),
      })
      await user.click(
        within(dialog).getByRole('button', { name: t('integrations.github.disconnect') }),
      )

      expect(
        await within(githubCard()).findByLabelText(t('integrations.tokenLabel')),
      ).toBeInTheDocument()
      expect(stored.has('github.com')).toBe(false)
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(t('integrations.github.disconnected'))
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull()
      })
    })

    it('a failed disconnect keeps the dialog open and GitHub connected', async () => {
      seed(GITHUB)
      useBackend({ remove_integration: () => Promise.reject(rejection('disk full')) })
      const user = userEvent.setup()
      await renderLoaded()

      await user.click(
        within(githubCard()).getByRole('button', { name: t('integrations.github.disconnect') }),
      )
      const dialog = await screen.findByRole('alertdialog')
      await user.click(
        within(dialog).getByRole('button', { name: t('integrations.github.disconnect') }),
      )

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          t('integrations.github.disconnectFailed'),
        )
      })
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
      expect(stored.get('github.com')).toEqual(GITHUB)
      expect(
        within(githubCard()).getByText(t('integrations.connectedAs', { account: 'octocat' })),
      ).toBeInTheDocument()
    })
  })

  describe('GitLab', () => {
    const addServer = () =>
      within(gitlabCard()).getByRole('button', { name: t('integrations.gitlab.addServer') })
    const hostField = () => within(gitlabCard()).getByLabelText(t('integrations.gitlab.hostLabel'))
    const tokenField = () =>
      within(gitlabCard()).getByLabelText(t('integrations.gitlab.tokenLabel'))

    it('adds the prefilled gitlab.com without a token as public projects only', async () => {
      const user = userEvent.setup()
      await renderLoaded()

      await user.click(addServer())

      const row = await within(gitlabCard()).findByRole('listitem')
      expect(row).toHaveTextContent('gitlab.com')
      expect(row).toHaveTextContent(t('integrations.gitlab.publicOnly'))
      expect(mockedInvoke).toHaveBeenCalledWith('set_integration', {
        host: 'gitlab.com',
        provider: 'gitlab',
        token: null,
      })
      expect(stored.get('gitlab.com')).toEqual(GITLAB_PUBLIC)
      expect(within(gitlabCard()).queryByText(t('integrations.gitlab.empty'))).toBeNull()
      expect(hostField()).toHaveValue('')
    })

    it('adds a self-hosted server with a token and clears both fields', async () => {
      const user = userEvent.setup()
      await renderLoaded()

      await user.clear(hostField())
      await user.type(hostField(), '  gitlab.example.org ')
      await user.type(tokenField(), 'glpat-secret')
      await user.click(addServer())

      const row = await within(gitlabCard()).findByRole('listitem')
      expect(row).toHaveTextContent('gitlab.example.org')
      expect(row).toHaveTextContent(t('integrations.connectedAs', { account: 'dev' }))
      expect(stored.get('gitlab.example.org')?.has_token).toBe(true)
      expect(hostField()).toHaveValue('')
      expect(tokenField()).toHaveValue('')
    })

    it('adds a server pasted as an address with capitals under its bare host', async () => {
      const user = userEvent.setup()
      await renderLoaded()

      await user.clear(hostField())
      await user.type(hostField(), 'https://GitLab.Example.org/group/project')
      await user.click(addServer())

      const row = await within(gitlabCard()).findByRole('listitem')
      expect(row).toHaveTextContent('gitlab.example.org')
      expect([...stored.keys()]).toEqual(['gitlab.example.org'])
    })

    it('adding a listed server again replaces its token', async () => {
      seed(GITLAB_PUBLIC)
      const user = userEvent.setup()
      await renderLoaded()
      // gitlab.com is listed, so the form does not offer it again.
      expect(hostField()).toHaveValue('')

      await user.type(hostField(), 'gitlab.com')
      await user.type(tokenField(), 'glpat-new')
      await user.click(addServer())

      expect(
        await within(gitlabCard()).findByText(
          t('integrations.connectedAs', { account: 'maintainer' }),
        ),
      ).toBeInTheDocument()
      expect(within(gitlabCard()).getAllByRole('listitem')).toHaveLength(1)
      expect(stored.get('gitlab.com')?.has_token).toBe(true)
    })

    it('a server the backend rejects shows its reason beside the Add server form only', async () => {
      const user = userEvent.setup()
      await renderLoaded()

      await user.type(tokenField(), REJECTED_TOKEN)
      await user.click(addServer())

      const alert = await within(gitlabCard()).findByRole('alert')
      expect(alert.textContent).toBe('gitlab.com rejected this token')
      expect(within(githubCard()).queryByRole('alert')).toBeNull()
      expect(stored.size).toBe(0)
      expect(hostField()).toHaveValue('gitlab.com')
    })

    it('Remove asks first, then forgets the server', async () => {
      seed(GITLAB_PUBLIC, GITLAB_SELF_HOSTED)
      const user = userEvent.setup()
      await renderLoaded()
      expect(within(gitlabCard()).getAllByRole('listitem')).toHaveLength(2)

      await user.click(
        within(gitlabCard()).getByRole('button', {
          name: t('integrations.gitlab.removeAria', { host: 'gitlab.example.org' }),
        }),
      )
      const dialog = await screen.findByRole('alertdialog', {
        name: t('integrations.gitlab.removeTitle', { host: 'gitlab.example.org' }),
      })
      await user.click(
        within(dialog).getByRole('button', { name: t('integrations.gitlab.remove') }),
      )

      await waitFor(() => {
        expect(within(gitlabCard()).getAllByRole('listitem')).toHaveLength(1)
      })
      expect(within(gitlabCard()).getByRole('listitem')).toHaveTextContent('gitlab.com')
      expect([...stored.keys()]).toEqual(['gitlab.com'])
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        t('integrations.gitlab.removed', { host: 'gitlab.example.org' }),
      )
    })

    it('a failed remove keeps the dialog open and the server listed', async () => {
      seed(GITLAB_SELF_HOSTED)
      useBackend({ remove_integration: () => Promise.reject(rejection('disk full')) })
      const user = userEvent.setup()
      await renderLoaded()

      await user.click(
        within(gitlabCard()).getByRole('button', {
          name: t('integrations.gitlab.removeAria', { host: 'gitlab.example.org' }),
        }),
      )
      const dialog = await screen.findByRole('alertdialog')
      await user.click(
        within(dialog).getByRole('button', { name: t('integrations.gitlab.remove') }),
      )

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          t('integrations.gitlab.removeFailed', { host: 'gitlab.example.org' }),
        )
      })
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
      expect(stored.has('gitlab.example.org')).toBe(true)
      expect(within(gitlabCard()).getByRole('listitem', { hidden: true })).toHaveTextContent(
        'gitlab.example.org',
      )
    })
  })

  it('a failed load shows the error with Retry, and Retry loads the tab', async () => {
    let fail = true
    useBackend({
      list_integrations: () => (fail ? Promise.reject(rejection('database is locked')) : [GITHUB]),
    })
    const user = userEvent.setup()
    render(<IntegrationsTab />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(t('integrations.loadFailed'))
    expect(screen.queryByRole('heading', { name: t('integrations.github.title') })).toBeNull()

    fail = false
    await user.click(within(alert).getByRole('button', { name: t('action.retry') }))

    expect(
      await screen.findByText(t('integrations.connectedAs', { account: 'octocat' })),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('has no a11y violations with nothing connected', async () => {
    const { container } = await renderLoaded()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('has no a11y violations with GitHub and two GitLab servers connected', async () => {
    seed(GITHUB, GITLAB_PUBLIC, GITLAB_SELF_HOSTED)
    const { container } = await renderLoaded()
    expect(within(gitlabCard()).getAllByRole('listitem')).toHaveLength(2)
    expect(await axe(container)).toHaveNoViolations()
  })
})
