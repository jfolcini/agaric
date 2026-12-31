/**
 * useLazyRovingEditor — defers the TipTap editor chunk + the per-mount
 * `Editor` construction off the cold-start path.
 *
 * Calling `useRovingEditor()` directly would statically pull the whole TipTap
 * extension graph (+ highlight.js) into the startup bundle and construct a full
 * `Editor` per BlockTree mount (one per day in the weekly view) before any
 * block is focused. This hook is a drop-in `RovingEditorHandle` facade whose
 * surface is IDENTICAL for every downstream consumer, while:
 *
 *   1. The real editor module (`RovingEditorHost` → `use-roving-editor` +
 *      `EditorSurface`) is reached only through `React.lazy(() => import(...))`,
 *      so it is a lazy chunk, not a startup dependency.
 *   2. The `Editor` instance is constructed off the critical path — on an idle
 *      callback after first paint (prefetch), or immediately on the first edit
 *      interaction, whichever comes first.
 *
 * Until the runtime loads, the facade is a stub: `editor` is null (so
 * `EditableBlock` keeps rendering the read-only `StaticBlock`) and `mount()`
 * buffers the request and triggers the load. When the live editor arrives the
 * hook "adopts" it — transferring the buffered `onUpdate` callback and replaying
 * the buffered `mount()` in a layout effect (before paint) — so the read-only →
 * editable swap is seamless and no keystroke pipeline state is lost. Every
 * crash-safety flush and focus invariant is preserved because the same
 * `RovingEditorHandle` contract (mount/unmount/getMarkdown/setOnUpdate/
 * markCommitted/splitAtCaret/activeBlockId/originalMarkdown) is honoured
 * throughout — the stub simply queues, and the live handle replays.
 *
 * This module is deliberately TipTap-free: it touches the editor only through
 * the dynamically-imported `RovingEditorHost`.
 */

import {
  createElement,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useEffect } from 'react'

import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'
import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import type {
  MountOptions,
  RovingEditorHandle,
  RovingEditorOptions,
} from '@/editor/use-roving-editor'
import { focusIsInUse } from '@/hooks/useFocusOnClose'
import { useBlockStore } from '@/stores/blocks'
import type { EditorSurfaceComponent } from '@/types/editor-surface'

const LazyRovingEditorHost = lazy(() =>
  import('@/components/editor/RovingEditorHost').then((m) => ({ default: m.RovingEditorHost })),
)

interface PendingMount {
  blockId: string
  markdown: string
  opts: MountOptions | undefined
  /** What had the focus when the mount was asked for. */
  asker: Element | null
}

/** The emoji picker, which writes into the waiting block, is not elsewhere. */
function userWentElsewhere(asker: Element | null): boolean {
  const active = document.activeElement
  return active !== asker && focusIsInUse() && !active?.closest(EDITOR_PORTAL_SELECTOR)
}

/** End the edit of a block whose user went elsewhere before it had an editor, as a blur would. */
function endEditOf(blockId: string): void {
  const { focusedBlockId, setFocused } = useBlockStore.getState()
  if (focusedBlockId === blockId) setFocused(null)
}

/**
 * Schedule `cb` off the critical path. Prefers `requestIdleCallback`; falls back
 * to `setTimeout` where unavailable (jsdom/older webviews). Returns a disposer.
 * (Mirrors the pattern in `RichContentRenderer/marks/code.tsx`.)
 */
export function scheduleIdle(cb: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(cb)
    return () => {
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id)
    }
  }
  const id = setTimeout(cb, 0)
  return () => clearTimeout(id)
}

export interface UseLazyRovingEditorResult {
  /** Drop-in replacement for `useRovingEditor(...)`'s return value. */
  rovingEditor: RovingEditorHandle
  /** Headless element that loads + hosts the real editor. Render it in the tree. */
  editorHost: ReactNode
  /** The lazily-loaded editor surface component, or null until the runtime loads. */
  editorSurface: EditorSurfaceComponent | null
  /** Load the real editor now, and wait until it is live or the tree is gone. */
  editorLoaded: () => Promise<void>
}

