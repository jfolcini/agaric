import type React from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyChip } from '@/components/properties/PropertyChip'
import { useRefTitle, useRefTitles } from '@/components/properties/useRefTitle'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useSavedDraft } from '@/hooks/useSavedDraft'
import { useToday } from '@/hooks/useToday'
import { formatDatetimeForDisplay, nearDateWords } from '@/lib/datetime-value'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

interface InlinePropertyChipProps {
  blockId: string
  property: InlineProperty
  onEditProp: (prop: { key: string; value: string }) => void
  onEditKey?: ((keyInfo: { oldKey: string; value: string }) => void) | undefined
  /** Follow a ref chip to its target, as a `[[link]]` chip does. */
  onNavigate?: ((id: string) => void) | undefined
  /** Open the block's property drawer, where a boolean is a checkbox. */
  onShowProperties?: ((blockId: string) => void) | undefined
  /** The value doesn't fit its key's definition. */
  unfit?: boolean | undefined
  /** The value type its key is declared with: a list's items show as values of it. */
  valueType?: string | undefined
  /** Hears that the chip wrote its value itself. */
  onWritten?: (() => void) | undefined
  /** Draws the chip with no control, as an embedded row does. */
  readOnly?: boolean | undefined
}

/**
 * One property chip of a block's metadata row. Its key renames the key. A
 * text, date or number value opens the chip editor, a date said as a due date
 * is; a ref shows its target's
 * title as the resolve cache holds it now, so a rename shows at once, and opens
 * the target; a boolean is ticked by a click;
 * a list shows its items joined, a ref list its targets' titles, and
 * opens the drawer, where its items are edited. Any of them carries a mark when
 * its value doesn't fit its key (`unfit`).
 */
export function InlinePropertyChip({
  blockId,
  property,
  onEditProp,
  onEditKey,
  onNavigate,
  onShowProperties,
  unfit,
  valueType,
  onWritten,
  readOnly = false,
}: InlinePropertyChipProps): React.ReactElement {
  const today = useToday()
  const { key, value, kind } = property
  const onKeyClick = readOnly || !onEditKey ? undefined : () => onEditKey({ oldKey: key, value })
  const onOpenDrawer = !readOnly && onShowProperties ? () => onShowProperties(blockId) : undefined
  if (kind === 'list') {
    if (valueType === 'ref') {
      return (
        <RefListPropertyChip
          propKey={key}
          targetIds={(property.items ?? []).map(String)}
          onClick={onOpenDrawer}
          onKeyClick={onKeyClick}
          unfit={unfit}
        />
      )
    }
    const isDate = valueType === 'date' || valueType === 'datetime'
    const items = (property.items ?? []).map((item) =>
      isDate
        ? nearDateWords(String(item), today)
        : { text: formatDatetimeForDisplay(String(item)) },
    )
    return (
      <PropertyChip
        propKey={key}
        value={items.map(({ text }) => text).join(', ')}
        fullValue={isDate ? items.map(({ text, full }) => full ?? text).join(', ') : undefined}
        onClick={onOpenDrawer}
        onKeyClick={onKeyClick}
        unfit={unfit}
      />
    )
  }
  if (kind === 'ref') {
    return (
      <RefPropertyChip
        propKey={key}
        targetId={value}
        onNavigate={readOnly ? undefined : onNavigate}
        onKeyClick={onKeyClick}
        unfit={unfit}
      />
    )
  }
  if (kind === 'boolean') {
    return (
      <BooleanPropertyChip
        blockId={blockId}
        propKey={key}
        checked={value === 'true'}
        readOnly={readOnly}
        onKeyClick={onKeyClick}
        onWritten={onWritten}
        // A yes or no under a key of another type is changed where its type shows.
        onOpenDrawer={unfit ? onOpenDrawer : undefined}
        unfit={unfit}
      />
    )
  }
  const { text, full } = kind === 'date' ? nearDateWords(value, today) : { text: value }
  return (
    <PropertyChip
      propKey={key}
      value={text}
      fullValue={full}
      onClick={readOnly ? undefined : () => onEditProp({ key, value })}
      onKeyClick={onKeyClick}
      unfit={unfit}
    />
  )
}

/** A yes or no with its box, which a click ticks as one step of the page's undo. */
function BooleanPropertyChip({
  blockId,
  propKey,
  checked,
  readOnly,
  onKeyClick,
  onWritten,
  onOpenDrawer,
  unfit,
}: {
  blockId: string
  propKey: string
  checked: boolean
  readOnly: boolean
  onKeyClick: (() => void) | undefined
  onWritten: (() => void) | undefined
  onOpenDrawer: (() => void) | undefined
  unfit?: boolean | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const shownOn = usePageBlockStoreOptional((s) => s.rootParentId)
  // A press shows at once, so that the next one, before the write is read back, is its opposite.
  const pressed = useSavedDraft(String(checked))
  const { handleSave } = usePropertySave({
    blockId,
    logTag: 'InlinePropertyChip',
    onWritten: (refs) => {
      pressed.wrote(refs)
      if (shownOn) {
        useUndoStore.getState().onNewAction(shownOn, refs, undefined, { merge: false })
      }
    },
  })
  const isOn = pressed.value === 'true'
  const toggle = (): void => {
    pressed.send(String(!isOn))
    void handleSave(propKey, String(!isOn), 'boolean').then((written) => {
      if (!written) pressed.drop()
      onWritten?.()
    })
  }
  return (
    <PropertyChip
      propKey={propKey}
      value={t(isOn ? 'property.booleanTrue' : 'property.booleanFalse')}
      checked={isOn}
      onClick={readOnly ? undefined : (onOpenDrawer ?? toggle)}
      onKeyClick={onKeyClick}
      unfit={unfit}
    />
  )
}

function RefPropertyChip({
  propKey,
  targetId,
  onNavigate,
  onKeyClick,
  unfit,
}: {
  propKey: string
  targetId: string
  onNavigate?: ((id: string) => void) | undefined
  onKeyClick: (() => void) | undefined
  unfit?: boolean | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const title = useRefTitle(targetId) ?? ''
  return (
    <PropertyChip
      propKey={propKey}
      value={title}
      valueAriaLabel={t('property.openRefTarget', { title })}
      linkId={targetId}
      onClick={onNavigate && (() => onNavigate(targetId))}
      onKeyClick={onKeyClick}
      unfit={unfit}
    />
  )
}

function RefListPropertyChip({
  propKey,
  targetIds,
  onClick,
  onKeyClick,
  unfit,
}: {
  propKey: string
  targetIds: readonly string[]
  onClick?: (() => void) | undefined
  onKeyClick: (() => void) | undefined
  unfit?: boolean | undefined
}): React.ReactElement {
  const titles = useRefTitles(targetIds)
  return (
    <PropertyChip
      propKey={propKey}
      value={titles}
      onClick={onClick}
      onKeyClick={onKeyClick}
      unfit={unfit}
    />
  )
}
