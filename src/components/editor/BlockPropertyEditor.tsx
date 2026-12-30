/**
 * BlockPropertyEditor — the inline editors of a block's property chips: a
 * value's, by its type, and its key's. Each is a `ChipPopup` by the clicked
 * chip. What is typed is saved on leaving the field, or kept with the reason
 * it is refused (`ChipTextField`).
 */

import type React from 'react'
import { Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChipPopup } from '@/components/editor/ChipPopup'
import { ChipTextField } from '@/components/editor/ChipTextField'
import { DatetimeInput } from '@/components/properties/DatetimeInput'
import { type RefPage, RefPageList } from '@/components/properties/RefPageList'
import { useReferenceClasses } from '@/components/properties/use-reference-classes'
import { menuRowVariants } from '@/components/ui/menu-row'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePropertyKeysCache } from '@/hooks/usePropertyKeysCache'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { formatDatetimeForDisplay, isCanonicalDatetime } from '@/lib/datetime-value'
import type { UiCopy } from '@/lib/i18n'
import {
  foldPropertyKey,
  knownPropertyKey,
  knownSpelling,
  typedPropertyKey,
} from '@/lib/inline-property-parse'
import { lazyPart } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  buildPropertyParams,
  carriedRenameDefinition,
  listAllPropertyDefs,
  renameMayDeclareKey,
} from '@/lib/property-save-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { refusalReason, reportIpcError } from '@/lib/report-ipc-error'
import { cn } from '@/lib/utils'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

// Lazy: react-day-picker loads when a date chip first opens, not with every block.
const DateEditor = lazyPart(() =>
  import('@/components/common/DateEditor').then((m) => ({ default: m.DateEditor })),
)

/** As wide as the chip, 12rem at least, for a field to type in. */
const FIELD_POPUP_CLASS = 'w-[clamp(12rem,var(--chip-width),min(28rem,calc(100vw-2rem)))]'

export interface BlockPropertyEditorProps {
  blockId: string
  editingProp: { key: string; value: string } | null
  setEditingProp: (prop: { key: string; value: string } | null) => void
  editingKey: { oldKey: string; value: string } | null
  setEditingKey: (keyInfo: { oldKey: string; value: string } | null) => void
  selectOptions: string[] | null
  isRefProp: boolean
  /** `null` until they are read. */
  refPages: RefPage[] | null
  refSearch: string
  setRefSearch: (search: string) => void
  /**
   * The value type of `editingProp`'s property (from
   * `usePropertyDefForEdit`), e.g. `'text' | 'number' | 'date' | 'boolean'`,
   * or `null` while the definition for THIS key has not resolved yet.
   * Routes the plain-text-input commit through
   * `buildPropertyParams` (the same function the drawer path uses) so a
   * user-defined `number`/`date` property keeps its typed column instead of
   * being flattened into `value_text` with every other column nulled.
   *
   * `null` never means "commit against whatever type is lying around": the
   * lookup is per-key and asynchronous, so an assumed type would be a type
   * resolved for a DIFFERENT key. Instead of discarding the edit,
   * the text input's `onBlur` resolves the definition for its OWN key before
   * committing, so a definition that lands late costs a moment rather than
   * the text the user just typed. Only a lookup that actually FAILS aborts.
   */
  valueType: string | null
}

