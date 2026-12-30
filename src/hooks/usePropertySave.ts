/**
 * usePropertySave -- shared save / delete hook with toast notifications.
 *
 * Encapsulates the common pattern used by BlockPropertyDrawer and
 * PagePropertyTable: call handleSaveProperty / handleDeleteProperty,
 * show a toast on error, and optionally announce for screen readers.
 */

import type { Dispatch, SetStateAction } from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { announce } from '@/lib/announcer'
import type { OpRef, PropertyRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  handleDeleteProperty,
  handleSaveProperty,
  REPEAT_RULE_BOUNDS,
  withUnfilledRows,
} from '@/lib/property-save-utils'
import { invalidRepeatRuleMessage } from '@/lib/repeat-utils'
import { holdUndo } from '@/stores/undo-holds'

export interface UsePropertySaveOptions {
  /** Block or page ID to operate on. When null, save/delete are no-ops. */
  blockId: string | null
  /** React state setter for the property list. Without one, a save reads nothing back. */
  setProperties?: Dispatch<SetStateAction<PropertyRow[]>>
  /** Override default i18n keys for toast messages. */
  toasts?: {
    invalidNumber?: string
    saveFailed?: string
    deleteFailed?: string
  }
  /** i18n key announced to screen readers after a successful save. */
  announceOnSave?: string
  /** When provided, errors are logged via logger.error(logTag, ...). */
  logTag?: string
  /** Hears the ops a save or delete appended, to record them for undo, which waits meanwhile. */
  onWritten?: (refs: OpRef[]) => void
  /** Hears, after `onWritten`, which key a delete took off. */
  onDeleted?: (key: string, refs: OpRef[]) => void
}

export interface UsePropertySaveReturn {
  /** Resolves whether the value was written, or an empty one taken off. */
  handleSave: (key: string, value: string, type: string) => Promise<boolean>
  /** Resolves whether the property was taken off. */
  handleDelete: (key: string) => Promise<boolean>
}

export function usePropertySave({
  blockId,
  setProperties,
  toasts: { invalidNumber, saveFailed, deleteFailed } = {},
  announceOnSave,
  logTag,
  onWritten,
  onDeleted,
}: UsePropertySaveOptions): UsePropertySaveReturn {
  const { t } = useTranslation()

  const handleDelete = useCallback(
    async (key: string) => {
      if (!blockId) return false
      const recorded = holdUndo(null)
      try {
        await handleDeleteProperty(
          blockId,
          key,
          () => {
            // Removing the rule removes its bounds with it (`delete_property`).
            setProperties?.((prev) =>
              prev.filter(
                (p) => p.key !== key && !(key === 'repeat' && REPEAT_RULE_BOUNDS.has(p.key)),
              ),
            )
          },
          (refs) => {
            onWritten?.(refs)
            onDeleted?.(key, refs)
          },
        )
        return true
      } catch (err) {
        if (logTag) {
          logger.error(
            logTag,
            'Failed to delete property',
            {
              blockId,
              key,
            },
            err,
          )
        }
        notify.error(t(deleteFailed ?? 'property.deleteFailed'))
        return false
      } finally {
        recorded()
      }
    },
    [blockId, t, setProperties, deleteFailed, logTag, onWritten, onDeleted],
  )

  const handleSave = useCallback(
    async (key: string, value: string, type: string) => {
      if (!blockId) return false
      // No type has an empty value: an emptied field, or a select's "—", takes the property off.
      if (value.trim() === '') return handleDelete(key)
      const recorded = holdUndo(null)
      try {
        const ok = await handleSaveProperty(
          blockId,
          key,
          value,
          type,
          setProperties && ((stored) => setProperties((shown) => withUnfilledRows(stored, shown))),
          onWritten,
        )
        if (!ok) {
          notify.error(t(invalidNumber ?? 'property.invalidNumber'))
          return false
        }
        if (announceOnSave) {
          announce(t(announceOnSave))
        }
        return true
      } catch (err) {
        if (logTag) {
          logger.error(
            logTag,
            'Failed to save property',
            {
              blockId,
              key,
            },
            err,
          )
        }
        // A malformed `repeat` rule is now rejected by the backend at
        // the point of entry, and the rejection says which rules are valid.
        // Show that: collapsing it into the generic
        // "Failed to save property" toast would put the user back where they
        // started, which is the whole failure mode the validation removed.
        const repeatReason = invalidRepeatRuleMessage(err)
        notify.error(repeatReason ?? t(saveFailed ?? 'property.saveFailed'))
        return false
      } finally {
        recorded()
      }
    },
    [
      blockId,
      t,
      setProperties,
      invalidNumber,
      saveFailed,
      announceOnSave,
      logTag,
      onWritten,
      handleDelete,
    ],
  )

  return { handleSave, handleDelete }
}
