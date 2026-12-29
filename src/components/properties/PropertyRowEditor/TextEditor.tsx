/**
 * TextEditor — renders a single-line text input bound to the shared
 * `textLike` slice of the `usePropertyRowEditor` hook.
 */

import type { TextLikeEditorState } from '@/components/properties/PropertyRowEditor/usePropertyRowEditor'
import { Input } from '@/components/ui/input'

export interface TextEditorProps {
  state: TextLikeEditorState
  ariaLabel: string
}

export function TextEditor({ state, ariaLabel }: TextEditorProps) {
  return <Input size="sm" type="text" {...state} aria-label={ariaLabel} />
}
