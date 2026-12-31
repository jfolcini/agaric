/**
 * AddPropertyPopover — shared popover for adding a property from
 * existing definitions, or from one it creates in the active space.
 */

import type { TFunction } from 'i18next'
import { Plus } from 'lucide-react'
import { useCallback, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useMatchMark } from '@/components/properties/use-match-mark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldError } from '@/components/ui/field-error'
import { InfoPopover } from '@/components/ui/info-popover'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useNamesHeld } from '@/hooks/usePropertyKeysCache'
import { unwrap } from '@/lib/app-error'
import type { PropertyDefinition } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { INTERNAL_PROPERTY_KEYS, isInternalPropertyKey } from '@/lib/block-utils'
import { foldForSearch, matchesSearchFolded } from '@/lib/fold-for-search'
import { knownPropertyKey, knownSpelling, typedPropertyKey } from '@/lib/inline-property-parse'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import { NON_DELETABLE_PROPERTIES } from '@/lib/property-save-utils'
import {
  formatPropertyName,
  matchesPropertyName,
  selectOptionsJson,
  VALUE_TYPES,
  valueTypeLabel,
  valueTypeName,
} from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

export interface AddPropertyPopoverProps {
  /** Definitions to show in the picker. Already filtered by the parent. */
  definitions: PropertyDefinition[]
  /** The keys already there, which `definitions` leaves out: Enter on the name of one adds nothing. */
  heldKeys: readonly string[]
  /**
   * Called with the definition the user picks, or the one they just created.
   * Creating answers a key the space already declares with its definition, so
   * this can name a key the caller holds and left out of `definitions`.
   */
  onAdd: (def: PropertyDefinition) => void | Promise<void>
  /** Controlled open state (optional). */
  open?: boolean
  /** Controlled open-change handler (optional). */
  onOpenChange?: (open: boolean) => void
  /** When true, the trigger is disabled and an ⓘ beside it explains why. */
  disabled?: boolean
  /** The ⓘ's explanation while disabled. */
  disabledTooltip?: string
  /** The trigger is a bare plus, without its words. */
  iconOnly?: boolean
}

/** A row the arrows of the search field mark. */
const PICKER_ROW_CLASS =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground coarse:min-h-(--touch-target)'

/** Why `key` is no name for a property, or null when it is one, or one of `known`. */
function refusedKey(key: string, known: readonly string[], t: TFunction): string | null {
  if (key === '') return null
  if (isInternalPropertyKey(knownSpelling(key, INTERNAL_PROPERTY_KEYS))) {
    return t('propertiesView.reservedKey', { key })
  }
  return knownPropertyKey(key, known) === null ? t('propertiesView.keySigns') : null
}

