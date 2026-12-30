/** *Share…* on Android: text for whatever app the reader picks. */

import { blocksAsText } from '@/components/block-tree/copy-blocks'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { shareText } from '@/lib/platform/android-share-bridge'

/**
 * Android ends an app that hands over more than about 1 MB. A character is two bytes, and the text
 * goes twice: Android copies it into the intent's `ClipData`.
 */
const SHARE_LIMIT = 200_000

/** Share each page's `roots` and what is under them as plain text, under `title` where there is one. */
export async function shareBlocks(rootsByPage: string[][], title = ''): Promise<void> {
  try {
    const body = await blocksAsText(rootsByPage, 'plainText')
    const text = [title, body.trimEnd()].filter((part) => part !== '').join('\n\n')
    if (text === '') return
    if (text.length > SHARE_LIMIT) notify.error(t('pageHeader.shareTooLong'))
    else if (!shareText(title, text)) notify.error(t('pageHeader.shareFailed'))
  } catch (err) {
    logger.error('share-blocks', 'reading the text to share failed', undefined, err)
    notify.error(t('pageHeader.shareFailed'))
  }
}
