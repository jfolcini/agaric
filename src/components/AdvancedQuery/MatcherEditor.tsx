/**
 * MatcherEditor — the nested mini-builder for the filters another block has to
 * pass: `HasParentMatching` (the parent) and `Related` (what a `Relation` leads to).
 *
 * Their value is itself a nested `FilterExpr`. Rather than invent a
 * second filter UI, this editor REUSES the recursive {@link FilterGroup} builder
 * as a self-contained sub-builder: a local `BuilderGroupNode` held in React
 * state (with its own monotonic id counter, independent of the global
 * `nextAddId`), driven by the same pure tree-edit helpers the per-space store
 * actions use. *Add* compiles the local tree to a wire `FilterExpr` via
 * `builderTreeToFilterExpr` and hands it back so the parent popover can emit
 * the leaf around it.
 *
 * Because the embedded sub-builder carries its own `AddFilterPopover` (which
 * offers the full advanced vocabulary, these filters again included), a
 * matcher can nest arbitrarily — the engine bounds the recursion via
 * `FilterExpr::MAX_DEPTH`.
 *
 * Import-cycle note: this editor does NOT import `FilterGroup` directly. Doing so
 * would close the cycle `FilterGroup → AddFilterPopover → MatcherEditor
 * → FilterGroup` (the `import-cycles` guard counts static AND dynamic edges).
 * Instead the recursive sub-builder is supplied via the `renderBuilder` render
 * prop — `FilterGroup` injects a closure that renders itself, so the recursion
 * happens at runtime, not through an import edge.
 */

import type React from 'react'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import type { FilterExpr, FilterPrimitive } from '@/lib/bindings'
import {
  addGroupToTree,
  addLeafToTree,
  type BuilderGroupNode,
  type BuilderPath,
  builderTreeToFilterExpr,
  filterExprToBuilderTree,
  makeEmptyRoot,
  removeNodeFromTree,
  setGroupOpInTree,
  setLeafInTree,
  toggleNegateInTree,
} from '@/stores/advancedQuery'

/**
 * The props the injected sub-builder closure is called with — the exact subset of
 * `FilterGroupProps` this editor drives. Kept structural (not an import of
 * `FilterGroup`'s prop type) so this module has no edge into `FilterGroup.tsx`.
 */
export interface MatcherBuilderProps {
  node: BuilderGroupNode
  path: BuilderPath
  depth: number
  onAddLeaf: (path: BuilderPath, primitive: FilterPrimitive) => void
  onSetLeaf: (path: BuilderPath, primitive: FilterPrimitive) => void
  onAddGroup: (path: BuilderPath) => void
  onRemoveNode: (path: BuilderPath) => void
  onSetGroupOp: (path: BuilderPath, op: 'And' | 'Or') => void
  onToggleNegate: (path: BuilderPath) => void
}

export interface MatcherEditorProps {
  /** The matcher to change; none to make one. */
  initial?: FilterExpr | undefined
  /** *Add*: hands back the compiled matcher so the parent emits the leaf. */
  onApply: (matcher: FilterExpr) => void
  /**
   * Renders the recursive sub-builder. Injected by `FilterGroup` (a closure that
   * renders `FilterGroup` itself) so this editor never imports `FilterGroup` —
   * breaking the import cycle while keeping the nested-builder UX identical.
   */
  renderBuilder: (props: MatcherBuilderProps) => React.ReactNode
}

export function MatcherEditor({
  initial,
  onApply,
  renderBuilder,
}: MatcherEditorProps): React.ReactElement {
  const { t } = useTranslation()
  // Local, self-contained matcher tree, and its own id counter: a node's id
  // only needs to be unique within it, and compiles away.
  const [{ root, issued }] = useState(() => {
    let id = 0
    return {
      root: initial ? filterExprToBuilderTree(initial, () => ++id) : makeEmptyRoot(0),
      issued: id,
    }
  })
  const [tree, setTree] = useState<BuilderGroupNode>(root)
  const nextId = useRef(issued)

  const handleAddLeaf = useCallback((path: BuilderPath, primitive: FilterPrimitive) => {
    nextId.current += 1
    setTree((prev) => addLeafToTree(prev, path, primitive, nextId.current))
  }, [])
  const handleSetLeaf = useCallback((path: BuilderPath, primitive: FilterPrimitive) => {
    setTree((prev) => setLeafInTree(prev, path, primitive))
  }, [])
  const handleAddGroup = useCallback((path: BuilderPath) => {
    nextId.current += 1
    setTree((prev) => addGroupToTree(prev, path, nextId.current))
  }, [])
  const handleRemoveNode = useCallback((path: BuilderPath) => {
    setTree((prev) => removeNodeFromTree(prev, path))
  }, [])
  const handleSetGroupOp = useCallback((path: BuilderPath, op: 'And' | 'Or') => {
    setTree((prev) => setGroupOpInTree(prev, path, op))
  }, [])
  const handleToggleNegate = useCallback((path: BuilderPath) => {
    setTree((prev) => toggleNegateInTree(prev, path))
  }, [])

  // An empty `And` passes every block, which nobody means by adding this filter.
  const canApply = tree.children.length > 0

  const handleApply = useCallback(() => {
    if (tree.children.length === 0) return
    onApply(builderTreeToFilterExpr(tree))
  }, [tree, onApply])

  // `renderBuilder` (the recursive render-prop below) is invoked
  // synchronously during THIS render and receives `handleAddLeaf`/
  // `handleAddGroup`, callbacks that mutate `nextId` (a ref). oxlint's
  // react(refs) rule can't see through the render-prop boundary to prove
  // `renderBuilder` never calls them synchronously (it never does in
  // practice — they're event handlers), so it conservatively flags the ref
  // as reachable from render.
  // Suppressed at the call site rather than restructured: `nextId` is a
  // monotonic id counter and there is no non-ref way to keep one across
  // renders without triggering a re-render on every id mint.
  return (
    <div className="flex flex-col gap-2" data-testid="matcher-editor">
      {/* oxlint-disable-next-line react/refs -- `renderBuilder` receives `handleAddLeaf`/`handleAddGroup`, event handlers that mint ids from a ref; oxlint cannot prove the render prop never calls them synchronously — see the note above and #4406 */}
      {renderBuilder({
        node: tree,
        path: [],
        depth: 0,
        onAddLeaf: handleAddLeaf,
        onSetLeaf: handleSetLeaf,
        onAddGroup: handleAddGroup,
        onRemoveNode: handleRemoveNode,
        onSetGroupOp: handleSetGroupOp,
        onToggleNegate: handleToggleNegate,
      })}
      {!canApply && (
        <span className="px-1 text-xs text-muted-foreground" data-testid="matcher-empty-hint">
          {t('pageBrowser.filter.matcherEmpty')}
        </span>
      )}
      <Button
        type="button"
        size="sm"
        className="self-end"
        onClick={handleApply}
        disabled={!canApply}
      >
        {t(initial ? 'action.save' : 'filters.add')}
      </Button>
    </div>
  )
}
