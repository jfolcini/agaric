/**
 * PagePropertyTable — a page's properties, in a dialog on desktop and a bottom
 * sheet on a phone (#7155 R13).
 *
 * Opened from the page header's Properties chip and its ⋮ › Properties….
 * Shows page properties with typed inputs based on property definitions, and
 * a `t('pageProperty.addPropertyButton')` popover for adding new properties
 * from existing definitions or creating new definitions.
 */

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'
import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import { SuggestedPropertyRows } from '@/components/properties/SuggestedPropertyRows'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { DialogBody } from '@/components/ui/dialog'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { usePageProperties } from '@/hooks/usePageProperties'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { useSuggestedProperties } from '@/hooks/useSuggestedProperties'
import { unwrap } from '@/lib/app-error'
import type { PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import {
  buildInitParams,
  opensDraftRow,
  APP_MANAGED_BUILTIN_KEYS,
  SYSTEM_MANAGED_PROPERTY_KEYS,
} from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useSpaceStore } from '@/stores/space'

// Properties designed for task blocks (content blocks with todo_state).
// Filtered out of the "add property" popover for pages.
const TASK_ONLY_PROPERTIES = new Set(['effort', 'assignee', 'location'])

interface PagePropertyTableProps {
  pageId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Takes focus on close when what opened the dialog is gone, as a menu row is. */
  returnFocusRef?: RefObject<HTMLElement | null> | undefined
}

