/**
 * PropertyRowEditor — renders a single property row with typed input.
 *
 * Supports text, number, date, datetime, select, boolean, and ref value types with
 * inline editing. For select properties, includes a popover to manage the
 * set of allowed options (add / remove / save). For ref properties, includes
 * a page picker popover to search and select a linked page. A definition that
 * holds several values gets the list editor (`ListEditor`) instead.
 *
 * The shared state (`localValue`, the select-options popover
 * state, the ref-picker state, and the various callbacks) lives in
 * {@link usePropertyRowEditor}; this file is the orchestrator that dispatches
 * on `def.value_type` and renders the row layout (label + editor slot +
 * trailing affordances + delete button).
 *
 * Decomposition history: split out of a 575-LOC monolith.
 */

import { type LucideIcon, X } from 'lucide-react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { DatetimeInput } from '@/components/properties/DatetimeInput'
import { PropertyFieldLabel } from '@/components/properties/PropertyField'
import { BooleanEditor } from '@/components/properties/PropertyRowEditor/BooleanEditor'
import { ListEditor } from '@/components/properties/PropertyRowEditor/ListEditor'
import { NumberEditor } from '@/components/properties/PropertyRowEditor/NumberEditor'
import { RefEditor } from '@/components/properties/PropertyRowEditor/RefEditor'
import {
  SelectEditor,
  SelectOptionsPopover,
} from '@/components/properties/PropertyRowEditor/SelectEditor'
import { TextEditor } from '@/components/properties/PropertyRowEditor/TextEditor'
import {
  type UsePropertyRowEditorReturn,
  usePropertyRowEditor,
} from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { UnfitValueMark } from '@/components/properties/UnfitValueMark'
import { useRefTitle } from '@/components/properties/useRefTitle'
import { Button } from '@/components/ui/button'
import type { OpRef, PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { isCanonicalDatetime } from '@/lib/datetime-value'
import { isUnfit, valueForm } from '@/lib/property-fit'
import { formatPropertyName } from '@/lib/property-utils'

export interface PropertyRowEditorProps {
  blockId: string
  prop: PropertyRow
  def: PropertyDefinition | undefined
  icon?: LucideIcon | undefined
  /** May answer whether the value was stored, for `onDelete`. */
  onSave: (rawValue: string) => void | Promise<boolean>
  /**
   * Hears the row's last write, if its editor or `onSave` told of one: the press on the button
   * may have made it, and it may not be answered yet.
   */
  onDelete?: ((lastWrite: Promise<boolean> | undefined) => void) | undefined
  onDefUpdated?: (updatedDef: PropertyDefinition) => void
  /**
   * Called after the editor wrote the value itself, with the ops: a ref's page
   * picked, or a list's items added or removed.
   */
  onRefSaved?: (refs: OpRef[]) => void
  /**
   * See `UsePropertyRowEditorArgs.forceSaveOnBlur`. Set by callers
   * rendering a not-yet-persisted draft row (e.g. `PagePropertyTable`'s
   * text/select add-from-definition draft) so blurring an untouched draft
   * still fires `onSave('')` and the caller can drop it locally instead of
   * leaving a stranded empty row.
   */
  forceSaveOnBlur?: boolean | undefined
}

export function PropertyRowEditor({
  blockId,
  prop,
  def,
  icon,
  onSave,
  onDelete,
  onDefUpdated,
  onRefSaved,
  forceSaveOnBlur,
}: PropertyRowEditorProps) {
  const { t } = useTranslation()
  const lastWrite = useRef<Promise<boolean>>(undefined)
  const save = (rawValue: string): void => {
    lastWrite.current = onSave(rawValue) ?? undefined
  }
  const bag = usePropertyRowEditor({
    blockId,
    prop,
    def,
    onSave: save,
    onDefUpdated,
    onRefSaved,
    forceSaveOnBlur,
  })
  const name = formatPropertyName(prop.key, t)
  const valueLabel = t('pageProperty.valueLabel', { key: name })
  const unfit = isUnfit(prop.key, valueForm(prop), prop.value_text, def, prop.value_list ?? null)
  const refTitle = useRefTitle(prop.value_ref)
  const listDef = listDefinition(prop, def)

  return (
    <div className="property-row flex items-center gap-2 text-sm">
      <PropertyFieldLabel icon={icon} label={name} />
      <div className="min-w-0 flex-1">
        {listDef ? (
          <ListEditor
            blockId={blockId}
            prop={prop}
            def={listDef}
            refPicker={bag.refPicker}
            ariaLabel={valueLabel}
            onWritten={onRefSaved}
            onWrite={(write) => {
              lastWrite.current = write
            }}
          />
        ) : (
          <EditorSlot bag={bag} prop={prop} onSave={save} valueLabel={valueLabel} unfit={unfit} />
        )}
      </div>
      {unfit && <UnfitValueMark propKey={prop.key} value={refTitle ?? bag.currentValue} />}
      {bag.valueType === 'select' && !def?.builtin && (
        <SelectOptionsPopover propKey={prop.key} state={bag.selectOptions} />
      )}
      {onDelete && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          onClick={() => onDelete(lastWrite.current)}
          aria-label={t('pageProperty.deletePropertyLabel', { key: name })}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </div>
  )
}

/**
 * The definition a row's list editor works under: the row's own when it holds
 * several values, and for a list under an undeclared key a list of text, as
 * an imported list's items are. `null` for a row edited as one value.
 */
export function listDefinition(
  prop: PropertyRow,
  def: PropertyDefinition | undefined,
): PropertyDefinition | null {
  if (def?.multiple === true) return def
  if (def !== undefined || prop.value_list == null) return null
  return {
    key: prop.key,
    value_type: 'text',
    options: null,
    created_at: '',
    builtin: false,
    multiple: true,
  }
}

export interface EditorSlotProps {
  bag: UsePropertyRowEditorReturn
  prop: PropertyRow
  onSave: (rawValue: string) => void
  valueLabel: string
  unfit: boolean
  /** See `SelectEditorProps.onClose`. */
  onSelectClose?: (() => void) | undefined
}

export function EditorSlot({
  bag,
  prop,
  onSave,
  valueLabel,
  unfit,
  onSelectClose,
}: EditorSlotProps) {
  switch (bag.valueType) {
    case 'ref': {
      return <RefEditor prop={prop} state={bag.refPicker} ariaLabel={valueLabel} />
    }
    case 'boolean': {
      return <BooleanEditor prop={prop} onSave={onSave} />
    }
    case 'select': {
      return (
        <SelectEditor
          state={bag.select}
          ariaLabel={valueLabel}
          unfitValue={unfit ? bag.currentValue : null}
          onClose={onSelectClose}
        />
      )
    }
    case 'number': {
      return <NumberEditor state={bag.textLike} ariaLabel={valueLabel} />
    }
    case 'date': {
      return <DateField value={bag.currentValue} ariaLabel={valueLabel} onPick={onSave} />
    }
    case 'datetime': {
      const held = prop.value_date
      return (
        <DatetimeInput
          value={held !== null && isCanonicalDatetime(held) ? held : null}
          ariaLabel={valueLabel}
          onCommit={onSave}
          dayAlone={held === null && !unfit ? 'at-once' : undefined}
        />
      )
    }
    default: {
      return <TextEditor state={bag.textLike} ariaLabel={valueLabel} />
    }
  }
}
