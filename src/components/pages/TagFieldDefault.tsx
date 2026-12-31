/**
 * TagFieldDefault — the default a tag gives under one of its keys, beside the
 * key in "Fields and bulk edit": the key's typed editor, a × that takes the
 * default away, and for a date the day the block gets the tag. A key whose
 * values are pages has the tag it takes them from instead (`TagFieldPages`),
 * and one that holds a list none.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { isSettableField, rowOf } from '@/components/pages/SetOnTaggedBlocks'
import { TagFieldPages } from '@/components/pages/TagFieldPages'
import { TODAY_DEFAULT, useTagDefaultWrite } from '@/components/pages/use-tag-fields'
import { DateField } from '@/components/properties/DateField'
import { PROPERTY_LABEL_WIDTH } from '@/components/properties/PropertyField'
import { EditorSlot } from '@/components/properties/PropertyRowEditor'
import { usePropertyRowEditor } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { Button } from '@/components/ui/button'
import type { PropertyDefinition } from '@/lib/bindings'
import { formatPropertyName } from '@/lib/property-utils'
import { cn } from '@/lib/utils'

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
  if (props.def?.value_type === 'ref') return <TagFieldPages propKey={props.propKey} />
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
    void write(propKey, raw)
  }
  const prop = rowOf(propKey, value ?? '', valueType)
  const bag = usePropertyRowEditor({ blockId: tagId, prop, def, onSave: save })
  const name = formatPropertyName(propKey, t)
  const label = t('tagProperties.defaultLabel', { key: name })
  const isToday = value === TODAY_DEFAULT

  return (
    <fieldset aria-label={label} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <span aria-hidden className={cn('text-xs text-muted-foreground', PROPERTY_LABEL_WIDTH)}>
        {t('tagProperties.default')}
      </span>
      <div className="min-w-32 max-w-64 flex-1">
        {valueType === 'date' ? (
          <DateField
            value={isToday ? t('tagProperties.defaultToday') : (value ?? '')}
            ariaLabel={label}
            onPick={save}
          />
        ) : (
          <EditorSlot bag={bag} prop={prop} onSave={save} valueLabel={label} unfit={false} />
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
          aria-label={t('tagProperties.removeDefault', { key: name })}
          onClick={() => void write(propKey, null)}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </fieldset>
  )
}
