/**
 * IntegrationsTab — Settings › GitHub & GitLab: the services links to issues,
 * pull requests and merge requests ask for their state.
 *
 * GitHub needs a token (its API answers no anonymous batch); a GitLab server
 * works without one for public projects. The backend checks a token with the
 * provider before it saves it and never returns it, so a field is cleared once
 * its token is saved. Tokens are per device and never synced.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { GitHubCard } from '@/components/settings/IntegrationsTab/GitHubCard'
import { GitLabCard } from '@/components/settings/IntegrationsTab/GitLabCard'
import { useIntegrationsQuery } from '@/hooks/useIssueStatus'

export function IntegrationsTab(): React.ReactElement {
  const { t } = useTranslation()
  const { data, isError, refetch } = useIntegrationsQuery()

  const loadError = isError && (
    <ListErrorState message={t('integrations.loadFailed')} onRetry={() => void refetch()} />
  )
  if (data === undefined) {
    return loadError || <LoadingSkeleton count={4} height="h-10" />
  }

  return (
    <div className="integrations-tab space-y-6">
      <p className="text-sm text-muted-foreground">{t('integrations.description')}</p>
      {loadError}
      <GitHubCard integration={data.find((i) => i.provider === 'github') ?? null} />
      <GitLabCard servers={data.filter((i) => i.provider === 'gitlab')} />
    </div>
  )
}
