import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'
import { CalendarPlus, CheckCircle2, Clock, MapPin, Repeat, User } from 'lucide-react'

import { DATE_ICONS } from '@/lib/date-icons'

/**
 * Human-friendly display name for a property key.
 *
 * Built-in keys (underscore/hyphen-separated) are title-cased with spaces.
 * User-created keys pass through the same transform so `my_custom_prop`
 * becomes "My Custom Prop".
 */
export function formatPropertyName(key: string): string {
  return key.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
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

/** A definition's type as the definitions show it: `select`, or `select · several values` for a list. */
export function valueTypeLabel(
  def: { value_type: string; multiple?: boolean | undefined },
  t: TFunction,
): string {
  return def.multiple === true
    ? t('properties.severalValuesType', { type: def.value_type })
    : def.value_type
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
    // Catalog keys are camelCase: `repeat-until` and `due_date` read `repeatUntil` and `dueDate`.
    const name = def.key.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase())
    return t(`propertiesView.builtinDescription.${name}`)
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
