/**
 * QuickCaptureDialog — quick-capture modal.
 *
 * A small Dialog with a single textarea + `t('quickCapture.saveButton')` /
 * `t('rename.cancel')` buttons.
 * Triggered by the user-configured global hotkey (registered at app
 * startup via `registerGlobalShortcut`). On submit, dispatches
 * `commands.quickCaptureBlock(content)`, which reads the text as a paste does,
 * against today's journal page and closes with a success toast, whose *Open*
 * goes to the first line written — failure
 * surfaces a `notify.error` plus a `logger.error` capture.
 *
 * UX choices:
 *  - Modal autofocuses the textarea on open so the user can start typing
 *    immediately (the hotkey was the explicit "I want to capture now"
 *    signal — there's no reason to make them click first).
 *  - Cmd / Ctrl + Enter submits as a power-user shortcut. Plain Enter
 *    inserts a newline (the textarea is the obvious affordance for
 *    multi-line capture). Escape dismisses via Radix's built-in
 *    onOpenChange; we don't bind it explicitly.
 *  - Escape, the × and a press outside keep the text for the next open, as
 *    any of them can be an accident; a capture and *Cancel* clear it, and
 *    *Cancel* offers to bring it back. The text is a preference, so it also
 *    outlives the app.
 *  - *Task* writes the `- [ ] ` of the caret's line, or takes it off: the text
 *    alone says what is captured, so a kept draft and a second line need nothing more.
 *  - Empty / whitespace-only submissions are blocked by the disabled
 *    `t('quickCapture.saveButton')` button; submitting an empty textarea via Cmd+Enter is a
 *    no-op (matches the disabled-button semantics).
 *
 * The global shortcut opens it on desktop, the button in the bottom bar on a
 * touch phone, which registers no global shortcut. The line under the title
 * names the space once there are two, and the key that saves where a keyboard
 * is in use.
 * An `agaric://capture?text=…` link opens it holding the link's text;
 * the link never saves by itself.
 *
 * On a phone (`usePhoneLayout`) the dialog
 * renders as a bottom Sheet so the textarea + Capture / Cancel buttons
 * sit within thumb reach. The desktop path keeps the regular Radix
 * `Dialog` (not `AlertDialog`) so dismiss-on-outside-click / Escape
 * works without confirmation gating. Both paths share the same
 * controlled `open` / `onOpenChange` API.
 */

import { SquareCheck } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { Kbd } from '@/components/ui/kbd'
import { SheetBody } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { COPIED_BLOCKS_ATTRIBUTE } from '@/editor/pasted-input'
import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import type { QuickCapturePrefill } from '@/hooks/useAppDialogs'
import { useFocusOnClose } from '@/hooks/useFocusOnClose'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { showKeyboard } from '@/lib/platform/android-share-bridge'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { announceCreatedNames } from '@/stores/page-blocks-reducers'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

interface QuickCaptureDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  prefill?: QuickCapturePrefill | null
}

/**
 * The field once a link's text, or a discarded note, arrives: below what the
 * user typed, never over it. The same link again, after its text was left in a
 * closed dialog, adds nothing.
 */
function withText(typed: string, added: string): string {
  if (added.length === 0) return typed
  if (typed.trim().length === 0) return added
  if (typed === added || typed.endsWith(`\n${added}`)) return typed
  return `${typed}\n${added}`
}

/** The list and task marker a line opens with, after its indent. */
const LINE_MARKER = /^([ \t]*)((?:[-*] )?(\[[ xX/-]\](?: |$))?)/

/** Where the caret's line has its marker, the marker, and whether it makes the line a task. */
function markerAt(text: string, caret: number): { start: number; marker: string; task: boolean } {
  const lineStart = text.slice(0, caret).lastIndexOf('\n') + 1
  const line = text.slice(lineStart).split('\n', 1)[0] ?? ''
  const [, indent = '', marker = '', box] = LINE_MARKER.exec(line) ?? []
  return { start: lineStart + indent.length, marker, task: box !== undefined }
}

