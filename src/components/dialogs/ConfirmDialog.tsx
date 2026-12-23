/**
 * ConfirmDialog — unified confirmation dialog wrapper around AlertDialog primitives.
 *
 * The single confirmation API; screens do not build their own from raw
 * `AlertDialog` primitives:
 *  - i18n-first: pass `titleKey` / `descriptionKey` / `confirmKey` /
 *    optional `cancelKey` (and optional `values` for interpolation).
 *    Labels are always resolved from i18n keys — there is no pre-resolved
 *    string escape hatch.
 *  - Async-aware: `onConfirm` may return
 *    `Promise<void>`. The dialog disables both buttons + shows a spinner
 *    on the confirm button while pending, closes via `onOpenChange(false)`
 *    on resolve, and stays open on rejection so the caller's toast / log
 *    path runs without a closed-then-reopen flicker. The wrapper swallows
 *    the rejection internally to avoid an unhandled-rejection log; the
 *    caller is responsible for surfacing the error (toast.error / inline
 *    banner).
 *  - Body-content escape hatch: `children` renders additional dialog content.
 *    On desktop it is wrapped in `AlertDialogBody` so a tall body scrolls
 *    while the footer remains available; the mobile Sheet path keeps its
 *    native flow.
 *
 * When `variant === 'destructive'`, initial focus lands on the
 * Cancel button (not the Action button) so that a reflex Enter keypress
 * dismisses the dialog instead of confirming the destructive action.
 * Non-destructive callers retain action-button focus. A dialog that can open
 * while the user types elsewhere passes `focusContent`, which focuses neither.
 *
 * There is no "arming" grace period for destructive dialogs: focus starts
 * on Cancel, so a reflex Enter does not fire the destructive action, and an
 * extra aria-disabled gate would make every destructive dialog's
 * interaction timing brittle.
 *
 * On a phone (`usePhoneLayout`) the dialog
 * renders as a bottom Sheet so action buttons sit within thumb reach.
 * Both paths share the same controlled `open` / `onOpenChange` API and
 * the same a11y semantics (Radix Dialog + AlertDialog both trap focus
 * and dismiss on Escape).
 */

import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AlertDialogAction, AlertDialogBody, AlertDialogCancel } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { cn } from '@/lib/utils'

type ConfirmHandler = () => Promise<void> | void

/**
 * Stable no-op fallback for an absent `onConfirm`. Module-level so its
 * identity never changes — this keeps `effectiveOnConfirm` (and the
 * `handleConfirmClick` callback that depends on it) referentially stable
 * across renders when no handler is supplied, instead of allocating a fresh
 * `() => {}` every render.
 */
const NOOP_CONFIRM: ConfirmHandler = () => {}

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void

  // ─── i18n-first API (preferred) ────────────────────────────────────────
  /** i18n key for the dialog title. */
  titleKey?: string
  /** i18n key for the dialog body / description. */
  descriptionKey?: string
  /** i18n key for the confirm button label. Defaults to `'dialog.confirm'`. */
  confirmKey?: string
  /** i18n key for the cancel button label. Defaults to `'dialog.cancel'`. */
  cancelKey?: string
  /** Values for i18n interpolation (passed to `t()`). */
  values?: Record<string, string | number>

  // ─── Visual + behavior ────────────────────────────────────────────────
  /** Styles the confirm button. `'destructive'` also flips initial focus to Cancel. */
  variant?: 'default' | 'destructive'

  /**
   * Focus the dialog itself as it opens, not a button: for a question that can
   * open while the user types, where the next key would answer it unread.
   */
  focusContent?: boolean

  /**
   * Async-aware confirm handler. Promise rejections keep the dialog open;
   * resolves close it via `onOpenChange(false)`. Sync (void) handlers
   * close the dialog immediately after invocation.
   */
  onConfirm?: ConfirmHandler

  /** Optional explicit cancel hook fired before the dialog closes. */
  onCancel?: () => void

  /**
   * A second answer beside the confirm button, for a question a yes or no does
   * not settle; the dialog closes once `onSelect` has heard it.
   */
  alternate?: { labelKey: string; onSelect: () => void }

  /** The dialog asks about the block being edited, so opening it does not end the edit. */
  keepsEditor?: boolean

  /**
   * Externally controlled loading state. When `true`, both buttons are
   * disabled and the confirm button shows a spinner. Kept for callers
   * that drive the spinner from outside the dialog (e.g. parent state).
   * Internal pending state from an async `onConfirm` ORs with this flag.
   */
  loading?: boolean

  /**
   * Where focus goes when the dialog closes, while it holds an element, as
   * when a button in the body moves the user to another control: it shows
   * its focus ring after a click too, or the move would not show. Otherwise
   * focus returns to what had it when the dialog opened.
   */
  returnFocusRef?: React.RefObject<HTMLElement | null>

  children?: React.ReactNode
  className?: string | undefined
  /** Optional data-testid for the AlertDialogContent / SheetContent root. */
  contentTestId?: string | undefined
  /** Optional data-testid for the Cancel button. */
  cancelTestId?: string | undefined
  /** Optional data-testid for the Action (confirm) button. */
  actionTestId?: string | undefined
}

