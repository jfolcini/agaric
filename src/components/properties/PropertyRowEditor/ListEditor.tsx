/**
 * ListEditor — the items of a property whose definition holds several values:
 * each item a removable chip, then an add control of the item type
 * (text and url an input, number one for a number, date the date editor, datetime
 * that and a time input, its items shown in local time, select
 * the options not yet in the list, ref the page picker). Every change writes
 * the whole list (`savePropertyList`), after the one before it; removing the
 * last item deletes the property. An item the list holds is not added again.
 * Text is split at its commas, as a `key:: value` line is, and Backspace in the
 * empty field takes the last item away. A ref item shows its target's title.
 */

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { DatetimeInput } from '@/components/properties/DatetimeInput'
import { RefEditor } from '@/components/properties/PropertyRowEditor/RefEditor'
import { parseSelectOptions } from '@/components/properties/PropertyRowEditor/shared'
import type { RefPickerEditorState } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { useRefTitle } from '@/components/properties/useRefTitle'
import { FilterPill } from '@/components/ui/filter-pill'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { afterPress } from '@/hooks/useEditorBlur'
import type { OpRef, PropertyDefinition, PropertyList, PropertyRow } from '@/lib/bindings'
import { isComposingKey } from '@/lib/composing-key'
import { formatDatetimeForDisplay } from '@/lib/datetime-value'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { splitListItems } from '@/lib/property-list'
import { readNumber, savePropertyList } from '@/lib/property-save-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { trackWrite } from '@/lib/unanswered-writes'
import { unsavedField } from '@/lib/unsaved-field'

export interface ListEditorProps {
  blockId: string
  prop: PropertyRow
  def: PropertyDefinition
  refPicker: RefPickerEditorState
  /** The list's name, `{{key}} value`. */
  ariaLabel: string
  onWritten?: ((refs: OpRef[]) => void) | undefined
}

export function ListEditor({
  blockId,
  prop,
  def,
  refPicker,
  ariaLabel,
  onWritten,
}: ListEditorProps): React.ReactElement {
  const { t } = useTranslation()
  const stored = prop.value_list
  const [items, setItems] = useState(stored ?? [])
  // A press outside the fields writes what they hold, and a new line of chips would move the
  // pressed button from under it before its click.
  useEffect(() => {
    let latest = true
    afterPress(() => {
      if (latest) setItems(stored ?? [])
    })
    return () => {
      latest = false
    }
  }, [stored])
  const [busy, setBusy] = useState(false)
  const writes = useRef(0)
  const lastWrite = useRef<Promise<unknown>>(Promise.resolve())
  // The list as last written: a change made before `prop` shows it builds on it.
  const held = useRef(items)
  useEffect(() => {
    if (writes.current === 0) held.current = prop.value_list ?? []
  }, [prop.value_list])

  const write = async (change: (list: PropertyList) => PropertyList): Promise<boolean> => {
    const before = lastWrite.current
    writes.current += 1
    setBusy(true)
    const written = trackWrite(before.then(() => save(change(held.current))))
    lastWrite.current = written
    const ok = await written
    writes.current -= 1
    if (writes.current === 0) setBusy(false)
    return ok
  }
  const save = async (next: PropertyList): Promise<boolean> => {
    if (next === held.current) return true
    try {
      const refs = await savePropertyList(blockId, prop.key, next)
      held.current = next
      onWritten?.(refs)
      return true
    } catch (err) {
      logger.error('ListEditor', 'Failed to save list property', { blockId, key: prop.key }, err)
      notify.error(t('pageProperty.saveFailed'))
      return false
    }
  }

  const addLabel = t('property.addListItem', { key: formatPropertyName(prop.key, t) })
  return (
    <fieldset
      aria-label={ariaLabel}
      className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-none p-0"
    >
      {items.map((item, index) => (
        <ListItemChip
          // oxlint-disable-next-line react/no-array-index-key -- a list may hold one value twice, so the position is the only identity an item has
          key={`${index}:${String(item)}`}
          item={item}
          isRef={def.value_type === 'ref'}
          onRemove={() =>
            void write((list) => {
              const at = list[index] === item ? index : list.indexOf(item)
              return at === -1 ? list : list.filter((_, i) => i !== at)
            })
          }
        />
      ))}
      <AddItemControl
        def={def}
        items={items}
        refPicker={refPicker}
        ariaLabel={addLabel}
        disabled={busy}
        onAdd={(...added) =>
          write((list) => {
            const more = [...new Set(added)].filter((item) => !list.includes(item))
            return more.length === 0 ? list : [...list, ...more]
          })
        }
        // The only item stays: without it the property goes, and this field with it.
        onRemoveLast={() => void write((list) => (list.length > 1 ? list.slice(0, -1) : list))}
      />
    </fieldset>
  )
}

