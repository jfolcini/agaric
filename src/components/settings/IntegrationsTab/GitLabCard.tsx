/**
 * The GitLab card of Settings › GitHub & GitLab: the servers added, each with
 * Remove, and the form that adds one or saves a listed one with a new token.
 */

import { Server, Trash2 } from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import {
  connectedLabel,
  INTEGRATIONS_LOG_MODULE,
  refreshAfterChange,
  useSaveIntegration,
} from '@/components/settings/IntegrationsTab/useSaveIntegration'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { FieldError } from '@/components/ui/field-error'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SectionHeading } from '@/components/ui/section-heading'
import { unwrap } from '@/lib/app-error'
import { commands, type Integration } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

const GITLAB_COM = 'gitlab.com'

/** The host the backend takes from what was typed: lowercase, without a pasted address's scheme or path. */
function hostOf(typed: string): string {
  const host = typed.trim().toLowerCase()
  if (!host.includes('://')) return host
  try {
    return new URL(host).host
  } catch {
    return host
  }
}

export function GitLabCard({ servers }: { servers: Integration[] }): React.ReactElement {
  const { t } = useTranslation()
  const [removeTarget, setRemoveTarget] = useState<Integration | null>(null)
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const focusAfterRemove = useRef<HTMLElement | null>(null)

  const remove = async () => {
    if (removeTarget === null) return
    const { host } = removeTarget
    try {
      unwrap(await commands.removeIntegration(host))
    } catch (err) {
      logger.error(INTEGRATIONS_LOG_MODULE, 'removing a GitLab server failed', { host }, err)
      notify.error(t('integrations.gitlab.removeFailed', { host }))
      throw err
    }
    // The row whose Remove button opened the dialog is gone.
    focusAfterRemove.current = titleRef.current
    notify.success(t('integrations.gitlab.removed', { host }))
    await refreshAfterChange()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle id={titleId} ref={titleRef} tabIndex={-1} className="outline-hidden">
          {t('integrations.gitlab.title')}
        </CardTitle>
        <CardDescription>{t('integrations.gitlab.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {servers.length === 0 ? (
          <EmptyState
            compact
            headingLevel="p"
            icon={Server}
            message={t('integrations.gitlab.empty')}
            description={t('integrations.gitlab.emptyDescription')}
          />
        ) : (
          <ul className="divide-y rounded-md border" aria-labelledby={titleId}>
            {servers.map((server) => (
              <li key={server.host} className="flex items-center gap-2 p-3">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium break-all">{server.host}</p>
                  <p className="text-xs text-muted-foreground">
                    {server.has_token
                      ? connectedLabel(server, t)
                      : t('integrations.gitlab.publicOnly')}
                  </p>
                </div>
                <IconButton
                  variant="ghost"
                  size="icon-sm"
                  ariaLabel={t('integrations.gitlab.removeAria', { host: server.host })}
                  tooltip={t('integrations.gitlab.remove')}
                  onClick={() => {
                    focusAfterRemove.current = null
                    setRemoveTarget(server)
                  }}
                >
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <GitLabServerForm
          initialHost={servers.some((s) => s.host === GITLAB_COM) ? '' : GITLAB_COM}
        />
      </CardContent>
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null)
        }}
        titleKey="integrations.gitlab.removeTitle"
        descriptionKey="integrations.gitlab.removeDescription"
        confirmKey="integrations.gitlab.remove"
        values={{ host: removeTarget?.host ?? '' }}
        variant="destructive"
        onConfirm={remove}
        returnFocusRef={focusAfterRemove}
      />
    </Card>
  )
}

/** Adds a server, or saves a listed one again with a new token (the backend upserts by host). */
function GitLabServerForm({ initialHost }: { initialHost: string }): React.ReactElement {
  const { t } = useTranslation()
  const [host, setHost] = useState(initialHost)
  const [token, setToken] = useState('')
  const { save, pending, error, clearError } = useSaveIntegration('gitlab')
  const headingId = useId()
  const hostId = useId()
  const tokenId = useId()
  const errorId = useId()
  const hintId = useId()

  const submit = async () => {
    if (host.trim() === '') return
    if (await save(hostOf(host), token.trim() === '' ? null : token)) {
      setHost('')
      setToken('')
    }
  }

  const describedBy = error !== null ? `${errorId} ${hintId}` : hintId
  return (
    <form
      className="space-y-3"
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <SectionHeading level={3} id={headingId} size="sub">
        {t('integrations.gitlab.addServer')}
      </SectionHeading>
      <div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={hostId} muted={false}>
              {t('integrations.gitlab.hostLabel')}
            </Label>
            <Input
              id={hostId}
              value={host}
              placeholder={GITLAB_COM}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="url"
              onChange={(event) => {
                setHost(event.target.value)
                clearError()
              }}
              aria-invalid={error !== null ? true : undefined}
              aria-describedby={describedBy}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={tokenId} muted={false}>
              {t('integrations.gitlab.tokenLabel')}
            </Label>
            <Input
              id={tokenId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(event) => {
                setToken(event.target.value)
                clearError()
              }}
              aria-invalid={error !== null ? true : undefined}
              aria-describedby={describedBy}
            />
          </div>
        </div>
        {error !== null && <FieldError id={errorId}>{error}</FieldError>}
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {t('integrations.gitlab.resaveHint')}
      </p>
      <Button type="submit" size="sm" loading={pending} disabled={host.trim() === ''}>
        {t('integrations.gitlab.addServer')}
      </Button>
    </form>
  )
}
