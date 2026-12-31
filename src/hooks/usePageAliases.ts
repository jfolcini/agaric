/**
 * usePageAliases — page-alias CRUD state for `PageHeader`.
 *
 * Owns the alias list, the inline-edit input, the editing flag, the
 * initial fetch effect, and the add/remove handlers. Extracted from
 * `PageHeader.tsx` during the design-system maintainability pass
 * To keep the orchestrator lean.
 *
 * The persistence layer (`commands.getPageAliases` / `commands.setPageAliases`) and the
 * accessibility announcements (`announce`) live behind module imports
 * so the hook itself is render-only: tests render it with `renderHook`
 * and mock those modules.
 */

import { useCallback, useEffect, useState } from 'react'

import { announce } from '@/lib/announcer'
import { unwrap, validationCode } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/** It is the page's title, or among its aliases. */
export type AliasRefusal = 'title' | 'repeated'

export interface UsePageAliasesReturn {
  /** Current alias list (sorted in the order the user added them). */
  aliases: string[]
  /** Whether the inline editor is open. */
  editingAliases: boolean
  /** Current draft text in the alias input. */
  aliasInput: string
  /** Setter for the alias input draft. */
  setAliasInput: (value: string) => void
  /** Open the inline editor. */
  startEditing: () => void
  /** Append what is typed and close the inline editor, once that has worked. */
  stopEditing: () => void
  /** Close the inline editor and drop what is typed. */
  cancelEditing: () => void
  /** Why the alias in the input was not added. */
  aliasRefusal: AliasRefusal | null
  /** Append `aliasInput` (trimmed) and persist; no-op when blank or refused. */
  handleAddAlias: () => void
  /** Remove an alias and persist. */
  handleRemoveAlias: (alias: string) => void
}

/**
 * Hook for managing the alias list of a single page. Fetches once per
 * `pageId` and reuses the same persistence helpers as the previous
 * inline implementation, including the same toast/announcer wiring.
 *
 * A committed write's change-feed event bumps the graph-structure counter:
 * aliases are unlinked-reference search terms, and that panel
 * refreshes on the counter.
 *
 * A write is ops, so it lands on the page's undo stack, and the list
 * reloads on an `invalidated` name change — the one an Undo, a sync or an
 * MCP write emits.
 *
 * `t` is the `react-i18next` translator. Callers pass it through so the
 * hook stays framework-agnostic at the import boundary (it doesn't pull
 * in `useTranslation` itself, which would force every renderHook test
 * to wrap with `I18nextProvider`).
 */
