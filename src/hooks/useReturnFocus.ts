import { useComposedRefs } from 'radix-ui/internal'
import { type Ref, useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from 'react'

import { getActiveRoving } from '@/editor/active-editor'
import { holdCaret, keepHeldBlock } from '@/editor/held-caret'
import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import { focusIsFree, giveFocusTo } from '@/hooks/useFocusOnClose'
import { useBlockStore } from '@/stores/blocks'

export interface RememberedFocus {
  /** Puts the focus back where it was. False when that is gone, or nothing had it. */
  giveBack: () => boolean
  /** Keeps what is typed until `giveBack`, when it was an editor that had the focus. */
  keepTyped: () => void
  /** Something else took the focus. */
  dropTyped: () => void
  /** The block whose caret this holds. */
  blockId: string | null
  /** Done with that block: left empty, it may go. `giveBack` and `dropTyped` do this too. */
  letGo: () => void
}

/** By menu or modal: a layer opened from inside one outlives it. */
const openers = new WeakMap<Element, RememberedFocus>()

/** What a layer opened from inside `layer` falls back on once that is gone. */
export function noteOpener(layer: Element, opener: RememberedFocus): void {
  openers.set(layer, opener)
}

/** Remembers what has the focus now: the block being written, with its caret, or the control. */
export function rememberFocus(): RememberedFocus {
  const reopen = holdCaret()
  const element = document.activeElement
  const layer = element?.closest('[role="menu"], [role$="dialog"]')
  const opener = layer ? openers.get(layer) : undefined
  // A block that is still opening has no caret to hold yet, and the layer keeps it from one.
  const opening = element === document.body ? useBlockStore.getState().focusedBlockId : null
  const blockId = (reopen ? getActiveRoving()?.activeBlockId : opener?.blockId) ?? opening
  const letGo = blockId === null ? () => {} : keepHeldBlock(blockId)
  let typeAhead: TypeAhead | null = null
  let keeping = false

  const keepTyped = () => {
    keeping = true
    if (opening === null && !element?.matches('.ProseMirror')) {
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
    keeping = false
    opener?.dropTyped()
    letGo()
  }
  const refocus = () => {
    // A block's line opens a frame later, and the first letters come sooner.
    if (!keeping) keepTyped()
    const editor = reopen?.()
    if (editor) {
      editor.commands.focus()
      return true
    }
    const { focusedBlockId, selectedBlockIds, setFocused } = useBlockStore.getState()
    if (opening !== null && focusedBlockId === null && selectedBlockIds.length === 0) {
      setFocused(opening, 'start')
      return true
    }
    // On a control in an editor's text, as an image, the app's shortcuts are the editor's keys, and
    // the editor takes them for the control's: nobody would hear them.
    const inText = element?.parentElement?.closest('.ProseMirror') != null
    if (
      element instanceof HTMLElement &&
      element !== document.body &&
      element.isConnected &&
      layer?.getAttribute('data-state') !== 'closed' &&
      !inText
    ) {
      giveFocusTo(element)
      if (document.activeElement === element) return true
    }
    typeAhead?.drop()
    // Behind a modal that is still open, the focus is not to go.
    if (layer?.isConnected && layer.getAttribute('data-state') === 'open') return false
    return opener?.giveBack() ?? false
  }
  const giveBack = () => {
    const given = refocus()
    letGo()
    return given
  }
  return { giveBack, keepTyped, dropTyped, blockId, letGo }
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
 * `preventDefault` keeps the focus from going back. Returns the props for the primitive.
 *
 * Read while rendering: an `autoFocus` field in the modal takes the focus before any effect runs.
 */
export function useReturnFocus(
  open: boolean,
  own: ((event: Event) => void) | undefined,
  ref: Ref<HTMLDivElement> | undefined,
): { ref: Ref<HTMLDivElement>; onCloseAutoFocus: (event: Event) => void } {
  const [wasOpen, setWasOpen] = useState(false)
  const [remembered, setRemembered] = useState<RememberedFocus | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setRemembered(rememberFocus())
  }
  useGiveBackOnClose(open, own === undefined ? remembered : null)
  const noteContent = useCallback(
    (content: HTMLDivElement | null) => {
      if (content && remembered) noteOpener(content, remembered)
    },
    [remembered],
  )
  const onCloseAutoFocus = (event: Event) => {
    own?.(event)
    if (!event.defaultPrevented && (!focusIsFree() || remembered?.giveBack() === true)) {
      event.preventDefault()
    }
    remembered?.letGo()
  }
  return { ref: useComposedRefs(ref, noteContent), onCloseAutoFocus }
}
