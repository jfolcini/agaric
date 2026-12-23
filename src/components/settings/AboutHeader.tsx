/** What *About* starts with: the mushroom, the name, and the version to copy into a report. */

import { useQuery } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import { resolveCurrentVersion } from '@/hooks/useUpdateCheck'
import { writeText } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'

export function AboutHeader(): React.ReactElement {
  const { t } = useTranslation()
  const { data: version = null } = useQuery(
    { queryKey: ['app-version'], queryFn: async () => (await resolveCurrentVersion()) ?? null },
    queryClient,
  )

  const copy = async (text: string) => {
    try {
      await writeText(text)
      notify.success(t('help.versionCopied'))
    } catch (err) {
      logger.warn('AboutHeader', 'copying the version failed', undefined, err)
      notify.error(t('help.versionCopyFailed'))
    }
  }

  return (
    <div className="flex items-center gap-3">
      <img src="/agaric.svg" alt="" className="size-10 shrink-0" />
      <div>
        <p className="font-semibold">Agaric</p>
        {version !== null && (
          <p className="flex items-center gap-1 text-sm text-muted-foreground">
            {t('help.version', { version })}
            <IconButton
              variant="ghost"
              size="icon-xs"
              tooltip={t('help.copyVersion')}
              ariaLabel={t('help.copyVersion')}
              onClick={() => void copy(version)}
            >
              <Copy />
            </IconButton>
          </p>
        )}
      </div>
    </div>
  )
}