export function usePageAliases(
  pageId: string,
  t: (key: string) => UiCopy,
  title = '',
): UsePageAliasesReturn {
  const [aliases, setAliases] = useState<string[]>([])
  const [editingPageId, setEditingPageId] = useState<string | null>(null)
  const [aliasInput, setAliasInput] = useState('')
  const [refused, setRefused] = useState<string | null>(null)
  // Navigating keeps this hook mounted: drop the page left's aliases, and the one
  // typed for it, in the render that changes the page, so the new header never
  // paints them.
  const [aliasesPageId, setAliasesPageId] = useState(pageId)
  if (aliasesPageId !== pageId) {
    setAliasesPageId(pageId)
    setAliases([])
    setEditingPageId(null)
    setAliasInput('')
  }
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') setReloadKey((key) => key + 1)
      }),
    [],
  )

  // Fetch aliases on mount / page change / reload. Tolerates non-array backend
  // payloads (older SQLite migrations stored aliases as a JSON blob and
  // a few rows may still return `null` until they're rewritten).
  useEffect(() => {
    if (!pageId) return
    // A late answer for a page already left must not land on the next one.
    let cancelled = false
    commands
      .getPageAliases(pageId)
      .then(unwrap)
      .then((result) => {
        if (!cancelled) setAliases(Array.isArray(result) ? result : [])
      })
      .catch((err: unknown) => {
        logger.error('PageHeader', 'Failed to load page aliases', { pageId }, err)
        notify.error(t('pageHeader.loadAliasesFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [pageId, t, reloadKey])

  const startEditing = useCallback(() => setEditingPageId(pageId), [pageId])
  // Not the editor of a page opened since.
  const closeEditor = useCallback(
    () => setEditingPageId((current) => (current === pageId ? null : current)),
    [pageId],
  )
  const cancelEditing = useCallback(() => {
    closeEditor()
    setAliasInput('')
  }, [closeEditor])

  const refusalOf = useCallback(
    (alias: string): AliasRefusal | null => {
      const isAlias = (name: string) => name.toLowerCase() === alias.toLowerCase()
      if (isAlias(title)) return 'title'
      return aliases.some(isAlias) ? 'repeated' : null
    },
    [aliases, title],
  )

  /** `onAdded` runs once the alias is saved. */
  const addAlias = useCallback(
    (alias: string, onAdded?: () => void) => {
      if (refusalOf(alias) !== null) {
        setRefused(alias)
        return
      }
      const previous = aliases
      const next = [...aliases, alias]
      setAliases(next)
      const recorded = holdUndo(pageId)
      commands
        .setPageAliases(pageId, next)
        .then(unwrap)
        .then((saved) => {
          setAliases((current) => (current === next ? saved.aliases : current))
          if (saved.op_refs.length > 0) useUndoStore.getState().onNewAction(pageId, saved.op_refs)
          setAliasInput((typed) => (typed.trim() === alias ? '' : typed))
          announce(t('announce.aliasAdded'))
          onAdded?.()
        })
        .catch((err: unknown) => {
          // Guard against clobbering a later, already-successful mutation:
          // if a second add/remove landed (and possibly resolved) while
          // this write was in flight, `aliases` has moved on from `next`
          // and rolling back to `previous` here would silently discard
          // that later state. Only roll back if nothing has superseded us.
          setAliases((current) => (current === next ? previous : current))
          // Another page holds the alias, in any space or the Trash.
          if (validationCode(err) === ValidationCode.DuplicatePageAlias) {
            notify.error(t('pageHeader.aliasTaken'))
            return
          }
          logger.error('PageHeader', 'Failed to update page aliases', { pageId }, err)
          notify.error(t('pageHeader.aliasUpdateFailed'))
        })
        .finally(recorded)
    },
    [aliases, pageId, t, refusalOf],
  )

  const handleAddAlias = useCallback(() => {
    const alias = aliasInput.trim()
    if (alias) addAlias(alias)
  }, [aliasInput, addAlias])

  const stopEditing = useCallback(() => {
    const alias = aliasInput.trim()
    // One whose *Add* has not answered yet is in the list already.
    if (alias && !aliases.includes(alias)) addAlias(alias, closeEditor)
    else cancelEditing()
  }, [aliasInput, aliases, addAlias, closeEditor, cancelEditing])

  const handleRemoveAlias = useCallback(
    (alias: string) => {
      const previous = aliases
      const next = aliases.filter((a) => a !== alias)
      setAliases(next)
      const recorded = holdUndo(pageId)
      announce(t('announce.aliasRemoved'))
      commands
        .setPageAliases(pageId, next)
        .then(unwrap)
        .then((saved) => {
          if (saved.op_refs.length > 0) useUndoStore.getState().onNewAction(pageId, saved.op_refs)
        })
        .catch((err: unknown) => {
          logger.error('PageHeader', 'Failed to update page aliases', { pageId }, err)
          notify.error(t('pageHeader.aliasUpdateFailed'))
          // See the matching comment in handleAddAlias: only roll back if
          // this call's optimistic update is still the current state.
          setAliases((current) => (current === next ? previous : current))
        })
        .finally(recorded)
    },
    [aliases, pageId, t],
  )

  return {
    aliases,
    editingAliases: editingPageId === pageId,
    aliasInput,
    aliasRefusal: refused === aliasInput.trim() ? refusalOf(refused) : null,
    setAliasInput,
    startEditing,
    stopEditing,
    cancelEditing,
    handleAddAlias,
    handleRemoveAlias,
  }
}
