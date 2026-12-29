/**
 * QuickCaptureDialog — quick-capture modal.
 *
 * A small Dialog with a single textarea + `t('quickCapture.saveButton')` /
 * `t('rename.cancel')` buttons.
 * Triggered by the user-configured global hotkey (registered at app
 * startup via `registerGlobalShortcut`). On submit, dispatches
 * `commands.quickCaptureBlock(content)` against today's journal page and closes
 * with a success toast — failure surfaces a `notify.error` plus a
 * `logger.error` capture.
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
 *  - Empty / whitespace-only submissions are blocked by the disabled
 *    `t('quickCapture.saveButton')` button; submitting an empty textarea via Cmd+Enter is a
 *    no-op (matches the disabled-button semantics).
 *
 * The global shortcut opens it on desktop, and its description names that
 * key combination. The button in the bottom bar opens it on a
 * touch phone, which registers no global shortcut, so there and wherever no
 * keyboard has shown itself the description has a wording that names no key.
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

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { Kbd } from '@/components/ui/kbd'
import { SheetBody } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import type { QuickCapturePrefill } from '@/hooks/useAppDialogs'
import { useFocusOnClose } from '@/hooks/useFocusOnClose'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isMobilePlatform } from '@/lib/platform'
import { showKeyboard } from '@/lib/platform/android-share-bridge'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { acceleratorToKeys, loadQuickCaptureShortcut } from '@/lib/quick-capture-shortcut'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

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

export function QuickCaptureDialog({
  open,
  onOpenChange,
  prefill = null,
}: QuickCaptureDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [content, setContent] = usePreference(PREFERENCES.quickCaptureDraft)
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // The key combination is system-wide, which a phone or tablet does not register (as
  // `QuickCaptureRow` hides it there), and is pressed on a keyboard.
  const showShortcut = useKeyboardHints() && !isMobilePlatform()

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
  useFocusOnClose(open, useReturnFocus(open))

  useEffect(() => {
    if (prefill === null) return
    setContent((typed) => withText(typed, prefill.text))
  }, [prefill, setContent])

  const trimmed = content.trim()
  const isEmpty = trimmed.length === 0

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
      const row = unwrap(await commands.quickCaptureBlock(trimmed, spaceId))
      // An out-of-band write: its op shifts the page's positional undo, so re-anchor too.
      reloadChangedPageStores(row.page_id == null ? undefined : [row.page_id])
      notify.success(t('quickCapture.successToast'))
      setContent('')
      onOpenChange(false)
    } catch (err) {
      logger.error(
        'QuickCaptureDialog',
        'quick_capture_block IPC failed',
        { contentLength: trimmed.length },
        err,
      )
      notify.error(t('quickCapture.failureToast'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    onOpenChange(false)
    setContent('')
    if (isEmpty) return
    notify(t('quickCapture.discarded'), {
      action: {
        label: t('action.undo'),
        onClick: () => {
          setContent((typed) => withText(typed, content))
          onOpenChange(true)
        },
      },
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
            {showShortcut ? (
              <Trans
                i18nKey="quickCapture.descriptionShortcut"
                components={{ keys: <Kbd keys={acceleratorToKeys(loadQuickCaptureShortcut())} /> }}
              />
            ) : (
              t('quickCapture.descriptionTouch')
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
              placeholder={t('quickCapture.placeholder')}
              aria-label={t('quickCapture.captureInputLabel')}
              disabled={submitting}
              // Cmd / Ctrl + Enter as a power-user submit shortcut.
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              rows={4}
              data-testid="quick-capture-textarea"
            />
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
