import type { PageResponse, PropertyDefinition } from '@/lib/bindings'

/**
 * `mockInvokeCommands` handlers for a space whose properties are `types`, by
 * name: its definitions, and `used` as the names its blocks hold.
 */
export function propertyHandlers(
  types: Record<string, string>,
  used: string[] = [],
): {
  list_property_keys: () => string[]
  list_property_defs: () => PageResponse<PropertyDefinition>
} {
  const items: PropertyDefinition[] = Object.entries(types).map(([key, value_type]) => ({
    key,
    value_type,
    options: null,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
  }))
  return {
    list_property_keys: () => used,
    list_property_defs: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
  }
}
