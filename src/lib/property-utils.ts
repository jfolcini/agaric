import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'
import { CalendarPlus, CheckCircle2, Clock, MapPin, Repeat, User } from 'lucide-react'

import { DATE_ICONS } from '@/lib/date-icons'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { NON_DELETABLE_PROPERTIES } from '@/lib/property-save-utils'

/**
 * Human-friendly display name for a property key.
 *
 * A built-in's comes from the catalog. A user's own key is title-cased with
 * spaces, so `my_custom_prop` becomes "My Custom Prop".
 */
export function formatPropertyName(key: string, t: TFunction): string {
  if (NON_DELETABLE_PROPERTIES.has(key)) return t(`propertiesView.builtinName.${catalogName(key)}`)
  return key.replace(/[-_]/g, ' ').replace(/(?<=^| )\p{L}/gu, (c) => c.toUpperCase())
}

/** Whether `typed` is part of the property's key or of the name it shows under. */
export function matchesPropertyName(key: string, typed: string, t: TFunction): boolean {
  return matchesSearchFolded(key, typed) || matchesSearchFolded(formatPropertyName(key, t), typed)
}

/** Catalog keys are camelCase: `repeat-until` and `due_date` read `repeatUntil` and `dueDate`. */
function catalogName(key: string): string {
  return key.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase())
}

/** The `value_type`s a definition can have. */
export const VALUE_TYPES = [
  'text',
  'number',
  'date',
  'datetime',
  'select',
  'ref',
  'boolean',
  'url',
] as const

/** A type's name in the app's language; one a newer version added is its own name. */
export function valueTypeName(type: string, t: TFunction): string {
  return t(`pageProperty.${type}Type`, { defaultValue: type })
}

/** A definition's type as the definitions show it: `select`, or `select · several values` for a list. */
export function valueTypeLabel(
  def: { value_type: string; multiple?: boolean | undefined },
  t: TFunction,
): string {
  const type = valueTypeName(def.value_type, t)
  return def.multiple === true ? t('properties.severalValuesType', { type }) : type
}

/**
 * What a definition is for: the user's own description, or a built-in's from
 * the catalog, which has one for every built-in. `null` when a user's
 * definition has none.
 */
export function propertyDescription(
  def: { key: string; builtin: boolean; description?: string | null | undefined },
  t: TFunction,
): string | null {
  if (def.builtin) {
    return t(`propertiesView.builtinDescription.${catalogName(def.key)}`)
  }
  return def.description ?? null
}

/**
 * The options JSON `create_property_def` requires for a select, read from a
 * comma-separated list. `null` when the list names no option: the backend
 * refuses a select without one.
 */
export function selectOptionsJson(list: string): string | null {
  const options = list
    .split(',')
    .map((option) => option.trim())
    .filter((option) => option !== '')
  return options.length > 0 ? JSON.stringify(options) : null
}

/** Icon lookup for built-in property keys. Returns `undefined` for custom keys. */
export const BUILTIN_PROPERTY_ICONS: Record<string, LucideIcon> = {
  due_date: DATE_ICONS.due,
  scheduled_date: DATE_ICONS.scheduled,
  created_at: CalendarPlus,
  completed_at: CheckCircle2,
  effort: Clock,
  assignee: User,
  location: MapPin,
  repeat: Repeat,
}
