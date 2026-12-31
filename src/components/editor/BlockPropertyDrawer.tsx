/**
 * BlockPropertyDrawer — slide-out drawer showing all properties for a given block
 * (a bottom sheet on a phone).
 *
 * Follows the HistorySheet pattern: a Sheet component controlled from BlockTree
 * state. Displays property rows with inline editing, deletion, and an
 * AddPropertyPopover for adding new properties, from existing definitions or new ones.
 *
 * Built-in block fields (due_date, scheduled_date) are shown as read-only
 * summary rows at the top, sourced from the block store for reactivity.
 */

import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'
import { BuiltinDateFields } from '@/components/properties/BuiltinDateFields'
import { PropertyField } from '@/components/properties/PropertyField'
import { PropertyRowEditor, listDefinition } from '@/components/properties/PropertyRowEditor'
import { readCurrentValue } from '@/components/properties/PropertyRowEditor/shared'
import { SuggestedPropertyRows } from '@/components/properties/SuggestedPropertyRows'
import { focusRow, useFocusAddedRow } from '@/components/properties/use-focus-added-row'
import { useRefTitle } from '@/components/properties/useRefTitle'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { rescheduleTask } from '@/hooks/task-dates'
import { offerPropertyBack } from '@/hooks/undo-message'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useBlockPropertyIpc } from '@/hooks/useBlockPropertyIpc'
import { useHeldDuringPress } from '@/hooks/useEditorBlur'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { useSuggestedProperties } from '@/hooks/useSuggestedProperties'
import { announce } from '@/lib/announcer'
import type { OpRef, PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { isInternalPropertyKey, isListedPropertyKey } from '@/lib/block-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isUnfit, valueForm } from '@/lib/property-fit'
import {
  opensDraftRow,
  APP_MANAGED_BUILTIN_KEYS,
  SYSTEM_MANAGED_PROPERTY_KEYS,
  withUnfilledRows,
} from '@/lib/property-save-utils'
import { BUILTIN_PROPERTY_ICONS, formatPropertyName } from '@/lib/property-utils'
import { reportIpcError } from '@/lib/report-ipc-error'
import { keepOpenForUnsavedField } from '@/lib/unsaved-field'
import { type PageBlockState, usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

const NO_DEFINITIONS: PropertyDefinition[] = []

export interface BlockPropertyDrawerProps {
  blockId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Open with this property's field ready, a draft when the block lacks it. */
  focusKey?: string | undefined
}

function emptyRow(key: string): PropertyRow {
  return {
    key,
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  }
}

export function BlockPropertyDrawer({
  blockId,
  open,
  onOpenChange,
  focusKey,
}: BlockPropertyDrawerProps): React.ReactElement {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const [propertiesLoading, setPropertiesLoading] = useState(true)
  const [properties, setProperties] = useState<PropertyRow[]>([])
  // The block is in the active space, whose definitions apply.
  const {
    data: definitions = NO_DEFINITIONS,
    error: defsError,
    isPending: defsPending,
  } = useSpacePropertyDefList(open)
  const loading = propertiesLoading || defsPending
  // Keys of properties added but not yet persisted (`opensDraftRow`).
  // We render a local DRAFT row for value entry and only write on the first
  // non-empty save; a ref draft is written by its page picker instead, a list
  // by its first item. A draft is dropped (no backend call) if the user leaves it empty
  // or removes it.
  const [draftKeys, setDraftKeys] = useState<Set<string>>(() => new Set())
  const { getProperties, setProperty } = useBlockPropertyIpc()
  // Keys the block's tags offer it, shown as empty rows.
  const suggestions = useSuggestedProperties(open ? blockId : null)

  // Subscribe to built-in date fields from the block store so the drawer
  // updates reactively when dates are set via toolbar.
  const pageStore = usePageBlockStoreApi()
  const blockSelector = useCallback(
    (s: PageBlockState) => (blockId ? s.blocksById.get(blockId) : undefined),
    [blockId],
  )
  const block = usePageBlockStore(blockSelector)
  const dueDate = block?.due_date ?? null
  const scheduledDate = block?.scheduled_date ?? null

  const recordWrite = useCallback(
    (refs: OpRef[]) => {
      const pageId = pageStore.getState().rootParentId
      if (pageId) useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false })
    },
    [pageStore],
  )

  /** Make `write`, which answers its ops, as a step of the page's undo; Ctrl+Z waits for it. */
  const recorded = useCallback(
    async (write: Promise<OpRef[]>) => {
      const release = holdUndo(null)
      try {
        recordWrite(await write)
      } finally {
        release()
      }
    },
    [recordWrite],
  )

  // Load properties when blockId changes or drawer opens
  useEffect(() => {
    if (!blockId || !open) return
    // oxlint-disable-next-line react/set-state-in-effect -- arms the spinner for the properties IPC this effect starts for the new `blockId`; loading tracks that request, not props; see #4407
    setPropertiesLoading(true)
    // Drop any unsaved draft rows from a previous block/session so they can't
    // leak into this block's drawer (drafts are transient, never persisted).
    setDraftKeys((prev) => (prev.size > 0 ? new Set() : prev))
    void getProperties(blockId)
      .then((held) => {
        if (focusKey === undefined || held.some((p) => p.key === focusKey)) {
          setProperties(held)
          return
        }
        setProperties([...held, emptyRow(focusKey)])
        setDraftKeys(new Set([focusKey]))
      })
      .catch((err: unknown) => {
        reportIpcError('BlockPropertyDrawer', 'property.loadFailed', err, t, {
          blockId,
          fetch: 'getProperties',
        })
        setProperties([])
      })
      .finally(() => setPropertiesLoading(false))
  }, [blockId, open, focusKey, t, getProperties])

  useEffect(() => {
    if (!defsError) return
    reportIpcError('BlockPropertyDrawer', 'property.loadFailed', defsError, t, {
      blockId,
      fetch: 'listPropertyDefs',
    })
  }, [defsError, blockId, t])

  // Reload the rows after a write that answers none of them, and after a change
  // made elsewhere while the drawer is open, such as an undo.
  const shownRef = useRef<string | null>(null)
  useEffect(() => {
    shownRef.current = open ? blockId : null
  }, [open, blockId])
  const reloadProperties = useCallback(async () => {
    if (!blockId) return
    try {
      const props = await getProperties(blockId)
      // An Undo can be pressed once the drawer shows another block.
      if (shownRef.current !== blockId) return
      setProperties((shown) => withUnfilledRows(Array.isArray(props) ? props : [], shown))
    } catch (err) {
      logger.warn(
        'BlockPropertyDrawer',
        'Failed to reload properties',
        {
          blockId,
        },
        err,
      )
    }
  }, [blockId, getProperties])
  const { invalidationKey } = useBlockPropertyEvents()
  const shownKey = useRef(invalidationKey)
  useEffect(() => {
    if (shownKey.current === invalidationKey) return
    shownKey.current = invalidationKey
    // oxlint-disable-next-line react/set-state-in-effect -- reads the properties again after a change the signal tells of; they come from the backend, not from props
    if (open) void reloadProperties()
  }, [invalidationKey, open, reloadProperties])

  const offerBack = useCallback(
    (key: string, refs: OpRef[]) => {
      const pageId = pageStore.getState().rootParentId
      if (!pageId || !blockId) return
      offerPropertyBack(pageId, blockId, key, refs, () => void reloadProperties())
    },
    [blockId, pageStore, reloadProperties],
  )

  // Save / delete via shared hook
  const { handleSave, handleDelete } = usePropertySave({
    blockId,
    setProperties,
    announceOnSave: 'property.saved',
    logTag: 'BlockPropertyDrawer',
    onWritten: recordWrite,
    onDeleted: offerBack,
  })

  // Determine property type from definitions
  const getType = useCallback(
    (key: string) => definitions.find((d) => d.key === key)?.value_type ?? 'text',
    [definitions],
  )

  // Clear a built-in date field (due_date or scheduled_date)
  const handleClearBuiltinDate = useCallback(
    async (field: 'due_date' | 'scheduled_date') => {
      if (!blockId) return
      try {
        await recorded(rescheduleTask({ id: blockId }, { [field]: null }).then((r) => r.refs))
        // Page mode's store is in no registry.
        pageStore.setState((s) => ({
          blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, [field]: null } : b)),
        }))
        announce(t('property.dateCleared'))
      } catch (err) {
        logger.error(
          'BlockPropertyDrawer',
          'Failed to clear builtin date',
          {
            blockId,
            field,
          },
          err,
        )
        notify.error(t('property.saveFailed'))
      }
    },
    [blockId, t, pageStore, recorded],
  )

  // Update a built-in date field
  const handleSaveBuiltinDate = useCallback(
    async (field: 'due_date' | 'scheduled_date', value: string) => {
      if (!blockId || !value) return
      try {
        await recorded(rescheduleTask({ id: blockId }, { [field]: value }).then((r) => r.refs))
        // Page mode's store is in no registry.
        pageStore.setState((s) => ({
          blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, [field]: value } : b)),
        }))
        announce(t('property.dateUpdated'))
      } catch (err) {
        logger.error(
          'BlockPropertyDrawer',
          'Failed to save builtin date',
          {
            blockId,
            field,
            value,
          },
          err,
        )
        notify.error(t('property.saveFailed'))
      }
    },
    [blockId, t, pageStore, recorded],
  )

  const hasBuiltinDates = dueDate !== null || scheduledDate !== null

  const rowsRef = useRef<HTMLDivElement>(null)
  const focusAddedRow = useFocusAddedRow(rowsRef)

  // Add property from definition
  const handleAddFromDef = useCallback(
    async (def: PropertyDefinition) => {
      // A key the block holds keeps its value: creating it again answers its definition.
      if (!blockId || properties.some((p) => p.key === def.key)) return
      if (opensDraftRow(def)) {
        setDraftKeys((prev) => {
          if (prev.has(def.key)) return prev
          const next = new Set(prev)
          next.add(def.key)
          return next
        })
        setProperties((prev) => [...prev, emptyRow(def.key)])
        focusAddedRow(def.key)
        return
      }
      try {
        await recorded(
          setProperty({ blockId, key: def.key, valueBool: false }).then((r) => r.op_refs),
        )
        const updated = await getProperties(blockId)
        setProperties((shown) => withUnfilledRows(Array.isArray(updated) ? updated : [], shown))
        focusAddedRow(def.key)
      } catch (err) {
        logger.error(
          'BlockPropertyDrawer',
          'Failed to add property from definition',
          {
            blockId,
            key: def.key,
          },
          err,
        )
        notify.error(t('property.saveFailed'))
      }
    },
    [blockId, properties, t, setProperty, getProperties, focusAddedRow, recorded],
  )

  const forgetDraft = useCallback((key: string) => {
    setDraftKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])

  const dropDraft = useCallback(
    (key: string) => {
      setProperties((prev) => prev.filter((p) => p.key !== key))
      forgetDraft(key)
    },
    [forgetDraft],
  )

  // Save wrapper for editable value rows. For a not-yet-persisted
  // DRAFT row, an empty value means "nothing entered": drop the
  // draft locally without a backend call (an empty `value_text` would be
  // rejected). A non-empty value clears the draft flag and persists via the
  // shared save hook (the reload then replaces the draft with the stored row);
  // refused, the row is a draft again.
  const handleSaveField = useCallback(
    async (key: string, value: string, type: string): Promise<void> => {
      const isDraft = draftKeys.has(key)
      if (isDraft) {
        if (value.trim() === '') {
          dropDraft(key)
          return
        }
        forgetDraft(key)
      }
      const written = await handleSave(key, value, type)
      if (isDraft && !written) setDraftKeys((prev) => new Set(prev).add(key))
    },
    [draftKeys, dropDraft, forgetDraft, handleSave],
  )

  // A draft was never written, so removing one is local: a `delete_property`
  // for a key the block never held appends an op whose undo fails, which
  // aborts the page's undo group.
  const handleRemove = useCallback(
    (key: string, lastWrite: Promise<boolean> | undefined) => {
      // A draft left empty is dropped as the press begins, and its row goes with the press.
      if (!properties.some((p) => p.key === key)) return
      if (!draftKeys.has(key)) void handleDelete(key)
      else if (lastWrite === undefined) dropDraft(key)
      // The first item of a list, written by this press.
      else {
        void lastWrite.then((written) => {
          if (written) void handleDelete(key)
          else dropDraft(key)
        })
      }
    },
    [properties, draftKeys, dropDraft, handleDelete],
  )

  // Definitions available for the add-property popover:
  // exclude already-set keys and system-managed builtin keys.
  const existingKeys = new Set(properties.map((p) => p.key))
  const availableDefs = definitions.filter(
    (d) =>
      !existingKeys.has(d.key) &&
      !APP_MANAGED_BUILTIN_KEYS.has(d.key) &&
      !isInternalPropertyKey(d.key),
  )

  const shownRows = useHeldDuringPress(properties)
  const listed = shownRows.filter((p) => isListedPropertyKey(p.key))

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/* As wide as Block history (`HistorySheet`): the two block sheets open from the same
          gutter and share one width (#7040 O7). */}
      <SheetContent
        side={phoneLayout ? 'bottom' : 'right'}
        className={phoneLayout ? undefined : 'sm:max-w-lg'}
        onEscapeKeyDown={keepOpenForUnsavedField}
      >
        <SheetHeader>
          <SheetTitle>{t('property.drawerTitle')}</SheetTitle>
          <SheetDescription>{t('property.drawerDescription')}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <div ref={rowsRef} className="space-y-3">
            {/* Built-in date fields from the blocks table */}
            {!loading && (
              <BuiltinDateFields
                dueDate={dueDate}
                scheduledDate={scheduledDate}
                hasCustomProperties={listed.length > 0}
                onSaveDate={(field, value) => void handleSaveBuiltinDate(field, value)}
                onClearDate={(field) => void handleClearBuiltinDate(field)}
              />
            )}

            {loading ? (
              <LoadingSkeleton
                count={3}
                height="h-7"
                aria-label={t('properties.loadingPropertiesTitle')}
                data-testid="block-property-drawer-loading"
              />
            ) : listed.length === 0 && !hasBuiltinDates && suggestions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('property.noProperties')}</p>
            ) : (
              listed.map((prop) => {
                const propType = getType(prop.key)
                const def = definitions.find((d) => d.key === prop.key)
                // A ref's page picker, a boolean's checkbox, a datetime's date and time,
                // a select's choices and a list's items, declared or not, are the page
                // Properties table's.
                const list = listDefinition(prop, def) !== null
                const typed = ['ref', 'boolean', 'datetime', 'select'].includes(propType)
                return (
                  <div
                    key={prop.key}
                    ref={prop.key === focusKey ? focusRow : undefined}
                    data-property-row={prop.key}
                  >
                    {(typed || list) && blockId ? (
                      <PropertyRowEditor
                        blockId={blockId}
                        prop={prop}
                        def={def}
                        icon={BUILTIN_PROPERTY_ICONS[prop.key]}
                        onSave={(v) => void handleSaveField(prop.key, v, propType)}
                        onDelete={
                          !SYSTEM_MANAGED_PROPERTY_KEYS.has(prop.key)
                            ? (lastWrite) => handleRemove(prop.key, lastWrite)
                            : undefined
                        }
                        onRefSaved={(refs) => {
                          recordWrite(refs)
                          forgetDraft(prop.key)
                          void reloadProperties()
                        }}
                      />
                    ) : (
                      <ValueField
                        prop={prop}
                        isNumber={propType === 'number'}
                        isDate={propType === 'date'}
                        unfit={isUnfit(prop.key, valueForm(prop), prop.value_text, def)}
                        isDraft={draftKeys.has(prop.key)}
                        onSave={(v) => void handleSaveField(prop.key, v, propType)}
                        onRemove={
                          !SYSTEM_MANAGED_PROPERTY_KEYS.has(prop.key)
                            ? () => handleRemove(prop.key, undefined)
                            : undefined
                        }
                      />
                    )}
                  </div>
                )
              })
            )}
            {!loading && blockId && (
              <SuggestedPropertyRows
                blockId={blockId}
                suggestions={suggestions}
                definitions={definitions}
                shownKeys={new Set(shownRows.map((p) => p.key))}
                onSave={(key, def, raw) => handleSave(key, raw, def?.value_type ?? 'text')}
                onDelete={(key) => void handleDelete(key)}
                onWritten={(refs) => {
                  recordWrite(refs)
                  void reloadProperties()
                }}
              />
            )}
            {/* Add property from definitions — shown during load with a
                tooltip-explained disabled state so the layout doesn't jump. */}
            <AddPropertyPopover
              definitions={availableDefs}
              heldKeys={[...existingKeys]}
              onAdd={handleAddFromDef}
              disabled={loading}
              disabledTooltip={t('properties.loadingPropertiesDisabled')}
            />
          </div>
        </SheetBody>
      </SheetContent>
    </Sheet>
  )
}

