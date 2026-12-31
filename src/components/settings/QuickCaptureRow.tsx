/**
 * QuickCaptureRow — `t('settings.quickCapture.label')` row, first in the Keyboard settings tab.
 *
 * Surfaces the user-configured global hotkey and an `t('settings.quickCapture.editButton')` button.
 * Clicking edit opens an inline editor (Input + Save / Cancel) where
 * the user presses or types the new chord, or empties it for none. Save flow:
 *
 *   1. `unregisterGlobalShortcut(previous)` — release the OS binding
 *      so it doesn't double-fire while the new chord installs.
 *   2. `registerGlobalShortcut(next, …)` — try the new chord; if the
 *      OS rejects (chord conflict / IPC failure), revert to `previous`
 *      and surface `notify.error(t('settings.quickCapture.saveFailed'))`.
 *   3. On success: persist via `saveQuickCaptureShortcut` so subsequent
 *      App.tsx mounts re-bind the chosen chord.
 *
 * The handler is a no-op stub — the dialog is opened by App.tsx's own
 * registration; this row only owns the editing surface so the binding
 * lives in one place. We still re-register here so a save attempt
 * actually surfaces "this chord conflicts" feedback in real time.
 *
 * Under Wayland the system hands the chord to Agaric only while it is in
 * front, so the row says that and drops the "system-wide".
 *
 * Hidden entirely on mobile PLATFORMS (`isMobilePlatform()` — the coarse
 * UA capability check from `@/lib/platform`), matching
 * desktop-only requirement. This is a CAPABILITY gate, not a layout one:
 * the chord it configures is wired to `registerGlobalShortcut`, which
 * no-ops on the same `isMobilePlatform()` check (the underlying
 * `tauri-plugin-global-shortcut` compiles only on desktop). Gating
 * visibility on the viewport width (`useIsMobile`, < 768 px) instead
 * would let an Android tablet ≥ 768 px render the row and silently
 * accept a chord that never registers. The screen drives LAYOUT
 * (`usePhoneLayout`); capability drives whether this SETTING exists.
 */

import { useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ShortcutKeys } from '@/components/common/ShortcutKeys'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { localKeys, storedKeys } from '@/lib/keyboard-config/key-names'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isMobilePlatform } from '@/lib/platform'
import { registerGlobalShortcut, unregisterGlobalShortcut } from '@/lib/platform/global-shortcut'
import { queryClient } from '@/lib/query-client'
import {
  acceleratorToKeys,
  defaultQuickCaptureShortcut,
  loadQuickCaptureShortcut,
  pressedAccelerator,
  QUICK_CAPTURE_SHORTCUT_STORAGE_KEY,
  saveQuickCaptureShortcut,
} from '@/lib/quick-capture-shortcut'