/** The dialog's texts, each from its key or a default. */
function useConfirmLabels({
  titleKey,
  descriptionKey,
  confirmKey,
  cancelKey,
  values,
}: {
  [
    K in 'titleKey' | 'descriptionKey' | 'confirmKey' | 'cancelKey' | 'values'
  ]: ConfirmDialogProps[K]
}) {
  const { t } = useTranslation()
  // exactOptionalPropertyTypes: i18next's t() overload set rejects an
  // explicit `undefined` for the second arg, so we only pass `values`
  // when the caller actually provided it.
  const tk = useCallback((key: string): string => (values ? t(key, values) : t(key)), [t, values])

  // AlertDialog/Sheet require a non-empty accessible name (axe
  // aria-dialog-name). `titleKey` is optional, so a caller omitting it would
  // otherwise ship an empty Title node. Fall back to a generic i18n "Confirm"
  // string and warn in dev so the omission is caught.
  const resolvedTitleRaw = titleKey ? tk(titleKey) : ''
  const hasTitle = resolvedTitleRaw.trim().length > 0
  if (import.meta.env.DEV && !hasTitle) {
    console.warn(
      'ConfirmDialog: `titleKey` did not resolve to a non-empty string; ' +
        'falling back to a generic accessible name. Provide a titleKey to ' +
        'avoid an empty aria-dialog-name (a11y) violation.',
    )
  }
  return {
    title: hasTitle ? resolvedTitleRaw : t('dialog.confirm'),
    description: descriptionKey ? tk(descriptionKey) : '',
    cancelLabel: cancelKey ? t(cancelKey) : t('dialog.cancel'),
    actionLabel: confirmKey ? t(confirmKey) : t('dialog.confirm'),
  }
}

