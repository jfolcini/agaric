/**
 * SpaceRowEditor — one Settings › Spaces row: rename, delete and accent.
 *
 * Emptiness state is owned by `SpacesTab` so the IPC fires once
 * per `space.id`, not once per row mount.
 */

import { useTranslation } from 'react-i18next'

import {
  SpaceDeleteBlockedHint,
  SpaceDeleteButton,
} from '@/components/settings/SpacesTab/SpaceDeleteButton'
import { SpaceNameEditor } from '@/components/settings/SpacesTab/SpaceNameEditor'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { unwrap } from '@/lib/app-error'
import { commands, type SpaceRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { accentTokenSwatches } from '@/lib/tag-colors'
import { withoutStep } from '@/stores/undo'

const LOG_MODULE = 'components/settings/SpacesTab/SpaceRowEditor'

export interface SpaceRowEditorProps {
  space: SpaceRow
  /** True when this is the only space — delete forbidden. */
  isLastSpace: boolean
  /** Refresh callback after a successful mutation. */
  onRefresh: () => Promise<void> | void
  /**
   * Emptiness probe result lifted to the parent. `null` =
   * still loading or fetch failed → Delete stays disabled. `true` =
   * no pages, Delete enabled. `false` = ≥1 page, Delete disabled.
   */
  emptiness: boolean | null
}

export function SpaceRowEditor({
  space,
  isLastSpace,
  onRefresh,
  emptiness,
}: SpaceRowEditorProps): React.JSX.Element {
  const { t } = useTranslation()

  const recolour = async (token: string) => {
    try {
      await withoutStep(
        commands
          .setProperty(space.id, 'accent_color', {
            value_text: token,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          })
          .then(unwrap),
      )
    } catch (err) {
      logger.error(LOG_MODULE, 'accent color update failed', { spaceId: space.id }, err)
      notify.error(t('space.accentFailed'))
      return
    }
    await onRefresh()
  }

  return (
    <div data-slot="space-manage-row" className="flex flex-col gap-2 border-b py-3 last:border-b-0">
      <div className="flex items-center gap-2">
        <SpaceNameEditor spaceId={space.id} spaceName={space.name} onRefresh={onRefresh} />
        <SpaceDeleteButton
          spaceId={space.id}
          spaceName={space.name}
          isLastSpace={isLastSpace}
          emptiness={emptiness}
          onRefresh={onRefresh}
        />
      </div>
      <SpaceDeleteBlockedHint emptiness={emptiness} isLastSpace={isLastSpace} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{t('space.accentColorLabel')}:</span>
        <ColorSwatchPicker
          aria-label={t('space.accentColorLabel')}
          swatches={accentTokenSwatches(t)}
          value={space.accent_color ?? undefined}
          onValueChange={(token) => void recolour(token)}
        />
      </div>
    </div>
  )
}
