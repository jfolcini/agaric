/**
 * usePropertyRowEditor — the containing hook for PropertyRowEditor.
 *
 * Owns the shared state and callbacks that the per-type editor components
 * (Text / Number / Date / Ref / Select / Boolean) consume through a thin
 * contract. Lifted from the original monolithic `PropertyRowEditor.tsx` as
 * Part of.
 *
 * The returned object is intentionally grouped by sub-feature
 * (`textState`, `selectOptionsState`, `refPickerState`) so each
 * typed editor only depends on its relevant slice.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { renameSelectOption } from '@/components/properties/notify-definition-write'
import {
  parseSelectOptions,
  readCurrentValue,
} from '@/components/properties/PropertyRowEditor/shared'
import type { RefPage } from '@/components/properties/RefPageList'
import { type SelectOptionsEditorState, useSelectOptionsDraft } from '@/hooks/useSelectOptionsDraft'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PageHeading, PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { pageIndexQuery } from '@/lib/page-index'
import { readNumber, savePropertyList } from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { unsavedField } from '@/lib/unsaved-field'
import { useSpaceStore } from '@/stores/space'
import { withoutStep } from '@/stores/undo'

export interface UsePropertyRowEditorArgs {
  blockId: string
  prop: PropertyRow
  def: PropertyDefinition | undefined
  onSave: (rawValue: string) => void
  onDefUpdated?: ((updatedDef: PropertyDefinition) => void) | undefined
  /** Called once the ref picker has written its page (a list's one more item), with the ops. */
  onRefSaved?: ((refs: OpRef[]) => void) | undefined
  /**
   * When true, `textLike.onBlur` always calls `onSave` on blur,
   * even when the input value is unchanged from `currentValue`. Used for a
   * not-yet-persisted DRAFT row (see `PagePropertyTable.handleAddFromDef`):
   * such a row has no real "current value" to compare against, so the normal
   * unchanged-value skip would silently strand an untouched empty draft in
   * the UI forever instead of dropping it on blur (mirrors the drawer's
   * `PropertyField`, whose `onBlur` always fires unconditionally).
   */
  forceSaveOnBlur?: boolean | undefined
}

/** A text or number field's props. */
export interface TextLikeEditorState {
  value: string
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onBlur: () => void
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void
  'data-unsaved': true | undefined
}

export interface SelectEditorState {
  localValue: string
  options: string[]
  handleSelectChange: (val: string) => void
}

export interface RefPickerEditorState {
  open: boolean
  setOpen: (v: boolean) => void
  search: string
  setSearch: (v: string) => void
  /** `null` until they are read. */
  pages: PageHeading[] | null
  savingRefPageId: string | null
  handleOpen: () => void
  handleSelectPage: (page: RefPage) => Promise<void>
}

export interface UsePropertyRowEditorReturn {
  valueType: string
  currentValue: string
  textLike: TextLikeEditorState
  select: SelectEditorState
  selectOptions: SelectOptionsEditorState
  refPicker: RefPickerEditorState
}

/**
 * Build the shared state bag for a single PropertyRowEditor.
 *
 * All sub-state (text/select-options/ref-picker) lives here so the
 * orchestrator + typed editors can stay focused on rendering.
 */
