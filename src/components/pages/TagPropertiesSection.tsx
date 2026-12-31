/**
 * TagPropertiesSection — "Fields and bulk edit", the last of a tag's own
 * sections, closed until it is opened: "Properties for tagged blocks", the
 * keys the tag lists under `tag_properties`, which the blocks tagged with it
 * are offered as empty rows, each with the default a block gets with the tag,
 * and "Set on tagged blocks".
 *
 * The keys are picked from the space's own definitions (built-ins and the
 * app's keys are not offered) or created there. Each add or remove is one ordinary
 * `set_property` of the list (removing the last key deletes the property),
 * with an Undo in its toast.
 */

import type React from 'react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { AddTagField } from '@/components/pages/AddTagField'
import { SetOnTaggedBlocks } from '@/components/pages/SetOnTaggedBlocks'
import { TagFieldDefault } from '@/components/pages/TagFieldDefault'
import { useTagDefaults, useTagKeys, useTagKeysWrite } from '@/components/pages/use-tag-fields'
import { FilterPill } from '@/components/ui/filter-pill'
import { SectionHeading } from '@/components/ui/section-heading'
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
  const { data: defaults = {} } = useTagDefaults(tagId)
  const { data: definitions = [], error: defsError } = useSpacePropertyDefList()
  useEffect(() => {
    if (defsError) reportIpcError('TagPropertiesSection', 'tagProperties.loadFailed', defsError, t)
  }, [defsError, t])
  const write = useTagKeysWrite(tagId)

  return (
    <div className="mt-1 space-y-2">
      <SectionHeading level={2} size="sub">
        {t('tagProperties.title')}
      </SectionHeading>
      <p className="text-xs text-muted-foreground">{t('tagProperties.description')}</p>
      {keys.length > 0 && (
        <ul
          className="grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-2"
          aria-label={t('tagProperties.title')}
        >
          {keys.map((key) => (
            <li key={key} className="col-span-2 grid grid-cols-subgrid items-center">
              <div className="flex min-w-0">
                <FilterPill
                  tone="property"
                  label={formatPropertyName(key, t)}
                  removeAriaLabel={t('tagProperties.removeKey', {
                    key: formatPropertyName(key, t),
                  })}
                  onRemove={() =>
                    void write(
                      keys.filter((k) => k !== key),
                      t('tagProperties.keyRemoved', { key: formatPropertyName(key, t) }),
                    )
                  }
                />
              </div>
              <TagFieldDefault
                tagId={tagId}
                propKey={key}
                def={definitions.find((d) => d.key === key)}
                value={defaults[key] ?? null}
              />
            </li>
          ))}
        </ul>
      )}
      <AddTagField tagId={tagId} />
      {keys.length > 0 && <SetOnTaggedBlocks tagId={tagId} keys={keys} definitions={definitions} />}
    </div>
  )
}
