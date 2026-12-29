/**
 * BlockPropertyEditor — inline edit popup for block properties.
 *
 * Renders the popup as a React portal anchored to a 0×0 placeholder
 * sibling and positions it with `@floating-ui/dom` (`computePosition` +
 * `autoUpdate`). This mirrors `suggestion-renderer.ts` so the popup escapes
 * `overflow: hidden` ancestors and reflows on scroll/resize. The portal carries
 * `data-editor-portal` so `EDITOR_PORTAL_SELECTOR` (`@/editor/editor-portal`)
 * recognises it as transient editor UI and does not blur the surrounding block.
 */

import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import type React from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { type RefPage, RefPageList } from '@/components/properties/RefPageList'
import { useReferenceClasses } from '@/components/properties/use-reference-classes'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { menuRowVariants } from '@/components/ui/menu-row'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { formatDatetimeForDisplay } from '@/lib/datetime-value'
import { applySafePosition } from '@/lib/floating-position'
import {
  foldPropertyKey,
  isInlinePropertyKey,
  knownSpelling,
  typedPropertyKey,
} from '@/lib/inline-property-parse'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  buildPropertyParams,
  carriedRenameDefinition,
  listAllPropertyDefs,
  renameMayDeclareKey,
} from '@/lib/property-save-utils'
import { reportIpcError } from '@/lib/report-ipc-error'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

