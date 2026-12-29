import { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react'

import { holdCaret } from '@/editor/held-caret'
import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import { focusIsFree, giveFocusTo } from '@/hooks/useFocusOnClose'

export interface RememberedFocus {
  /** Puts the focus back where it was. False when that is gone, or nothing had it. */
  giveBack: () => boolean
  /** Keeps what is typed until `giveBack`, when it was an editor that had the focus. */
  keepTyped: () => void
  /** Something else took the focus. */
  dropTyped: () => void
}

/** By open menu: a layer opened from one of its rows outlives the row. */
const menuOpeners = new WeakMap<Element, RememberedFocus>()

/** For a menu that no trigger opens: what a layer opened from a row of it falls back on. */
export function noteMenuOpener(menu: Element, opener: RememberedFocus): void {
  menuOpeners.set(menu, opener)
}

/** Remembers what has the focus now: the block being written, with its caret, or the control. */
export function rememberFocus(): RememberedFocus {
  const reopen = holdCaret()
  const element = document.activeElement
  const menu = element?.closest('[role="menu"]')
  const opener = menu ? menuOpeners.get(menu) : undefined
  let typeAhead: TypeAhead | null = null

  const keepTyped = () => {
    if (!element?.matches('.ProseMirror')) {
      opener?.keepTyped()
      return
    }
    typeAhead?.drop()
    typeAhead = startTypeAhead()
    typeAhead.handOver()
  }
  const dropTyped = () => {
    typeAhead?.drop()
    typeAhead = null
    opener?.dropTyped()
  }
  const giveBack = () => {
    // A block's line opens a frame later, and the first letters come sooner.
    if (typeAhead === null) keepTyped()
    const editor = reopen?.()
    if (editor) {
      editor.commands.focus()
      return true
    }
    // On a control in an editor's text, as an image, the app's shortcuts are the editor's keys, and
    // the editor takes them for the control's: nobody would hear them.
    const inText = element?.parentElement?.closest('.ProseMirror') != null
    if (
      element instanceof HTMLElement &&
      element !== document.body &&
      element.isConnected &&
      !inText
    ) {
      giveFocusTo(element)
      if (document.activeElement === element) return true
    }
    typeAhead?.drop()
    return opener?.giveBack() ?? false
  }
  return { giveBack, keepTyped, dropTyped }
}

/**
 * Gives the focus back as `open` turns false or the component unmounts, unless something else took
 * it. A task later, as Radix waits too: what the close opens takes its focus first.
 */
export function useGiveBackOnClose(open: boolean, remembered: RememberedFocus | null): void {
  const onClosing = useEffectEvent(() => remembered?.keepTyped())
  const onClosed = useEffectEvent(() => {
    if (focusIsFree()) remembered?.giveBack()
    else remembered?.dropTyped()
  })
  useLayoutEffect(() => {
    if (open) return () => onClosing()
    return
  }, [open])
  useEffect(() => {
    if (!open) return
    return () => {
      setTimeout(onClosed)
    }
  }, [open])
}

/**
 * For a modal's content: gives the focus back to what had it as `open` turned true, as soon as the
 * modal closes and again when its exit has ended, unless something else took it. Radix knows only a
 * trigger, and most of ours are opened by a key, a command or a menu row that has gone.
 *
 * `own` is the caller's `onCloseAutoFocus`: it decides at the end of the exit, and its
 * `preventDefault` keeps the focus from going back. Returns the handler for the primitive.
 *
 * Read while rendering: an `autoFocus` field in the modal takes the focus before any effect runs.
 */
export function useReturnFocus(
  open: boolean,
  own: ((event: Event) => void) | undefined,
): (event: Event) => void {
  const [wasOpen, setWasOpen] = useState(false)
  const [remembered, setRemembered] = useState<RememberedFocus | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setRemembered(rememberFocus())
  }
  useGiveBackOnClose(open, own === undefined ? remembered : null)
  return (event) => {
    own?.(event)
    if (event.defaultPrevented) return
    if (!focusIsFree() || remembered?.giveBack() === true) event.preventDefault()
  }
}
