/**
 * NumberEditor — a number's field, bound to the shared `textLike` slice of the
 * `usePropertyRowEditor` hook. A text input: one of type `number` changes under
 * the wheel, and reads text that is no number as empty.
 */

import type { TextLikeEditorState } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { Input } from '@/components/ui/input'

export interface NumberEditorProps {
  state: TextLikeEditorState
  ariaLabel: string
}

export function NumberEditor({ state, ariaLabel }: NumberEditorProps) {
  return <Input size="sm" type="text" inputMode="decimal" {...state} aria-label={ariaLabel} />
}