export function QuickCaptureDialog({
  open,
  onOpenChange,
  prefill = null,
}: QuickCaptureDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [content, setContent] = usePreference(PREFERENCES.quickCaptureDraft)
  const [submitting, setSubmitting] = useState(false)
  const [caret, setCaret] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const keyboardHints = useKeyboardHints()
  const space = useSpaceStore((s) =>
    s.availableSpaces.length > 1
      ? s.availableSpaces.find(({ id }) => id === s.currentSpaceId)?.name
      : undefined,
  )

  useEffect(() => {
    if (open) {
      // Defer to the next microtask so Radix has time to portal-mount
      // the dialog content; otherwise `.focus()` would target a node
      // that's about to be replaced.
      queueMicrotask(() => {
        const field = textareaRef.current
        if (field == null) return
        field.focus()
        // A freshly mounted field puts the caret before the text it holds.
        field.setSelectionRange(field.value.length, field.value.length)
        showKeyboard()
      })
    }
    // A new `prefill` is a new request to type, also while the dialog is open.
  }, [open, prefill])
  useFocusOnClose(open)

  useEffect(() => {
    if (prefill === null) return
    setContent((typed) => withText(typed, prefill.text))
  }, [prefill, setContent])

  const isEmpty = content.trim().length === 0

  const handleSubmit = async () => {
    if (isEmpty || submitting) return
    setSubmitting(true)
    try {
      // Quick-capture lands on today's journal page in the
      // active space. The space store should always be hydrated by the
      // time the global shortcut fires (boot is gated on
      // `useSpaceStore.isReady`), but we surface a user-visible failure
      // if it isn't, rather than capturing into an unscoped page.
      const spaceId = useSpaceStore.getState().currentSpaceId
      if (spaceId == null) {
        throw new Error('No active space; cannot quick-capture')
      }
      const { page, blocks, warnings, op_refs } = unwrap(
        await commands.quickCaptureBlock(content.trimEnd(), spaceId),
      )
      const pageIds = [page.id]
      recordOffPage(pageIds, op_refs)
      announceCreatedNames(blocks, spaceId)
      const undo = () => void takeBack(pageIds, op_refs)
      // The pages and tags the text names come in `blocks` too.
      const first = blocks.find(({ block_type }) => block_type === 'content')
      offerUndo(t('quickCapture.successToast'), op_refs, undo, {
        kind: 'success',
        id: 'quick-capture',
        ...(first && {
          cancel: {
            label: t('refPeek.open'),
            onClick: () => {
              // The message can outlast a change of space, and each space has a Today of its own.
              useSpaceStore.getState().setCurrentSpace(spaceId)
              useTabsStore.getState().navigateToPage(page.id, page.content ?? '', first.id)
            },
          },
        }),
      })
      if (warnings.length > 0) {
        notify.warning(t('quickCapture.keptAsText'), { description: warnings.join('\n') })
      }
      setContent('')
      onOpenChange(false)
    } catch (err) {
      logger.error(
        'QuickCaptureDialog',
        'quick_capture_block IPC failed',
        { contentLength: content.length },
        err,
      )
      notify.error(t('quickCapture.failureToast'))
    } finally {
      setSubmitting(false)
    }
  }

  const toggleTask = () => {
    const field = textareaRef.current
    if (field === null) return
    const at = field.selectionStart
    const { start, marker, task } = markerAt(content, at)
    // The box goes and the bullet stays in a list, where lines without one would run together.
    const inList = content.split('\n').filter((line) => /^[ \t]*[-*] /.test(line)).length > 1
    const next = task ? (inList ? '- ' : '') : '- [ ] '
    // Not `setRangeText`, which React does not see: an edit back to the old text would fire no change.
    field.value = content.slice(0, start) + next + content.slice(start + marker.length)
    const moved = Math.max(start + next.length, at + next.length - marker.length)
    field.focus()
    field.setSelectionRange(moved, moved)
    setCaret(moved)
    setContent(field.value)
  }

  /** Text of a web page comes in as Markdown, which the capture reads; one undo takes it back. */
  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData.getData('text/html')
    const plain = e.clipboardData.getData('text/plain')
    if (html === '' || html.includes(COPIED_BLOCKS_ATTRIBUTE)) return
    e.preventDefault()
    let text = plain
    try {
      text = (await import('@/editor/inline-turndown')).markdownSource(html) ?? plain
    } catch (err) {
      logger.warn('QuickCaptureDialog', 'HTML conversion failed; pasting its text', undefined, err)
    }
    // oxlint-disable-next-line typescript/no-deprecated -- the only insertion the field's own undo takes back
    document.execCommand('insertText', false, text)
  }

  const handleCancel = () => {
    onOpenChange(false)
    setContent('')
    if (isEmpty) return
    notify.undo(t('quickCapture.discarded'), () => {
      setContent((typed) => withText(typed, content))
      onOpenChange(true)
    })
  }

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description, Footer } = parts
  // Match BugReportDialog: the mobile bottom-sheet path uses the
  // Sheet body primitive so padding/scroll behaviour comes from the Sheet
  // scaffolding rather than Dialog's.
  const Body = parts.isMobile ? SheetBody : DialogBody

  return (
    <Root open={open} onOpenChange={onOpenChange}>
      <Content data-testid="quick-capture-dialog" data-editor-portal="">
        <Header>
          <Title>{t('quickCapture.dialogTitle')}</Title>
          <Description>
            {space === undefined
              ? t('quickCapture.landsInJournal')
              : t('quickCapture.landsInSpaceJournal', { space })}{' '}
            {keyboardHints && (
              <Trans
                i18nKey="quickCapture.saveKey"
                components={{ keys: <Kbd keys="Ctrl + Enter" /> }}
              />
            )}
          </Description>
        </Header>
        <Body>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleSubmit()
            }}
          >
            <Textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              placeholder={t('quickCapture.placeholder')}
              aria-label={t('quickCapture.captureInputLabel')}
              disabled={submitting}
              onPaste={(e) => void handlePaste(e)}
              // Cmd / Ctrl + Enter as a power-user submit shortcut.
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              // The height where the engine has no `field-sizing`; elsewhere the field grows.
              rows={4}
              className="field-sizing-content min-h-[calc(4lh+1.125rem)] max-h-[40dvh] short:coarse:min-h-[40dvh]"
              data-testid="quick-capture-textarea"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              aria-pressed={markerAt(content, caret).task}
              disabled={submitting}
              // The field keeps the focus, and a phone its keyboard.
              onPointerDown={(e) => e.preventDefault()}
              onClick={toggleTask}
            >
              <SquareCheck />
              {t('quickCapture.task')}
            </Button>
          </form>
        </Body>
        {/* Beside each other on a phone too, so a slip off Capture does not press Cancel. */}
        <Footer className={cn(parts.isMobile && 'grid grid-cols-[1fr_2fr]')}>
          <Button
            variant="outline"
            onClick={handleCancel}
            disabled={submitting}
            data-testid="quick-capture-cancel"
          >
            {t('rename.cancel')}
          </Button>
          <Button
            onClick={() => {
              void handleSubmit()
            }}
            loading={submitting}
            disabled={isEmpty}
            data-testid="quick-capture-save"
          >
            {t('quickCapture.saveButton')}
          </Button>
        </Footer>
      </Content>
    </Root>
  )
}
