/**
 * Focus mode: the page's title, tags and notes, or the journal's days, with
 * everything around them hidden (#7600).
 *
 * React state behind a context, not a store: a restart starts without it.
 * `SidebarProvider` puts it on the shell as `data-focus-mode`, and one rule in
 * `index.css` hides the rest.
 */

import type { ReactElement, ReactNode } from 'react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { getActiveEditor } from '@/editor/active-editor'
import {
  restoreScrollPlace,
  type ScrollPlace,
  scrollPlace,
} from '@/editor/page-mode/page-mode-switch'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { announce } from '@/lib/announcer'
import { BACK_PRIORITY_FOCUS_MODE, registerBackHandler } from '@/lib/back-chain'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { formatChord } from '@/lib/keyboard-config/format'
import { notify } from '@/lib/notify'
import { TOGGLE_FOCUS_MODE_EVENT } from '@/lib/overlay-events'
import { type JournalMode, useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { canNavigateBack } from '@/stores/navigation-history'
import { selectPageStack, useTabsStore } from '@/stores/tabs'

interface FocusMode {
  on: boolean
  leave: () => void
}

const FocusModeContext = createContext<FocusMode>({ on: false, leave: () => {} })

/** Off, and nothing to leave, outside a provider. */
export function useFocusMode(): FocusMode {
  return useContext(FocusModeContext)
}

const TOAST_ID = 'focus-mode'

const JOURNAL_MODES: ReadonlySet<JournalMode> = new Set(['daily', 'weekly', 'stream'])

/** Whether the view on screen holds notes to write in. */
function useViewHasNotes(): boolean {
  const view = useNavigationStore((s) => s.currentView)
  const journalMode = useJournalStore((s) => s.mode)
  return view === 'page-editor' || (view === 'journal' && JOURNAL_MODES.has(journalMode))
}

/** A shortcut's keys as this platform writes them in a sentence. */
function keyText(shortcutId: string): string {
  return formatChord(getShortcutKeys(shortcutId)).replace('Escape', 'Esc')
}

/** A page's zoom is a step of the Back history, which undoes it before Focus mode goes. */
function backZoomsOut(): boolean {
  if (useNavigationStore.getState().currentView !== 'page-editor') return false
  const page = selectPageStack(useTabsStore.getState()).at(-1)
  return page?.zoomedBlockId !== undefined && canNavigateBack()
}

/** What the text and the keyboard were at before the shell around them changed. */
function keepPlace(place: ScrollPlace | null): void {
  const showCaret = (): void => {
    const editor = getActiveEditor()
    if (editor?.isFocused) editor.commands.scrollIntoView()
  }
  if (place !== null) restoreScrollPlace(place, undefined, showCaret)
  showCaret()
}

/** Focus on something now hidden, or dropped with it, goes to the notes' scroller. */
function rescueFocus(): void {
  const focused = document.activeElement
  if (focused !== null && focused !== document.body && focused.getClientRects().length > 0) return
  document.getElementById('main-content')?.focus({ focusVisible: false })
}

export function FocusModeProvider({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const keyboard = useKeyboardHints()
  const viewHasNotes = useViewHasNotes()
  const [on, setOn] = useState(false)
  if (on && (phoneLayout || !viewHasNotes)) setOn(false)
  // Set by a change the user asked for, until the new layout has taken it over.
  const before = useRef<{ place: ScrollPlace | null } | null>(null)

  const change = useCallback((next: boolean) => {
    // At its top a page stays there: the title is in view, not a block to hold on to.
    const atTop = (document.getElementById('main-content')?.scrollTop ?? 0) === 0
    before.current = { place: atTop ? null : scrollPlace() }
    setOn(next)
  }, [])
  const leave = useCallback(() => {
    change(false)
    announce(t('focusMode.left'))
  }, [change, t])

  const toggle = useEffectEvent(() => {
    if (on) leave()
    else if (phoneLayout) notify.error(t('focusMode.tooNarrow'))
    else if (!viewHasNotes) notify.error(t('focusMode.wrongView'))
    else change(true)
  })
  useEffect(() => {
    const onToggle = (): void => toggle()
    window.addEventListener(TOGGLE_FOCUS_MODE_EVENT, onToggle)
    return () => window.removeEventListener(TOGGLE_FOCUS_MODE_EVENT, onToggle)
  }, [])

  const sayHowToLeave = useEffectEvent(() => {
    notify(
      keyboard && keyText('closeOverlays') && keyText('toggleFocusMode')
        ? t('focusMode.enteredKeys', {
            escape: keyText('closeOverlays'),
            toggle: keyText('toggleFocusMode'),
          })
        : t('focusMode.enteredTouch'),
      { id: TOAST_ID },
    )
  })
  useLayoutEffect(() => {
    if (before.current === null) return
    keepPlace(before.current.place)
    before.current = null
    // After a palette that closed has given the focus back.
    const timer = setTimeout(rescueFocus, 0)
    return () => clearTimeout(timer)
  }, [on])
  useEffect(() => {
    if (!on) return
    sayHowToLeave()
    return () => {
      notify.dismiss(TOAST_ID)
    }
  }, [on])
  useEffect(() => {
    if (!on) return
    return registerBackHandler(() => {
      if (backZoomsOut()) return false
      leave()
      return true
    }, BACK_PRIORITY_FOCUS_MODE)
  }, [on, leave])

  const value = useMemo(() => ({ on, leave }), [on, leave])
  return <FocusModeContext value={value}>{children}</FocusModeContext>
}
