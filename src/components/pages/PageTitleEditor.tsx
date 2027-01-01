import { Pencil } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { pasteIntoTitle, PageTitleMenu } from '@/components/pages/PageTitleMenu'
import { renderRichContent } from '@/components/RichContentRenderer'
import { caretAt } from '@/editor/click-caret'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { focusEndOf } from '@/lib/page-title-focus'
import { cn } from '@/lib/utils'

export interface PageTitleEditorProps {
  title: string
  editableTitle: string
  /** The typed title could not be saved: the field stays open on it. */
  invalid: boolean
  titleRef: React.RefObject<HTMLDivElement | null>
  onInput: (e: React.InputEvent<HTMLDivElement>) => void
  onBlur: () => void
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
}

/** Check whether the title contains inline tokens that need rich rendering. */
function hasInlineTokens(text: string): boolean {
  return text.includes('[[') || text.includes('#[')
}

/** The title as read-only text, its links and tags by name. */
export function PageTitleText({ text }: { text: string }): React.ReactNode {
  const richCallbacks = useRichContentCallbacks()
  return hasInlineTokens(text)
    ? renderRichContent(text, { interactive: false, ...richCallbacks })
    : text
}

// `-ml-1` hangs the hover plate's padding in the margin, so the title text
// sits on the column edge with the tags and the block checkboxes below.
const TITLE_CLASS = cn(
  '-ml-1 text-title leading-tight outline-hidden rounded-md px-1 cursor-text',
  'focus-ring-visible aria-invalid:inset-ring aria-invalid:inset-ring-destructive',
  'hover:bg-accent/5 focus-within:bg-accent/5 transition-colors',
)

/** What an emptied title says, out of the line, so the caret stands at its start. */
const PLACEHOLDER_CLASS =
  'data-placeholder:before:pointer-events-none data-placeholder:before:float-start data-placeholder:before:h-0 data-placeholder:before:text-muted-foreground data-placeholder:before:content-[attr(data-placeholder)]'

/** The view's one heading. The text box sits in it, since a role on it would hide its own. */
const HEADING_CLASS = 'flex-auto min-w-0'

export function PageTitleEditor({
  title,
  editableTitle,
  invalid,
  titleRef,
  onInput,
  onBlur,
  onKeyDown,
}: PageTitleEditorProps) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const draggedFromHere = useRef(false)
  const richCallbacks = useRichContentCallbacks()
  const onTagClick = useTagClickHandler()

  const needsRich = hasInlineTokens(title)

  // Plain-text title or currently editing: render the contentEditable div
  if (!needsRich || editing || invalid) {
    return (
      <h1 dir="auto" className={HEADING_CLASS}>
        <PageTitleMenu titleRef={titleRef}>
          <div
            ref={titleRef as React.RefObject<HTMLDivElement>}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- contentEditable div editing rich inline-token title; <input>/<textarea> cannot host the chip markup
            role="textbox"
            tabIndex={0}
            aria-label={t('pageHeader.pageTitle')}
            aria-invalid={invalid || undefined}
            contentEditable
            suppressContentEditableWarning
            className={cn(TITLE_CLASS, PLACEHOLDER_CLASS)}
            data-placeholder={editableTitle === '' ? t('common.untitled') : undefined}
            onInput={onInput}
            // The webview's own paste or drop brings lines and cells as elements, whose text runs
            // together.
            onPaste={(e) => {
              e.preventDefault()
              pasteIntoTitle(e.clipboardData.getData('text/plain'))
            }}
            // An on-screen keyboard sends the lines its own clipboard holds as typed text.
            onBeforeInput={(e) => {
              if (!/[\r\n]/.test(e.data)) return
              e.preventDefault()
              pasteIntoTitle(e.data)
            }}
            // Words dragged within the title are the webview's to move.
            onDragStart={() => {
              draggedFromHere.current = true
            }}
            onDragEnd={() => {
              draggedFromHere.current = false
            }}
            onDrop={(e) => {
              const text = e.dataTransfer.getData('text/plain')
              if (draggedFromHere.current || text === '') return
              e.preventDefault()
              const at = caretAt(e.clientX, e.clientY)
              e.currentTarget.focus()
              if (at !== null) getSelection()?.collapse(at.node, at.offset)
              pasteIntoTitle(text)
            }}
            onBlur={(e) => {
              // Its own menu and picker give the focus back: saved here, the title would lose a
              // space typed before what they insert.
              if (e.relatedTarget?.closest('[data-editor-portal]')) return
              setEditing(false)
              onBlur()
            }}
            onKeyDown={onKeyDown}
          >
            {title}
          </div>
        </PageTitleMenu>
      </h1>
    )
  }

  // Rich display mode: render parsed title with pill chips
  return (
    <div className="relative group flex flex-auto min-w-0 items-center">
      <h1 dir="auto" className={HEADING_CLASS}>
        <div
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- rich display surface hosting parsed pill chips; <input>/<textarea> cannot render that markup
          role="textbox"
          tabIndex={0}
          aria-label={t('pageHeader.pageTitle')}
          className={TITLE_CLASS}
          onClick={() => {
            setEditing(true)
            requestAnimationFrame(() => {
              titleRef.current?.focus()
            })
          }}
          onFocus={() => {
            setEditing(true)
            requestAnimationFrame(() => {
              if (titleRef.current) focusEndOf(titleRef.current)
            })
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setEditing(true)
              requestAnimationFrame(() => {
                titleRef.current?.focus()
              })
            }
          }}
        >
          {/* PageTitleEditor wraps content in role="textbox"; keep chips inert
            to avoid nested-interactive. `onTagClick` is threaded so the gate
            can be flipped later. See . */}
          {renderRichContent(title, { interactive: false, onTagClick, ...richCallbacks })}
        </div>
      </h1>
      <Pencil
        aria-hidden="true"
        className="absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-60 group-focus-within:opacity-60 transition-opacity pointer-events-none"
      />
    </div>
  )
}
