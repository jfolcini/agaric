/**
 * FilterGroup — the recursive nested-boolean filter builder.
 *
 * Renders one `BuilderGroupNode` from the advanced-query store: an And/Or
 * combinator toggle ("All" / "Any"), a NOT toggle, its ordered children (filter
 * leaves rendered as removable {@link FilterPill} chips, sub-groups rendered by
 * recursing into this same component), and the add affordances — "Add filter"
 * (reusing the shared {@link AddFilterPopover}) and "Add group". Each child carries
 * a per-child remove control and nested groups indent visually.
 *
 * The component is a thin, controlled view over the store: every edit dispatches
 * a store action keyed by the node's {@link BuilderPath} (a list of child indices
 * from the root). The compiled wire shape is produced by
 * `builderTreeToFilterExpr` in the store and fed to `useAdvancedQuery` by the
 * parent view — this component never touches the engine.
 */

import { FolderPlus } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { MatcherEditor } from '@/components/AdvancedQuery/MatcherEditor'
import { builderLeafLabel } from '@/components/AdvancedQuery/query-summary'
import {
  AddFilterPopover,
  type AddFilterPopoverProps,
  EditFilterPopover,
} from '@/components/PageBrowser/AddFilterPopover'
import { Button } from '@/components/ui/button'
import { FilterPill } from '@/components/ui/filter-pill'
import { InfoPopover } from '@/components/ui/info-popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { FilterPrimitive } from '@/lib/bindings'
import { cn } from '@/lib/utils'
import type {
  BuilderGroupNode,
  BuilderLeafNode,
  BuilderNode,
  BuilderPath,
} from '@/stores/advancedQuery'
import { useResolveStore } from '@/stores/resolve'

/** Append `index` to `path` (a child address relative to a parent path). */
function childPath(path: BuilderPath, index: number): BuilderPath {
  return [...path, index]
}

export interface FilterGroupCallbacks {
  /** Append a leaf primitive as a child of the group at `path`. */
  onAddLeaf: (path: BuilderPath, primitive: FilterPrimitive) => void
  /** Put a primitive in the place of the leaf at `path`. */
  onSetLeaf: (path: BuilderPath, primitive: FilterPrimitive) => void
  /** Append a fresh empty sub-group as a child of the group at `path`. */
  onAddGroup: (path: BuilderPath) => void
  /** Remove the node at `path` (never called for the root). */
  onRemoveNode: (path: BuilderPath) => void
  /** Set the And/Or combinator of the group at `path`. */
  onSetGroupOp: (path: BuilderPath, op: 'And' | 'Or') => void
  /** Flip the `negated` flag of the node at `path`. */
  onToggleNegate: (path: BuilderPath) => void
}

interface FilterGroupProps extends FilterGroupCallbacks {
  /** The group node to render. */
  node: BuilderGroupNode
  /** This node's path from the root (the root group is `[]`). */
  path: BuilderPath
  /** Nesting depth (0 = root). Drives the visual indent and the root affordances. */
  depth: number
}