export function AddPropertyPopover({
  definitions,
  heldKeys,
  onAdd,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  disabled,
  disabledTooltip,
  iconOnly = false,
}: AddPropertyPopoverProps) {
  const { t } = useTranslation()
  // What it adds to is in the active space, whose definitions apply.
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const [internalOpen, setInternalOpen] = useState(false)
  const [defSearch, setDefSearch] = useState('')
  const [creatingDef, setCreatingDef] = useState(false)
  const [newDefType, setNewDefType] = useState('text')
  const [newDefOptions, setNewDefOptions] = useState('')
  const newDefOptionsJson = newDefType === 'select' ? selectOptionsJson(newDefOptions) : null
  // A boolean never holds a list.
  const [newDefSeveral, setNewDefSeveral] = useState(false)
  const newDefMultiple = newDefSeveral && newDefType !== 'boolean'
  const severalId = useId()

  const isControlled = controlledOpen !== undefined
  const popoverOpen = isControlled ? controlledOpen : internalOpen
  const setPopoverOpen = useCallback(
    (next: boolean) => {
      if (isControlled) {
        controlledOnOpenChange?.(next)
      } else {
        setInternalOpen(next)
      }
    },
    [isControlled, controlledOnOpenChange],
  )

  // A name that is another spelling of a property's, or the one a property listed
  // or held shows under, is that property.
  const typed = typedPropertyKey(defSearch)
  const namesHeld = useNamesHeld(typed, spaceId)
  const inUse = [...definitions.map((d) => d.key), ...heldKeys, ...namesHeld]
  const knownKeys = [...inUse, ...NON_DELETABLE_PROPERTIES]
  const spelled = knownSpelling(typed, knownKeys)
  const typedName = foldForSearch(defSearch.trim())
  const shown = inUse.find((key) => foldForSearch(formatPropertyName(key, t)) === typedName)
  const newKey = shown !== undefined && !knownKeys.includes(spelled) ? shown : spelled

  // Unicode-aware fold. Both the filter and the
  // "exists-exact-match" check must agree on Unicode equivalence
  // (`café-visits` matching `cafe`), otherwise the picker shows
  // the matching definition AND the `t('pageProperty.createButton')`
  // suggestion at the same time.
  const filteredDefs = definitions.filter(
    (d) => matchesSearchFolded(d.key, newKey) || matchesPropertyName(d.key, defSearch.trim(), t),
  )

  const typedKey = foldForSearch(newKey)
  const searchMatchesExistingDef = definitions.some((d) => foldForSearch(d.key) === typedKey)
  const keyError = searchMatchesExistingDef ? null : refusedKey(newKey, inUse, t)

  const handleAddFromDef = useCallback(
    async (def: PropertyDefinition) => {
      // First, for the row it adds to take the focus: a sheet, the picker of a phone, holds it.
      setPopoverOpen(false)
      setDefSearch('')
      await onAdd(def)
    },
    [onAdd, setPopoverOpen],
  )

  // Marked once something is typed: the key of that very name, else the first
  // match, and none for one already there.
  const exact = filteredDefs.findIndex((d) => foldForSearch(d.key) === typedKey)
  const isHeld = exact === -1 && heldKeys.some((key) => foldForSearch(key) === typedKey)
  const offersCreate =
    newKey !== '' && keyError === null && !searchMatchesExistingDef && !creatingDef
  const { rowProps, fieldProps } = useMatchMark({
    search: defSearch,
    itemCount: filteredDefs.length + Number(offersCreate),
    start: typedKey === '' || isHeld ? -1 : Math.max(exact, 0),
    onTake: (index) => {
      const def = filteredDefs[index]
      if (def) void handleAddFromDef(def)
      else setCreatingDef(true)
    },
  })

  const handleCreateDef = async () => {
    if (spaceId === null) return
    const key = newKey
    try {
      const def = unwrap(
        await commands.createPropertyDef(
          spaceId,
          key,
          newDefType,
          newDefOptionsJson,
          newDefMultiple ? true : null,
          null,
        ),
      )
      // The new row edits as its type before the change feed re-reads the list.
      queryClient.setQueryData<PropertyDefinition[]>(
        propertyDefsQueryKey(spaceId),
        (prev) => prev && [...prev.filter((d) => d.key !== def.key), def],
      )
      await onAdd(def)
    } catch (err) {
      // The refusal names what is in the way, such as values already held
      // under the key that the type would contradict.
      reportIpcErrorWithReason('AddPropertyPopover', 'property.createDefFailed', err, t, { key })
      return
    }
    setPopoverOpen(false)
    setDefSearch('')
    setCreatingDef(false)
    setNewDefType('text')
    setNewDefOptions('')
    setNewDefSeveral(false)
  }

  const triggerButton = (
    <Button
      variant="ghost"
      size={iconOnly ? 'icon-xs' : 'xs'}
      className="gap-1 text-muted-foreground"
      aria-label={t('pageProperty.addPropertyLabel')}
      disabled={disabled}
    >
      <Plus />
      {!iconOnly && t('pageProperty.addPropertyButton')}
    </Button>
  )

  // A disabled button opens nothing, so it needs no picker around it.
  if (disabled && disabledTooltip) {
    return (
      <span className="inline-flex items-center gap-1">
        {triggerButton}
        <InfoPopover
          variant="icon"
          ariaLabel={t('pageProperty.addPropertyDisabledInfo')}
          content={disabledTooltip}
        />
      </span>
    )
  }

  const pickerBody = (
    <>
      <Input
        placeholder={t('pageProperty.searchPlaceholder')}
        value={defSearch}
        onChange={(e) => {
          setDefSearch(e.target.value)
          setCreatingDef(false)
        }}
        {...fieldProps}
        aria-label={t('pageProperty.searchLabel')}
        aria-invalid={keyError !== null}
        aria-describedby={keyError === null ? undefined : 'property-key-error'}
      />
      <ScrollArea className="max-h-[min(240px,40vh)]" viewportClassName="[&>div]:!block">
        {filteredDefs.map((def, index) => (
          <Button
            key={def.key}
            {...rowProps(index)}
            variant="ghost"
            size="sm"
            className={cn('w-full justify-start gap-2', PICKER_ROW_CLASS)}
            onClick={() => void handleAddFromDef(def)}
          >
            <TruncatedText className="flex-1 text-left">
              {formatPropertyName(def.key, t)}
            </TruncatedText>
            <Badge tone="outline" className="max-w-1/2 text-xs">
              <TruncatedText>{valueTypeLabel(def, t)}</TruncatedText>
            </Badge>
          </Button>
        ))}
      </ScrollArea>

      {keyError !== null && <FieldError id="property-key-error">{keyError}</FieldError>}

      {/* "Create new definition" prompt —  sub-fix 7: surface the
          default value type so users know what they get when clicking. */}
      {offersCreate && (
        <Button
          {...rowProps(filteredDefs.length)}
          variant="ghost"
          size="sm"
          className={cn('w-full text-muted-foreground', PICKER_ROW_CLASS)}
          onClick={() => setCreatingDef(true)}
        >
          {t('pageProperty.createButton', { name: newKey })}
          <span className="ml-1 text-xs text-muted-foreground" data-testid="create-new-type-hint">
            {t('properties.createNewTypeHint')}
          </span>
        </Button>
      )}

      {/* Type selector for creating a new definition */}
      {creatingDef && (
        <div className="space-y-2">
          <Label size="xs" htmlFor="new-def-type">
            {t('pageProperty.valueTypeLabel')}
          </Label>
          <Select value={newDefType} onValueChange={setNewDefType}>
            <SelectTrigger
              id="new-def-type"
              className="w-full"
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the step Create leads to; its button, which had the focus, is gone
              autoFocus
              aria-label={t('pageProperty.valueTypeLabel')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VALUE_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  {valueTypeName(type, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {newDefType === 'select' && (
            <Input
              value={newDefOptions}
              onChange={(e) => setNewDefOptions(e.target.value)}
              placeholder={t('properties.newSelectOptions')}
              aria-label={t('properties.newSelectOptions')}
            />
          )}
          {newDefType !== 'boolean' && (
            <div className="flex items-center gap-2">
              <Checkbox
                id={severalId}
                checked={newDefSeveral}
                onCheckedChange={(checked) => setNewDefSeveral(checked === true)}
              />
              <Label size="xs" htmlFor={severalId} muted={false}>
                {t('properties.holdsSeveralValues')}
              </Label>
            </div>
          )}
          <Button
            size="sm"
            className="w-full"
            onClick={() => void handleCreateDef()}
            disabled={newDefType === 'select' && newDefOptionsJson === null}
          >
            {t('pageProperty.createDefinitionButton')}
          </Button>
        </div>
      )}
    </>
  )

  return (
    <Popover
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
      sheetTitle={t('pageProperty.addPropertyButton')}
    >
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <MenuPopoverContent
        align="start"
        className="space-y-2 p-3"
        aria-label={t('pageProperty.pickerLabel')}
        onCloseAutoFocus={keepFocusThatMovedOn}
      >
        {pickerBody}
      </MenuPopoverContent>
    </Popover>
  )
}
