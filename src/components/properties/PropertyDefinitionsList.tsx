/**
 * PropertyDefinitionsList -- CRUD for one space's property definitions.
 *
 * A space selector (definitions are per space; it starts on the
 * active space), search/filter, create form, list rendering, delete
 * confirmation, editing and renaming a select's options, renaming a key,
 * merging it into another, changing its type, and copying a definition to
 * another space. A
 * built-in definition shows a lock and offers no action; the built-in ones are
 * folded under the space's own, except in the results of a search.
 */

import { skipToken, useQuery } from '@tanstack/react-query'
import { ChevronRight, Lock, Plus, Search, Settings2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { PropertyDefinitionSheet } from '@/components/properties/PropertyDefinitionSheet'
import { UnfitPropertyValues } from '@/components/properties/UnfitPropertyValues'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldError } from '@/components/ui/field-error'
import { InfoPopover } from '@/components/ui/info-popover'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ListItem, listCardVariants } from '@/components/ui/list-item'
import { SearchInput } from '@/components/ui/search-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { isValidation, unwrap } from '@/lib/app-error'
import type { PropertyDefinition, PropertyUsage } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import { foldPropertyKey, isInlinePropertyKey, typedPropertyKey } from '@/lib/inline-property-parse'
import { shortcutText } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { PROPERTY_DEFS_QUERY_ROOT } from '@/lib/property-caches'
import {
  formatPropertyName,
  matchesPropertyName,
  propertyDescription,
  selectOptionsJson,
  VALUE_TYPES,
  valueTypeLabel,
  valueTypeName,
} from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useSpaceStore } from '@/stores/space'

/** The space marker every space block carries is app bookkeeping. */
const SPACE_MARKER_KEY = 'is_space'