export function ConfirmDialog({
  open,
  onOpenChange,
  titleKey,
  descriptionKey,
  confirmKey,
  cancelKey,
  values,
  variant,
  focusContent = false,
  onConfirm,
  onCancel,
  alternate,
  keepsEditor = false,
  loading = false,
  returnFocusRef,
  children,
  className,
  contentTestId,
  cancelTestId,
  actionTestId,
}: ConfirmDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  // No Trigger opens this dialog, so Radix would leave focus on `body` when it
  // closes: hand it back to whatever had it when the dialog opened.
  const [wasOpen, setWasOpen] = useState(open)
  const [openedFrom, setOpenedFrom] = useState<HTMLElement | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setOpenedFrom(document.activeElement instanceof HTMLElement ? document.activeElement : null)
    }
  }

  const labels = useConfirmLabels({ titleKey, descriptionKey, confirmKey, cancelKey, values })
  // A sheet slides out with its question still on it, though the caller has let go of the thing
  // it named.
  const [asked, setAsked] = useState(labels)
  if (open && (labels.title !== asked.title || labels.description !== asked.description)) {
    setAsked(labels)
  }
  const { title, description, cancelLabel, actionLabel } = open ? labels : asked

  // ─── Resolve variant + handler ────────────────────────────────────────
  const effectiveVariant = variant ?? 'default'
  const isDestructive = effectiveVariant === 'destructive'
  const focusConfirm = !isDestructive && !focusContent
  const effectiveOnConfirm: ConfirmHandler = onConfirm ?? NOOP_CONFIRM

  const isPending = pending || loading

  // Runs the confirm handler. If it returns a Promise we await it, show
  // the spinner, and only close on resolve (rejections keep the dialog
  // open so the caller's toast path runs). Sync handlers close
  // immediately to preserve the original ConfirmDialog behaviour.
  const runConfirm = useCallback(
    async (handler: ConfirmHandler) => {
      if (isPending) return
      let result: Promise<void> | void
      try {
        result = handler()
      } catch {
        // Sync throw — treat like a rejected promise: stay open, swallow
        // the error (caller surfaces it via toast / inline banner).
        return
      }
      if (result instanceof Promise) {
        setPending(true)
        try {
          await result
          onOpenChange(false)
        } catch {
          // Stay open on rejection; caller surfaces the error.
        } finally {
          setPending(false)
        }
        return
      }
      // Sync handler — caller may have already toggled `open` via
      // onOpenChange (e.g. legacy ConfirmDialog callers always close
      // externally). Closing here too is idempotent.
      onOpenChange(false)
    },
    [onOpenChange, isPending],
  )

  // Escape, an outside tap and a sheet swipe wait for the action, as Cancel does.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!isPending) onOpenChange(next)
    },
    [isPending, onOpenChange],
  )

  const handleCancel = useCallback(() => {
    if (isPending) return
    onCancel?.()
    onOpenChange(false)
  }, [isPending, onCancel, onOpenChange])

  const handleConfirmClick = useCallback(
    async (event?: React.MouseEvent<HTMLButtonElement>) => {
      // Radix `AlertDialogAction` auto-closes the dialog on click. We
      // need to keep it open while an async `onConfirm` is in flight so
      // we can honor the "stay open on rejection" contract — preventDefault
      // on the synthetic event is the documented Radix opt-out. We always
      // call it (sync or async) and let `runConfirm` close via
      // `onOpenChange(false)` so behavior is uniform.
      event?.preventDefault()
      await runConfirm(effectiveOnConfirm)
    },
    [effectiveOnConfirm, runConfirm],
  )

  const alternateButton = alternate !== undefined && (
    <Button
      variant="outline"
      disabled={isPending}
      onClick={() => {
        alternate.onSelect()
        onOpenChange(false)
      }}
    >
      {t(alternate.labelKey)}
    </Button>
  )

  const parts = useDialogOrSheet()
  const { Root, Content, Header, Title, Footer } = parts

  return (
    <Root open={open} onOpenChange={handleOpenChange}>
      <Content
        className={className}
        data-testid={contentTestId}
        data-editor-portal={keepsEditor ? '' : undefined}
        onOpenAutoFocus={
          focusContent
            ? (event) => {
                event.preventDefault()
                ;(event.currentTarget as HTMLElement).focus()
              }
            : undefined
        }
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const moved = returnFocusRef?.current
          if (moved) moved.focus({ focusVisible: true })
          else openedFrom?.focus()
        }}
      >
        <Header>
          {/* A sheet has a close button in the corner a long question would run into. */}
          <Title className={cn('leading-tight wrap-anywhere', parts.isMobile && 'pr-6')}>
            {title}
          </Title>
          {/* Description renders inline as a sibling so we keep markup parity
              between AlertDialogDescription (semantic alert text) and Sheet,
              where Radix Dialog's Description serves the same a11y role. */}
          <parts.Description className="empty:hidden">{description}</parts.Description>
        </Header>
        {/*
          PEND dialog-responsiveness-primitive-2026-05-13: when the caller
          supplies extra body content beyond the title+description, route it
          through AlertDialogBody on desktop so a tall body scrolls and the
          footer stays visible. The mobile Sheet path keeps its native flow
          since a sibling Sheet primitive (SheetBody) is being introduced
          separately. AlertDialogs with no children (the common confirm-
          dialog shape) remain unchanged.
        */}
        {children != null &&
          (parts.isMobile ? children : <AlertDialogBody>{children}</AlertDialogBody>)}
        <Footer>
          {parts.isMobile ? (
            <>
              <Button
                variant="outline"
                disabled={isPending}
                onClick={handleCancel}
                // Destructive dialogs auto-focus Cancel.
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- destructive confirm dialog (mobile Sheet): focus the safe Cancel action on open so a reflexive Enter dismisses rather than confirms the destructive action
                autoFocus={isDestructive}
                data-testid={cancelTestId}
              >
                {cancelLabel}
              </Button>
              {alternateButton}
              <Button
                variant={isDestructive ? 'destructive' : 'default'}
                loading={isPending}
                onClick={(event) => void handleConfirmClick(event)}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- non-destructive confirm dialog (mobile Sheet): focus the primary Action on open so Enter confirms the expected, safe choice
                autoFocus={focusConfirm}
                data-testid={actionTestId}
              >
                {actionLabel}
              </Button>
            </>
          ) : (
            <>
              <AlertDialogCancel
                disabled={isPending}
                // Bind `handleCancel` (which honors the isPending guard)
                // rather than the raw `onCancel`, so cancellation can't slip
                // through while a confirm is in flight even if `disabled` is
                // bypassed. handleCancel calls onCancel?.() then onOpenChange.
                onClick={handleCancel}
                // Destructive dialogs auto-focus Cancel so reflex Enter dismisses.
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- destructive confirm dialog (desktop AlertDialog): focus the safe Cancel action on open so a reflexive Enter dismisses rather than confirms the destructive action
                autoFocus={isDestructive}
                data-testid={cancelTestId}
              >
                {cancelLabel}
              </AlertDialogCancel>
              {alternateButton}
              <AlertDialogAction
                variant={isDestructive ? 'destructive' : 'default'}
                onClick={(event) => void handleConfirmClick(event)}
                loading={isPending}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- non-destructive confirm dialog (desktop AlertDialog): focus the primary Action on open so Enter confirms the expected, safe choice
                autoFocus={focusConfirm}
                data-testid={actionTestId}
              >
                {actionLabel}
              </AlertDialogAction>
            </>
          )}
        </Footer>
      </Content>
    </Root>
  )
}