export function QuickCaptureRow(): React.ReactElement | null {
  const { t } = useTranslation()
  const [shortcut, setShortcut] = useState<string>(() => loadQuickCaptureShortcut())
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [refused, setRefused] = useState(false)
  const [pending, setPending] = useState(false)
  const { data: onWayland } = useQuery(
    {
      queryKey: ['onWayland'],
      queryFn: async () => unwrap(await commands.getOnWayland()),
      enabled: !isMobilePlatform(),
    },
    queryClient,
  )

  // The field or button a key was pressed on goes, or is off while the chord is tried: the edit
  // button takes the focus then, or the field when it is still there.
  const row = useRef<HTMLDivElement>(null)
  const settles = useRef(false)
  useEffect(() => {
    if (!settles.current || pending) return
    settles.current = false
    if (focusIsFree()) row.current?.querySelector<HTMLElement>('input, [data-edit]')?.focus()
  }, [pending, editing])

  const handleEdit = useCallback(() => {
    setDraft(localKeys(shortcut, t))
    setRefused(false)
    setEditing(true)
  }, [shortcut, t])

  const handleCancel = useCallback(() => {
    settles.current = true
    setDraft('')
    setEditing(false)
  }, [])

  const save = async (next: string) => {
    settles.current = true
    if (next === shortcut) {
      setEditing(false)
      return
    }
    setPending(true)
    const previous = shortcut
    try {
      // Probe the new chord with a temporary register/unregister pair
      // so the user gets immediate failure feedback if the chord is
      // already claimed by another app. The live binding is owned by
      // App.tsx and re-applied via the `storage` event below; the
      // probe must NOT leak across the boundary, so we always
      // unregister it before saving.
      if (next !== '') {
        await registerGlobalShortcut(next, () => {})
        await unregisterGlobalShortcut(next).catch((err: unknown) => {
          logger.warn(
            'SettingsView',
            'failed to release probe quick-capture shortcut',
            { next },
            err,
          )
        })
      }
      saveQuickCaptureShortcut(next)
      // Synthesize a `storage` event so App.tsx's chord-state listener
      // re-reads localStorage and the registration effect re-runs with
      // the live `setQuickCaptureOpen` handler. The spec only fires
      // storage events to *other* tabs, so we synthesize for ourselves.
      try {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUICK_CAPTURE_SHORTCUT_STORAGE_KEY,
            oldValue: previous,
            newValue: next,
            storageArea: localStorage,
          }),
        )
      } catch {
        // StorageEvent constructor support is universal in modern
        // browsers; the swallow is for ancient JSDOM only.
      }
      setShortcut(next)
      setEditing(false)
    } catch (err) {
      logger.error(
        'SettingsView',
        'failed to register new quick-capture shortcut',
        { previous, next },
        err,
      )
      notify.error(t('settings.quickCapture.saveFailed'))
      // No restore needed — the previous chord stays bound by App.tsx
      // because we never touched its registration; we only probed
      // `next` (which we've already unregistered above on failure
      // paths via the catch unwinding).
    } finally {
      setPending(false)
    }
  }
  // An accelerator has no spaces: `Ctrl+PageUp`.
  const handleSave = () => save(storedKeys(draft, t).replaceAll(' ', ''))

  // Capability gate, NOT a width gate: hide the row wherever the
  // global-shortcut plugin can't register the chord. `isMobilePlatform()`
  // is the same check `registerGlobalShortcut` uses, so we never render a
  // setting that would silently no-op (e.g. an Android tablet ≥ 768 px).
  if (isMobilePlatform()) return null

  return (
    <div ref={row} data-testid="quick-capture-settings-row">
      <SettingRow
        label={onWayland ? t('quickCapture.dialogTitle') : t('settings.quickCapture.label')}
        description={
          onWayland
            ? t('settings.quickCapture.descriptionWayland')
            : t('settings.quickCapture.description')
        }
        controlId="quick-capture-shortcut"
      >
        {editing ? (
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="quick-capture-shortcut"
                type="text"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setRefused(false)
                }}
                onKeyDown={(e) => {
                  const pressed = pressedAccelerator(e.nativeEvent)
                  if (pressed !== null) {
                    e.preventDefault()
                    // Nor does the app act on what is being set.
                    e.stopPropagation()
                    setRefused(pressed === '')
                    if (pressed !== '') setDraft(localKeys(pressed, t))
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSave()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    handleCancel()
                  }
                }}
                placeholder={t('keyboard.settings.typeNewBinding')}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the field shows only once its button is pressed, as in KeyboardTab
                autoFocus
                disabled={pending}
                className="w-40"
                aria-invalid={refused || undefined}
                aria-describedby={
                  refused ? 'quick-capture-refused' : settingDescriptionId('quick-capture-shortcut')
                }
                data-testid="quick-capture-shortcut-input"
              />
              <Button
                onClick={() => {
                  void handleSave()
                }}
                disabled={pending}
                data-testid="quick-capture-shortcut-save"
              >
                {t('keyboard.settings.saveButton')}
              </Button>
              <Button
                variant="outline"
                onClick={handleCancel}
                disabled={pending}
                data-testid="quick-capture-shortcut-cancel"
              >
                {t('keyboard.settings.cancelButton')}
              </Button>
            </div>
            {refused && (
              <FieldError id="quick-capture-refused">
                {t('settings.quickCapture.keyRefused')}
              </FieldError>
            )}
            <p className="text-xs text-muted-foreground">
              {t('keyboard.settings.formatHint', {
                keys: localKeys(defaultQuickCaptureShortcut(), t),
              })}
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <span data-testid="quick-capture-shortcut-binding">
              <ShortcutKeys keys={acceleratorToKeys(shortcut)} size="md" />
            </span>
            {shortcut !== defaultQuickCaptureShortcut() && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void save(defaultQuickCaptureShortcut())}
                disabled={pending}
                aria-label={t('keyboard.settings.resetShortcutFor', {
                  action: t('quickCapture.dialogTitle'),
                })}
              >
                {t('keyboard.settings.resetButton')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleEdit}
              aria-label={t('settings.quickCapture.editButton')}
              data-edit=""
              data-testid="quick-capture-shortcut-edit"
            >
              {t('settings.quickCapture.editButton')}
            </Button>
          </div>
        )}
      </SettingRow>
    </div>
  )
}