interface ListItemChipProps {
  item: PropertyList[number]
  isRef: boolean
  onRemove: () => void
}

function ListItemChip({ item, isRef, onRemove }: ListItemChipProps): React.ReactElement {
  const { t } = useTranslation()
  const title = useRefTitle(isRef && typeof item === 'string' ? item : null)
  const label = title ?? formatDatetimeForDisplay(String(item))
  return (
    <FilterPill
      label={label}
      onRemove={onRemove}
      removeAriaLabel={t('property.removeListItem', { item: label })}
    />
  )
}

interface AddItemControlProps {
  def: PropertyDefinition
  items: PropertyList
  refPicker: RefPickerEditorState
  ariaLabel: string
  disabled: boolean
  /** Resolves whether the items were written. */
  onAdd: (...items: (string | number)[]) => Promise<boolean>
  onRemoveLast: () => void
}

function AddItemControl(props: AddItemControlProps): React.ReactElement {
  const { def, items, refPicker, ariaLabel, disabled, onAdd, onRemoveLast } = props
  switch (def.value_type) {
    case 'ref': {
      return (
        <div className="min-w-32 flex-1">
          <RefEditor
            prop={{
              key: def.key,
              value_text: null,
              value_num: null,
              value_date: null,
              value_ref: null,
              value_bool: null,
            }}
            held={items}
            state={refPicker}
            ariaLabel={ariaLabel}
          />
        </div>
      )
    }
    case 'select': {
      return <AddSelectItem def={def} items={items} ariaLabel={ariaLabel} onAdd={onAdd} />
    }
    case 'date': {
      return (
        <DateField
          className="w-auto min-w-24 flex-1"
          value=""
          ariaLabel={ariaLabel}
          onPick={(day) => void onAdd(day)}
        />
      )
    }
    case 'datetime': {
      return (
        <DatetimeInput
          value={null}
          ariaLabel={ariaLabel}
          busy={disabled}
          onCommit={onAdd}
          dayAlone="on-leaving"
        />
      )
    }
    default: {
      return (
        <AddTypedItem
          type={def.value_type}
          ariaLabel={ariaLabel}
          busy={disabled}
          onAdd={onAdd}
          onRemoveLast={onRemoveLast}
        />
      )
    }
  }
}

function AddTypedItem({
  type,
  ariaLabel,
  busy,
  onAdd,
  onRemoveLast,
}: Pick<AddItemControlProps, 'ariaLabel' | 'onAdd' | 'onRemoveLast'> & {
  type: string
  busy: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const number = type === 'number'
  const [draft, setDraft] = useState('')
  const add = async (): Promise<void> => {
    const text = draft.trim()
    if (text === '') return
    // An address keeps its commas, and in a number one is the decimal point.
    const items = number ? [readNumber(text)] : type === 'url' ? [text] : splitListItems(text)
    if (!items.every((item) => item !== null)) {
      notify.error(t('property.invalidNumber'))
      return
    }
    if (await onAdd(...items)) setDraft('')
  }
  const unsaved = unsavedField(draft !== '', () => setDraft(''))
  return (
    <Input
      {...unsaved}
      size="sm"
      className="min-w-24 flex-1"
      type="text"
      inputMode={number ? 'decimal' : undefined}
      value={draft}
      placeholder={t('property.addListItemPlaceholder')}
      // Read-only, not disabled: a disabled field drops the focus, and the next
      // item could not follow.
      readOnly={busy}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void add()}
      onKeyDown={(e) => {
        if (isComposingKey(e)) return
        // A held key that emptied the field stops there.
        if (e.key === 'Backspace' && draft === '' && !e.repeat && !busy) onRemoveLast()
        // The field keeps the focus for the next item.
        if (e.key !== 'Enter') return unsaved.onKeyDown(e)
        e.preventDefault()
        void add()
      }}
      aria-label={ariaLabel}
    />
  )
}

function AddSelectItem({
  def,
  items,
  ariaLabel,
  onAdd,
}: {
  def: PropertyDefinition
  items: PropertyList
  ariaLabel: string
  onAdd: (item: string) => Promise<boolean>
}): React.ReactElement {
  const { t } = useTranslation()
  const left = parseSelectOptions(def).filter((opt) => !items.includes(opt))
  return (
    <Select value="" onValueChange={(opt) => void onAdd(opt)} disabled={left.length === 0}>
      <SelectTrigger size="sm" className="min-w-24 flex-1" aria-label={ariaLabel}>
        <SelectValue placeholder={t('property.addListItemPlaceholder')} />
      </SelectTrigger>
      <SelectContent>
        {left.map((opt) => (
          <SelectItem key={opt} value={opt}>
            {opt}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
