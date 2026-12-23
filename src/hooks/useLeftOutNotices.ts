/**
 * useLeftOutNotices — tell the user which values of a template a new day or a
 * meeting was made without.
 *
 * A property's type can change under a value the template holds: text under a
 * key that is a reference now. The page is made anyway, and the backend emits
 * `template:values-left-out` with what it left out. The toast stays until
 * dismissed: nothing else on the page shows that a value is missing.
 *
 * No-op outside Tauri (browser dev sessions without `__TAURI_INTERNALS__`).
 * Mount once in `App.tsx`.
 */

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { clampText } from '@/lib/text-utils'

/** Must mirror `EVENT_VALUES_LEFT_OUT` in `src-tauri/src/commands/pages/markdown_paste.rs`. */
const VALUES_LEFT_OUT_EVENT = 'template:values-left-out'

/** One entry of the payload (Rust `LeftOutValue`, which rides the event, not specta). */
interface LeftOutValue {
  key: string
  value: string
}

function showLeftOutToast(leftOut: LeftOutValue[]): void {
  const named = leftOut.map(({ key, value }) => `${key}: ${clampText(value, 40)}`)
  notify.warning(
    i18n.t('journal.templateValuesLeftOut', { count: named.length, value: named[0] }),
    {
      id: 'template-values-left-out',
      duration: Number.POSITIVE_INFINITY,
      ...(named.length > 1 && {
        description: named.join('\n'),
        classNames: { description: 'whitespace-pre-line' },
      }),
    },
  )
}

export function useLeftOutNotices(): void {
  const enabled = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  useTauriEventListener<LeftOutValue[]>(
    VALUES_LEFT_OUT_EVENT,
    (event) => {
      showLeftOutToast(event.payload)
    },
    {
      enabled,
      onError: (err) => {
        logger.warn(
          'useLeftOutNotices',
          `Failed to listen to ${VALUES_LEFT_OUT_EVENT}`,
          undefined,
          err,
        )
      },
    },
  )
}
