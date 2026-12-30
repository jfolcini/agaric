/**
 * PropertyKeySelect — picks a property by name: the ones the space's blocks
 * hold, most used first, then the ones only defined.
 */

import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { usePropertyKeysCache } from '@/hooks/usePropertyKeysCache'
import { useSpacePropertyDefList } from '@/hooks/useSpacePropertyDefs'
import { APP_MANAGED_BUILTIN_KEYS } from '@/lib/property-save-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { useSpaceStore } from '@/stores/space'

const NO_KEYS: readonly string[] = []

export function PropertyKeySelect({
  value,
  onChange,
  extraKeys = NO_KEYS,
  size = 'sm',
  className,
  id,
  'aria-label': ariaLabel,
  'data-testid': testId,
}: {
  /** The picked key, `''` before one is. */
  value: string
  onChange: (key: string) => void
  /** Names this surface reads as properties beside the space's own. */
  extraKeys?: readonly string[]
  size?: 'default' | 'sm'
  className?: string | undefined
  id?: string | undefined
  'aria-label'?: string | undefined
  'data-testid'?: string | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const used = usePropertyKeysCache(spaceId)
  const { data: defs } = useSpacePropertyDefList()

  const keys = useMemo(() => {
    const defined = (defs ?? [])
      .map((def) => def.key)
      .filter((key) => !APP_MANAGED_BUILTIN_KEYS.has(key))
    const offered = [...extraKeys, ...used, ...defined]
    // A saved filter's property may be gone from the space, and still is its value.
    return [...new Set(value === '' ? offered : [...offered, value])]
  }, [used, defs, extraKeys, value])

  return (
    <Select value={value} onValueChange={onChange} disabled={keys.length === 0}>
      <SelectTrigger
        id={id}
        size={size}
        className={className}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <SelectValue
          placeholder={t(keys.length === 0 ? 'filters.noProperties' : 'filters.pickProperty')}
        />
      </SelectTrigger>
      <SelectContent>
        {keys.map((key) => (
          <SelectItem key={key} value={key}>
            {formatPropertyName(key, t)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
