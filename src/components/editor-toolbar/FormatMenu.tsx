/**
 * FormatMenu — the content of the always-visible toolbar's "Format" popover.
 *
 * Hosts the same inline mark toggles as `SelectionBubbleMenu` (Bold, Italic,
 * Code, Strike, Highlight, Underline), but reachable WITHOUT a selection: the
 * bubble menu only appears over a non-empty text selection (and is suppressed
 * entirely on touch), so without it there is no way to pre-set a mark at the
 * caret or to format at all on mobile. Each toggle runs through
 * `editor.chain().focus().toggle…()`, which sets a stored mark at an empty
 * cursor (applied to the next typed text) or toggles the mark across an active
 * selection — the standard TipTap behaviour.
 *
 * Clicks use `onPointerDown + preventDefault` so focus returns to the editor
 * and the popover stays open, letting the user stack several marks
 * (bold + italic) in one visit. Active marks get `aria-pressed`,
 * mirroring the bubble menu.
 *
 * On touch it also has the Link button, as the bubble that holds it stays hidden over a touch
 * selection. It opens the bubble's popover.
 */

import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import { Link2 } from 'lucide-react'
import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { HighlightColorPicker } from '@/components/editor-toolbar/HighlightColorPicker'
import { toolbarPressHandlers, toolbarShortcut } from '@/components/FormattingToolbar/shared'
import { createMarkToggles, markToggleState } from '@/components/FormattingToolbar/toolbar-config'
import { IconButton } from '@/components/ui/icon-button'
import { openLinkPopover } from '@/editor/extensions/external-link'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useRovingTabindex } from '@/hooks/useRovingTabindex'

interface FormatMenuProps {
  editor: Editor
  /** Close the popover, as the link's own opens. */
  onClose: () => void
}

export function FormatMenu({ editor, onClose }: FormatMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const roving = useRovingTabindex()
  const markToggles = useMemo(() => createMarkToggles(editor), [editor])
  const state = useEditorState({
    editor,
    // `ctx.editor` can be null during mount and teardown, though the prop is not.
    selector: (ctx) => markToggleState(ctx.editor),
  })

  return (
    <div className="flex flex-col gap-1">
      <div
        ref={roving.containerRef}
        role="toolbar"
        tabIndex={-1}
        aria-label={t('toolbar.format')}
        className="flex items-center gap-0.5"
        onKeyDown={roving.onKeyDown}
        onFocus={roving.onFocus}
      >
        {markToggles.map((btn) => {
          const active = state[btn.activeKey ?? ''] ?? false
          const disabled = state[btn.disabledWhenFalse ?? ''] === false
          return (
            <IconButton
              key={btn.label}
              variant="ghost"
              size="icon-xs"
              tooltip={t(btn.label)}
              ariaLabel={t(btn.label)}
              {...toolbarShortcut(btn.label)}
              aria-pressed={active}
              disabled={disabled}
              {...toolbarPressHandlers(btn.action)}
            >
              <btn.icon />
            </IconButton>
          )
        })}
        {isTouch && (
          <IconButton
            variant="ghost"
            size="icon-xs"
            tooltip={t('toolbar.link')}
            ariaLabel={t('toolbar.link')}
            aria-haspopup="dialog"
            {...toolbarPressHandlers(() => {
              onClose()
              openLinkPopover(editor)
            })}
          >
            <Link2 />
          </IconButton>
        )}
      </div>
      <HighlightColorPicker editor={editor} disabled={state['canHighlight'] === false} />
    </div>
  )
}