interface ValueFieldProps {
  prop: PropertyRow
  isNumber: boolean
  isDate: boolean
  unfit: boolean
  isDraft: boolean
  onSave: (value: string) => void
  onRemove: (() => void) | undefined
}

/** A property's value as text, or the date editor's; a ref shows its target's title, a list its items' text. */
function ValueField({
  prop,
  isNumber,
  isDate,
  unfit,
  isDraft,
  onSave,
  onRemove,
}: ValueFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const refTitle = useRefTitle(prop.value_ref)
  const value =
    refTitle ??
    (prop.value_list != null ? readCurrentValue(prop) : null) ??
    prop.value_text ??
    prop.value_date ??
    (prop.value_num != null
      ? String(prop.value_num)
      : prop.value_bool != null
        ? String(prop.value_bool === 1)
        : '')
  const name = formatPropertyName(prop.key, t)
  return (
    <PropertyField
      propKey={prop.key}
      icon={BUILTIN_PROPERTY_ICONS[prop.key]}
      label={name}
      value={value}
      {...(isDate && { inputType: 'date' })}
      number={isNumber}
      unfit={unfit}
      ariaLabel={t('property.valueLabel', { key: name })}
      testId={`property-value-input-${prop.key}`}
      forceSaveOnBlur={isDraft}
      onSave={onSave}
      onRemove={onRemove}
      removeAriaLabel={t('pageProperty.deletePropertyLabel', { key: name })}
    />
  )
}
