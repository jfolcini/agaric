/**
 * Tests for src/lib/property-utils.ts — formatPropertyName, selectOptionsJson,
 * BUILTIN_PROPERTY_ICONS.
 */

import { describe, expect, it } from 'vitest'

import { i18n, t } from '@/lib/i18n'
import { BUILTIN_PROPERTY_DEFS } from '@/lib/property-save-utils'
import {
  BUILTIN_PROPERTY_ICONS,
  formatPropertyName,
  propertyDescription,
  selectOptionsJson,
  valueTypeLabel,
} from '@/lib/property-utils'

describe('formatPropertyName', () => {
  it('replaces underscores with spaces and title-cases', () => {
    expect(formatPropertyName('created_at', t)).toBe('Created At')
  })

  it('replaces hyphens with spaces and title-cases', () => {
    expect(formatPropertyName('repeat-until', t)).toBe('Repeat Until')
  })

  it('handles single-word keys', () => {
    expect(formatPropertyName('effort', t)).toBe('Effort')
  })

  it('handles multi-segment underscore keys', () => {
    expect(formatPropertyName('my_custom_prop', t)).toBe('My Custom Prop')
  })

  it('handles already-capitalized keys', () => {
    expect(formatPropertyName('Due_Date', t)).toBe('Due Date')
  })

  it('takes a letter beyond a to z as part of its word', () => {
    expect(formatPropertyName('größe_über-alles', t)).toBe('Größe Über Alles')
  })

  it('handles empty string', () => {
    expect(formatPropertyName('', t)).toBe('')
  })

  it('takes a built-in’s name from the catalog, which has one for every built-in', () => {
    const missing = BUILTIN_PROPERTY_DEFS.map((def) => formatPropertyName(def.key, t)).filter(
      (name) => name.startsWith('propertiesView.'),
    )
    expect(missing).toEqual([])

    i18n.addResource('en', 'translation', 'propertiesView.builtinName.createdAt', 'Erstellt')
    try {
      expect(formatPropertyName('created_at', t)).toBe('Erstellt')
    } finally {
      i18n.addResource('en', 'translation', 'propertiesView.builtinName.createdAt', 'Created At')
    }
  })
})

describe('BUILTIN_PROPERTY_ICONS', () => {
  it('has icons for core built-in properties', () => {
    const expected = [
      'due_date',
      'scheduled_date',
      'created_at',
      'completed_at',
      'effort',
      'assignee',
      'location',
      'repeat',
    ]
    for (const key of expected) {
      expect(BUILTIN_PROPERTY_ICONS[key], `missing icon for ${key}`).toBeDefined()
    }
  })

  it('returns undefined for custom properties', () => {
    expect(BUILTIN_PROPERTY_ICONS['my_custom_prop']).toBeUndefined()
  })

  it('returns undefined for non-iconic built-in keys', () => {
    expect(BUILTIN_PROPERTY_ICONS['todo_state']).toBeUndefined()
    expect(BUILTIN_PROPERTY_ICONS['priority']).toBeUndefined()
  })
})

describe('selectOptionsJson', () => {
  it('reads the trimmed, non-empty options of a comma-separated list', () => {
    expect(selectOptionsJson(' small, ,large ,')).toBe('["small","large"]')
  })

  it('is null when the list names no option', () => {
    expect(selectOptionsJson('')).toBeNull()
    expect(selectOptionsJson(' , ')).toBeNull()
  })
})

describe('valueTypeLabel (#6741)', () => {
  it('names a list by its item type and marks it', () => {
    expect(valueTypeLabel({ value_type: 'select', multiple: true }, t)).toBe(
      t('properties.severalValuesType', { type: 'choice' }),
    )
  })

  it('names a key that holds one value by its type alone', () => {
    expect(valueTypeLabel({ value_type: 'select' }, t)).toBe('choice')
    expect(valueTypeLabel({ value_type: 'number', multiple: false }, t)).toBe('number')
  })
})

describe('propertyDescription', () => {
  it('describes every built-in from the catalog', () => {
    for (const { key } of BUILTIN_PROPERTY_DEFS) {
      // A missing catalog key reads back as the key itself.
      expect(propertyDescription({ key, builtin: true }, t), key).not.toMatch(/^propertiesView\./)
    }
    expect(propertyDescription({ key: 'repeat-until', builtin: true }, t)).toBe(
      t('propertiesView.builtinDescription.repeatUntil'),
    )
    expect(propertyDescription({ key: 'due_date', builtin: true }, t)).toBe(
      t('propertiesView.builtinDescription.dueDate'),
    )
  })

  it("answers a user's definition with its own description, or null", () => {
    expect(
      propertyDescription({ key: 'effort', builtin: false, description: 'Hours it takes' }, t),
    ).toBe('Hours it takes')
    expect(propertyDescription({ key: 'effort', builtin: false }, t)).toBeNull()
  })
})
