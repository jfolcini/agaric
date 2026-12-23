/**
 * TagPropertiesSection — "Fields and bulk edit", the last of a tag's own
 * sections, closed until it is opened: "Properties for tagged blocks", the
 * keys the tag lists under `tag_properties`, which the blocks tagged with it
 * are offered as empty rows, and "Set on tagged blocks".
 *
 * The keys are picked from the space's own definitions (built-ins and the
 * app's keys are not offered) or created there. Each add or remove is one ordinary
 * `set_property` of the list (removing the last key deletes the property),
 * with an Undo in its toast.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { AddTagField } from '@/components/pages/AddTagField'
import { SetOnTaggedBlocks } from '@/components/pages/SetOnTaggedBlocks'
import { useTagKeys, useTagKeysWrite } from '@/components/pages/use-tag-fields'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { formatPropertyName } from '@/lib/property-utils'
import { reportIpcError } from '@/lib/report-ipc-error'

export interface TagPropertiesSectionProps {
  tagId: string
}

export function TagPropertiesSection({ tagId }: TagPropertiesSectionProps): React.ReactElement {
  const { t } = useTranslation()
  const [collapsed, setCollapsed] = usePreference(PREFERENCES.tagFieldsCollapsed)
  return (
    <section aria-label={t('tagProperties.section')} data-testid="tag-properties">
      <CollapsiblePanelHeader
        isCollapsed={collapsed}
        onToggle={() => setCollapsed((prev) => !prev)}
      >
        {t('tagProperties.section')}
      </CollapsiblePanelHeader>
      {!collapsed && <TagFields tagId={tagId} />}
    </section>
  )
}

function TagFields({ tagId }: TagPropertiesSectionProps): React.ReactElement {
  const { t } = useTranslation()
  const { data: keys = [] } = useTagKeys(tagId)
  const { data: definitions = [], error: defsError } = useSpacePropertyDefList()
  useEffect(() => {
    if (defsError) reportIpcError('TagPropertiesSection', 'tagProperties.loadFailed', defsError, t)
  }, [defsError, t])
  const write = useTagKeysWrite(tagId)

  return (
    <div className="mt-1 space-y-2">
      <h2 className="text-sm font-semibold">{t('tagProperties.title')}</h2>
      <p className="text-xs text-muted-foreground">{t('tagProperties.description')}</p>
      <div className="flex flex-wrap items-center gap-2">
        {keys.map((key) => (
          <Badge key={key} tone="property" className="gap-1 font-mono">
            {formatPropertyName(key)}
            <Button
              variant="ghost"
              size="icon-xs"
              className="touch-hit-area text-muted-foreground hover:text-destructive"
              aria-label={t('tagProperties.removeKey', { key })}
              onClick={() =>
                void write(
                  keys.filter((k) => k !== key),
                  t('tagProperties.keyRemoved', { key }),
                )
              }
            >
              <X className="h-3 w-3" />
            </Button>
          </Badge>
        ))}
        <AddTagField tagId={tagId} />
      </div>
      {keys.length > 0 && <SetOnTaggedBlocks tagId={tagId} keys={keys} definitions={definitions} />}
    </div>
  )
}
