/**
 * HighlightColorPicker — the highlight's colour swatches: the theme's
 * default and Obsidian's six. A press highlights the selection, or the word the
 * caret is in, in that colour, or recolours the highlight it is in
 * (`word-marks.ts`). Hosted by the selection bubble's *Highlight colour* popover
 * and by the toolbar's Format popover.
 */

import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { asHighlightColor, HIGHLIGHT_COLORS } from '@/lib/highlight-colors'

/** The value of the theme's own highlight, whose mark carries no colour. */
const DEFAULT = 'default'

const SWATCHES = [
  { value: DEFAULT, label: 'toolbar.highlightDefault', color: 'var(--highlight)' },
  ...HIGHLIGHT_COLORS.map(({ id }) => ({
    value: id,
    label: `toolbar.highlight.${id}`,
    color: `var(--highlight-${id})`,
  })),
]

export function HighlightColorPicker({
  editor,
  onPick,
  disabled = false,
}: {
  editor: Editor
  /** The selection takes no highlight, as in code. */
  disabled?: boolean
  /** Runs after a swatch is pressed: a popover closes itself. */
  onPick?: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  // `undefined`: the selection is not in a highlight of one colour, so no swatch is picked.
  const current = useEditorState({
    editor,
    selector: (ctx): string | undefined => {
      const color: unknown = ctx.editor?.getAttributes('highlight')['color']
      return ctx.editor?.isActive('highlight', { color })
        ? (asHighlightColor(color) ?? DEFAULT)
        : undefined
    },
  })

  return (
    <div
      data-testid="highlight-color-picker"
      // On touch the circles stand 44 px apart, so each target fills its own cell.
      className="coarse:p-2 coarse:[&_[role=radiogroup]>div]:gap-4"
      // A press leaves the focus, and a phone's keyboard, with the editor.
      onPointerDown={(e) => e.preventDefault()}
    >
      <ColorSwatchPicker
        disabled={disabled}
        tooltips
        aria-label={t('toolbar.highlightColor')}
        swatches={SWATCHES.map(({ value, label, color }) => ({
          value,
          label: t(label),
          color,
          isDefault: value === DEFAULT,
        }))}
        value={current}
        onValueChange={(value) => {
          const color = asHighlightColor(value)
          editor
            .chain()
            .focus()
            .setHighlight(color === null ? undefined : { color })
            .run()
          onPick?.()
        }}
        onPickAgain={onPick}
      />
    </div>
  )
}
