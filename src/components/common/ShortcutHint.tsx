import type React from 'react'

import { Kbd } from '@/components/ui/kbd'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { getShortcutKeys } from '@/lib/keyboard-config'

/**
 * The keys of shortcuts as they are set now, after a tooltip's words; none on a touch device
 * without a keyboard. Assistive tech has them from the control's `aria-keyshortcuts`.
 */
export function ShortcutHint({ ids }: { ids: readonly string[] }): React.ReactElement | null {
  const keys = ids.map(getShortcutKeys).filter(Boolean).join(' / ')
  if (!useKeyboardHints() || !keys) return null
  return <Kbd keys={keys} className="ml-1" aria-hidden="true" />
}
