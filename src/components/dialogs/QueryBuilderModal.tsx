/**
 * QueryBuilderModal -- visual builder for inline query expressions.
 *
 * Simple mode has 3 query types (tag, property, backlinks) and writes the
 * older query text. Advanced mode writes the search syntax when the filter is
 * a tree of AND and OR over its tokens (`filterToQueryText`), and a `v2:`
 * payload otherwise.
 *
 * On a phone (`usePhoneLayout`) the dialog renders as a
 * bottom Sheet via `useDialogOrSheet('dialog')` — reachable from
 * the `/query` slash command on mobile too. Both paths share the same
 * controlled `open` / `onOpenChange` API.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyValueField } from '@/components/filters/forms/PropertyForm'
import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { OffersThisPage, PageRefInput } from '@/components/PageBrowser/add-filter/editors'
import {
  propertyValueKindForType,
  type ValueBearingOpKind,
} from '@/components/PageBrowser/add-filter/vocab'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogBody } from '@/components/ui/dialog'
import { Label, labelVariants } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SheetBody } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { FilterExpr, FilterPrimitive, PropertyDefinition } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import {
  encodeInlineQueryPayload,
  decodeInlineQueryPayload,
  isInlineQueryV2,
} from '@/lib/inline-query-spec'
import { logger } from '@/lib/logger'
import { formatPropertyName } from '@/lib/property-utils'
import {
  readQueryColumns,
  readQueryFilters,
  readQuerySort,
  writeQueryColumns,
  writeQueryFilters,
  writeQuerySort,
} from '@/lib/query-result-columns'
import { compileQueryText, filterToQueryText, isLegacyQueryText } from '@/lib/query-text'
import { parseQueryExpression } from '@/lib/query-utils'
import { leafOf } from '@/lib/search-query/compile-filter'
import { THIS_PAGE } from '@/lib/search-query/property-value'
import { requireActiveScope } from '@/lib/space-scope'
import {
  addGroupToTree,
  addLeafToTree,
  builderTreeToFilterExpr,
  type BuilderGroupNode,
  type BuilderNode,
  type BuilderPath,
  filterExprToBuilderTree,
  makeEmptyRoot,
  removeNodeFromTree,
  setGroupOpInTree,
  setLeafInTree,
  toggleNegateInTree,
} from '@/stores/advancedQuery'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// The nested-builder UI (and its AddFilterPopover subtree) is only needed when
// the user opens Advanced mode, so it is lazy-loaded to keep it off the entry
// chunk's critical path (bundle budget).
const FilterGroup = lazy(() =>
  import('@/components/AdvancedQuery/FilterGroup').then((m) => ({ default: m.FilterGroup })),
)

/** A task's own fields, which this query text reads under these names (`inline-query-resolve.ts`). */
const COLUMN_KEYS = ['todo_state', 'priority', 'due_date', 'scheduled_date']

/** Total number of leaf (condition) nodes in a builder tree. */
function countLeaves(node: BuilderNode): number {
  if (node.kind === 'leaf') return 1
  return node.children.reduce((sum, child) => sum + countLeaves(child), 0)
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueryBuilderModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Initial expression to populate the form (for editing existing queries). */
  initialExpression?: string
  /** Called with the generated expression string when the user saves. */
  onSave: (expression: string) => void
}

type QueryType = 'tag' | 'property' | 'backlinks'

// Shared by the roving-tabindex keyboard handler and the `.map` below so the
// arrow-key navigation order always matches the rendered radio order.
const QUERY_TYPES = ['tag', 'property', 'backlinks'] as const

/**
 * Map UI operator symbols to backend operator names.
 *
 * Each option carries both the glyph (`symbol`) — shown in the
 * trigger and as a leading affordance in the dropdown row — and a
 * translation key (`descKey`) for the human-readable description that
 * appears beside the glyph in the dropdown only. The description is
 * rendered via `<SelectItem endContent>` so it stays out of the
 * Radix auto-mirror surface that fills the trigger (see
 * `src/components/ui/select.tsx` for the contract).
 */
const OPERATOR_OPTIONS: Array<{ value: string; symbol: string; descKey: string }> = [
  { value: 'eq', symbol: '=', descKey: 'query.operator.eqDesc' },
  { value: 'neq', symbol: '\u2260', descKey: 'query.operator.neqDesc' },
  { value: 'lt', symbol: '<', descKey: 'query.operator.ltDesc' },
  { value: 'gt', symbol: '>', descKey: 'query.operator.gtDesc' },
  { value: 'lte', symbol: '\u2264', descKey: 'query.operator.lteDesc' },
  { value: 'gte', symbol: '\u2265', descKey: 'query.operator.gteDesc' },
]