export interface BlockPropertyEditorProps {
  blockId: string
  editingProp: { key: string; value: string } | null
  setEditingProp: (prop: { key: string; value: string } | null) => void
  editingKey: { oldKey: string; value: string } | null
  setEditingKey: (keyInfo: { oldKey: string; value: string } | null) => void
  selectOptions: string[] | null
  isRefProp: boolean
  refPages: RefPage[]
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

/** Placeholder offsets used while the popup is mounted but before the first
 *  `computePosition` call resolves — keeps it off-screen to prevent a flash
 *  at (0, 0). Mirrors the pattern in `suggestion-renderer.ts`. */
const HIDDEN_LEFT = '-9999px'
const HIDDEN_TOP = '-9999px'

/**
 * Saves the text typed in `popup`'s field through the field's own blur. Closing the popup would
 * remove the field before the browser blurs it, and React hears no blur from a removed element.
 */
function blurFieldIn(popup: HTMLElement): void {
  const field = document.activeElement
  if (field instanceof HTMLElement && popup.contains(field)) field.blur()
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

  const propAnchorRef = useRef<HTMLSpanElement | null>(null)
  const propPopupRef = useRef<HTMLDivElement | null>(null)
  const keyAnchorRef = useRef<HTMLSpanElement | null>(null)
  const keyPopupRef = useRef<HTMLDivElement | null>(null)
  // The key edit whose typed name holds a sign no key takes.
  const [refusedKey, setRefusedKey] = useState<typeof editingKey>(null)
  const keyRefused = refusedKey !== null && refusedKey === editingKey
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
        unwrap(
          await commands.setProperty(blockId, editingProp.key, {
            value_text: opt,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          }),
        )
      } catch (err) {
        reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
          blockId,
          key: editingProp.key,
        })
      }
      closeSavedProp()
    },
    [blockId, editingProp, closeSavedProp, t],
  )

  const saveRef = async (pageId: string): Promise<void> => {
    if (!editingProp) return
    const { key } = editingProp
    try {
      unwrap(
        await commands.setProperty(blockId, key, {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: pageId,
          value_bool: null,
        }),
      )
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

  // ── Position + autoUpdate for the value popup ──────────────────────────
  useEffect(() => {
    if (!editingProp) return
    const anchor = propAnchorRef.current
    const popup = propPopupRef.current
    if (!anchor || !popup) {
      logger.warn('BlockPropertyEditor', 'value popup mounted without refs', {
        hasAnchor: anchor !== null,
        hasPopup: popup !== null,
        key: editingProp.key,
      })
      return
    }

    // The side is chosen once the content has loaded (the popup opens as a
    // plain input and grows as the definition and ref pages arrive, re-running
    // this effect). Re-flipping as the ref picker's filtered list shrinks would
    // move its search input under the user's typing; above the chip, the
    // loaded height is kept so neither edge moves.
    let placement: 'bottom-start' | 'top-start' | null = null
    popup.style.minHeight = ''

    const update = () => {
      if (!anchor.isConnected || !popup.isConnected) {
        logger.warn('BlockPropertyEditor', 'anchor unmounted while value popup open', {
          key: editingProp.key,
          anchorConnected: anchor.isConnected,
          popupConnected: popup.isConnected,
        })
        return
      }
      computePosition(anchor, popup, {
        placement: placement ?? 'bottom-start',
        middleware: [
          offset(4),
          ...(placement ? [] : [flip({ padding: 8 })]),
          shift({ padding: 8 }),
        ],
      })
        .then(({ x, y, placement: chosen }) => {
          if (placement === null) {
            placement = chosen.startsWith('top') ? 'top-start' : 'bottom-start'
            if (placement === 'top-start') popup.style.minHeight = `${popup.offsetHeight}px`
          }
          applySafePosition(popup, { x, y })
        })
        .catch((err: unknown) => {
          logger.warn(
            'BlockPropertyEditor',
            'value popup computePosition failed',
            { key: editingProp.key },
            err,
          )
          // Push popup off-screen on failure so it doesn't
          // float orphaned mid-page after the anchor scrolls or moves.
          applySafePosition(popup, null)
        })
    }

    return autoUpdate(anchor, popup, update)
  }, [editingProp, selectOptions, isRefProp, refPages, refClasses])

  // ── Outside-click for the value popup ──────────────────────────────────
  useEffect(() => {
    if (!editingProp) return

    const handlePointerDown = (e: PointerEvent) => {
      const popup = propPopupRef.current
      const anchor = propAnchorRef.current
      if (!popup) return
      const target = e.target as Node | null
      if (!target) return
      if (popup.contains(target)) return
      if (anchor?.contains(target)) return
      blurFieldIn(popup)
      setEditingProp(null)
    }

    // Escape closes the value popup. Handled at the document level (canonical
    // dialog dismissal) so it works regardless of which inner control — the
    // search input or any of the ref/select option buttons — has focus,
    // without hanging a keyboard listener on the non-interactive grouping
    // element (jsx-a11y/no-noninteractive-element-interactions).
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setEditingProp(null)
    }

    // Defer registration by a frame so the click that opened the popup
    // doesn't immediately close it (mirrors suggestion-renderer.ts).
    let frameId: number | null = null
    frameId = requestAnimationFrame(() => {
      frameId = null
      document.addEventListener('pointerdown', handlePointerDown, true)
    })
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [editingProp, setEditingProp])

  // ── Position + autoUpdate for the key-rename popup ─────────────────────
  useEffect(() => {
    if (!editingKey) return
    const anchor = keyAnchorRef.current
    const popup = keyPopupRef.current
    if (!anchor || !popup) {
      logger.warn('BlockPropertyEditor', 'key popup mounted without refs', {
        hasAnchor: anchor !== null,
        hasPopup: popup !== null,
        oldKey: editingKey.oldKey,
      })
      return
    }

    const update = () => {
      if (!anchor.isConnected || !popup.isConnected) {
        logger.warn('BlockPropertyEditor', 'anchor unmounted while key popup open', {
          oldKey: editingKey.oldKey,
          anchorConnected: anchor.isConnected,
          popupConnected: popup.isConnected,
        })
        return
      }
      computePosition(anchor, popup, {
        placement: 'bottom-start',
        middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })],
      })
        .then(({ x, y }) => {
          applySafePosition(popup, { x, y })
        })
        .catch((err: unknown) => {
          logger.warn(
            'BlockPropertyEditor',
            'key popup computePosition failed',
            { oldKey: editingKey.oldKey },
            err,
          )
          // Push popup off-screen on failure so it doesn't
          // float orphaned mid-page after the anchor scrolls or moves.
          applySafePosition(popup, null)
        })
    }

    return autoUpdate(anchor, popup, update)
  }, [editingKey])

  // ── Outside-click for the key-rename popup ─────────────────────────────
  useEffect(() => {
    if (!editingKey) return

    const handlePointerDown = (e: PointerEvent) => {
      const popup = keyPopupRef.current
      const anchor = keyAnchorRef.current
      if (!popup) return
      const target = e.target as Node | null
      if (!target) return
      if (popup.contains(target)) return
      if (anchor?.contains(target)) return
      blurFieldIn(popup)
      setEditingKey(null)
    }

    let frameId: number | null = null
    frameId = requestAnimationFrame(() => {
      frameId = null
      document.addEventListener('pointerdown', handlePointerDown, true)
    })

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [editingKey, setEditingKey])

  const propPopup = editingProp ? (
    <div
      ref={propPopupRef}
      data-editor-portal=""
      className="rounded-md border bg-popover p-1 shadow-(--shadow-floating) max-w-[calc(100vw-2rem)]"
      style={{ position: 'fixed', left: HIDDEN_LEFT, top: HIDDEN_TOP, zIndex: 50 }}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- fixed-position custom popover; native <dialog> brings top-layer/modal semantics and ::backdrop that conflict with this manually-positioned non-modal popup
      role="dialog"
      aria-label={t('block.editProperty')}
    >
      {selectOptions ? (
        // Listbox semantics so screen-reader / keyboard users
        // see a navigable list rather than a stack of generic buttons.
        (() => {
          const selectedIdx = selectOptions.indexOf(editingProp.value)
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
              // the document level (see the value-popup effect above).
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
        })()
      ) : isRefProp ? (
        <fieldset
          className="flex flex-col gap-0.5 w-56 border-none p-0 m-0"
          data-testid="ref-picker"
          aria-label={t('block.refPickerLabel')}
        >
          <Input
            size="sm"
            ref={(el) => {
              el?.focus()
            }}
            type="text"
            aria-label={t('block.searchPages')}
            placeholder={t('block.searchPages')}
            data-testid="ref-search-input"
            value={refSearch}
            onChange={(e) => setRefSearch(e.target.value)}
          />
          <RefPageList
            propKey={editingProp.key}
            pages={refPages}
            search={refSearch}
            selectedId={editingProp.value}
            savingId={null}
            onPick={(page) => void saveRef(page.id)}
          />
        </fieldset>
      ) : (
        <Input
          size="sm"
          ref={(el) => {
            el?.focus()
          }}
          type="text"
          className="w-32"
          aria-label={t('block.editProperty')}
          // A datetime is edited as its local `YYYY-MM-DD HH:MM`.
          defaultValue={formatDatetimeForDisplay(editingProp.value)}
          onBlur={(e) =>
            void (async () => {
              const newValue = e.target.value.trim()
              if (newValue !== formatDatetimeForDisplay(editingProp.value)) {
                // An emptied chip means "remove this
                // value", and for a user-defined key that is only expressible
                // as a delete. `buildPropertyParams` would send `value_text:
                // ''` (rejected by `set_property.value_text.empty`) or an
                // all-null payload (rejected by the exactly-one-value rule for
                // non-reserved keys), so clearing that way always fails with
                // `property.saveFailed`. No type is
                // needed to clear, so this runs before the definition is
                // resolved.
                if (newValue === '') {
                  try {
                    unwrap(await commands.deleteProperty(blockId, editingProp.key))
                  } catch (err) {
                    reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
                      blockId,
                      key: editingProp.key,
                    })
                  }
                  closeSavedProp()
                  return
                }
                // The definition for THIS key may not have resolved
                // yet (`valueType === null`). The chip autofocuses and is meant
                // to be typed into straight away, so the user routinely
                // finishes before the per-key lookup lands. The only type in
                // hand may belong to a DIFFERENT key, and writing against it
                // routes a date string through `Number(...)` into `value_num`.
                // Resolving the definition for `editingProp.key` right here
                // removes that hazard without discarding the typed text, so a
                // late definition costs a moment instead of the user's input.
                let resolvedValueType = valueType
                if (resolvedValueType === null) {
                  try {
                    const def =
                      spaceId === null
                        ? null
                        : unwrap(await commands.getPropertyDef(spaceId, editingProp.key))
                    // A MISS is a real answer ('text'), matching
                    // `usePropertyDefForEdit` and `BlockPropertyDrawer.getType`.
                    resolvedValueType = def?.value_type ?? 'text'
                  } catch (err) {
                    // The lookup itself failed, so there is still no type for
                    // this key, and we never write against a guess. This is the
                    // ONLY path that discards the edit, and it takes a real IPC
                    // failure to reach.
                    //
                    // `usePropertyDefForEdit` answers the SAME failure
                    // differently on purpose: its `.catch` degrades to 'text' so
                    // the popup still renders. That one runs before the user has
                    // typed and only chooses a widget; this one runs with typed
                    // text in hand, where a guessed type is a wrong-column WRITE.
                    logger.warn('BlockPropertyEditor', 'commit skipped: value type unresolved', {
                      blockId,
                      key: editingProp.key,
                    })
                    reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
                      blockId,
                      key: editingProp.key,
                    })
                    closeSavedProp()
                    return
                  }
                }
                // The inline chip renders a PLAIN TEXT
                // input for every non-select/non-ref type, so a `boolean`
                // property reaches `buildPropertyParams` as free text. Its
                // boolean branch is written for the drawer's checkbox, which
                // only ever supplies 'true' / 'false' / '': anything else maps
                // to `value_bool: false`, silently discarding what the user
                // typed AND overwriting the stored value. Refuse instead —
                // exactly what the number branch already does for unparseable
                // input, and the reason `date` (which stores the typed string
                // verbatim, destroying nothing) is deliberately left alone.
                if (resolvedValueType === 'boolean' && !['', 'true', 'false'].includes(newValue)) {
                  notify.error(t('property.invalidBoolean'))
                  closeSavedProp()
                  return
                }
                // Route through the SAME `buildPropertyParams` the
                // drawer path uses (`property-save-utils.ts` →
                // `handleSaveProperty`) instead of hard-coding
                // `value_text`/nulling every other typed column. This is what
                // keeps a user-defined `number`/`date` property's typed
                // column intact when edited from the inline chip, and
                // surfaces the same `property.invalidNumber` toast the
                // drawer shows for an unparseable number.
                const result = buildPropertyParams(
                  blockId,
                  editingProp.key,
                  newValue,
                  resolvedValueType,
                )
                if (!result.ok) {
                  notify.error(
                    t(
                      result.error === 'invalidDatetime'
                        ? 'property.invalidDatetime'
                        : 'property.invalidNumber',
                    ),
                  )
                } else {
                  try {
                    unwrap(
                      await commands.setProperty(result.params.blockId, result.params.key, {
                        value_text: result.params.valueText ?? null,
                        value_num: result.params.valueNum ?? null,
                        value_date: result.params.valueDate ?? null,
                        value_ref: result.params.valueRef ?? null,
                        value_bool: result.params.valueBool ?? null,
                      }),
                    )
                  } catch (err) {
                    reportIpcError('BlockPropertyEditor', 'property.saveFailed', err, t, {
                      blockId,
                      key: editingProp.key,
                    })
                  }
                }
              }
              closeSavedProp()
            })()
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') setEditingProp(null)
          }}
        />
      )}
    </div>
  ) : null

  const keyPopup = editingKey ? (
    <div
      ref={keyPopupRef}
      data-editor-portal=""
      className="property-key-editor rounded-md border bg-popover p-1 shadow-(--shadow-floating)"
      style={{ position: 'fixed', left: HIDDEN_LEFT, top: HIDDEN_TOP, zIndex: 50 }}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- as the value popup above
      role="dialog"
      aria-label={t('block.editProperty')}
    >
      <Input
        size="sm"
        ref={(el) => {
          el?.focus()
        }}
        type="text"
        className="w-32"
        aria-label={t('block.editProperty')}
        aria-invalid={keyRefused}
        aria-describedby={keyRefused ? 'renamed-key-error' : undefined}
        defaultValue={editingKey.oldKey}
        onChange={(e) => {
          const typed = typedPropertyKey(e.target.value)
          setRefusedKey(typed !== '' && !isInlinePropertyKey(typed) ? editingKey : null)
        }}
        onBlur={(e) =>
          void (async () => {
            const typed = typedPropertyKey(e.target.value)
            if (typed && typed !== editingKey.oldKey) {
              try {
                // Another spelling of a property's name is that property, but
                // for the old key's own name spelled anew.
                const respelled = foldPropertyKey(typed) === foldPropertyKey(editingKey.oldKey)
                const newKey =
                  respelled || spaceId === null
                    ? typed
                    : knownSpelling(
                        typed,
                        (await listAllPropertyDefs(spaceId)).map((def) => def.key),
                      )
                // Read the OLD key's raw typed row instead of
                // re-writing `editingKey.value` (the already-flattened
                // display string from `useExtraBlockProperties`'s `extraPropertiesOf`,
                // which collapses value_text/value_date/value_num into one
                // string and cannot tell them apart). Re-flattening it back
                // into `value_text` on rename would null `value_num` /
                // `value_date` for a renamed number/date property.
                const rows: PropertyRow[] = unwrap(await commands.getProperties(blockId))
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
                // The write below would replace a value the block already has there.
                if (rows.some((r) => r.key === newKey)) {
                  throw new Error(`rename aborted: block ${blockId} already has "${newKey}"`)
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
                  unwrap(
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
                unwrap(await commands.deleteProperty(blockId, editingKey.oldKey))
              } catch (err) {
                reportIpcError('BlockPropertyEditor', 'property.renameFailed', err, t, {
                  blockId,
                  oldKey: editingKey.oldKey,
                })
              }
            }
            closeSavedKey()
          })()
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !keyRefused) (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') setEditingKey(null)
        }}
      />
      {keyRefused && (
        <FieldError id="renamed-key-error" className="max-w-48">
          {t('propertiesView.keySigns')}
        </FieldError>
      )}
    </div>
  ) : null

  return (
    <>
      {editingProp && (
        <span
          ref={propAnchorRef}
          aria-hidden="true"
          data-testid="block-property-editor-anchor"
          style={{ display: 'inline-block', width: 0, height: 0 }}
        />
      )}
      {editingKey && (
        <span
          ref={keyAnchorRef}
          aria-hidden="true"
          data-testid="block-property-key-editor-anchor"
          style={{ display: 'inline-block', width: 0, height: 0 }}
        />
      )}
      {propPopup && createPortal(propPopup, document.body)}
      {keyPopup && createPortal(keyPopup, document.body)}
    </>
  )
}