export function PropertyDefinitionsList(): React.ReactElement {
  const { t } = useTranslation()
  const activeSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaces = useSpaceStore((s) => s.availableSpaces)
  // The space whose definitions are shown: the one picked, else the active one.
  const [pickedSpaceId, setPickedSpaceId] = useState<string | null>(null)
  const spaceId = pickedSpaceId ?? activeSpaceId
  // A load answered after the space changed again must not show the old list.
  const loadSeq = useRef(0)
  const [definitions, setDefinitions] = useState<PropertyDefinition[]>([])
  const [loading, setLoading] = useState(true)
  // Settled failure vs genuinely-empty vocabulary.
  const [loadError, setLoadError] = useState(false)
  const [searchFilter, setSearchFilter] = useState('')
  const [builtinsOpen, setBuiltinsOpen] = useState<boolean | null>(null)
  // Live blocks holding a value and the values that don't fit, per key; null while loading or
  // after a failure, which show no count. Under the definitions' root, so an Undo pressed after
  // this list was left and reopened reaches it through `invalidatePropertyCaches`.
  const { data: usage = null } = useQuery(
    {
      queryKey: [PROPERTY_DEFS_QUERY_ROOT, 'usage', spaceId],
      queryFn: spaceId === null ? skipToken : () => loadUsage(spaceId),
      // A write in the editor invalidates nothing here: opening the list reads the counts again.
      refetchOnMount: 'always',
    },
    queryClient,
  )
  const refreshUsage = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: [PROPERTY_DEFS_QUERY_ROOT, 'usage'] }),
    [],
  )

  // Create form state
  const [newKey, setNewKey] = useState('')
  const [newType, setNewType] = useState<string>('text')
  const [newOptions, setNewOptions] = useState('')
  const newOptionsJson = newType === 'select' ? selectOptionsJson(newOptions) : null
  // A boolean never holds a list.
  const [newSeveral, setNewSeveral] = useState(false)
  const newMultiple = newSeveral && newType !== 'boolean'
  const severalId = useId()
  const [isCreating, setIsCreating] = useState(false)

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)

  const loadDefinitions = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoading(true)
    setLoadError(false)
    try {
      // `listPropertyDefs` is paginated. The settings panel is
      // single-page-by-design — it surfaces the built-ins plus the space's
      // definitions, which fit well under one page; we destructure `.items`
      // and ignore the cursor.
      const defs =
        spaceId === null ? [] : unwrap(await commands.listPropertyDefs(spaceId, null, null)).items
      if (seq !== loadSeq.current) return
      setDefinitions(defs)
    } catch (error) {
      if (seq !== loadSeq.current) return
      // The list's inline alert is the user's one report.
      setLoadError(true)
      logger.error(
        'PropertyDefinitionsList',
        'failed to load property definitions',
        { spaceId },
        error,
      )
    }
    setLoading(false)
  }, [spaceId])

  // What an Undo changed, read again: both loads report their own failure.
  const reload = useCallback(() => {
    void loadDefinitions()
    refreshUsage()
  }, [loadDefinitions, refreshUsage])

  useEffect(() => {
    // `loadDefinitions` reports its own failure inline; never rejects.
    // oxlint-disable-next-line react/set-state-in-effect -- kicks off the `list_property_defs` IPC load; `loadDefinitions` sets loading/error state around that await, which no render-time derivation can replace; see #4407
    void loadDefinitions()
  }, [loadDefinitions])

  const handleCreate = useCallback(async () => {
    const key = typedPropertyKey(newKey)
    if (!key || spaceId === null) return
    setIsCreating(true)
    try {
      const def = unwrap(
        await commands.createPropertyDef(
          spaceId,
          key,
          newType,
          newOptionsJson,
          newMultiple ? true : null,
          null,
        ),
      )
      setDefinitions((prev) => [...prev, def])
      setNewKey('')
      setNewType('text')
      setNewOptions('')
      setNewSeveral(false)
      notifyDefinitionWrite(t('propertiesView.created'), def.op_refs, reload)
      refreshUsage()
    } catch (error) {
      // See loadDefinitions above — unified error reporting, but this one
      // keeps the backend's REASON. `create_property_def` refuses to
      // declare a type over a key whose existing values contradict it, and
      // the refusal names the key, how many values are in the way and what
      // shape they hold. This is the entry point the issue calls "the direct
      // one" — type `year`, pick `number`, done — and the offending values
      // are anywhere in the space, so they are usually nowhere near this
      // screen. A bare
      // "Failed to create property definition" gives the user nothing to act
      // on. Non-validation kinds still fall back to the localized message.
      reportIpcErrorWithReason('PropertyDefinitionsList', 'property.errorCreate', error, t, { key })
    }
    setIsCreating(false)
  }, [spaceId, newKey, newType, newOptionsJson, newMultiple, t, refreshUsage, reload])

  const handleDelete = useCallback(
    async (key: string) => {
      if (spaceId === null) return
      try {
        const { op_refs } = unwrap(await commands.deletePropertyDef(spaceId, key))
        setDefinitions((prev) => prev.filter((d) => d.key !== key))
        setDeleteTarget(null)
        notifyDefinitionWrite(t('propertiesView.deleted'), op_refs, reload)
        refreshUsage()
      } catch (error) {
        // The backend refuses a definition a block still uses, with a count that takes in
        // trashed blocks; the badge's does not, so beside a badge the refusal says why they differ.
        if (isValidation(error) && usage?.has(key)) {
          logger.error(
            'PropertyDefinitionsList',
            'property.errorDelete (IPC error)',
            { key },
            error,
          )
          notify.error(
            t('propertiesView.deleteRefusedInUse', { reason: formatErrorForDisplay(error) }),
          )
        } else {
          reportIpcErrorWithReason('PropertyDefinitionsList', 'property.errorDelete', error, t, {
            key,
          })
        }
      }
    },
    [spaceId, t, refreshUsage, usage, reload],
  )

  const handleConfirmDelete = useCallback(() => {
    if (deleteTarget) {
      // `handleDelete` reports its own failure; never rejects.
      void handleDelete(deleteTarget)
    }
  }, [deleteTarget, handleDelete])

  const typedKey = typedPropertyKey(newKey)
  const typedFold = foldPropertyKey(typedKey)
  const keyError = definitions.some((d) => foldPropertyKey(d.key) === typedFold)
    ? t('propertiesView.duplicateKey')
    : typedKey !== '' && !isInlinePropertyKey(typedKey)
      ? t('propertiesView.keySigns')
      : null
  // Hidden from the list only: the duplicate-key check still sees it.
  const visibleDefs = definitions.filter((d) => d.key !== SPACE_MARKER_KEY)
  // Unicode-aware fold.
  const filteredDefs = visibleDefs.filter((d) => matchesPropertyName(d.key, searchFilter, t))

  const folds = searchFilter === ''
  const listedDefs = folds ? filteredDefs.filter((d) => !d.builtin) : filteredDefs
  const foldedDefs = folds ? filteredDefs.filter((d) => d.builtin) : []
  // Open until the user folds it while a value needs fixing, or its badge is never seen.
  const builtinsShown = builtinsOpen ?? foldedDefs.some((d) => (usage?.get(d.key)?.unfit ?? 0) > 0)

  const renderDefinition = (def: PropertyDefinition) => {
    const name = formatPropertyName(def.key, t)
    const editable = !def.builtin && spaceId !== null
    const description = propertyDescription(def, t)
    const descriptionId = `property-description-${def.key}`
    const counts = usage?.get(def.key)
    return (
      // A user property's row is one button, its name stretched over the row
      // (`after:inset-0`), that opens the property's sheet; the unfit-values
      // badge sits above it. What the property is for is a line of its own under
      // the name, so Built-in or the chevron stays on the name's line.
      <ListItem
        key={def.key}
        className="relative flex-wrap gap-y-0.5 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 coarse:min-h-(--touch-target) sm:flex-1">
          {editable ? (
            <PropertyDefinitionSheet
              definition={def}
              spaceId={spaceId}
              definitions={definitions}
              onChanged={reload}
              onDelete={() => setDeleteTarget(def.key)}
              trigger={
                <button
                  type="button"
                  className="text-left text-sm font-medium outline-hidden after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:after:ring-[3px] focus-visible:after:ring-ring"
                  aria-label={t('propertiesView.editLabel', { key: def.key })}
                  aria-describedby={description !== null ? descriptionId : undefined}
                >
                  {name}
                </button>
              }
            />
          ) : (
            <span className="font-medium text-sm">{name}</span>
          )}
          {def.key === 'todo_state' && (
            <InfoPopover
              variant="icon"
              data-testid="todo-state-cycle-help"
              ariaLabel={t('propertiesView.taskCycleHelpLabel')}
              content={t('propertiesView.taskCycleHelpContent', {
                keys: shortcutText('cycleTaskState'),
              })}
            />
          )}
          {/* Type, use count and Built-in are one kind of chip: metadata. */}
          <Badge tone="metadata">{valueTypeLabel(def, t)}</Badge>
          {counts && (
            <Badge tone="metadata" data-testid={`property-usage-${def.key}`}>
              {t('propertiesView.usageCount', { count: counts.count })}
            </Badge>
          )}
          {spaceId !== null && (
            <UnfitPropertyValues
              definition={def}
              spaceId={spaceId}
              counts={counts ?? null}
              definitions={definitions}
              onChanged={reload}
            />
          )}
        </div>
        {def.builtin ? (
          <Badge
            tone="metadata"
            data-testid={`builtin-lock-${def.key}`}
            className="shrink-0 sm:ml-auto"
          >
            <Lock aria-hidden="true" />
            {t('propertiesView.builtIn')}
          </Badge>
        ) : (
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground sm:ml-auto"
          />
        )}
        {description !== null && (
          <p
            id={descriptionId}
            data-testid={descriptionId}
            className="basis-full text-xs whitespace-pre-line text-muted-foreground"
          >
            {description}
          </p>
        )}
      </ListItem>
    )
  }

  return (
    <div className="space-y-6">
      {/* The space whose definitions this lists and edits */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <span className="text-sm font-medium" aria-hidden="true">
          {t('propertiesView.definitionsIn')}
        </span>
        <Select
          value={spaceId ?? ''}
          onValueChange={setPickedSpaceId}
          disabled={spaces.length === 0}
        >
          <SelectTrigger
            className="sm:w-56"
            aria-label={t('propertiesView.definitionsIn')}
            data-testid="property-definitions-space"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {spaces.map((space) => (
              <SelectItem key={space.id} value={space.id}>
                {space.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Search input */}
      <SearchInput
        searchIcon
        value={searchFilter}
        onChange={(e) => setSearchFilter(e.target.value)}
        placeholder={t('propertiesView.search')}
        aria-label={t('propertiesView.search')}
        clearAriaLabelKey="propertiesView.clearSearch"
      />

      {/* Create form */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // `handleCreate` reports its own failure; never rejects.
          void handleCreate()
        }}
        className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2"
      >
        <Input
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder={t('propertiesView.createKey')}
          // A floor, so a narrow column wraps the row instead of squeezing
          // the name to nothing.
          className="sm:min-w-48 sm:flex-1"
          aria-label={t('propertiesView.createKey')}
          aria-invalid={keyError !== null}
          aria-describedby={keyError === null ? undefined : 'new-key-error'}
        />
        {/* Under its field in the phone's column, under the row where the fields share one. */}
        {keyError !== null && (
          <FieldError id="new-key-error" className="mt-0 sm:order-last sm:w-full">
            {keyError}
          </FieldError>
        )}
        <Select value={newType} onValueChange={setNewType}>
          <SelectTrigger className="sm:w-36" aria-label={t('propertiesView.createType')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VALUE_TYPES.map((vt) => (
              <SelectItem key={vt} value={vt}>
                {valueTypeName(vt, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {newType === 'select' && (
          <Input
            value={newOptions}
            onChange={(e) => setNewOptions(e.target.value)}
            placeholder={t('properties.newSelectOptions')}
            className="sm:min-w-48 sm:flex-1"
            aria-label={t('properties.newSelectOptions')}
          />
        )}
        {newType !== 'boolean' && (
          <div className="flex items-center gap-2">
            <Checkbox
              id={severalId}
              checked={newSeveral}
              onCheckedChange={(checked) => setNewSeveral(checked === true)}
            />
            <Label htmlFor={severalId} muted={false}>
              {t('properties.holdsSeveralValues')}
            </Label>
          </div>
        )}
        {/* Default size: it shares a row with an h-9 input and select. */}
        <Button
          type="submit"
          variant="outline"
          disabled={
            typedKey === '' ||
            // A list still loading was read without the new definition, and would replace it.
            loading ||
            isCreating ||
            keyError !== null ||
            (newType === 'select' && newOptionsJson === null)
          }
        >
          <Plus /> {t('propertiesView.create')}
        </Button>
      </form>

      <ListViewState
        loading={loading}
        items={visibleDefs}
        skeleton={<LoadingSkeleton count={3} height="h-10" data-testid="properties-loading" />}
        error={loadError && t('property.loadFailed')}
        onRetry={() => void loadDefinitions()}
        empty={<EmptyState icon={Settings2} message={t('propertiesView.empty')} />}
      >
        {() =>
          filteredDefs.length > 0 ? (
            <div className="space-y-4">
              {listedDefs.length > 0 && (
                <ul className={listCardVariants()}>{listedDefs.map(renderDefinition)}</ul>
              )}
              {foldedDefs.length > 0 && (
                <div className="space-y-2">
                  <CollapsiblePanelHeader
                    isCollapsed={!builtinsShown}
                    onToggle={() => setBuiltinsOpen(!builtinsShown)}
                    testId="properties-builtin-toggle"
                  >
                    {t('propertiesView.builtInHeading')}
                  </CollapsiblePanelHeader>
                  {builtinsShown && (
                    <ul className={listCardVariants()}>{foldedDefs.map(renderDefinition)}</ul>
                  )}
                </div>
              )}
            </div>
          ) : searchFilter ? (
            <EmptyState icon={Search} message={t('propertiesView.noFilterResults')} compact />
          ) : null
        }
      </ListViewState>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        titleKey="property.deleteConfirm"
        descriptionKey="propertiesView.deleteDesc"
        confirmKey="property.delete"
        values={{ name: formatPropertyName(deleteTarget ?? '', t) }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}

async function loadUsage(spaceId: string): Promise<ReadonlyMap<string, PropertyUsage>> {
  try {
    const rows = unwrap(await commands.countPropertyUsage(spaceId))
    return new Map(rows.map((row) => [row.key, row]))
  } catch (error) {
    logger.warn('PropertyDefinitionsList', 'count_property_usage failed', { spaceId }, error)
    throw error
  }
}
