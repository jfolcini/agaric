/**
 * KeyboardTab — keyboard shortcut customization panel.
 * The system-wide quick-capture chord comes first, then the search field, then
 * every in-app shortcut grouped by category with inline editing.
 */

import { Check, Pencil, Search, X } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { QuickCaptureRow } from '@/components/settings/QuickCaptureRow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { FieldError } from '@/components/ui/field-error'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { SearchInput } from '@/components/ui/search-input'
import {
  findConflicts,
  getCurrentShortcuts,
  normalizeBinding,
  resetAllShortcuts,
  resetShortcut,
  type ShortcutBinding,
  setCustomShortcut,
} from '@/lib/keyboard-config'
import { shortcutMatches } from '@/lib/keyboard-config/filter'
import { localKeys, storedKeys } from '@/lib/keyboard-config/key-names'
// Imported from the submodule (not the barrel) so the validator is
// the SAME tokenizer the matcher parses with; a separate one would accept
// formats (`Ctrl+E`/`Cmd + K`) the matcher saves dead.
import { type BindingValidationError, validateBindingInput } from '@/lib/keyboard-config/parse'
import { cn } from '@/lib/utils'

export function KeyboardTab(): React.ReactElement {
  const { t } = useTranslation()
  // Value itself is never read — `setVersion` only forces a re-render
  // after a localStorage-backed mutation (see the `shortcuts`/`conflicts`
  // comment below).
  const [, setVersion] = useState(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  // As typed, in the app's language; `editedKeys` is what it stands for.
  const [editValue, setEditValue] = useState('')
  const editedKeys = storedKeys(editValue, t)
  const [confirmResetAll, setConfirmResetAll] = useState(false)
  const [filter, setFilter] = useState('')

  // `getCurrentShortcuts()` reads from `localStorage`, a mutable
  // source outside React's reactive graph; `version` exists purely to force
  // a re-render after a save/reset (which otherwise touches no React
  // state). It is not a `useMemo` dependency: under this project's React
  // Compiler, a memo whose callback doesn't read its listed dependency is
  // treated as having no reactive inputs and never recomputes, so the tab's
  // own display (kbd chips, "Customized" badge, conflict warnings, Reset
  // button) would go stale after every edit. Computing plainly on every
  // render avoids that; this list is ~30 catalog entries, not a hot path.
  const shortcuts = getCurrentShortcuts()

  const grouped = useMemo(() => {
    const map = new Map<string, (ShortcutBinding & { isCustom: boolean })[]>()
    for (const s of shortcuts) {
      if (s.id !== editingId && !shortcutMatches(s, filter, t)) continue
      const existing = map.get(s.category) ?? []
      existing.push(s)
      map.set(s.category, existing)
    }
    return map
  }, [shortcuts, editingId, filter, t])

  // Same rationale as `shortcuts` above — computed plainly, not memoized. The
  // keys being typed count as set, so a taken key says so before it is saved.
  const conflicts = findConflicts(
    shortcuts.map((s) => (s.id === editingId ? { ...s, keys: normalizeBinding(editedKeys) } : s)),
  )
  const customCount = shortcuts.filter((s) => s.isCustom).length

  // Validate the in-progress edit value; the key the action has, or that it has none, is no error.
  const actionKeys = shortcuts.find((s) => s.id === editingId)?.keys
  const validationError = useMemo<BindingValidationError | null>(() => {
    if (!editingId || editedKeys === actionKeys) return null
    return validateBindingInput(editedKeys)
  }, [editingId, editedKeys, actionKeys])
  // `'empty'` has its own message below the list; the other two are
  // blocking errors rendered inline next to the input.
  const inlineError = validationError === 'modifierOnly' || validationError === 'unknownKey'

  // The field or button a key was pressed on goes as the shortcut is set, and the row's *Edit* is
  // back or still there to take the focus.
  const editedLast = useRef<string | null>(null)
  useEffect(() => {
    if (editedLast.current === null) return
    document.querySelector<HTMLElement>(`[data-edit-shortcut="${editedLast.current}"]`)?.focus()
    editedLast.current = null
  })

  const startEdit = (id: string, currentKeys: string): void => {
    setEditingId(id)
    setEditValue(localKeys(currentKeys, t))
  }

  const cancelEdit = useCallback(() => {
    editedLast.current = editingId
    setEditingId(null)
    setEditValue('')
  }, [editingId])

  const saveEdit = useCallback(() => {
    if (!editingId) return
    const trimmed = editedKeys.trim()
    if (validateBindingInput(trimmed)) return
    setCustomShortcut(editingId, trimmed)
    editedLast.current = editingId
    setEditingId(null)
    setEditValue('')
    setVersion((v) => v + 1)
  }, [editingId, editedKeys])

  const handleReset = useCallback((id: string) => {
    resetShortcut(id)
    editedLast.current = id
    setVersion((v) => v + 1)
  }, [])

  const handleResetAll = (): void => {
    resetAllShortcuts()
    setConfirmResetAll(false)
    setEditingId(null)
    setEditValue('')
    setVersion((v) => v + 1)
  }

  const getConflictsForId = useCallback(
    (id: string) => {
      const matching = conflicts.filter((c) => c.ids.includes(id))
      if (matching.length === 0) return null
      const otherIds = new Set<string>()
      for (const c of matching) {
        for (const cid of c.ids) {
          if (cid !== id) otherIds.add(cid)
        }
      }
      const otherNames = [...otherIds].map((oid) => {
        const s = shortcuts.find((sc) => sc.id === oid)
        return s ? t(s.description) : oid
      })
      return otherNames
    },
    [conflicts, shortcuts, t],
  )

  return (
    <div className="space-y-6" data-testid="keyboard-settings-tab">
      <Card>
        <CardHeader>
          <CardDescription>{t('keyboard.settings.description')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <QuickCaptureRow />
          <div className="flex items-center gap-2">
            <SearchInput
              wrapperClassName="flex-1"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('keyboard.filterPlaceholder')}
              aria-label={t('keyboard.filterLabel')}
            />
            <Button
              variant="outline"
              className="shrink-0"
              disabled={customCount === 0}
              onClick={() => setConfirmResetAll(true)}
            >
              {t('keyboard.settings.resetAllButton')}
            </Button>
          </div>
          <div>
            {grouped.size === 0 && (
              <EmptyState compact icon={Search} message={t('keyboard.filterEmpty')} />
            )}
            {[...grouped.entries()].map(([category, items]) => (
              <div key={category} className="mb-6">
                <h2 className="text-xs font-medium text-muted-foreground mb-2">{t(category)}</h2>
                {/* The columns sit on one line only when the card has room for
                    them: its width, not the viewport's, since the sidebar and
                    the Settings rail take most of a tablet's. On one line the
                    keys take their own width, so the label gets the rest. */}
                <div className="@container space-y-1">
                  {items.map((shortcut) => {
                    const isEditing = editingId === shortcut.id
                    const conflictNames = getConflictsForId(shortcut.id)

                    return (
                      <div
                        key={shortcut.id}
                        className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 @lg:flex-nowrap"
                      >
                        <div className="w-full text-sm @lg:w-auto @lg:min-w-0 @lg:flex-1">
                          {t(shortcut.description)}
                          {shortcut.condition && (
                            <small className="text-xs text-muted-foreground ml-1">
                              ({t(shortcut.condition)})
                            </small>
                          )}
                        </div>

                        <div
                          className={cn(
                            'min-w-0 flex-1 @lg:flex-none',
                            isEditing ? '@lg:w-56' : '@lg:w-auto @lg:max-w-56',
                          )}
                          data-testid="kbd-keys-column"
                        >
                          {isEditing ? (
                            <>
                              <div className="flex items-center gap-1">
                                <Input
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  placeholder={t('keyboard.settings.typeNewBinding')}
                                  className="text-xs"
                                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- intentional focus-on-open: inline binding editor is shown only while editing this shortcut, so focus moves to the binding input the moment edit mode opens
                                  autoFocus
                                  aria-invalid={validationError ? true : undefined}
                                  aria-describedby={
                                    validationError === 'empty'
                                      ? 'kbd-empty-binding-error'
                                      : inlineError
                                        ? `kbd-validation-error-${shortcut.id}`
                                        : conflictNames
                                          ? `kbd-conflict-${shortcut.id}`
                                          : undefined
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault()
                                      saveEdit()
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault()
                                      cancelEdit()
                                    }
                                  }}
                                />
                                <IconButton
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={saveEdit}
                                  disabled={!editValue.trim() || inlineError}
                                  tooltip={t('keyboard.settings.saveButton')}
                                  ariaLabel={t('keyboard.settings.saveButton')}
                                >
                                  <Check />
                                </IconButton>
                                <IconButton
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={cancelEdit}
                                  tooltip={t('keyboard.settings.cancelButton')}
                                  ariaLabel={t('keyboard.settings.cancelButton')}
                                >
                                  <X />
                                </IconButton>
                              </div>
                              {inlineError && (
                                <FieldError id={`kbd-validation-error-${shortcut.id}`}>
                                  {validationError === 'unknownKey'
                                    ? t('keyboard.settings.validationUnknownKey')
                                    : t('keyboard.settings.validationModifierOnly')}
                                </FieldError>
                              )}
                              <p className="text-xs text-muted-foreground mt-1">
                                {t('keyboard.settings.formatHint')}
                              </p>
                            </>
                          ) : (
                            <span className="inline-flex flex-wrap items-center gap-1">
                              {shortcut.keys === '' ? (
                                <span className="text-sm text-muted-foreground">
                                  {t('keyboard.settings.noKey')}
                                </span>
                              ) : (
                                <Kbd keys={shortcut.keys} />
                              )}
                              {shortcut.isCustom && (
                                <Badge tone="secondary" className="ml-1">
                                  {t('keyboard.settings.customized')}
                                </Badge>
                              )}
                            </span>
                          )}

                          {conflictNames && (
                            <div
                              id={`kbd-conflict-${shortcut.id}`}
                              className="text-xs text-alert-warning-foreground mt-1"
                            >
                              {t('keyboard.settings.conflictWarning', {
                                shortcuts: conflictNames.join(', '),
                              })}
                            </div>
                          )}
                        </div>

                        {/* #724: documentation-only entries (rebindable: false)
                            get NO edit affordance; their triggers are hardcoded
                            at the consumption site and a saved override would
                            never be honoured. */}
                        <div className="flex shrink-0 items-center justify-end gap-1 @lg:min-w-6">
                          {shortcut.isCustom && !isEditing && (
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => handleReset(shortcut.id)}
                              aria-label={t('keyboard.settings.resetShortcutFor', {
                                action: t(shortcut.description),
                              })}
                            >
                              {t('keyboard.settings.resetButton')}
                            </Button>
                          )}
                          {!isEditing && shortcut.rebindable !== false && (
                            <IconButton
                              variant="ghost"
                              size="icon-xs"
                              data-edit-shortcut={shortcut.id}
                              onClick={() => startEdit(shortcut.id, shortcut.keys)}
                              tooltip={t('keyboard.settings.editShortcutFor', {
                                action: t(shortcut.description),
                              })}
                              ariaLabel={t('keyboard.settings.editShortcutFor', {
                                action: t(shortcut.description),
                              })}
                            >
                              <Pencil />
                            </IconButton>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Empty binding validation message */}
          {validationError === 'empty' && (
            <FieldError id="kbd-empty-binding-error">
              {t('keyboard.settings.emptyBinding')}
            </FieldError>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmResetAll}
        onOpenChange={setConfirmResetAll}
        titleKey="keyboard.settings.resetAllTitle"
        descriptionKey="keyboard.settings.resetAllConfirm"
        confirmKey="keyboard.settings.resetAllAction"
        values={{ count: customCount }}
        onConfirm={handleResetAll}
      />
    </div>
  )
}
