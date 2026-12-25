/**
 * TagFieldDefault — the default a tag gives under one of its keys, beside the
 * key in "Fields and bulk edit": the key's typed editor, a × that takes the
 * default away, and for a date the day the block gets the tag. A key whose
 * values are pages or a list takes none: their editors write to a block.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { isSettableField, rowOf } from '@/components/pages/SetOnTaggedBlocks'
import { TODAY_DEFAULT, useTagDefaultWrite } from '@/components/pages/use-tag-fields'
import { DateField } from '@/components/properties/DateField'
import { EditorSlot } from '@/components/properties/PropertyRowEditor'
import { usePropertyRowEditor } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { Button } from '@/components/ui/button'
import type { PropertyDefinition } from '@/lib/bindings'
import { notify } from '@/lib/notify'
import { buildPropertyParams } from '@/lib/property-save-utils'

export interface TagFieldDefaultProps {
  tagId: string
  propKey: string
  def: PropertyDefinition | undefined
  /** The default as it is stored, or null for none. */
  value: string | null
}

export function TagFieldDefault(props: TagFieldDefaultProps): React.ReactElement {
  const { t } = useTranslation()
  if (isSettableField(props.def)) return <DefaultEditor {...props} />
  return <span className="text-xs text-muted-foreground">{t('tagProperties.noDefault')}</span>
}

function DefaultEditor({ tagId, propKey, def, value }: TagFieldDefaultProps): React.ReactElement {
  const { t } = useTranslation()
  const write = useTagDefaultWrite(tagId)
  const valueType = def?.value_type ?? 'text'
  const save = (raw: string): void => {
    if (raw.trim() === '') {
      if (value !== null) void write(propKey, null)
      return
    }
    const built = buildPropertyParams(tagId, propKey, raw, valueType)
    if (!built.ok) {
      notify.error(t(`property.${built.error}`))
      return
    }
    void write(propKey, built.params.valueDate ?? raw)
  }
  const prop = rowOf(propKey, value ?? '', valueType)
  const bag = usePropertyRowEditor({ blockId: tagId, prop, def, onSave: save })
  const label = t('tagProperties.defaultLabel', { key: propKey })
  const isToday = value === TODAY_DEFAULT

  return (
    <fieldset aria-label={label} className="flex min-w-0 items-center gap-2 text-sm">
      <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
        {t('tagProperties.default')}
      </span>
      <div className="min-w-0 max-w-64 flex-1">
        {valueType === 'date' ? (
          <DateField
            value={isToday ? t('tagProperties.defaultToday') : (value ?? '')}
            ariaLabel={label}
            onPick={save}
          />
        ) : (
          <EditorSlot
            bag={bag}
            prop={prop}
            onSave={save}
            valueLabel={label}
            hasCreateNewPage={false}
            unfit={false}
          />
        )}
      </div>
      {valueType === 'date' && !isToday && (
        <Button variant="ghost" size="xs" onClick={() => void write(propKey, TODAY_DEFAULT)}>
          {t('tagProperties.defaultToday')}
        </Button>
      )}
      {value !== null && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          aria-label={t('tagProperties.removeDefault', { key: propKey })}
          onClick={() => void write(propKey, null)}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </fieldset>
  )
}