const PREDICATES: Readonly<Record<string, ValueBearingOpKind>> = {
  eq: 'Eq',
  neq: 'Ne',
  lt: 'Lt',
  lte: 'Lte',
  gt: 'Gt',
  gte: 'Gte',
}

/**
 * The simple form's property query. The older text compares a user's own
 * property as text and ends a value at its first space, so a number, a date, a
 * page and a value of several words are written in the search syntax instead.
 */
function propertyExpression(
  key: string,
  operator: string,
  value: string,
  def: PropertyDefinition | undefined,
  table: boolean,
): string {
  const kind = propertyValueKindForType(def?.value_type)
  if (value === '' || COLUMN_KEYS.includes(key) || (kind === 'Text' && !/\s/.test(value))) {
    const compared = value === '' || operator === 'eq' ? '' : ` operator:${operator}`
    return `type:property key:${key}${value === '' ? '' : ` value:${value}`}${compared}`
  }
  const type = PREDICATES[operator] ?? 'Eq'
  const has: FilterExpr = leafOf({
    type: 'HasProperty',
    key,
    predicate: {
      type,
      value: kind === 'Num' ? { type: kind, value: Number(value) } : { type: kind, value },
    },
  })
  // As in the older text, a block without the property is not one with another value.
  const holds: FilterExpr[] =
    type === 'Ne' ? [leafOf({ type: 'HasProperty', key, predicate: { type: 'Exists' } })] : []
  const filter: FilterExpr = { type: 'And', children: [...holds, has] }
  return filterToQueryText(filter) ?? encodeInlineQueryPayload({ filter, table })
}

/** A property's value as the preview says it. */
function valueText(value: string, def: PropertyDefinition | undefined, t: TFunction): string {
  if (value === '') return ''
  if (def?.value_type === 'boolean') {
    return t(value === 'true' ? 'property.booleanTrue' : 'property.booleanFalse')
  }
  if (def?.value_type !== 'ref') return value
  return value === THIS_PAGE
    ? t('filters.thisPage')
    : displayPageTitle(useResolveStore.getState().resolveTitle(value))
}

