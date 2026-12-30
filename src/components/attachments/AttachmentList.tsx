/**
 * AttachmentList -- displays attachments for a block.
 *
 * Renders each attachment with a MIME-type icon, filename, human-readable size,
 * relative timestamp, and a delete button with confirmation notify.
 * Compact layout with touch-friendly sizing.
 */

import { Paperclip, Pencil, Trash2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { MimeIcon } from '@/components/rendering/MimeIcon'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useBlockAttachments } from '@/hooks/useBlockAttachments'
import type { AttachmentRow } from '@/lib/bindings'
import { formatBytes } from '@/lib/format'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { notify } from '@/lib/notify'
import { cn } from '@/lib/utils'

/**
 * How long the "click again to confirm" toast stays visible AND how long the
 * pending-delete state lingers before resetting. The two MUST stay in sync —
 * if the toast disappears while pending state is still armed, a stray second
 * click would silently delete with no visual confirmation.
 */
const TOAST_DELETE_CONFIRM_TIMEOUT_MS = 3000

interface AttachmentListProps {
  blockId: string
}

/**
 * The field a file is renamed in. It saves as it goes away, whatever closes it: the paperclip
 * closes the whole list without taking the focus first.
 */
function RenameField({
  name,
  onSave,
  onClose,
}: {
  name: string
  onSave: (name: string) => void
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [opened] = useState(name)
  const [value, setValue] = useState(name)
  const givenUp = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const saveTyped = useEffectEvent((typed: string) => {
    if (!givenUp.current && typed !== '' && typed !== opened) onSave(typed)
  })
  const typedRef = useRef(name)

  useEffect(() => {
    // The field shows only once *Rename* is pressed, and all but the ending is there to type over.
    const input = inputRef.current
    const dot = opened.lastIndexOf('.')
    input?.focus()
    input?.setSelectionRange(0, dot > 0 ? dot : opened.length)
    return () => saveTyped(typedRef.current.trim())
  }, [opened])

  return (
    <Input
      ref={inputRef}
      size="sm"
      aria-label={t('attachments.rename', { name })}
      className="flex-1"
      value={value}
      onChange={(e) => {
        typedRef.current = e.target.value
        setValue(e.target.value)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        givenUp.current = e.key === 'Escape'
        onClose()
      }}
      onBlur={onClose}
    />
  )
}

export function AttachmentList({ blockId }: AttachmentListProps): React.ReactElement {
  const { t } = useTranslation()
  const { attachments, loading, handleDeleteAttachment, handleRenameAttachment } =
    useBlockAttachments(blockId)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  // Tracks the pendingDeleteId reset setTimeout so we can cancel it on unmount
  // And avoid calling setState on an unmounted component (#).
  const pendingDeleteClearRef = useRef<number | null>(null)

  // Clear any pending reset timer on unmount.
  useEffect(
    () => () => {
      if (pendingDeleteClearRef.current !== null) {
        window.clearTimeout(pendingDeleteClearRef.current)
        pendingDeleteClearRef.current = null
      }
    },
    [],
  )

  const onDelete = useCallback(
    (attachment: AttachmentRow) => {
      if (pendingDeleteId === attachment.id) {
        // Second click — confirmed
        if (pendingDeleteClearRef.current !== null) {
          window.clearTimeout(pendingDeleteClearRef.current)
          pendingDeleteClearRef.current = null
        }
        // Toasts (success or failure) and logs its own failure
        // (useBlockAttachments); never rejects.
        void handleDeleteAttachment(attachment.id)
        setPendingDeleteId(null)
      } else {
        // First click — show confirmation via toast
        setPendingDeleteId(attachment.id)
        notify(t('attachments.confirmDelete', { name: attachment.filename }), {
          description: t('attachments.clickAgain'),
          duration: TOAST_DELETE_CONFIRM_TIMEOUT_MS,
        })
        // Cancel any previous reset timer before scheduling a new one.
        if (pendingDeleteClearRef.current !== null) {
          window.clearTimeout(pendingDeleteClearRef.current)
        }
        // Auto-reset after toast disappears
        pendingDeleteClearRef.current = window.setTimeout(() => {
          pendingDeleteClearRef.current = null
          setPendingDeleteId((current) => (current === attachment.id ? null : current))
        }, TOAST_DELETE_CONFIRM_TIMEOUT_MS)
      }
    },
    [pendingDeleteId, handleDeleteAttachment, t],
  )

  return (
    <ListViewState
      loading={loading}
      items={attachments}
      skeleton={
        <LoadingSkeleton
          count={2}
          height="h-8"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- role is a prop forwarded to the <LoadingSkeleton> component, not a DOM element; no native tag applies here
          role="status"
          aria-label={t('attachments.loading')}
        />
      }
      empty={<EmptyState compact icon={Paperclip} message={t('attachments.empty')} />}
    >
      {(items) => {
        const totalBytes = items.reduce((sum, a) => sum + a.size_bytes, 0)
        return (
          <div>
            <p className="mb-1 px-2 text-xs text-muted-foreground" aria-live="polite">
              {t('attachments.summary', { count: items.length, total: formatBytes(totalBytes) })}
            </p>
            <ul className="space-y-1" aria-label={t('attachments.list')}>
              {items.map((attachment) => (
                <li
                  key={attachment.id}
                  className="group flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/50 active:bg-accent/70"
                >
                  <MimeIcon mimeType={attachment.mime_type} />
                  {editingId === attachment.id ? (
                    <RenameField
                      name={attachment.filename}
                      onSave={(name) => void handleRenameAttachment(attachment.id, name)}
                      onClose={() => setEditingId(null)}
                    />
                  ) : (
                    <TruncatedText className="flex-1 text-sm font-medium">
                      {attachment.filename}
                    </TruncatedText>
                  )}
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatBytes(attachment.size_bytes)}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatRelativeTime(attachment.created_at, t)}
                  </span>
                  <IconButton
                    variant="ghost"
                    size="icon-xs"
                    ariaLabel={t('attachments.rename', { name: attachment.filename })}
                    tooltip={t('attachments.rename', { name: attachment.filename })}
                    className="text-muted-foreground hover:text-foreground hover-reveal"
                    onClick={() => setEditingId(attachment.id)}
                  >
                    <Pencil />
                  </IconButton>
                  <button
                    type="button"
                    // Armed state (first tap) is reflected on the accessible
                    // name + aria-pressed so the double-tap confirm isn't
                    // signalled by a transient toast alone.
                    aria-label={
                      pendingDeleteId === attachment.id
                        ? t('attachments.deleteArmed', { name: attachment.filename })
                        : t('attachments.delete', { name: attachment.filename })
                    }
                    aria-pressed={pendingDeleteId === attachment.id}
                    className={cn(
                      'shrink-0 rounded-sm p-1 focus-ring-visible active:scale-95 touch-target coarse:flex coarse:items-center coarse:justify-center',
                      pendingDeleteId === attachment.id
                        ? 'text-destructive bg-destructive/10'
                        : 'text-muted-foreground hover:text-destructive hover-reveal',
                    )}
                    onClick={() => onDelete(attachment)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      }}
    </ListViewState>
  )
}