export function PagePropertyTable({
  pageId,
  open,
  onOpenChange,
  returnFocusRef,
}: PagePropertyTableProps) {
  const { t } = useTranslation()
  // The page is in the active space, whose definitions apply (#5841).
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const [properties, setProperties] = useState<PropertyRow[]>([])
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  // #2792 — keys of properties added but not yet persisted (`opensDraftRow`). Mirrors `BlockPropertyDrawer`'s `draftKeys` (#2656): such
  // properties have no valid empty value (the real backend rejects it), so we
  // render a local DRAFT row for value entry and only write on the first
  // non-empty save. A draft is dropped (no backend call) if the user leaves it
  // empty or removes it.
  const [draftKeys, setDraftKeys] = useState<Set<string>>(() => new Set())

  const { data: storedRows, error: storedRowsError, isPending } = usePageProperties(pageId)
  // #6755 — keys the page's tags offer it, shown as empty rows.
  // Read once the table opens, not on every page open (#5445 pins that IPC).
  const suggestions = useSuggestedProperties(open ? pageId : null)
  // The shared definitions query, so a definition edited elsewhere reaches this
  // header's inputs through `invalidatePropertyCaches()` (#6946).
  const { data: storedDefs, error: defsError, isPending: defsPending } = useSpacePropertyDefList()
  const definitions = useMemo(() => storedDefs ?? [], [storedDefs])
  const loading = isPending || defsPending
  const updateDefinitions = useCallback(
    (update: (defs: PropertyDefinition[]) => PropertyDefinition[]) => {
      queryClient.setQueryData<PropertyDefinition[]>(
        propertyDefsQueryKey(spaceId),
        (prev) => prev && update(prev),
      )
    },
    [spaceId],
  )

  // Adopted during render, not in an effect: a frame with the fetch settled but
  // `properties` still empty renders nothing and swallows a click on the header.
  // A refetch keeps this page's unsaved draft rows: the backend has no row for them.
  // #2792 — a page switch drops them, in this same render: a cached page's rows
  // are adopted at once and must not carry the previous page's drafts.
  const [adopted, setAdopted] = useState<{ pageId: string; rows: PropertyRow[] | undefined }>({
    pageId,
    rows: undefined,
  })
  if (adopted.pageId !== pageId || adopted.rows !== storedRows) {
    const samePage = adopted.pageId === pageId
    setAdopted({ pageId, rows: storedRows })
    if (!samePage) setDraftKeys((prev) => (prev.size > 0 ? new Set() : prev))
    if (storedRows) {
      setProperties((prev) => [
        ...storedRows,
        ...(samePage
          ? prev.filter((p) => draftKeys.has(p.key) && !storedRows.some((s) => s.key === p.key))
          : []),
      ])
    }
  }

  // FE-H-17: a failed slice falls back to an empty array so the user still
  // sees the half that loaded.
  useEffect(() => {
    if (!storedRowsError) return
    reportIpcError('PagePropertyTable', 'pageProperty.loadFailed', storedRowsError, t, {
      pageId,
      fetch: 'getProperties',
    })
    // oxlint-disable-next-line react/set-state-in-effect -- clears the table when the shared properties fetch fails; see #4407
    setProperties([])
  }, [storedRowsError, pageId, t])

  useEffect(() => {
    if (!defsError) return
    reportIpcError('PagePropertyTable', 'pageProperty.loadFailed', defsError, t, {
      pageId,
      fetch: 'listPropertyDefs',
    })
  }, [defsError, pageId, t])

  const findDef = useCallback(
    (key: string): PropertyDefinition | undefined => definitions.find((d) => d.key === key),
    [definitions],
  )

  // Save / delete via shared hook
  const { handleSave: doSave, handleDelete: doDeleteProperty } = usePropertySave({
    blockId: pageId,
    setProperties,
    toasts: {
      saveFailed: 'pageProperty.saveFailed',
      deleteFailed: 'pageProperty.deleteFailed',
    },
    logTag: 'PagePropertyTable',
  })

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

  /**
   * Wrapper that resolves valueType from def before delegating to hook.
   *
   * #2792 — for a not-yet-persisted DRAFT (text/select) row, an empty value
   * means "nothing entered": drop the draft locally without a backend call
   * (an empty `value_text` would be rejected). A non-empty value clears the
   * draft flag and persists via the shared save hook (the reload then
   * replaces the draft with the stored row). Mirrors
   * `BlockPropertyDrawer.handleSaveField`.
   */
  const doSaveProperty = useCallback(
    async (key: string, def: PropertyDefinition | undefined, rawValue: string) => {
      const valueType = def?.value_type ?? 'text'
      if (draftKeys.has(key)) {
        if (rawValue.trim() === '') {
          dropDraft(key)
          return
        }
        forgetDraft(key)
      }
      await doSave(key, rawValue, valueType)
    },
    [doSave, draftKeys, dropDraft, forgetDraft],
  )

  // A draft was never written, so removing one is local: a `delete_property`
  // for a key the page never held appends an op whose undo fails, which
  // aborts the page's undo group.
  const handleConfirmDelete = useCallback(() => {
    if (deleteTarget) {
      if (draftKeys.has(deleteTarget)) {
        dropDraft(deleteTarget)
      } else {
        // `usePropertySave` toasts and logs its own failure; never rejects.
        void doDeleteProperty(deleteTarget)
      }
      setDeleteTarget(null)
    }
  }, [deleteTarget, doDeleteProperty, draftKeys, dropDraft])

  // #2792 / #2804 — `opensDraftRow` names the definitions with no valid empty
  // initializer (the backend rejects an empty `value_text`, a ref with no
  // target, for select any value outside the definition's options, and
  // anything but a list under a list definition, #6741). Add a local draft row
  // for value entry instead of persisting an invalid placeholder; it writes on
  // the first non-empty save (see `doSaveProperty`). Shared by both
  // `handleAddFromDef` (existing def) and `handleCreateDef` (brand-new
  // def, #2804) since both land on the same "just-added property with no
  // value yet" state.
  const addDraftRow = useCallback((def: PropertyDefinition) => {
    setDraftKeys((prev) => {
      if (prev.has(def.key)) return prev
      const next = new Set(prev)
      next.add(def.key)
      return next
    })
    setProperties((prev) =>
      prev.some((p) => p.key === def.key)
        ? prev
        : [
            ...prev,
            {
              key: def.key,
              value_text: null,
              value_num: null,
              value_date: null,
              value_ref: null,
              value_bool: null,
            },
          ],
    )
  }, [])

  const handleAddFromDef = useCallback(
    async (def: PropertyDefinition) => {
      // #2792 — mirrors `BlockPropertyDrawer.handleAddFromDef` (#2656).
      if (opensDraftRow(def)) {
        addDraftRow(def)
        return
      }
      try {
        const params = buildInitParams(pageId, def)
        if (!params) return
        unwrap(
          await commands.setProperty(params.blockId, params.key, {
            value_text: params.valueText ?? null,
            value_num: params.valueNum ?? null,
            value_date: params.valueDate ?? null,
            value_ref: params.valueRef ?? null,
            value_bool: params.valueBool ?? null,
          }),
        )
        const updated = unwrap(await commands.getProperties(pageId))
        setProperties(updated)
      } catch (err) {
        logger.warn('PagePropertyTable', 'add property failed', { pageId }, err)
        notify.error(t('pageProperty.addFailed'))
      }
    },
    [pageId, t, addDraftRow],
  )

  const handleCreateDef = useCallback(
    async (key: string, valueType: string, options: string | null, multiple: boolean) => {
      if (spaceId === null) return
      try {
        const newDef = unwrap(
          await commands.createPropertyDef(
            spaceId,
            key,
            valueType,
            options,
            multiple ? true : null,
            null,
          ),
        )
        updateDefinitions((prev) => [...prev, newDef])
        // #2804 — same rationale as `handleAddFromDef`: a brand-new def
        // `opensDraftRow` names has no valid empty initializer, so add a
        // draft row instead of init-persisting an empty value.
        if (opensDraftRow(newDef)) {
          addDraftRow(newDef)
          return
        }
        const params = buildInitParams(pageId, newDef)
        if (params) {
          unwrap(
            await commands.setProperty(params.blockId, params.key, {
              value_text: params.valueText ?? null,
              value_num: params.valueNum ?? null,
              value_date: params.valueDate ?? null,
              value_ref: params.valueRef ?? null,
              value_bool: params.valueBool ?? null,
            }),
          )
          const updated = unwrap(await commands.getProperties(pageId))
          setProperties(updated)
        }
      } catch (err: unknown) {
        // #4399 — this intended to surface the backend's own reason, and
        // could not: `unwrap` throws the deserialized `AppError` OBJECT, so
        // `err instanceof Error` is false for exactly the IPC rejections
        // whose message matters and every one of them fell through to the
        // generic toast. It matters more now that `create_property_def`
        // refuses to declare a type over a key whose existing values
        // contradict it — the refusal names the key, the count and the
        // stored shapes. Shared helper so this and the Settings → Properties
        // call site cannot drift; it also adds the structured log line this
        // branch never had.
        reportIpcErrorWithReason('PagePropertyTable', 'property.createDefFailed', err, t, {
          pageId,
          key,
        })
      }
    },
    [pageId, spaceId, t, addDraftRow, updateDefinitions],
  )

  // Definitions available for the add-property popover:
  // exclude already-set keys, task-only properties, and system-managed builtin keys.
  const availableDefs = definitions.filter(
    (d) =>
      !properties.some((p) => p.key === d.key) &&
      !TASK_ONLY_PROPERTIES.has(d.key) &&
      !APP_MANAGED_BUILTIN_KEYS.has(d.key) &&
      !isInternalPropertyKey(d.key),
  )

  // No Radix trigger opens this, so Radix would drop focus on close: return it to the opener.
  const openerRef = useRef<HTMLElement | null>(null)
  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description } = parts
  const Body = parts.isMobile ? SheetBody : DialogBody

  return (
    <>
      <Root open={open} onOpenChange={onOpenChange}>
        <Content
          className="page-property-table"
          // Focus the surface, not its first value: a phone's keyboard would cover the sheet,
          // and a keystroke would land in that value.
          onOpenAutoFocus={(event: Event) => {
            event.preventDefault()
            openerRef.current = document.activeElement as HTMLElement | null
            ;(event.currentTarget as HTMLElement | null)?.focus()
          }}
          onCloseAutoFocus={(event: Event) => {
            event.preventDefault()
            const opener = openerRef.current
            ;(opener?.isConnected ? opener : returnFocusRef?.current)?.focus()
          }}
        >
          <Header>
            <Title>{t('pageProperty.propertiesButton')}</Title>
            <Description>{t('pageProperty.dialogDescription')}</Description>
          </Header>
          <Body>
            <div className="space-y-1.5">
              {loading && (
                <div aria-busy="true">
                  <LoadingSkeleton count={2} height="h-6" data-testid="property-loading" />
                </div>
              )}

              {!loading &&
                properties.map((prop) => {
                  const def = findDef(prop.key)
                  const canDelete = !SYSTEM_MANAGED_PROPERTY_KEYS.has(prop.key)
                  return (
                    <PropertyRowEditor
                      key={prop.key}
                      blockId={pageId}
                      prop={prop}
                      def={def}
                      onSave={(rawValue) => void doSaveProperty(prop.key, def, rawValue)}
                      forceSaveOnBlur={draftKeys.has(prop.key)}
                      onDelete={canDelete ? () => setDeleteTarget(prop.key) : undefined}
                      onDefUpdated={(updatedDef) => {
                        updateDefinitions((prev) =>
                          prev.map((d) => (d.key === updatedDef.key ? updatedDef : d)),
                        )
                      }}
                      onRefSaved={() =>
                        void (async () => {
                          forgetDraft(prop.key)
                          const updated = unwrap(await commands.getProperties(pageId))
                          setProperties(updated)
                        })()
                      }
                    />
                  )
                })}

              {!loading && (
                <SuggestedPropertyRows
                  blockId={pageId}
                  suggestions={suggestions}
                  definitions={definitions}
                  shownKeys={new Set(properties.map((p) => p.key))}
                  onSave={(key, def, raw) => void doSaveProperty(key, def, raw)}
                  onWritten={() =>
                    void commands
                      .getProperties(pageId)
                      .then(unwrap)
                      .then(setProperties)
                      .catch((err: unknown) => {
                        logger.warn(
                          'PagePropertyTable',
                          'reload after a write failed',
                          { pageId },
                          err,
                        )
                      })
                  }
                />
              )}

              {!loading && (
                <AddPropertyPopover
                  definitions={availableDefs}
                  onAdd={handleAddFromDef}
                  supportCreateDef
                  onCreateDef={handleCreateDef}
                />
              )}
            </div>
          </Body>
        </Content>
      </Root>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(confirmOpen) => {
          if (!confirmOpen) setDeleteTarget(null)
        }}
        titleKey="property.deleteConfirm"
        descriptionKey="property.deleteConfirmDesc"
        cancelKey="action.cancel"
        confirmKey="action.delete"
        variant="destructive"
        onConfirm={handleConfirmDelete}
      />
    </>
  )
}
