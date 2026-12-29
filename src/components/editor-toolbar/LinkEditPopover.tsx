/**
 * LinkEditPopover — inline popover for inserting / editing external links.
 *
 * Renders inside a shadcn Popover (managed by FormattingToolbar):
 *  - URL input (always auto-focused — even when a selection pre-fills the
 *    label, typing the URL is the user's next intent)
 *  - `t('linkEdit.apply')` + optional `t('linkEdit.remove')` button (when editing an existing link)
 *  - Enter applies, Escape cancels
 *  - URLs without a protocol scheme get `https://` prepended automatically
 *
 * Opened on a selected `[[page]]` chip (Ctrl+K), it edits the
 * chip's label instead: one field, applied through `setBlockLinkLabel`.
 */

import type { Editor } from '@tiptap/react'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useLinkMetadata } from '@/hooks/useLinkMetadata'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { normalizeUrl } from '@/lib/url-validation'

export interface LinkEditPopoverProps {
  editor: Editor
  /** Whether the cursor is inside an existing link (shows Remove button). */
  isEditing: boolean
  /** Pre-filled URL when editing; empty string for new links. */
  initialUrl: string
  /** Pre-filled label text (selected text or existing link text). */
  initialLabel: string
  /** Close the popover (called after apply, remove, or escape). */
  onClose: () => void
  /** Selection range saved before popover stole focus. */
  savedSelection?: { from: number; to: number } | null
}

/** The `block_link` chip the selection is on, with its label, or `null`. */
function selectedBlockLink(
  editor: Editor,
  savedSelection: { from: number; to: number } | null | undefined,
): { pos: number; label: string } | null {
  const range = savedSelection ?? editor.state.selection
  if (range.to !== range.from + 1) return null
  const node = editor.state.doc.nodeAt(range.from)
  if (!node || node.type.name !== 'block_link') return null
  return { pos: range.from, label: (node.attrs['label'] as string | null) ?? '' }
}

/** Whether one text can take the place of `range`'s: a chip, a line break or a second block in it would be lost. */
function holdsOneText(editor: Editor, range: { from: number; to: number }): boolean {
  let textblocks = 0
  let onlyText = true
  editor.state.doc.nodesBetween(range.from, range.to, (node) => {
    if (node.isTextblock) textblocks += 1
    else if (node.isInline && !node.isText) onlyText = false
  })
  return onlyText && textblocks <= 1
}

export function LinkEditPopover({
  editor,
  isEditing,
  initialUrl,
  initialLabel,
  onClose,
  savedSelection,
}: LinkEditPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  const blockLink = selectedBlockLink(editor, savedSelection)
  const offersLabel = blockLink !== null || !savedSelection || holdsOneText(editor, savedSelection)
  const [url, setUrl] = useState(initialUrl)
  const [label, setLabel] = useState(blockLink?.label ?? initialLabel)
  const [urlError, setUrlError] = useState<UiCopy | null>(null)
  const { fetch: fetchMeta } = useLinkMetadata()

  const handleApplyBlockLinkLabel = useCallback(() => {
    if (!blockLink) return
    editor.chain().focus().setNodeSelection(blockLink.pos).setBlockLinkLabel(label).run()
    onClose()
  }, [blockLink, editor, label, onClose])

  const handleApply = useCallback(() => {
    const trimmedUrl = url.trim()
    if (!trimmedUrl) {
      editor.commands.focus()
      onClose()
      return
    }
    const normalized = normalizeUrl(url)
    if (!normalized) {
      setUrlError(t('linkEdit.invalidUrl'))
      return
    }
    setUrlError(null)

    const trimmedLabel = label.trim()
    const linkText = trimmedLabel || normalized

    if (savedSelection && savedSelection.from !== savedSelection.to) {
      // Words left as they were only take the link: put in anew, they would lose their other marks.
      if (label === initialLabel) {
        const chain = editor
          .chain()
          .focus()
          .setTextSelection(savedSelection)
          .setLink({ href: normalized })
        if (!isEditing) chain.setTextSelection(savedSelection.to)
        chain.run()
      } else {
        editor
          .chain()
          .focus()
          .setTextSelection(savedSelection)
          .insertContent({
            type: 'text',
            text: linkText,
            marks: [{ type: 'link', attrs: { href: normalized } }],
          })
          .run()
      }
    } else {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: linkText,
          marks: [{ type: 'link', attrs: { href: normalized } }],
        })
        .run()
    }

    // Exit the link mark so subsequent typing is plain text
    const linkMarkType = editor.schema.marks['link']
    if (linkMarkType) {
      editor.view.dispatch(editor.state.tr.removeStoredMark(linkMarkType))
    }
    // Fire-and-forget: prefetch metadata for the applied URL
    fetchMeta(normalized).catch((err: unknown) => {
      logger.warn('LinkEditPopover', 'link metadata prefetch failed', { url: normalized }, err)
    })
    onClose()
  }, [editor, url, label, initialLabel, isEditing, onClose, fetchMeta, t, savedSelection])

  const handleRemove = useCallback(() => {
    editor.chain().focus().unsetLink().run()
    onClose()
  }, [editor, onClose])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        if (blockLink) handleApplyBlockLinkLabel()
        else handleApply()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        editor.commands.focus()
        onClose()
      }
    },
    [blockLink, handleApplyBlockLinkLabel, handleApply, editor, onClose],
  )

  if (blockLink) {
    return (
      <div className="flex flex-col gap-3" data-testid="link-edit-popover">
        <div className="flex flex-col gap-1">
          <Label size="xs" htmlFor="block-link-label-input">
            {t('linkEdit.label')}
          </Label>
          <Input
            id="block-link-label-input"
            type="text"
            placeholder={t('linkEdit.blockLinkLabelPlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={handleKeyDown}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the popover opens on demand over the chip; the label is its one field
            autoFocus
            size="sm"
            data-testid="block-link-label-input"
          />
        </div>
        <Button
          size="xs"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleApplyBlockLinkLabel}
        >
          {t('linkEdit.update')}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3" data-testid="link-edit-popover">
      {offersLabel && (
        <div className="flex flex-col gap-1">
          <Label size="xs" htmlFor="link-label-input">
            {t('linkEdit.label')}
          </Label>
          <Input
            id="link-label-input"
            type="text"
            placeholder={t('linkEdit.labelPlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={handleKeyDown}
            size="sm"
            data-testid="link-label-input"
          />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Label size="xs" htmlFor="link-url-input">
          {t('linkEdit.url')}
        </Label>
        <div>
          <Input
            id="link-url-input"
            type="url"
            placeholder={t('linkEdit.urlPlaceholder')}
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setUrlError(null)
            }}
            onKeyDown={handleKeyDown}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- this URL input lives in the link-edit popover that opens on demand; focusing it lets the user type/paste the link URL immediately without an extra click/tab
            autoFocus
            size="sm"
            aria-invalid={urlError ? true : undefined}
            aria-describedby={urlError ? 'link-url-error' : undefined}
            data-testid="link-url-input"
          />
          {urlError && <FieldError id="link-url-error">{urlError}</FieldError>}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button size="xs" onPointerDown={(e) => e.preventDefault()} onClick={handleApply}>
          {isEditing ? t('linkEdit.update') : t('linkEdit.apply')}
        </Button>
        {isEditing && (
          <Button
            size="xs"
            variant="ghost"
            onPointerDown={(e) => e.preventDefault()}
            onClick={handleRemove}
          >
            {t('linkEdit.remove')}
          </Button>
        )}
      </div>
    </div>
  )
}
