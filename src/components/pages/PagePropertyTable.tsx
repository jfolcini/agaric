/**
 * PagePropertyTable — a page's properties, in a dialog on desktop and a bottom
 * sheet on a phone.
 *
 * Opened from the page header's Properties chip and its ⋮ › Properties….
 * Shows page properties with typed inputs based on property definitions, and
 * a `t('pageProperty.addPropertyButton')` popover for adding new properties
 * from existing definitions or creating new definitions.
 */

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PageTaskRows } from '@/components/pages/PageTaskRows'
import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'
import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import { SuggestedPropertyRows } from '@/components/properties/SuggestedPropertyRows'
import { useFocusAddedRow } from '@/components/properties/use-focus-added-row'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { DialogBody } from '@/components/ui/dialog'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { offerPropertyBack } from '@/hooks/undo-message'
import { useHeldDuringPress } from '@/hooks/useEditorBlur'
import { usePageProperties } from '@/hooks/usePageProperties'
import { usePropertySave } from '@/hooks/usePropertySave'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { useSuggestedProperties } from '@/hooks/useSuggestedProperties'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { isInternalPropertyKey, isListedPropertyKey } from '@/lib/block-utils'
import { logger } from '@/lib/logger'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import {
  opensDraftRow,
  APP_MANAGED_BUILTIN_KEYS,
  SYSTEM_MANAGED_PROPERTY_KEYS,
  withUnfilledRows,
} from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { keepOpenForUnsavedField } from '@/lib/unsaved-field'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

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
  // The page is in the active space, whose definitions apply.
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const [properties, setProperties] = useState<PropertyRow[]>([])
  // Keys of properties added but not yet persisted (`opensDraftRow`). Mirrors
  // `BlockPropertyDrawer`'s `draftKeys`: we render a local DRAFT row for value
  // entry and only write on the first non-empty save. A draft is dropped (no
  // backend call) if the user leaves it empty or removes it.
  const [draftKeys, setDraftKeys] = useState<Set<string>>(() => new Set())

  // The table stays mounted while closed: a draft left unfilled is gone when it opens again.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open && draftKeys.size > 0) {
      setProperties((shown) => shown.filter((p) => !draftKeys.has(p.key)))
      setDraftKeys(new Set())
    }
  }

  const { data: storedRows, error: storedRowsError, isPending } = usePageProperties(pageId)
  // Keys the page's tags offer it, shown as empty rows.
  // Read once the table opens, not on every page open (a test pins that IPC).
  const suggestions = useSuggestedProperties(open ? pageId : null)
  // The shared definitions query, so a definition edited elsewhere reaches this
  // header's inputs through `invalidatePropertyCaches()`.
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
  // A page switch drops them, in this same render: a cached page's rows
  // are adopted at once and must not carry the previous page's drafts.
  const [adopted, setAdopted] = useState<{ pageId: string; rows: PropertyRow[] | undefined }>({
    pageId,
    rows: undefined,
  })
  if (adopted.pageId !== pageId || adopted.rows !== storedRows) {
    const samePage = adopted.pageId === pageId
    setAdopted({ pageId, rows: storedRows })
    if (!samePage) {
      setDraftKeys((prev) => (prev.size > 0 ? new Set() : prev))
      setProperties(storedRows ?? [])
    } else if (storedRows) {
      setProperties((shown) => withUnfilledRows(storedRows, shown))
    }
  }

  // A failed slice falls back to an empty array so the user still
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

  const recordWrite = useCallback(
    (refs: OpRef[]) =>
      useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false }),
    [pageId],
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
    onWritten: recordWrite,
    onDeleted: (key, refs) => offerPropertyBack(pageId, pageId, key, refs),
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
   * For a not-yet-persisted DRAFT row, an empty value
   * means "nothing entered": drop the draft locally without a backend call
   * (an empty `value_text` would be rejected). A non-empty value clears the
   * draft flag and persists via the shared save hook (the reload then
   * replaces the draft with the stored row); refused, it is a draft again. Mirrors
   * `BlockPropertyDrawer.handleSaveField`.
   */
  const doSaveProperty = useCallback(
    async (
      key: string,
      def: PropertyDefinition | undefined,
      rawValue: string,
    ): Promise<boolean> => {
      const valueType = def?.value_type ?? 'text'
      const isDraft = draftKeys.has(key)
      if (isDraft) {
        if (rawValue.trim() === '') {
          dropDraft(key)
          return false
        }
        forgetDraft(key)
      }
      const written = await doSave(key, rawValue, valueType)
      if (isDraft && !written) setDraftKeys((prev) => new Set(prev).add(key))
      return written
    },
    [doSave, draftKeys, dropDraft, forgetDraft],
  )

  // A draft was never written, so removing one is local: a `delete_property`
  // for a key the page never held appends an op whose undo fails, which
  // aborts the page's undo group.
  const handleRemove = useCallback(
    (key: string, lastWrite: Promise<boolean> | undefined) => {
      // A draft left empty is dropped as the press begins, and its row goes with the press.
      if (!properties.some((p) => p.key === key)) return
      if (!draftKeys.has(key)) void doDeleteProperty(key)
      else if (lastWrite === undefined) dropDraft(key)
      // The first item of a list, written by this press.
      else {
        void lastWrite.then((written) => {
          if (written) void doDeleteProperty(key)
          else dropDraft(key)
        })
      }
    },
    [properties, doDeleteProperty, draftKeys, dropDraft],
  )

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

  const rowsRef = useRef<HTMLDivElement>(null)
  const focusAddedRow = useFocusAddedRow(rowsRef)

  const handleAddFromDef = useCallback(
    async (def: PropertyDefinition) => {
      // Mirrors `BlockPropertyDrawer.handleAddFromDef`. A key the page holds
      // keeps its value: creating it again answers its definition.
      if (properties.some((p) => p.key === def.key)) return
      if (opensDraftRow(def)) {
        addDraftRow(def)
        focusAddedRow(def.key)
        return
      }
      const recorded = holdUndo(null)
      try {
        const { op_refs } = unwrap(
          await commands.setProperty(pageId, def.key, {
            value_text: null,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: false,
          }),
        )
        recordWrite(op_refs)
        const updated = unwrap(await commands.getProperties(pageId))
        setProperties((shown) => withUnfilledRows(updated, shown))
        focusAddedRow(def.key)
      } catch (err) {
        reportIpcErrorWithReason('PagePropertyTable', 'pageProperty.addFailed', err, t, {
          pageId,
          key: def.key,
        })
      } finally {
        recorded()
      }
    },
    [pageId, t, addDraftRow, properties, focusAddedRow, recordWrite],
  )

  const shownRows = useHeldDuringPress(properties)
  const listed = shownRows.filter((p) => isListedPropertyKey(p.key))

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
    <Root open={open} onOpenChange={onOpenChange}>
      <Content
        className="page-property-table"
        onEscapeKeyDown={keepOpenForUnsavedField}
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
          <div ref={rowsRef} className="space-y-1.5">
            {loading && (
              <div aria-busy="true">
                <LoadingSkeleton count={2} height="h-6" data-testid="property-loading" />
              </div>
            )}

            {!loading && (
              <PageTaskRows pageId={pageId} definitions={definitions} onWritten={recordWrite} />
            )}

            {!loading &&
              listed.map((prop) => {
                const def = findDef(prop.key)
                const canDelete = !SYSTEM_MANAGED_PROPERTY_KEYS.has(prop.key)
                return (
                  <div key={prop.key} data-property-row={prop.key}>
                    <PropertyRowEditor
                      blockId={pageId}
                      prop={prop}
                      def={def}
                      onSave={(rawValue) => void doSaveProperty(prop.key, def, rawValue)}
                      forceSaveOnBlur={draftKeys.has(prop.key)}
                      onDelete={
                        canDelete ? (lastWrite) => handleRemove(prop.key, lastWrite) : undefined
                      }
                      onDefUpdated={(updatedDef) => {
                        updateDefinitions((prev) =>
                          prev.map((d) => (d.key === updatedDef.key ? updatedDef : d)),
                        )
                      }}
                      onRefSaved={(refs) =>
                        void (async () => {
                          recordWrite(refs)
                          forgetDraft(prop.key)
                          const updated = unwrap(await commands.getProperties(pageId))
                          setProperties((shown) => withUnfilledRows(updated, shown))
                        })()
                      }
                    />
                  </div>
                )
              })}

            {!loading && (
              <SuggestedPropertyRows
                blockId={pageId}
                suggestions={suggestions}
                definitions={definitions}
                shownKeys={new Set(shownRows.map((p) => p.key))}
                onSave={doSaveProperty}
                onDelete={(key) => void doDeleteProperty(key)}
                onWritten={(refs) => {
                  recordWrite(refs)
                  void commands
                    .getProperties(pageId)
                    .then(unwrap)
                    .then((updated) => setProperties((shown) => withUnfilledRows(updated, shown)))
                    .catch((err: unknown) => {
                      logger.warn(
                        'PagePropertyTable',
                        'reload after a write failed',
                        { pageId },
                        err,
                      )
                    })
                }}
              />
            )}

            {!loading && (
              <AddPropertyPopover
                definitions={availableDefs}
                heldKeys={properties.map((p) => p.key)}
                onAdd={handleAddFromDef}
              />
            )}
          </div>
        </Body>
      </Content>
    </Root>
  )
}