export function useLazyRovingEditor(options: RovingEditorOptions): UseLazyRovingEditorResult {
  const [shouldLoad, setShouldLoad] = useState(false)
  const [liveHandle, setLiveHandle] = useState<RovingEditorHandle | null>(null)
  const [editorSurface, setEditorSurface] = useState<EditorSurfaceComponent | null>(null)

  // Buffers for interactions that happen before the live editor is ready.
  const pendingMountRef = useRef<PendingMount | null>(null)
  const pendingOnUpdateRef = useRef<(() => void) | null>(null)
  /** What is typed in the waiting block. */
  const typeAheadRef = useRef<TypeAhead | null>(null)
  // Deliberately still a render-phase write; the `react/refs`
  // finding on it is suppressed at the site, not restructured.
  // `liveHandleRef` is read by
  // `handleReady` below, which `RovingEditorHost` (a DESCENDANT) calls from its
  // own `useLayoutEffect`. React runs descendants' layout effects before their
  // ancestors', so mirroring this from a layout effect here would still be one
  // commit late — the "already adopted this instance" guard would compare
  // against the PREVIOUS commit's handle and re-run the adopt path. No effect
  // in this component runs early enough; moving this write out means
  // restructuring the adopt handshake.
  const liveHandleRef = useRef<RovingEditorHandle | null>(null)
  // oxlint-disable-next-line react/refs -- deliberately a render-phase write: `liveHandleRef` is read by `handleReady`, which a DESCENDANT calls from its own layout effect, so a layout-effect mirror here would still be one commit late — see the note above and #4406
  liveHandleRef.current = liveHandle

  const requestLoad = useCallback(() => setShouldLoad(true), [])
  const waiting = useRef<(() => void)[]>([])
  const editorLoaded = useCallback(async () => {
    if (liveHandleRef.current !== null) return
    requestLoad()
    await new Promise<void>((resolve) => waiting.current.push(resolve))
  }, [requestLoad])
  const letGo = useCallback(() => {
    for (const resolve of waiting.current.splice(0)) resolve()
  }, [])
  // A key that waits holds pastes and letters back until it is let go.
  useEffect(
    () => () => {
      letGo()
      typeAheadRef.current?.drop()
    },
    [letGo],
  )

  // Prefetch + construct the editor off the critical path once the page has
  // painted, so the first interaction is seamless. `requestLoad` (below) also
  // flips this on an early edit that beats the idle callback.
  useEffect(() => {
    const cancel = scheduleIdle(() => setShouldLoad(true))
    return cancel
  }, [])

  // Stable stub facade used until the live editor is adopted. All methods are no
  // longer consulted once `liveHandle` replaces it (getters read the buffers).
  // A consumer reads the facade through a ref it refreshes at render, so for the
  // rest of the commit that adopted the live editor it still holds the stub: an
  // effect that focuses a block then (an Outgoing links row's jump) would buffer
  // its mount where no replay reaches it, and the block would show an empty,
  // unfocused editor. Once adopted, the stub hands every call to the live editor.
  const stub = useMemo<RovingEditorHandle>(() => {
    const live = (): RovingEditorHandle | null => liveHandleRef.current
    return {
      get editor() {
        return live()?.editor ?? null
      },
      mount(blockId: string, markdown: string, opts?: MountOptions) {
        const handle = live()
        if (handle) {
          handle.mount(blockId, markdown, opts)
          return
        }
        if (pendingMountRef.current?.blockId !== blockId) {
          typeAheadRef.current?.drop()
          // A field being typed in keeps its keys. A press does not end it: it may be on the block.
          typeAheadRef.current = focusIsInUse() ? null : startTypeAhead('', () => {})
          typeAheadRef.current?.handOver()
        }
        pendingMountRef.current = { blockId, markdown, opts, asker: document.activeElement }
        requestLoad()
      },
      updateListMarker(style, ordinal) {
        // No live editor yet, so there is no decoration to paint; the read-only
        // StaticBlock shows the marker meanwhile. Once the editor goes live,
        // EditableBlock's marker effect re-fires (its `rovingEditor.editor` dep
        // flips) and pushes the marker into the real handle. No buffering here.
        live()?.updateListMarker(style, ordinal)
      },
      unmount() {
        const handle = live()
        if (handle) return handle.unmount()
        // Nothing was ever live, so no content changed. Drop any buffered mount.
        pendingMountRef.current = null
        typeAheadRef.current?.drop()
        return null
      },
      get activeBlockId() {
        const handle = live()
        return handle ? handle.activeBlockId : (pendingMountRef.current?.blockId ?? null)
      },
      getMarkdown() {
        return live()?.getMarkdown() ?? null
      },
      splitAtCaret(tableAsText) {
        return live()?.splitAtCaret(tableAsText) ?? null
      },
      get originalMarkdown() {
        const handle = live()
        return handle ? handle.originalMarkdown : (pendingMountRef.current?.markdown ?? '')
      },
      get storedMarkdown() {
        const handle = live()
        return handle ? handle.storedMarkdown : (pendingMountRef.current?.markdown ?? '')
      },
      get mountCount() {
        return live()?.mountCount ?? 0
      },
      setOnUpdate(cb: (() => void) | null) {
        const handle = live()
        if (handle) handle.setOnUpdate(cb)
        else pendingOnUpdateRef.current = cb
      },
      markCommitted(markdown: string) {
        const handle = live()
        if (handle) handle.markCommitted(markdown)
        else if (pendingMountRef.current) {
          pendingMountRef.current = { ...pendingMountRef.current, markdown }
        }
      },
      readAsTyped(untyped: string) {
        // Only Enter's caret split calls this, and the stub has no caret to split at.
        live()?.readAsTyped(untyped)
      },
    }
  }, [requestLoad])

  // Called by the host each render; we adopt only once the editor is live.
  const handleReady = useCallback(
    (handle: RovingEditorHandle, surface: EditorSurfaceComponent): void => {
      setEditorSurface((prev: EditorSurfaceComponent | null) => prev ?? surface)
      if (handle.editor == null) return // constructed but not yet live — wait
      if (liveHandleRef.current === handle) return // already adopted this instance
      // Adopt: transfer the buffered update callback, then replay the buffered
      // mount so the block content is in the live doc before paint.
      const pendingUpdate = pendingOnUpdateRef.current
      if (pendingUpdate) handle.setOnUpdate(pendingUpdate)
      pendingOnUpdateRef.current = null
      const pending = pendingMountRef.current
      if (pending) {
        if (userWentElsewhere(pending.asker)) {
          typeAheadRef.current?.drop()
          endEditOf(pending.blockId)
        } else handle.mount(pending.blockId, pending.markdown, pending.opts)
        pendingMountRef.current = null
      }
      // Now, not at the next render: the stub hands its calls on from here.
      liveHandleRef.current = handle
      setLiveHandle(handle)
      letGo()
    },
    [letGo],
  )

  const editorHost: ReactNode = shouldLoad
    ? createElement(
        Suspense,
        { fallback: null },
        // oxlint-disable-next-line react/refs -- `handleReady` is handed to a lazily-mounted child that calls it from an effect, so the `liveHandleRef` read it closes over is deferred past this render; see #4406
        createElement(LazyRovingEditorHost, { options, onReady: handleReady }),
      )
    : null

  return {
    rovingEditor: liveHandle ?? stub,
    editorHost,
    editorSurface,
    editorLoaded,
  }
}