/** The And/Or "All"/"Any" segmented toggle for a group's combinator. */
function OpToggle({
  op,
  onSetGroupOp,
  path,
}: {
  op: 'And' | 'Or'
  onSetGroupOp: (path: BuilderPath, op: 'And' | 'Or') => void
  path: BuilderPath
}): React.ReactElement {
  const { t } = useTranslation()
  const options = [
    {
      value: 'And',
      label: t('advancedQuery.builder.op.and'),
      help: t('advancedQuery.builder.op.andTitle'),
    },
    {
      value: 'Or',
      label: t('advancedQuery.builder.op.or'),
      help: t('advancedQuery.builder.op.orTitle'),
    },
  ] as const
  return (
    <>
      <ToggleGroup
        type="single"
        value={op}
        onValueChange={(value) => {
          // Radix reports re-clicking the active segment as '' (deselect); a group
          // always has a combinator, so only And / Or are forwarded.
          if (value === 'And' || value === 'Or') onSetGroupOp(path, value)
        }}
        aria-label={t('advancedQuery.builder.opLabel')}
      >
        {options.map(({ value, label }) => (
          <ToggleGroupItem key={value} value={value} aria-label={label}>
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <InfoPopover
        variant="icon"
        ariaLabel={t('advancedQuery.builder.opInfoLabel')}
        content={
          <dl className="space-y-1">
            {options.map(({ value, label, help }) => (
              <div key={value}>
                <dt className="inline font-medium">{label}: </dt>
                <dd className="inline">{help}</dd>
              </div>
            ))}
          </dl>
        }
      />
    </>
  )
}

// The matcher editor, with FilterGroup itself as its recursive sub-builder.
// `AddFilterPopover` imports neither the editor nor FilterGroup (either edge
// would re-form an import cycle via advancedQuery.ts / PageBrowserFilterRow.tsx);
// the recursion happens through these render-prop closures at runtime.
const renderMatcherEditor: AddFilterPopoverProps['renderMatcherEditor'] = (editorProps) => (
  <MatcherEditor
    {...editorProps}
    renderBuilder={(builderProps) => <FilterGroup {...builderProps} />}
  />
)

/** A single leaf chip, whose press changes it, with its NOT toggle and remove control. */
function LeafChip({
  node,
  path,
  onSetLeaf,
  onRemoveNode,
  onToggleNegate,
}: {
  node: BuilderLeafNode
  path: BuilderPath
  onSetLeaf: FilterGroupCallbacks['onSetLeaf']
  onRemoveNode: (path: BuilderPath) => void
  onToggleNegate: (path: BuilderPath) => void
}): React.ReactElement {
  const { t } = useTranslation()
  // Tag and link chips store an id; the label shows the title it
  // resolves to. Selected as a string, so the pill follows a title that changes
  // or arrives after it mounts.
  const label = useResolveStore((s) => builderLeafLabel(node.primitive, t, s.resolveTitle))
  const kind = t('advancedQuery.builder.kindLeaf')
  return (
    <li className="inline-flex items-center gap-1" data-testid="filter-group-leaf">
      <NegateToggle negated={node.negated} onClick={() => onToggleNegate(path)} />
      <EditFilterPopover
        sheetTitle={label}
        filter={node.primitive}
        onChange={(primitive) => onSetLeaf(path, primitive)}
        renderMatcherEditor={renderMatcherEditor}
      >
        <FilterPill
          label={label}
          onRemove={() => onRemoveNode(path)}
          removeAriaLabel={t('advancedQuery.builder.removeNode', { kind })}
          groupAriaLabel={label}
        />
      </EditFilterPopover>
    </li>
  )
}

/** The NOT toggle shared by leaves and groups. */
function NegateToggle({
  negated,
  onClick,
}: {
  negated: boolean
  onClick: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    // The height of the All / Any segments beside it: 32 px, 36 px on a coarse pointer.
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={negated}
      aria-label={t('advancedQuery.builder.negate')}
      onClick={onClick}
      className={cn('px-2 text-xs font-semibold uppercase', !negated && 'text-muted-foreground')}
    >
      {t('advancedQuery.builder.negate')}
    </Button>
  )
}

export function FilterGroup({
  node,
  path,
  depth,
  onAddLeaf,
  onSetLeaf,
  onAddGroup,
  onRemoveNode,
  onSetGroupOp,
  onToggleNegate,
}: FilterGroupProps): React.ReactElement {
  const { t } = useTranslation()
  const isRoot = depth === 0
  const kind = t('advancedQuery.builder.kindGroup')
  // *All*, *Any* and NOT say nothing about fewer than two conditions, unless they are set.
  const joins = !isRoot || node.children.length > 1 || node.op === 'Or' || node.negated

  return (
    <fieldset
      className={cn(
        // `min-w-0` resets the fieldset's UA `min-inline-size: min-content`.
        'filter-group flex min-w-0 flex-col gap-2 rounded-md border p-2',
        depth > 0 && 'ml-3 bg-muted/30',
      )}
      data-testid="filter-group"
      data-depth={depth}
      aria-label={
        isRoot ? t('advancedQuery.builder.rootLabel') : t('advancedQuery.builder.groupLabel')
      }
    >
      {/* Group header — combinator + NOT (+ remove for non-root). */}
      {joins && (
        <div className="flex flex-wrap items-center gap-2">
          <NegateToggle negated={node.negated} onClick={() => onToggleNegate(path)} />
          <InfoPopover
            variant="icon"
            ariaLabel={t('advancedQuery.builder.negateInfoLabel')}
            content={t('advancedQuery.builder.negateHelp')}
          />
          <OpToggle op={node.op} onSetGroupOp={onSetGroupOp} path={path} />
          {!isRoot && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onRemoveNode(path)}
              aria-label={t('advancedQuery.builder.removeNode', { kind })}
            >
              {t('advancedQuery.builder.removeNode', { kind })}
            </Button>
          )}
        </div>
      )}

      {/* Children — leaves and nested groups, intermixed in order. */}
      {node.children.length === 0 ? (
        // What the whole query then lists is said beside the form.
        path.length > 0 && (
          <p className="px-1 text-xs text-muted-foreground" data-testid="filter-group-empty">
            {t('advancedQuery.builder.emptyGroup')}
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-2 list-none m-0 p-0">
          {node.children.map((child: BuilderNode, index) => {
            const cp = childPath(path, index)
            if (child.kind === 'leaf') {
              return (
                <LeafChip
                  key={child.id}
                  node={child}
                  path={cp}
                  onSetLeaf={onSetLeaf}
                  onRemoveNode={onRemoveNode}
                  onToggleNegate={onToggleNegate}
                />
              )
            }
            return (
              <li key={child.id} className="contents">
                <FilterGroup
                  node={child}
                  path={cp}
                  depth={depth + 1}
                  onAddLeaf={onAddLeaf}
                  onSetLeaf={onSetLeaf}
                  onAddGroup={onAddGroup}
                  onRemoveNode={onRemoveNode}
                  onSetGroupOp={onSetGroupOp}
                  onToggleNegate={onToggleNegate}
                />
              </li>
            )
          })}
        </ul>
      )}

      {/* Add affordances. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <AddFilterPopover
          onAddFilter={(primitive) => onAddLeaf(path, primitive)}
          hidePagesFacets
          showAdvancedFacets
          renderMatcherEditor={renderMatcherEditor}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => onAddGroup(path)}
          aria-label={t('advancedQuery.builder.addGroup')}
        >
          <FolderPlus className="h-3 w-3" aria-hidden="true" />
          {t('advancedQuery.builder.addGroup')}
        </Button>
      </div>
    </fieldset>
  )
}