export function usePropertyRowEditor({
  blockId,
  prop,
  def,
  onSave,
  onDefUpdated,
  onRefSaved,
  forceSaveOnBlur,
}: UsePropertyRowEditorArgs): UsePropertyRowEditorReturn {
  const { t } = useTranslation()
  const valueType = def?.value_type ?? 'text'
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const currentValue = readCurrentValue(prop)

  const [localValue, setLocalValue] = useState(currentValue)

  // Sync localValue when prop changes externally
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- resyncs the local draft to the saved value; a plain derive would discard the user's edits; the guarded adjust is out of scope; see #4407
    setLocalValue(currentValue)
  }, [currentValue])

  const handleBlur = useCallback(() => {
    if (!forceSaveOnBlur && localValue === currentValue) return
    if (valueType !== 'number' || localValue.trim() === '') {
      onSave(localValue)
      return
    }
    const number = readNumber(localValue)
    if (number === null) {
      notify.error(t('property.invalidNumber'))
      setLocalValue(currentValue)
      return
    }
    setLocalValue(String(number))
    if (forceSaveOnBlur || String(number) !== currentValue) onSave(String(number))
  }, [localValue, currentValue, onSave, forceSaveOnBlur, valueType, t])

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => setLocalValue(e.target.value),
    [],
  )

  const handleSelectChange = useCallback(
    (val: string) => {
      const resolved = val === '__none__' ? '' : val
      setLocalValue(resolved)
      onSave(resolved)
    },
    [onSave],
  )

  const options = useMemo(() => parseSelectOptions(def), [def])

  // --- Edit select options popover state ---
  const saveOptions = useCallback(
    async (next: string[]) => {
      if (!def || currentSpaceId === null) return false
      try {
        const updatedDef = await withoutStep(
          commands
            .updatePropertyDefOptions(currentSpaceId, def.key, JSON.stringify(next))
            .then(unwrap),
        )
        onDefUpdated?.(updatedDef)
        return true
      } catch (err) {
        logger.error('PropertyRowEditor', 'Failed to update select options', { key: def.key }, err)
        notify.error(t('pageProperty.updateOptionsFailed'))
        return false
      }
    },
    [def, currentSpaceId, onDefUpdated, t],
  )

  // A rename reaches every block of the space, so the open page's
  // values are read again, and the definition after the rename or its undo.
  // Its op is the space's, so no page's undo or redo moves.
  const renameOption = useCallback(
    async (from: string, to: string) => {
      if (!def || currentSpaceId === null) return false
      const spaceId = currentSpaceId
      const { key } = def
      const changed = (): void => {
        reloadChangedPageStores(undefined, { reanchorUndo: false })
        commands
          .getPropertyDef(spaceId, key)
          .then(unwrap)
          .then((fresh) => {
            if (fresh) onDefUpdated?.(fresh)
          })
          .catch((err: unknown) => {
            logger.warn(
              'PropertyRowEditor',
              'Failed to reload the renamed definition',
              { key },
              err,
            )
          })
      }
      return renameSelectOption(spaceId, key, from, to, changed)
    },
    [def, currentSpaceId, onDefUpdated],
  )

  const selectOptions = useSelectOptionsDraft(options, {
    save: saveOptions,
    rename: renameOption,
  })

  // --- Ref picker popover state ---
  const [refPickerOpen, setRefPickerOpen] = useState(false)
  /** `null` until they are read. */
  const [refPages, setRefPages] = useState<PageHeading[] | null>(null)
  const [refSearch, setRefSearch] = useState('')
  /** sub-fix 8 — id of the page currently being saved, or null. */
  const [savingRefPageId, setSavingRefPageId] = useState<string | null>(null)

  const handleOpenRefPicker = useCallback(() => {
    setRefSearch('')
    // The `<Popover>` above is controlled via `refPickerOpen`
    // but `<PopoverTrigger asChild>` makes Radix call `onOpenChange(true)`
    // on the trigger button's click before this handler runs, so the
    // popover is already open when we get here. The fix is twofold:
    // (1) reaffirm `setRefPickerOpen(true)` only after a successful
    // load so the open state is stable on success (also clears any
    // half-mounted state from a prior fast-rejection); (2) on rejection
    // close the popover explicitly so the user doesn't stare at an
    // empty page-picker list with no indication that the load failed.
    // The toast + `logger.error` on the catch path remains the only
    // failure surface the user sees.
    // b1 — the page listing is required-active. With no active space
    // there are no pages to pick, so short-circuit locally to an empty
    // picker instead of dispatching (a Global scope is rejected by the
    // backend). The page index has no clamp (the ref picker filters
    // client-side), so any workspace size shows up correctly here.
    if (currentSpaceId == null) {
      setRefPages([])
      setRefPickerOpen(true)
      return
    }
    queryClient
      .query(pageIndexQuery(currentSpaceId))
      .then((pages) => {
        setRefPages(pages)
        setRefPickerOpen(true)
      })
      .catch((err: unknown) => {
        logger.error('PropertyRowEditor', 'Failed to load pages for ref picker', undefined, err)
        notify.error(t('pageProperty.loadPagesFailed'))
        setRefPages(null)
        setRefPickerOpen(false)
      })
  }, [t, currentSpaceId])

  const handleSelectRefPage = useCallback(
    async (page: RefPage) => {
      // Sub-fix 8 — show a Spinner gated on the same Promise as the
      // save so it never sticks if the IPC call rejects.
      setSavingRefPageId(page.id)
      try {
        // Under a definition that holds several values the page is
        // one more item of the list.
        const items = prop.value_list ?? []
        const refs = def?.multiple
          ? await savePropertyList(blockId, prop.key, [...items, page.id])
          : unwrap(
              await commands.setProperty(blockId, prop.key, {
                value_text: null,
                value_num: null,
                value_date: null,
                value_ref: page.id,
                value_bool: null,
              }),
            ).op_refs
        onRefSaved?.(refs)
        setRefPickerOpen(false)
      } catch (err) {
        logger.error(
          'PropertyRowEditor',
          'Failed to save ref property',
          {
            blockId,
            key: prop.key,
          },
          err,
        )
        notify.error(t('pageProperty.saveFailed'))
      } finally {
        setSavingRefPageId(null)
      }
    },
    [blockId, prop.key, prop.value_list, def, onRefSaved, t],
  )

  return {
    valueType,
    currentValue,
    textLike: {
      value: localValue,
      onChange: handleChange,
      onBlur: handleBlur,
      ...unsavedField(localValue !== currentValue, () => setLocalValue(currentValue)),
    },
    select: { localValue, options, handleSelectChange },
    selectOptions,
    refPicker: {
      open: refPickerOpen,
      setOpen: setRefPickerOpen,
      search: refSearch,
      setSearch: setRefSearch,
      pages: refPages,
      savingRefPageId,
      handleOpen: handleOpenRefPicker,
      handleSelectPage: handleSelectRefPage,
    },
  }
}