/** Opens the form on its first field, not on its tabs. A phone's keyboard would cover it. */
function focusFirstField(event: Event): void {
  const dialog = event.currentTarget as HTMLElement
  const field = dialog.querySelector<HTMLElement>('[role="tabpanel"] input')
  if (!field) return
  event.preventDefault()
  field.focus()
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function QueryBuilderModal({
  open,
  onOpenChange,
  initialExpression,
  onSave,
}: QueryBuilderModalProps): React.ReactElement {
  const { t } = useTranslation()

  // ---- State ----
  // `simple` is the legacy 3-type form (emits a `type:… key:…` text query);
  // `advanced` is the nested And/Or/Not builder (emits search-syntax text, or a
  // structured `v2:` payload for a filter the text cannot say). Defaults to
  // simple; editing a `v2:` or search-syntax block switches to advanced.
  const [mode, setMode] = useState<'simple' | 'advanced'>('simple')
  const [queryType, setQueryType] = useState<QueryType>('tag')
  const [tagExpr, setTagExpr] = useState('')
  // The picked tag; an opened block's `expr:` may be the start of several names.
  const [tagId, setTagId] = useState('')
  const [propertyKey, setPropertyKey] = useState('')
  const [propertyValue, setPropertyValue] = useState('')
  const [propertyOperator, setPropertyOperator] = useState('eq')
  const [backlinkTarget, setBacklinkTarget] = useState('')
  const backlinkTitle = useResolveStore((s) =>
    backlinkTarget === THIS_PAGE
      ? t('filters.thisPage')
      : backlinkTarget
        ? displayPageTitle(s.resolveTitle(backlinkTarget))
        : '',
  )
  const propertyDef = useSpacePropertyDefs()?.get(propertyKey)
  const [showAsTable, setShowAsTable] = useState(false)
  // A search-syntax text the builder has no leaf for (free text, a day's
  // word on a property): saving the form would overwrite it, so it stays editable as text.
  const [textOnly, setTextOnly] = useState(false)

  // ---- Advanced (nested-builder) state ----
  // A LOCAL builder tree (the modal edits one block's query, so it does NOT use
  // the per-space advancedQuery store). Node ids are React-key-only and compile
  // away, so a local monotonic counter is sufficient (see `makeEmptyRoot`).
  const [builderRoot, setBuilderRoot] = useState<BuilderGroupNode>(() => makeEmptyRoot(0))
  const idRef = useRef(0)
  const nextId = (): number => {
    idRef.current += 1
    return idRef.current
  }
  const handleAddLeaf = (path: BuilderPath, primitive: FilterPrimitive): void =>
    setBuilderRoot((root) => addLeafToTree(root, path, primitive, nextId()))
  const handleSetLeaf = (path: BuilderPath, primitive: FilterPrimitive): void =>
    setBuilderRoot((root) => setLeafInTree(root, path, primitive))
  const handleAddGroup = (path: BuilderPath): void =>
    setBuilderRoot((root) => addGroupToTree(root, path, nextId()))
  const handleRemoveNode = (path: BuilderPath): void =>
    setBuilderRoot((root) => removeNodeFromTree(root, path))
  const handleSetGroupOp = (path: BuilderPath, op: 'And' | 'Or'): void =>
    setBuilderRoot((root) => setGroupOpInTree(root, path, op))
  const handleToggleNegate = (path: BuilderPath): void =>
    setBuilderRoot((root) => toggleNegateInTree(root, path))
  const advancedLeafCount = countLeaves(builderRoot)

  const spaceId = useSpaceStore((s) => s.currentSpaceId)

  // ---- Parse initial expression (for editing existing queries) ----
  useEffect(() => {
    if (!initialExpression) return
    // A structured `v2:` block opens straight into the advanced builder with its
    // tree rehydrated; a legacy text block opens the simple form as before.
    const structured = decodeInlineQueryPayload(initialExpression)
    if (structured) {
      // oxlint-disable-next-line react/set-state-in-effect -- a changed `initialExpression` rehydrates the builder form; a plain derive would discard the user's edits; the guarded adjust is out of scope; see #4407
      setMode('advanced')
      setBuilderRoot(filterExprToBuilderTree(structured.filter, nextId))
      setShowAsTable(structured.table)
      return
    }
    const parsed = parseQueryExpression(initialExpression)
    if (!isLegacyQueryText(initialExpression)) {
      let cancelled = false
      compileQueryText(
        initialExpression,
        {
          listTags: async () =>
            spaceId === null
              ? []
              : unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId))),
          findPage: async (title) =>
            spaceId === null
              ? null
              : unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId))).page_id,
        },
        // `this-page` and `this-week` stay the words they are.
        THIS_PAGE,
        null,
      )
        .then((compiled) => {
          if (cancelled) return
          if (compiled.ok && !compiled.textOnly) {
            setMode('advanced')
            setBuilderRoot(filterExprToBuilderTree(compiled.filter, nextId))
          } else {
            // No problem at all is a text with no filter word: the empty form.
            setTextOnly(compiled.ok || compiled.problems.length > 0)
          }
          setShowAsTable(parsed.params['table'] === 'true')
        })
        .catch((err) => {
          logger.warn('QueryBuilderModal', 'failed to read the query text', undefined, err)
          if (!cancelled) setTextOnly(true)
        })
      return () => {
        cancelled = true
      }
    }
    if (parsed.type === 'tag') {
      setQueryType('tag')
      setTagExpr(parsed.params['expr'] ?? '')
    } else if (parsed.type === 'property') {
      setQueryType('property')
      setPropertyKey(parsed.params['key'] ?? '')
      setPropertyValue(parsed.params['value'] ?? '')
      setPropertyOperator(parsed.params['operator'] ?? 'eq')
    } else if (parsed.type === 'backlinks') {
      setQueryType('backlinks')
      setBacklinkTarget(parsed.params['target'] ?? '')
    }
    setShowAsTable(parsed.params['table'] === 'true')
    return undefined
  }, [initialExpression, spaceId])

  // ---- Expression generation ----
  const filterExpression = useMemo(() => {
    // An empty tree (no leaves) is not a meaningful saved query, so it is
    // treated as invalid (empty string) — same gate as the simple form's empty
    // inputs.
    if (mode === 'advanced') {
      if (advancedLeafCount === 0) return ''
      const filter = builderTreeToFilterExpr(builderRoot)
      const text = filterToQueryText(filter)
      if (text === null) return encodeInlineQueryPayload({ filter, table: showAsTable })
      return showAsTable ? `${text} table:true` : text
    }
    let expr = ''
    if (queryType === 'tag') {
      if (!tagExpr) return ''
      // By name, the older text lists what is tagged `article` for `art` too; the
      // expression of an opened block keeps that reading until a tag is picked.
      expr = tagId ? `#[${tagId}]` : `type:tag expr:${tagExpr}`
    } else if (queryType === 'property') {
      if (!propertyKey.trim()) return ''
      expr = propertyExpression(
        propertyKey.trim(),
        propertyOperator,
        propertyValue.trim(),
        propertyDef,
        showAsTable,
      )
    } else if (queryType === 'backlinks') {
      if (!backlinkTarget) return ''
      expr = `type:backlinks target:${backlinkTarget}`
    }
    if (showAsTable && !isInlineQueryV2(expr)) expr += ' table:true'
    return expr
  }, [
    mode,
    advancedLeafCount,
    builderRoot,
    queryType,
    tagExpr,
    tagId,
    propertyKey,
    propertyValue,
    propertyOperator,
    propertyDef,
    backlinkTarget,
    showAsTable,
  ])
  // The builder edits the filter; a table's columns, sort and filters ride along.
  const expression = useMemo(() => {
    if (!filterExpression || !showAsTable || !initialExpression) return filterExpression
    return writeQueryFilters(
      writeQuerySort(
        writeQueryColumns(filterExpression, readQueryColumns(initialExpression)),
        readQuerySort(initialExpression),
      ),
      readQueryFilters(initialExpression),
    )
  }, [filterExpression, showAsTable, initialExpression])

  // ---- Plain-English readable summary ----
  // Mirrors `expression`'s empty-form gate, so the preview goes with it.
  const humanReadable = useMemo(() => {
    if (mode !== 'simple') return ''
    if (queryType === 'tag') {
      if (!tagExpr) return ''
      return t('queryBuilder.readable.tag', { expr: tagExpr })
    }
    if (queryType === 'property') {
      if (!propertyKey) return ''
      const k = formatPropertyName(propertyKey, t)
      const v = valueText(propertyValue.trim(), propertyDef, t)
      if (!v) return t('queryBuilder.readable.propertyKeyOnly', { key: k })
      const opLabel = t(`queryBuilder.readable.op.${propertyOperator}`)
      return t('queryBuilder.readable.propertyKeyValue', { key: k, op: opLabel, value: v })
    }
    if (queryType === 'backlinks') {
      if (!backlinkTarget) return ''
      return t('queryBuilder.readable.backlinks', { target: backlinkTitle })
    }
    return ''
  }, [
    mode,
    queryType,
    tagExpr,
    propertyKey,
    propertyValue,
    propertyOperator,
    propertyDef,
    backlinkTarget,
    backlinkTitle,
    t,
  ])

  const isValid = expression !== '' && !textOnly
  const isEditing = !!initialExpression

  const handleSave = () => {
    if (!isValid) return
    onSave(expression)
  }

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description, Footer } = parts
  // Mobile bottom-sheet path uses the Sheet body primitive so
  // padding/scroll behaviour comes from the Sheet scaffolding rather than
  // Dialog's — matches QuickCaptureDialog / BugReportDialog.
  const Body = parts.isMobile ? SheetBody : DialogBody

  return (
    <Root open={open} onOpenChange={onOpenChange}>
      <Content onOpenAutoFocus={parts.isMobile ? undefined : focusFirstField}>
        <Header>
          <Title>{t('queryBuilder.title')}</Title>
          <Description>{t('queryBuilder.description')}</Description>
        </Header>

        <Body>
          <OffersThisPage value>
            {textOnly ? (
              <p className="text-sm text-muted-foreground">{t('queryBuilder.textOnly')}</p>
            ) : (
              <>
                {/* ---- Mode toggle (Simple text form vs. nested And/Or/Not builder) ---- */}
                <Tabs
                  value={mode}
                  onValueChange={(next) => setMode(next === 'advanced' ? 'advanced' : 'simple')}
                >
                  <TabsList aria-label={t('queryBuilder.mode.label')}>
                    {(['simple', 'advanced'] as const).map((m) => (
                      <TabsTrigger key={m} value={m}>
                        {t(`queryBuilder.mode.${m}`)}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <TabsContent value="simple" className="mt-4 space-y-4">
                    {/* ---- Query Type Selector ---- */}
                    <ToggleGroup
                      type="single"
                      aria-label={t('queryBuilder.typeLabel')}
                      value={queryType}
                      onValueChange={(next) => {
                        // Pressing the checked segment again reports '', which matches none.
                        const type = QUERY_TYPES.find((q) => q === next)
                        if (type) setQueryType(type)
                      }}
                    >
                      {QUERY_TYPES.map((type) => (
                        <ToggleGroupItem key={type} value={type}>
                          {t(`queryBuilder.type.${type}`)}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>

                    {/* ---- Tag Query Form ---- */}
                    {queryType === 'tag' && (
                      <fieldset className="space-y-2">
                        <legend className={labelVariants()}>{t('queryBuilder.type.tag')}</legend>
                        <div className="rounded-md border">
                          <TagSearchList
                            autoFocus={false}
                            isSelected={(tag) => tag.name === tagExpr}
                            onSelect={(tag) => {
                              setTagExpr(tag.name)
                              setTagId(tag.tag_id)
                            }}
                          />
                        </div>
                      </fieldset>
                    )}

                    {/* ---- Property Query Form ---- */}
                    {queryType === 'property' && (
                      <div className="space-y-2">
                        <Label htmlFor="qb-prop-key">{t('queryBuilder.propertyKey')}</Label>
                        <PropertyKeySelect
                          id="qb-prop-key"
                          size="default"
                          extraKeys={COLUMN_KEYS}
                          value={propertyKey}
                          onChange={(key) => {
                            setPropertyKey(key)
                            // A value of one property is none of another's.
                            if (key !== propertyKey) setPropertyValue('')
                          }}
                        />

                        <Label htmlFor="qb-prop-operator">
                          {t('queryBuilder.propertyOperator')}
                        </Label>
                        <Select value={propertyOperator} onValueChange={setPropertyOperator}>
                          <SelectTrigger
                            id="qb-prop-operator"
                            aria-label={t('queryBuilder.propertyOperator')}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {OPERATOR_OPTIONS.map((op) => (
                              <SelectItem
                                key={op.value}
                                value={op.value}
                                endContent={
                                  <span className="ml-2 text-muted-foreground">
                                    {t(op.descKey)}
                                  </span>
                                }
                              >
                                {op.symbol}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Label htmlFor="qb-prop-value">{t('queryBuilder.propertyValue')}</Label>
                        <PropertyValueField
                          id="qb-prop-value"
                          def={propertyDef}
                          value={propertyValue}
                          onChange={setPropertyValue}
                        />
                      </div>
                    )}

                    {/* ---- Backlinks Query Form ---- */}
                    {queryType === 'backlinks' && (
                      <fieldset className="space-y-2">
                        <legend className={labelVariants()}>
                          {t('queryBuilder.backlinkTarget')}
                        </legend>
                        <PageRefInput value={backlinkTarget} onChange={setBacklinkTarget} />
                      </fieldset>
                    )}
                  </TabsContent>

                  {/* ---- Advanced (nested And/Or/Not) builder ---- */}
                  <TabsContent value="advanced" className="mt-4 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      {t('queryBuilder.advanced.hint')}
                    </p>
                    <Suspense fallback={<div className="text-xs text-muted-foreground">…</div>}>
                      <FilterGroup
                        node={builderRoot}
                        path={[]}
                        depth={0}
                        onAddLeaf={handleAddLeaf}
                        onSetLeaf={handleSetLeaf}
                        onAddGroup={handleAddGroup}
                        onRemoveNode={handleRemoveNode}
                        onSetGroupOp={handleSetGroupOp}
                        onToggleNegate={handleToggleNegate}
                      />
                    </Suspense>
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="advanced-filter-count"
                    >
                      {advancedLeafCount === 0
                        ? t('queryBuilder.advanced.empty')
                        : t('queryBuilder.advanced.filterCount', { count: advancedLeafCount })}
                    </p>
                  </TabsContent>
                </Tabs>

                {/* ---- Display Options ---- */}
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="qb-show-table"
                    aria-label={t('queryBuilder.showAsTable')}
                    checked={showAsTable}
                    onCheckedChange={(next) => setShowAsTable(next === true)}
                  />
                  <Label htmlFor="qb-show-table" muted={false}>
                    {t('queryBuilder.showAsTable')}
                  </Label>
                </div>
              </>
            )}

            {mode === 'advanced' && isInlineQueryV2(expression) && (
              <p className="text-xs text-muted-foreground">{t('queryBuilder.advanced.notText')}</p>
            )}

            {!textOnly && humanReadable && (
              <div className="space-y-1">
                <Label>{t('queryBuilder.preview')}</Label>
                <p className="text-xs text-muted-foreground" data-testid="readable-preview">
                  {humanReadable}
                </p>
                {showAsTable && (
                  <p className="text-xs text-muted-foreground">
                    {t('queryBuilder.readable.table')}
                  </p>
                )}
              </div>
            )}
          </OffersThisPage>
        </Body>

        {/* ---- Footer ---- */}
        <Footer>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('queryBuilder.cancelButton')}
          </Button>
          <Button disabled={!isValid} onClick={handleSave}>
            {isEditing ? t('queryBuilder.updateButton') : t('queryBuilder.insertButton')}
          </Button>
        </Footer>
      </Content>
    </Root>
  )
}
