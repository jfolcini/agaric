/**
 * The GitHub card of Settings › GitHub & GitLab: a token form until GitHub is
 * connected, then the account, Replace token and Disconnect.
 */

import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import {
  connectedLabel,
  INTEGRATIONS_LOG_MODULE,
  refreshAfterChange,
  useSaveIntegration,
} from '@/components/settings/IntegrationsTab/useSaveIntegration'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { unwrap } from '@/lib/app-error'
import { commands, type Integration } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

const GITHUB_COM = 'github.com'

export function GitHubCard({
  integration,
}: {
  integration: Integration | null
}): React.ReactElement {
  const { t } = useTranslation()
  const [replacing, setReplacing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const replaceButton = useRef<HTMLButtonElement>(null)
  const focusReplaceButton = useRef(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const focusAfterDisconnect = useRef<HTMLElement | null>(null)

  // The form that replaced the button is gone: focus goes back to the button.
  useEffect(() => {
    if (!replacing && focusReplaceButton.current) {
      focusReplaceButton.current = false
      replaceButton.current?.focus()
    }
  }, [replacing])

  const closeReplaceForm = () => {
    focusReplaceButton.current = true
    setReplacing(false)
  }

  const disconnect = async () => {
    try {
      unwrap(await commands.removeIntegration(GITHUB_COM))
    } catch (err) {
      logger.error(INTEGRATIONS_LOG_MODULE, 'disconnecting GitHub failed', undefined, err)
      notify.error(t('integrations.github.disconnectFailed'))
      throw err
    }
    // The Disconnect button that opened the dialog is gone with the connection.
    focusAfterDisconnect.current = titleRef.current
    setReplacing(false)
    notify.success(t('integrations.github.disconnected'))
    await refreshAfterChange()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle ref={titleRef} tabIndex={-1} className="outline-hidden">
          {t('integrations.github.title')}
        </CardTitle>
        <CardDescription>{t('integrations.github.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {integration === null ? (
          <GitHubTokenForm submitLabel={t('integrations.github.connect')} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">{connectedLabel(integration, t)}</p>
              <div className="flex flex-wrap gap-2">
                {!replacing && (
                  <Button
                    ref={replaceButton}
                    variant="outline"
                    size="sm"
                    onClick={() => setReplacing(true)}
                  >
                    {t('integrations.github.replaceToken')}
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    focusAfterDisconnect.current = null
                    setConfirmOpen(true)
                  }}
                >
                  {t('integrations.github.disconnect')}
                </Button>
              </div>
            </div>
            {replacing && (
              <GitHubTokenForm
                submitLabel={t('integrations.github.saveToken')}
                onSaved={closeReplaceForm}
                onCancel={closeReplaceForm}
              />
            )}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        titleKey="integrations.github.disconnectTitle"
        descriptionKey="integrations.github.disconnectDescription"
        confirmKey="integrations.github.disconnect"
        variant="destructive"
        onConfirm={disconnect}
        returnFocusRef={focusAfterDisconnect}
      />
    </Card>
  )
}

/** The token form: Connect while GitHub is not connected, Save token to replace one. */
function GitHubTokenForm({
  submitLabel,
  onSaved,
  onCancel,
}: {
  submitLabel: string
  onSaved?: () => void
  onCancel?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [token, setToken] = useState('')
  const { save, pending, error, clearError } = useSaveIntegration('github')
  const tokenId = useId()
  const errorId = useId()

  const submit = async () => {
    if (token.trim() === '') return
    if (await save(GITHUB_COM, token)) {
      setToken('')
      onSaved?.()
    }
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={tokenId} muted={false}>
          {t('integrations.tokenLabel')}
        </Label>
        <Input
          id={tokenId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the replace form takes the place of the Replace token button that opened it, so focus moves into it
          autoFocus={onCancel !== undefined}
          value={token}
          onChange={(event) => {
            setToken(event.target.value)
            clearError()
          }}
          aria-invalid={error !== null ? true : undefined}
          aria-describedby={error !== null ? errorId : undefined}
        />
        {error !== null && (
          <p id={errorId} className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={pending || token.trim() === ''}
          aria-busy={pending}
        >
          {pending && <Spinner />}
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onCancel}>
            {t('integrations.cancel')}
          </Button>
        )}
      </div>
    </form>
  )
}
