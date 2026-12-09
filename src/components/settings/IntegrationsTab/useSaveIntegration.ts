/**
 * Saving and removing Settings › GitHub & GitLab entries: the shared steps of
 * the GitHub and GitLab cards.
 */

import type { TFunction } from 'i18next'
import { useState } from 'react'

import { refreshIntegrations } from '@/hooks/useIssueStatus'
import { unwrap } from '@/lib/app-error'
import { commands, type Integration, type IntegrationProvider } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'

export const INTEGRATIONS_LOG_MODULE = 'IntegrationsTab'

/** Re-read the list after a change; a failure shows as the tab's load error. */
export async function refreshAfterChange(): Promise<void> {
  try {
    await refreshIntegrations()
  } catch (err) {
    logger.warn(
      INTEGRATIONS_LOG_MODULE,
      'reading the integrations after a change failed',
      undefined,
      err,
    )
  }
}

/** "Connected as @account", for an entry saved with a token. */
export function connectedLabel(integration: Integration, t: TFunction): string {
  return integration.account === null
    ? t('integrations.connectedWithToken')
    : t('integrations.connectedAs', { account: integration.account })
}

/** Saves one entry; the backend's reason for refusing it is kept for the form that sent it. */
export function useSaveIntegration(provider: IntegrationProvider) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<UiCopy | null>(null)

  const save = async (host: string, token: string | null): Promise<boolean> => {
    setPending(true)
    setError(null)
    try {
      unwrap(await commands.setIntegration(host, provider, token))
      await refreshAfterChange()
      return true
    } catch (err) {
      logger.warn(INTEGRATIONS_LOG_MODULE, 'saving the integration failed', { host, provider }, err)
      setError(formatErrorForDisplay(err))
      return false
    } finally {
      setPending(false)
    }
  }

  return { save, pending, error, clearError: () => setError(null) }
}
