/**
 * SpaceNameEditor — inline rename for a single space row.
 *
 * Extracted from `SpaceRowEditor`. Owns its own draft
 * `name` state; commits via `editBlock` on blur or Enter. Escape
 * reverts the draft to the canonical `space.name`.
 *
 * Draft-resync policy: this editor re-syncs its draft from the
 * canonical `spaceName` prop when that prop changes (e.g. an external
 * rename, or `refreshAvailableSpaces` returning server truth) — UNLESS
 * the user has typed in it and not committed yet: a mid-type parent refresh
 * must not clobber the unsaved draft. The re-sync is needed because the
 * row is keyed by `space.id`, which is stable across a rename, so a plain
 * read-once model would never pick up an external rename without
 * leaving the tab and coming back.
 *
 * Behaviour preservation contract (callers must keep this in mind):
 *  - Blur OR Enter commits, once.
 *  - Escape cancels (revert, no IPC).
 *  - Enter and Escape leave the focus in the field, but on touch, where the
 *    on-screen keyboard goes with it.
 *  - Empty / unchanged trims are silently dropped (no IPC, no toast).
 *  - On IPC failure the draft reverts to the canonical name and a
 *    `space.renameFailed` toast surfaces, whose Retry saves the typed name
 *    unless the backend refused it.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { unwrap, validationCode } from '@/lib/app-error'
import { editBlock } from '@/lib/edit-block'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { detectTouch } from '@/lib/touch'
import { withoutStep } from '@/stores/undo'

const LOG_MODULE = 'components/settings/SpacesTab/SpaceNameEditor'

interface SpaceNameEditorProps {
  spaceId: string
  /** Canonical name from the store. Re-syncs the draft on change. */
  spaceName: string
  /** Refresh callback after a successful rename. */
  onRefresh: () => Promise<void> | void
}

export function SpaceNameEditor({
  spaceId,
  spaceName,
  onRefresh,
}: SpaceNameEditorProps): React.JSX.Element {
  const { t } = useTranslation()
  const [name, setName] = useState(spaceName)
  /** Something was typed that is neither committed nor given up. */
  const isTypedRef = useRef(false)
  const renameInputId = useId()

  // Re-sync local state when the upstream `spaceName` changes — for
  // instance after the user renames it elsewhere or refreshAvailableSpaces
  // returns server truth that differs from optimistic state.
  useEffect(() => {
    if (isTypedRef.current) return
    setName(spaceName)
  }, [spaceName])

  const rename = async (to: string): Promise<void> => {
    try {
      await withoutStep(editBlock(spaceId, to, { replaceAll: true }).then(unwrap))
      await onRefresh()
    } catch (err) {
      logger.error(LOG_MODULE, 'rename failed', { spaceId }, err)
      if (validationCode(err)) notify.error(t('space.renameFailed'))
      else notify.retry(t('space.renameFailed'), () => void rename(to))
      if (!isTypedRef.current) setName(spaceName)
    }
  }

  const handleCommit = async (): Promise<void> => {
    if (!isTypedRef.current) return
    isTypedRef.current = false
    const trimmed = name.trim()
    if (!trimmed || trimmed === spaceName) setName(spaceName)
    else await rename(trimmed)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      void handleCommit()
    } else if (e.key === 'Escape') {
      isTypedRef.current = false
      setName(spaceName)
    } else return
    e.preventDefault()
    if (detectTouch()) e.currentTarget.blur()
  }

  return (
    <>
      <Label htmlFor={renameInputId} className="sr-only">
        {t('space.renameLabel')}
      </Label>
      <Input
        id={renameInputId}
        value={name}
        onChange={(e) => {
          isTypedRef.current = true
          setName(e.target.value)
        }}
        onBlur={() => void handleCommit()}
        onKeyDown={handleKeyDown}
        aria-label={t('space.renameLabel')}
        className="flex-1"
      />
    </>
  )
}
