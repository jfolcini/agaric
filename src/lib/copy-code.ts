import { writeText } from '@/lib/clipboard'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

/** Copy a code block's text from a press, and say how it went. */
export function copyCode(code: string): void {
  // Started inside the press: WebKit drops a clipboard write that follows an await.
  writeText(code)
    .then(() => notify.success(i18n.t('pageMode.codeCopied')))
    .catch((err: unknown) => {
      logger.warn('copyCode', 'copy failed', undefined, err)
      notify.error(i18n.t('pageMode.codeCopyFailed'))
    })
}