export function BlockPropertyEditor({
  blockId,
  editingProp,
  setEditingProp,
  editingKey,
  setEditingKey,
  selectOptions,
  isRefProp,
  refPages,
  refSearch,
  setRefSearch,
  valueType,
}: BlockPropertyEditorProps): React.ReactElement | null {
  const { t } = useTranslation()
  // The block is in the active space, whose definitions apply.
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const shownOn = usePageBlockStoreOptional((s) => s.rootParentId)

  /** Runs `write`, whose ops go into `refs`, as one step of undo, which waits for it. */
  const undoable = useCallback(
    async <T,>(write: (refs: OpRef[]) => Promise<T>): Promise<T> => {
      const refs: OpRef[] = []
      const recorded = holdUndo(null)
      try {
        return await write(refs)
      } finally {
        if (shownOn) {
          useUndoStore.getState().onNewAction(shownOn, refs, undefined, { merge: false })
        }
        recorded()
      }
    },
    [shownOn],
  )

  // Page mode reads the chips again when the editor closes, so a close follows each save, unless the
  // user has opened another chip meanwhile: that one's close comes later.
  const openRef = useRef({ editingProp, editingKey })
  useLayoutEffect(() => {
    openRef.current = { editingProp, editingKey }
  }, [editingProp, editingKey])
  const closeSavedProp = useCallback((): void => {
    const open = openRef.current.editingProp
    if (open === null || open === editingProp) setEditingProp(null)
  }, [editingProp, setEditingProp])
  const closeSavedKey = (): void => {
    const open = openRef.current.editingKey
    if (open === null || open === editingKey) setEditingKey(null)
  }

  // A save whose answer closes the popup, or keeps it open with what is wrong:
  // until then leaving the field closes nothing.
  const saving = useRef(false)
  const dismissProp = useCallback((): void => {
    if (!saving.current) setEditingProp(null)
  }, [setEditingProp])
  const dismissKey = useCallback((): void => {
    if (!saving.current) setEditingKey(null)
  }, [setEditingKey])
  // Text typed before the definition landed keeps its field.
  const [typedInto, setTypedInto] = useState<BlockPropertyEditorProps['editingProp']>(null)
  const isTyping = editingProp !== null && typedInto === editingProp
  const [dateLoaded, setDateLoaded] = useState(false)

  // Stable id base for select-options listbox so each option
  // can carry a unique `id` referenced by `aria-activedescendant`.
  const selectListboxId = useId()

  // Keyboard navigation for the select-options listbox, so AT users need not
  // Tab through every option. `activeIndex` is the keyboard-navigated row; it seeds to the
  // selected option (or 0) when the listbox opens and drives
  // `aria-activedescendant`. The option `<button>`s also get
  // `focus-ring-visible` so the row is visible while navigating.
  const [activeIndex, setActiveIndex] = useState(-1)
  const selectListRef = useRef<HTMLDivElement | null>(null)

  // Seed/reset the active option whenever the select-options popup opens for a
  // (new) property. Start on the currently-selected value, else the first row.
  useEffect(() => {
    if (!editingProp || !selectOptions) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears the keyboard-active option on popup close; a plain derive would discard the user's arrow-key moves; the guarded adjust is out of scope; see #4407
      setActiveIndex(-1)
      return
    }
    const selectedIdx = selectOptions.indexOf(editingProp.value)
    setActiveIndex(Math.max(selectedIdx, 0))
  }, [editingProp, selectOptions])

  useEffect(() => {
    if (editingProp && selectOptions) selectListRef.current?.focus({ preventScroll: true })
  }, [editingProp, selectOptions])

  // Keep the keyboard-active option scrolled into view as the user navigates.
  useEffect(() => {
    if (activeIndex >= 0 && selectListRef.current) {
      const option = selectListRef.current.children[activeIndex] as HTMLElement | undefined
      if (typeof option?.scrollIntoView === 'function') {
        option.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [activeIndex])

  // Commit a select option (shared by click + Enter). Awaits the IPC, reports
  // failures, then closes the popup — identical to the per-option onClick.
  const commitSelectOption = useCallback(
    async (opt: string): Promise<void> => {
      if (!editingProp) return
      try {
        await undoable(async (refs) => {
          const written = await commands.setProperty(blockId, editingProp.key, {
            value_text: opt,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          })
          refs.push(...unwrap(written).op_refs)
        })
      } catch (err) {
        reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
          blockId,
          key: editingProp.key,
        })
      }
      closeSavedProp()
    },
    [blockId, editingProp, closeSavedProp, t, undoable],
  )

  const saveRef = async (pageId: string): Promise<void> => {
    if (!editingProp) return
    const { key } = editingProp
    try {
      await undoable(async (refs) => {
        const written = await commands.setProperty(blockId, key, {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: pageId,
          value_bool: null,
        })
        refs.push(...unwrap(written).op_refs)
      })
    } catch (err) {
      reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
        blockId,
        key,
        refPageId: pageId,
      })
    }
    closeSavedProp()
  }

  const handleSelectListboxKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!selectOptions || selectOptions.length === 0) return
      switch (e.key) {
        case 'ArrowDown': {
          e.preventDefault()
          setActiveIndex((prev) => Math.min(prev + 1, selectOptions.length - 1))
          break
        }
        case 'ArrowUp': {
          e.preventDefault()
          setActiveIndex((prev) => Math.max(prev - 1, 0))
          break
        }
        case 'Home': {
          e.preventDefault()
          setActiveIndex(0)
          break
        }
        case 'End': {
          e.preventDefault()
          setActiveIndex(selectOptions.length - 1)
          break
        }
        case 'Enter': {
          const opt = selectOptions[activeIndex]
          if (activeIndex >= 0 && opt !== undefined) {
            e.preventDefault()
            void commitSelectOption(opt)
          }
          break
        }
      }
    },
    [selectOptions, activeIndex, commitSelectOption],
  )

  // `RefPageList` shows a spinner until these are read.
  const refClasses = useReferenceClasses(isRefProp && editingProp ? editingProp.key : null)

  /** Writes `typed` as the value. Answers why it is refused, or `null` once it is written. */
  const saveTyped = (key: string, typed: string): Promise<UiCopy | null> =>
    undoable((refs) => writeTyped(key, typed, refs))

  const writeTyped = async (key: string, typed: string, refs: OpRef[]): Promise<UiCopy | null> => {
    try {
      // An emptied chip means "remove this value", which for a user-defined key
      // is only expressible as a delete: the backend refuses both an empty
      // `value_text` and an all-null payload. No type is needed to clear, so
      // this runs before the definition is resolved.
      if (typed === '') {
        refs.push(...unwrap(await commands.deleteProperty(blockId, key)).op_refs)
        return null
      }
      // The definition for THIS key may not have resolved yet (`valueType ===
      // null`): the chip autofocuses and is meant to be typed into straight
      // away. Writing against another key's type would route a date string
      // through `Number(...)` into `value_num`, so it is resolved right here,
      // and a lookup that fails writes nothing.
      let type = valueType
      if (type === null) {
        const def = spaceId === null ? null : unwrap(await commands.getPropertyDef(spaceId, key))
        // A MISS is a real answer ('text'), matching
        // `usePropertyDefForEdit` and `BlockPropertyDrawer.getType`.
        type = def?.value_type ?? 'text'
      }
      // `buildPropertyParams` reads any text but 'true' as false, for the
      // drawer's checkbox: here that would overwrite the stored value.
      if (type === 'boolean' && !['true', 'false'].includes(typed)) {
        return t('property.invalidBoolean')
      }
      const result = buildPropertyParams(blockId, key, typed, type)
      if (!result.ok) {
        return t(
          result.error === 'invalidDatetime'
            ? 'property.invalidDatetime'
            : 'property.invalidNumber',
        )
      }
      const written = await commands.setProperty(result.params.blockId, result.params.key, {
        value_text: result.params.valueText ?? null,
        value_num: result.params.valueNum ?? null,
        value_date: result.params.valueDate ?? null,
        value_ref: result.params.valueRef ?? null,
        value_bool: result.params.valueBool ?? null,
      })
      refs.push(...unwrap(written).op_refs)
      return null
    } catch (err) {
      logger.error('BlockPropertyEditor', 'property.saveFailed (IPC error)', { blockId, key }, err)
      return refusalReason(err) ?? t('property.saveFailed')
    }
  }

  /** Writes a value picked, not typed, so a refusal has no text to keep. */
  const savePicked = async (key: string, value: string): Promise<void> => {
    const reason = await saveTyped(key, value)
    if (reason !== null) notify.error(reason)
  }

  const renamedRef = useRef<string | null>(null)
  useEffect(() => {
    if (editingKey) renamedRef.current = null
  }, [editingKey])
  const { data: declared = [] } = useSpacePropertyDefList(editingKey !== null)
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const held = usePropertyKeysCache(editingKey !== null ? currentSpaceId : null)
  /** Why the name typed for a key is none, if it is none. */
  const refusedName = (text: string): UiCopy | null => {
    const name = typedPropertyKey(text)
    if (name === '') return null
    const inUse = [
      ...(editingKey ? [editingKey.oldKey] : []),
      ...declared.map((d) => d.key),
      ...held,
    ]
    return knownPropertyKey(name, inUse) === null ? t('propertiesView.keySigns') : null
  }

  /**
   * The key `typed` names: the space's property it is another spelling of, but
   * for `oldKey`'s own name spelled anew.
   */
  const keyNamed = async (typed: string, oldKey: string): Promise<string> => {
    if (spaceId === null || foldPropertyKey(typed) === foldPropertyKey(oldKey)) return typed
    const defs = await listAllPropertyDefs(spaceId)
    const spelled = knownSpelling(
      typed,
      defs.map((def) => def.key),
    )
    return knownPropertyKey(spelled, held) ?? spelled
  }

  const renameKey = (text: string): Promise<UiCopy | null> =>
    undoable((refs) => writeKey(text, refs))

  const writeKey = async (text: string, refs: OpRef[]): Promise<UiCopy | null> => {
    const typed = typedPropertyKey(text)
    if (!editingKey || typed === '') return null
    const refused = refusedName(typed)
    if (refused !== null) return refused
    try {
      const newKey = await keyNamed(typed, editingKey.oldKey)
      // Read the OLD key's raw typed row instead of
      // re-writing `editingKey.value` (the already-flattened
      // display string from `useExtraBlockProperties`'s `extraPropertiesOf`,
      // which collapses value_text/value_date/value_num into one
      // string and cannot tell them apart). Re-flattening it back
      // into `value_text` on rename would null `value_num` /
      // `value_date` for a renamed number/date property.
      const rows: PropertyRow[] = unwrap(await commands.getProperties(blockId))
      // The value under that key would be overwritten.
      if (rows.some((r) => r.key === newKey)) {
        return t('property.lineHasProperty', { key: formatPropertyName(newKey, t) })
      }
      const oldRow = rows.find((r) => r.key === editingKey.oldKey)
      if (!oldRow) {
        // No row for the old key (empty or
        // stale result, a concurrent delete, a key mismatch). Every
        // `oldRow?.value_X ?? null` below would collapse to null and
        // write an ALL-NULL row under the new key, destroying the
        // value. There is nothing safe to carry over — the flattened
        // `editingKey.value` cannot tell value_text from value_date —
        // so abort with the same `renameFailed` toast the IPC-failure
        // path uses and leave the original key exactly as it is.
        throw new Error(
          `rename aborted: no property row for key "${editingKey.oldKey}" on block ${blockId}`,
        )
      }
      // Carry the property DEFINITION to the new key as well.
      // `set_property` never inserts a `property_definitions` row, so
      // without this the renamed key is undeclared: the next chip
      // edit's `getPropertyDef` misses, `valueType` falls back to
      // `'text'`, and the `value_num`/`value_date` the block below
      // carefully carries over is re-flattened into `value_text` one
      // edit later.
      //
      // Deliberately BEST-EFFORT and ahead of the value write:
      // ahead, because the engine validates the payload shape against
      // the declaration; best-effort, because the value carry is the
      // part that must not be lost, and it worked before definitions
      // were carried at all. `create_property_def` is INSERT OR
      // IGNORE, so renaming onto an already-declared key is a no-op.
      //
      // Writing the declaration first means
      // the value write can still fail AFTER it lands (a concurrently
      // soft-deleted block, a cross-space `ref`, an IPC error), and a
      // `property_definitions` row covers its whole space and can be
      // permanent: `delete_property_def_inner` refuses while any of
      // the space's `block_properties` rows reference the key, and refuses every
      // builtin outright. A compensating delete therefore cannot be
      // the safety mechanism — the case that hurts most is the case it
      // refuses. `renameMayDeclareKey` is the pre-flight that makes the
      // row withdrawable BEFORE it exists (not builtin/column-backed,
      // not already declared, referenced by no block); see its doc
      // comment for the full argument and for what is given up when it
      // says no.
      //
      // The backend refuses `create_property_def` when
      // the target key's existing values contradict the carried
      // type, in the same transaction as the insert. That is the
      // race-free backstop this pre-flight cannot be (two pools, no
      // shared transaction). The carry is best-effort, so a refusal
      // lands in the `catch` below, the
      // key stays undeclared, and the VALUE carry proceeds — which
      // is exactly the outcome the pre-flight aims for.
      let declaredKey: string | null = null
      try {
        // Old key's declaration first: when there is nothing to carry
        // (an untyped key — the common case) the pre-flight's two
        // lookups are never issued at all.
        const carried =
          spaceId === null
            ? null
            : carriedRenameDefinition(
                unwrap(await commands.getPropertyDef(spaceId, editingKey.oldKey)),
                oldRow,
              )
        if (carried && spaceId && (await renameMayDeclareKey(spaceId, newKey))) {
          unwrap(
            await commands.createPropertyDef(
              spaceId,
              newKey,
              carried.valueType,
              carried.options,
              carried.multiple ?? null,
              null,
            ),
          )
          declaredKey = newKey
        }
      } catch (err) {
        logger.warn(
          'BlockPropertyEditor',
          'could not carry property definition to renamed key',
          { blockId, oldKey: editingKey.oldKey, newKey },
          err,
        )
      }
      try {
        const written = unwrap(
          await commands.setProperty(blockId, newKey, {
            // Non-optional access on purpose: `oldRow` is guaranteed
            // present by the guard above, and `?.` here is what let the
            // all-null write through in the first place.
            value_text: oldRow.value_text ?? null,
            value_num: oldRow.value_num ?? null,
            value_date: oldRow.value_date ?? null,
            value_ref: oldRow.value_ref ?? null,
            value_bool: oldRow.value_bool != null ? oldRow.value_bool !== 0 : null,
            ...(oldRow.value_list == null ? {} : { value_list: oldRow.value_list }),
          }),
        )
        refs.push(...written.op_refs)
      } catch (err) {
        // The rename did not happen, so the declaration it created
        // must go. This is the tidy-up, NOT the guarantee: the
        // pre-flight above already established the row is ours and
        // unreferenced, which is why this delete is expected to
        // succeed. It can still be refused if another write claimed
        // the key in between — and what then survives is a declaration
        // over an unused key, which the user can still remove from the
        // Properties tab. Never the un-exitable state of note 4.
        if (declaredKey && spaceId) {
          try {
            unwrap(await commands.deletePropertyDef(spaceId, declaredKey))
          } catch (cleanupErr) {
            logger.warn(
              'BlockPropertyEditor',
              'could not withdraw the definition a failed rename created',
              { blockId, oldKey: editingKey.oldKey, newKey },
              cleanupErr,
            )
          }
        }
        throw err
      }
      // Remove the OLD key, now that the new one holds the value.
      refs.push(...unwrap(await commands.deleteProperty(blockId, editingKey.oldKey)).op_refs)
      if (openRef.current.editingKey === editingKey) renamedRef.current = newKey
    } catch (err) {
      logger.error(
        'BlockPropertyEditor',
        'property.renameFailed (IPC error)',
        { blockId, oldKey: editingKey.oldKey },
        err,
      )
      return t('property.renameFailed')
    }
    return null
  }

  const phoneLayout = usePhoneLayout()
  const kind = isTyping
    ? 'text'
    : selectOptions
      ? 'select'
      : isRefProp
        ? 'ref'
        : (valueType ?? 'text')
  const renderValueEditor = (prop: { key: string; value: string }): React.ReactElement => {
    if (kind === 'select' && selectOptions) {
      // Listbox semantics so screen-reader / keyboard users
      // see a navigable list rather than a stack of generic buttons.
      const selectedIdx = selectOptions.indexOf(prop.value)
      const optionId = (i: number) => `${selectListboxId}-option-${i}`
      return (
        <div
          ref={selectListRef}
          className="flex flex-col gap-0.5"
          data-testid="select-options-dropdown"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom ARIA listbox of styled <button> options with aria-activedescendant nav; <select>/<datalist> can't render this or support async setProperty handlers
          role="listbox"
          aria-label={t('block.editProperty')}
          // Track the KEYBOARD-active row, not just the
          // currently-stored value, so arrow navigation moves the AT focus
          // ring. Falls back to the selected option when no key nav yet.
          aria-activedescendant={
            activeIndex >= 0
              ? optionId(activeIndex)
              : selectedIdx >= 0
                ? optionId(selectedIdx)
                : undefined
          }
          tabIndex={0}
          // Arrow/Home/End/Enter listbox navigation. Held on
          // the listbox container (it owns `tabIndex={0}` + focus) rather than
          // per-option. Escape is handled at
          // the document level (`ChipPopup`).
          onKeyDown={handleSelectListboxKeyDown}
        >
          {selectOptions.map((opt, i) => (
            <button
              key={opt}
              id={optionId(i)}
              type="button"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- option in a custom ARIA listbox; this is a <button> click target, native <option> can't host the handler or focus styling
              role="option"
              aria-selected={i === selectedIdx}
              className={cn(
                // `active` marks the STORED value, not the nav cursor.
                menuRowVariants({ active: i === selectedIdx }),
                // The keyboard-active row gets the accent bg too so the nav
                // cursor is visible even before the option is committed.
                i === activeIndex && 'bg-accent',
              )}
              onClick={() => void commitSelectOption(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      )
    }
    if (kind === 'ref') {
      return (
        <fieldset
          className="flex flex-col gap-0.5 border-none p-0 m-0"
          data-testid="ref-picker"
          aria-label={t('block.refPickerLabel')}
        >
          <RefPageList
            propKey={prop.key}
            pages={refPages}
            search={refSearch}
            onSearch={setRefSearch}
            selectedId={prop.value}
            savingId={null}
            onPick={(page) => void saveRef(page.id)}
          />
        </fieldset>
      )
    }
    if (kind === 'date') {
      const pick = (day: string): void => {
        if (day === prop.value) setEditingProp(null)
        else void savePicked(prop.key, day).then(closeSavedProp)
      }
      return (
        <Suspense fallback={null}>
          <DateEditor value={prop.value} onPick={pick} onClear={() => pick('')} />
          <OnMount run={setDateLoaded} />
        </Suspense>
      )
    }
    if (kind === 'datetime') {
      return (
        <DatetimeChipEditor
          stored={isCanonicalDatetime(prop.value) ? prop.value : null}
          label={t('block.editProperty')}
          save={(value) => savePicked(prop.key, value)}
          onDone={closeSavedProp}
          // Page mode reads the chip again on a close that follows the save.
          onSaved={() => {
            if (openRef.current.editingProp === null) setEditingProp(null)
          }}
        />
      )
    }
    return (
      <ChipTextField
        label={t('block.editProperty')}
        // A datetime is edited as its local `YYYY-MM-DD HH:MM`.
        stored={formatDatetimeForDisplay(prop.value)}
        inputMode={kind === 'number' ? 'decimal' : undefined}
        savingRef={saving}
        save={(typed) => saveTyped(prop.key, typed)}
        onDone={closeSavedProp}
        onTyped={() => setTypedInto(prop)}
      />
    )
  }

  return (
    <>
      {/* On a phone the surface goes by the type, so it waits for it. */}
      {editingProp && !(phoneLayout && valueType === null) && (
        <ChipPopup
          key={editingProp.key}
          propKey={editingProp.key}
          part="value"
          label={t('block.editProperty')}
          // A short list stays by the chip.
          sheetTitle={kind === 'select' ? undefined : formatPropertyName(editingProp.key, t)}
          contentKey={`${kind} ${refPages?.length} ${refClasses !== undefined} ${dateLoaded}`}
          className={
            kind === 'select'
              ? undefined
              : kind === 'ref'
                ? 'w-58'
                : kind === 'date'
                  ? 'p-3'
                  : kind === 'datetime'
                    ? 'w-72'
                    : FIELD_POPUP_CLASS
          }
          onDismiss={dismissProp}
        >
          {renderValueEditor(editingProp)}
        </ChipPopup>
      )}
      {editingKey && (
        <ChipPopup
          key={editingKey.oldKey}
          propKey={editingKey.oldKey}
          part="key"
          label={t('property.rename')}
          sheetTitle={t('property.rename')}
          contentKey=""
          className={cn('property-key-editor', FIELD_POPUP_CLASS)}
          renamedRef={renamedRef}
          onDismiss={dismissKey}
        >
          <ChipTextField
            label={t('property.rename')}
            stored={editingKey.oldKey}
            savingRef={saving}
            save={renameKey}
            check={refusedName}
            onDone={closeSavedKey}
          />
        </ChipPopup>
      )}
    </>
  )
}

/** Runs once what it stands beside in a `Suspense` has loaded. */
function OnMount({ run }: { run: (mounted: boolean) => void }): null {
  useEffect(() => {
    run(true)
    return () => run(false)
  }, [run])
  return null
}

/** A date and time: a picked day waits for its time, Enter in the time is done. */
function DatetimeChipEditor({
  stored,
  label,
  save,
  onSaved,
  onDone,
}: {
  stored: string | null
  label: string
  save: (value: string) => Promise<void>
  onSaved: () => void
  onDone: () => void
}): React.ReactElement {
  const [value, setValue] = useState(stored)
  const lastSave = useRef<Promise<void>>(Promise.resolve())
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => rowRef.current?.querySelector('button')?.focus(), [])
  return (
    /* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Enter bubbles up from the time input; the wrapper takes no focus itself */
    <div
      ref={rowRef}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'time') {
          void lastSave.current.then(onDone)
        }
      }}
    >
      <DatetimeInput
        value={value}
        ariaLabel={label}
        onCommit={(canonical) => {
          setValue(canonical)
          lastSave.current = save(canonical).then(onSaved)
        }}
      />
    </div>
  )
}
