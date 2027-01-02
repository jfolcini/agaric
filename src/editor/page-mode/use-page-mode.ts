/**
 * usePageMode — whether `PageEditor`, or the journal's `DayPageEditor`, shows a
 * page in page mode, and its Blocks | Page switch (on a phone, the page
 * header's or the day's *Page actions* item). Pages open as the device's *Edit pages as* setting
 * says (`PREFERENCES.editMode`); the switch changes the mode of the page on
 * screen only, until that setting is changed or the app closes. A page over page mode's cap (`page-mode-fit.ts`)
 * stays in block mode, the switch saying why, as the page store's rows show
 * it. A switch keeps the caret and the place the page is scrolled to
 * (`page-mode-switch.ts`). No TipTap here: `PageEditor` imports this
 * statically, and the editor loads through `PageModeSlot`'s dynamic import.
 */

import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { scheduleIdle } from '@/components/editor/useLazyRovingEditor'
import { dropKeptViewToolbar, keepViewToolbar } from '@/components/FormattingToolbar/view-toolbar'
import { getActiveEditor } from '@/editor/active-editor'
import { blockerIn, blockerMessage, type PageModeBlocker } from '@/editor/page-mode/page-mode-fit'
import {
  type BlockCaret,
  type PageModeOpening,
  placeForPage,
  placeToKeep,
  restoreScrollPlace,
  type ScrollPlace,
} from '@/editor/page-mode/page-mode-switch'
import type { PageModeEditorHandle } from '@/editor/page-mode/PageModeEditor'
import { loadPageMode } from '@/editor/page-mode/PageModeSlot'
import { t } from '@/lib/i18n'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { TOGGLE_PAGE_MODE_EVENT } from '@/lib/overlay-events'
import { type EditMode, PREFERENCES, usePreference } from '@/lib/preferences'
import { leaveUnsavedField } from '@/lib/unsaved-field'
import { isPageCovered } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { closePalette } from '@/stores/close-palette'
import { usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'

export interface PageModeState {
  /** Page mode is chosen for this page and nothing keeps the page out of it. */
  wanted: boolean
  /** The mode the switch shows. */
  mode: EditMode
  /** Why page mode is not offered for this page, once known. */
  blocked: string | null
  /** The open editor of the view shown in the outline's place: page mode's, or a canvas's card editor. */
  editorRef: React.RefObject<PageModeEditorHandle | null>
  /** Where page mode opens: on block mode's caret, and scrolled as block mode was. */
  opening: PageModeOpening | null
  onBlocked: (blocker: PageModeBlocker) => void
  changeMode: (mode: EditMode) => void
  /**
   * Run `then` once `editorRef`'s text is saved and the page store read again, page mode set to
   * open again where the page is now: at once with no such editor, never if the save failed.
   */
  afterFlush: (then: () => void) => void
}

type ForPage<T> = { pageId: string } & T

/** The mode the switch chose, for a page or a journal day. */
interface ChosenMode {
  chosenFor: string
  mode: EditMode
  /** What *Edit pages as* said then: the page follows it while it says something else. */
  over: EditMode
}

/** The mode each page or day was last switched to: it opens in that again while the app runs. */
export const switchedTo = new Map<string, ChosenMode>()

/** Block mode's caret in block `id`, which it is editing; none when its editor is elsewhere. */
function blockModeCaret(id: string): BlockCaret | null {
  const editor = getActiveEditor()
  const host = editor?.view.dom.closest('[data-block-id]')?.getAttribute('data-block-id')
  return editor == null || host !== id ? null : { blockId: id, pos: editor.state.selection.head }
}

/** Once block mode's editor takes the focus in `caret`'s block, put its caret there. */
function placeOnFocus(caret: BlockCaret): void {
  const onFocusIn = (event: FocusEvent): void => {
    document.removeEventListener('focusin', onFocusIn)
    const editor = getActiveEditor()
    if (editor?.view.dom === event.target && blockModeCaret(caret.blockId) !== null) {
      editor.commands.setTextSelection(caret.pos)
    }
  }
  document.addEventListener('focusin', onFocusIn)
}

/**
 * Whether `pageId` is on screen still, asked once a save or a read is answered: of a page left by
 * then, the caret would be taken from the next one, or a block open by itself at the next visit.
 */
export function useIsShown(pageId: string): () => boolean {
  const shown = useRef<string | null>(null)
  useLayoutEffect(() => {
    shown.current = pageId
    return () => {
      shown.current = null
    }
  }, [pageId])
  return useCallback(() => shown.current === pageId, [pageId])
}

/** `chosenFor`: what the switch chooses a mode for, a journal day, whose page a sync can replace. */
export function usePageMode(pageId: string, chosenFor = pageId): PageModeState {
  const [setting] = usePreference(PREFERENCES.editMode)
  const [chosen, setChosen] = useState<ChosenMode | null>(null)
  const last = chosen?.chosenFor === chosenFor ? chosen : switchedTo.get(chosenFor)
  const mode = last?.over === setting ? last.mode : setting
  const blockCount = usePageBlockStore((s) => s.blocks.length)
  const total = usePageBlockStore((s) => s.truncatedTotal)
  const blocker = useMemo(() => blockerIn(total ?? blockCount), [blockCount, total])
  const [opening, setOpening] = useState<ForPage<PageModeOpening> | null>(null)
  // A page shown again opens as any page does, not where a switch on it once opened.
  if (opening !== null && opening.pageId !== pageId) setOpening(null)
  // Where block mode is to show the page scrolled to, and whether its tree has read the page yet.
  const placeInBlocks = useRef<{ place: ScrollPlace; read: boolean } | null>(null)
  const loading = usePageBlockStore((s) => s.loading)
  const editorRef = useRef<PageModeEditorHandle>(null)
  const switching = useRef(false)
  const isShown = useIsShown(pageId)
  const pageStore = usePageBlockStoreApi()
  const setFocused = useBlockStore((s) => s.setFocused)

  const choose = useCallback(
    (next: EditMode) => {
      const choice = { chosenFor, mode: next, over: setting }
      switchedTo.set(chosenFor, choice)
      setChosen(choice)
    },
    [chosenFor, setting],
  )

  /** Open page mode on block mode's caret and place, the block committing as it loses focus. */
  const takeCursor = useCallback(() => {
    if (!isShown()) return
    const focused = useBlockStore.getState().focusedBlockId
    setOpening({
      pageId,
      cursor: focused === null ? null : (blockModeCaret(focused) ?? { blockId: focused, pos: 0 }),
      place: placeForPage(),
    })
    // The shortcut leaves the block focused: its blur commits it to the store page mode opens on.
    getActiveEditor()?.view.dom.blur()
    setFocused(null)
  }, [pageId, isShown, setFocused])

  // Page mode back by itself, the page fitting again (blocks deleted in block mode): that opening
  // takes the cursor too, or it opens on the block the switch last named, perhaps gone.
  const wasBlocked = useRef(blocker !== null)
  useEffect(() => {
    const returned = wasBlocked.current && blocker === null
    wasBlocked.current = blocker !== null
    if (returned && mode === 'page') takeCursor()
  }, [blocker, mode, takeCursor])

  /** Whether page mode's text is saved, once its save has run; true outside page mode. */
  const saved = useCallback(
    (): Promise<boolean> => editorRef.current?.flush() ?? Promise.resolve(true),
    [],
  )

  // A failed save keeps page mode open (its toast says so), not showing the page without the text.
  // Page mode opens again on the store, which its own saves do not refresh, and where the page is
  // now, not where it first opened.
  const afterFlush = useCallback(
    (then: () => void) => {
      if (editorRef.current === null) then()
      else
        void saved().then((ok) => {
          if (!ok) return
          void pageStore
            .getState()
            .load()
            .finally(() => {
              takeCursor()
              then()
            })
        })
    },
    [saved, pageStore, takeCursor],
  )

  const onBlocked = useCallback(
    (next: PageModeBlocker) => {
      // Said where page mode was open, or asked for on this page: the switch, the shortcut.
      if (editorRef.current !== null) {
        notify.info(t('pageMode.switchedToBlocks', { reason: blockerMessage(next) }))
        // Page mode's text first, then the store the block tree reads, fresh after it.
        void saved().then(() => pageStore.getState().load())
      } else if (chosen?.chosenFor === chosenFor && chosen.mode === 'page') {
        notify.info(blockerMessage(next))
      }
    },
    [saved, chosen, chosenFor, pageStore],
  )

  // Ahead of the other parts (`loadLazyParts`): the switch is on screen with the page.
  useEffect(
    () =>
      scheduleIdle(() => {
        loadPageMode().catch((err: unknown) => {
          logger.warn('usePageMode', 'preload failed', undefined, err)
        })
      }),
    [],
  )

  const changeMode = useCallback(
    (next: EditMode) => {
      if (next === 'page') {
        // Read now, not from this render: Edit as Markdown calls this after a load its save grew.
        const { blocks, truncatedTotal } = pageStore.getState()
        const now = blockerIn(truncatedTotal ?? blocks.length)
        if (now !== null) {
          notify.info(blockerMessage(now))
          return
        }
        if (switching.current) return
        switching.current = true
        // Drawn at once, as a press without the wait is: the next press reads the mode this one chose.
        const open = (): void =>
          flushSync(() => {
            switching.current = false
            if (isShown()) keepViewToolbar()
            takeCursor()
            choose('page')
          })
        // Block mode goes on until the code is here: a render that waited for it would be held back
        // longer than it takes to arrive (`lazyWithPreload`). Without it, that render says so.
        void loadPageMode().then(open, open)
        return
      }
      if (switching.current) return
      switching.current = true
      const at = editorRef.current?.cursor() ?? null
      // Page mode's text first, then the store the block tree reads, fresh after it.
      void saved().then((ok) => {
        if (!ok) {
          switching.current = false
          return
        }
        void pageStore
          .getState()
          .load()
          .finally(() => {
            switching.current = false
            // Read now: the page can be scrolled on during the save.
            const place = placeToKeep()
            if (place !== null) placeInBlocks.current = { place, read: false }
            if (at !== null && isShown()) keepViewToolbar()
            else dropKeptViewToolbar()
            choose('blocks')
            if (at === null || !isShown()) return
            placeOnFocus(at)
            setFocused(at.blockId)
          })
      })
    },
    [saved, choose, pageStore, isShown, setFocused, takeCursor],
  )

  const wanted = mode === 'page' && blocker === null
  // Block mode's tree reads the page again as it mounts: the place goes back once it shows the
  // blocks it read.
  useLayoutEffect(() => {
    const pending = placeInBlocks.current
    if (wanted || pending === null) return
    if (loading) pending.read = true
    else if (pending.read) {
      placeInBlocks.current = null
      restoreScrollPlace(pending.place)
    }
  }, [wanted, loading])

  return {
    wanted,
    mode: blocker === null ? mode : 'blocks',
    blocked: blocker === null ? null : blockerMessage(blocker),
    editorRef,
    opening,
    onBlocked,
    changeMode,
    afterFlush,
  }
}

/**
 * The `togglePageMode` shortcut and the palette's command flip `mode`, a blocked Page included, so
 * `onChange` can say why. On a canvas page (`canvas`) they go between the canvas and the
 * outline in `mode` instead. The page mounts it, not its switch, which a phone shows in a menu.
 */
export function useEditModeShortcut(
  mode: EditMode,
  onChange: ((mode: EditMode) => void) | undefined,
  canvas?: { shown: boolean; onShow: () => void },
): void {
  useEffect(() => {
    if (onChange === undefined) return
    const toggle = (): void => {
      if (canvas === undefined) onChange(mode === 'page' ? 'blocks' : 'page')
      else if (canvas.shown) onChange(mode)
      else canvas.onShow()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!matchesShortcutBinding(e, 'togglePageMode')) return
      e.preventDefault()
      if (isPageCovered()) return
      closePalette()
      leaveUnsavedField()
      toggle()
    }
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener(TOGGLE_PAGE_MODE_EVENT, toggle)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(TOGGLE_PAGE_MODE_EVENT, toggle)
    }
  }, [mode, onChange, canvas])
}
