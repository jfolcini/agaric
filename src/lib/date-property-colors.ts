/**
 * Color mapping for date property sources in agenda pills.
 *
 * Each source type gets a distinct color pair (light bg + dark text) for
 * use in badge/pill rendering across weekly, monthly, and calendar views.
 */

import type { TFunction } from 'i18next'

export interface SourceColor {
  /** Tailwind classes for light mode background + text */
  light: string
  /** Tailwind classes for dark mode background + text */
  dark: string
}

const SOURCE_COLORS: Record<string, SourceColor> = {
  'column:due_date': {
    light: 'bg-date-due text-date-due-foreground',
    dark: '',
  },
  'column:scheduled_date': {
    light: 'bg-date-scheduled text-date-scheduled-foreground',
    dark: '',
  },
}

/** Default color for custom date properties (property:*) */
const PROPERTY_DEFAULT: SourceColor = {
  light: 'bg-date-property text-date-property-foreground',
  dark: '',
}

/** Get the color config for a given agenda source string. */
export function getSourceColor(source: string): SourceColor {
  if (SOURCE_COLORS[source]) return SOURCE_COLORS[source]
  if (source.startsWith('property:')) return PROPERTY_DEFAULT
  // Fallback for unknown sources
  return {
    light: 'bg-muted text-muted-foreground',
    dark: '',
  }
}

/**
 * What a day's count of a source counts: a property's name, or a date tag
 * (`date/2026-06-15`). A user's property is named by its key; the app's own
 * `meeting_date` has a name in every language.
 */
export function getSourceLabel(source: string, t: TFunction): string {
  if (source === 'property:meeting_date') return t('journal.countMeetingDate')
  if (source.startsWith('tag:')) return t('journal.countDateTag')
  const name = source.slice('property:'.length)
  return name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, ' ')
}
