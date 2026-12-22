/**
 * Shared type-only surface for the lazy-loaded TipTap editor.
 *
 * `EditorSurfaceProps`/`EditorSurfaceComponent` describe the shape of the
 * component published on `EditorSurfaceContext` once the editor-runtime
 * chunk has loaded. They live here (rather than alongside the context
 * itself in `@/components/editor/editor-surface-context`) so that
 * `useLazyRovingEditor` — a `hooks/`-tier module — can depend on the type
 * without importing from `components/`, which the lib-layering guard
 * forbids. `src/types/` is out of that guard's scope by
 * design: it is erased at compile time, so importing it never inverts a
 * runtime dependency.
 */

import type { ComponentType } from 'react'

export interface EditorSurfaceProps {
  /** The live TipTap `Editor` instance for the focused block (never null here). */
  editor: unknown
  blockId: string
  /** The id the text takes, which the row's controls are named by. */
  textId?: string | undefined
  currentPriority: string | null
  /** Whether a file drag is currently hovering the block (renders the drop hint). */
  isDragOver: boolean
  /** Focus left the view's formatting toolbar, which renders outside the block, for `related`. */
  onToolbarBlur: (related: Element | null) => void
  /** The toolbar's option of that name (`buildToolbarItems`). */
  blockCommands?: boolean | undefined
}

export type EditorSurfaceComponent = ComponentType<EditorSurfaceProps>
