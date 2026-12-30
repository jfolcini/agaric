/**
 * PageSourceBuffer — the text of *Edit as Markdown*: a
 * plain-text TipTap editor whose lines carry their block ids
 * (`@/editor/source-buffer`), with the block editor's `[[`, `#` and `((`
 * searches behind its pickers and its toolbar above it (`PageSourceToolbar`).
 * `PageSourceEditor` reaches it only through a dynamic import, so TipTap
 * stays off the startup path.
 */

import type { Node as PMNode } from '@tiptap/pm/model'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import type React from 'react'
import { useEffect, useEffectEvent, useImperativeHandle, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { PageSourceToolbar } from '@/components/pages/PageSourceToolbar'
import { pageAnchors } from '@/editor/anchor-block'
import { type ScrollPlace, scrollRowTo } from '@/editor/page-mode/page-mode-switch'
import {
  linesContent,
  readLines,
  sourceBufferExtensions,
  type SourceLines,
} from '@/editor/source-buffer'
import { pickerOpen, SourceBufferPickers } from '@/editor/source-buffer-pickers'
import { activeUlidToken } from '@/editor/source-buffer-ulids'
import { isEditableTarget } from '@/lib/keyboard-config'

/** Clear of the toolbar, which sticks to the top of the view. */
const UNDER_TOOLBAR = 96

/** Clear of the row with Save and Cancel, which sticks to its foot. */
const ABOVE_ACTIONS = 56

function lineStart(doc: PMNode, index: number): number {
  let from = 1
  for (let i = 0; i < index; i += 1) from += doc.child(i).nodeSize
  return from
}

export interface PageSourceBufferHandle {
  /** Focus the buffer with line `index`, counted from 0, selected, when it has that line. */
  selectLine: (index: number) => void
  focus: () => void
}

export interface PageSourceBufferProps {
  pageId: string
  /** The lines the buffer opens with; a new buffer, by `key`, opens with others. */
  initial: SourceLines
  /** The names beyond a to z of the page's space (`PageBuffer`). */
  propertyNames?: string[] | undefined
  /** The block whose line takes the cursor, and how far down the view it goes; null for the start. */
  openAt: ScrollPlace | null
  /** The page's line ids as loaded: the only ids a paste or a drop brings in. */
  pageIds: ReadonlyArray<string | null>
  readOnly: boolean
  /** Out of sight, as while Preview or Changes shows in its place; its text and history are kept. */
  hidden: boolean
  /** Whether the toolbar's Save, on touch, is off with nothing to save. */
  nothingToSave: boolean
  label: string
  describedBy: string
  className: string
  onChange: (lines: SourceLines) => void
  /** Sees each keydown but an open picker's, before the editor; true when it handled it. */
  onKeyDown: (event: KeyboardEvent) => boolean
  onSave: () => void
  onCancel: () => void
  ref?: React.Ref<PageSourceBufferHandle>
}

export function PageSourceBuffer({
  pageId,
  initial,
  propertyNames,
  openAt,
  pageIds,
  readOnly,
  hidden,
  nothingToSave,
  label,
  describedBy,
  className,
  onChange,
  onKeyDown,
  onSave,
  onCancel,
  ref,
}: PageSourceBufferProps): React.ReactElement {
  const { t } = useTranslation()
  const { searchPages, searchTags, searchBlockRefs } = useBlockResolve()
  // One options object for the editor's life: `useEditor` re-applies options
  // that change identity.
  const [options] = useState(() => ({
    extensions: [
      ...sourceBufferExtensions(pageIds),
      SourceBufferPickers.configure({
        searchPages,
        searchTags,
        searchBlockRefs,
        searchHeadings: pageAnchors(() => pageId).searchHeadings,
      }),
    ],
    content: linesContent(initial, propertyNames),
    // Built in an effect: a lazily loaded editor built during render can be
    // reclaimed by TipTap's unmount timer before it mounts (use-roving-editor).
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        'aria-describedby': describedBy,
        spellcheck: 'false',
        'data-testid': 'page-source-editor',
        class: className,
      },
      scrollThreshold: { top: 0, right: 0, bottom: ABOVE_ACTIONS, left: 0 },
      scrollMargin: { top: 5, right: 5, bottom: 5 + ABOVE_ACTIONS, left: 5 },
    },
  }))
  const editor = useEditor(options)

  const open = useEffectEvent((opened: Editor) => {
    const at = openAt?.blockId ?? null
    const line = at === null ? -1 : initial.lineIds.indexOf(at)
    opened.commands.setTextSelection(lineStart(opened.state.doc, Math.max(line, 0)))
    // The text took its time: whoever went on to the title meanwhile keeps the keyboard.
    if (!isEditableTarget(document.activeElement)) {
      opened.view.focus()
      if (line < 0) opened.commands.scrollIntoView()
    }
    const { dom } = opened.view
    const box = dom.closest<HTMLElement>('#main-content')
    const row = dom.children[line]
    if (box && row) scrollRowTo(box, row, Math.max(openAt?.top ?? 0, UNDER_TOOLBAR))
  })
  useEffect(() => {
    if (editor !== null) open(editor)
  }, [editor])

  useEffect(() => {
    if (editor === null) return
    const update = (): void => onChange(readLines(editor.state.doc))
    editor.on('update', update)
    return () => {
      editor.off('update', update)
    }
  }, [editor, onChange])

  useEffect(() => {
    if (editor === null) return
    const dom = editor.view.dom
    // Ahead of ProseMirror's own listener, which claims every Escape and acts
    // on no key while the buffer is read-only; an open picker's keys are its own.
    const keydown = (event: KeyboardEvent): void => {
      if (!pickerOpen(editor.state) && onKeyDown(event)) event.preventDefault()
    }
    dom.addEventListener('keydown', keydown, true)
    return () => dom.removeEventListener('keydown', keydown, true)
  }, [editor, onKeyDown])

  // The title of the ULID token the cursor touches, for assistive tech, which
  // the hint the stylesheet draws does not reach.
  const [tokenTitle, setTokenTitle] = useState('')
  useEffect(() => {
    if (editor === null) return
    const announce = (): void => {
      const hint = activeUlidToken(editor.state)?.hint ?? null
      const key = hint?.deleted === true ? 'pageSource.ulidHintDeleted' : 'pageSource.ulidHint'
      setTokenTitle(hint === null ? '' : t(key, { title: hint.label }))
    }
    editor.on('transaction', announce)
    return () => {
      editor.off('transaction', announce)
    }
  }, [editor, t])

  useEffect(() => {
    if (editor === null) return
    editor.setEditable(!readOnly, false)
    editor.view.dom.setAttribute('aria-readonly', String(readOnly))
  }, [editor, readOnly])

  useImperativeHandle(
    ref,
    () => ({
      selectLine: (index) => {
        if (editor === null) return
        const { doc } = editor.state
        if (index < 0 || index >= doc.childCount) return
        const from = lineStart(doc, index)
        const to = from + doc.child(index).content.size
        editor.chain().setTextSelection({ from, to }).scrollIntoView().run()
        // Not TipTap's `focus`: ProseMirror focuses only an editable view, and a
        // refused save names its line while the buffer is still read-only.
        editor.view.dom.focus()
      },
      focus: () => {
        editor?.commands.focus()
      },
    }),
    [editor],
  )

  return (
    <div hidden={hidden}>
      {editor !== null && (
        <PageSourceToolbar
          editor={editor}
          pageId={pageId}
          saving={readOnly}
          nothingToSave={nothingToSave}
          onSave={onSave}
          onCancel={onCancel}
        />
      )}
      <EditorContent editor={editor} />
      <output className="sr-only">{tokenTitle}</output>
    </div>
  )
}
