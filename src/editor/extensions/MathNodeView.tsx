/**
 * React node views for inline + block math.
 *
 * The editor models math as two atomic nodes whose LaTeX source lives in an
 * `attrs.latex` string:
 *   - `math_inline` → a `$…$` span, rendered inline via KaTeX.
 *   - `math_block`  → a `$$…$$` fenced block, rendered in KaTeX display mode.
 *
 * Both are ATOM nodes (no ProseMirror-managed inner text), so KaTeX renders the
 * raw `attrs.latex`. The source is edited via the node view's raw-source toggle
 * (a small field: one line for inline math, a text area for a display equation,
 * whose LaTeX can have several) — clicking the rendered math, or Enter or F2 on
 * it selected (`MathKeys`), reveals it, mirroring the Mermaid node view's
 * affordance.
 *
 * Error handling: invalid LaTeX never crashes the editor — `KatexMath` renders
 * with `throwOnError:false` (the source shows in KaTeX's error colour), and the
 * raw-source toggle is always available to fix it.
 *
 * KaTeX is lazy-loaded (React.lazy + Suspense) so the ~250 kB library stays out
 * of the editor/index chunk, exactly like the Mermaid node view.
 */

import { isAndroid } from '@tiptap/core'
import { type NodeViewProps, NodeViewWrapper } from '@tiptap/react'
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { writtenMath } from '@/editor/selected-math'
import { cn } from '@/lib/utils'

// Lazy-load KatexMath so KaTeX (+ its CSS) loads only when a math node renders.
const KatexMath = lazy(() =>
  import('@/components/rendering/KatexMath').then((m) => ({ default: m.KatexMath })),
)

interface MathNodeViewBodyProps {
  props: NodeViewProps
  display: boolean
}

function MathNodeViewBody({ props, display }: MathNodeViewBodyProps): React.ReactElement {
  const { node, updateAttributes, editor } = props
  const { t } = useTranslation()
  const latex = (node.attrs['latex'] as string | undefined) ?? ''
  const [showSource, setShowSource] = useState(false)
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null)

  const deletedRef = useRef(false)

  // Close the source editor. A whitespace-only atom has no canonical
  // serialized form: the serializer already drops it on emit, so an
  // atom wedged between two delimiter-wrapped runs makes serialize → parse →
  // serialize non-idempotent. Drop the invisible atom when the user finishes
  // editing its source rather than leaving it in the document. This runs on
  // CLOSE (blur / Enter / Escape), NOT on every `updateAttributes` keystroke,
  // so clearing the field to retype does not delete the node mid-edit.
  const closeSource = () => {
    if (latex.trim() === '') {
      // Guard the once-only delete against a concurrent block save/unmount
      // (the blur that triggers this can also tear the editor down); acting on
      // a destroyed editor throws (cf. the destroyed-editor guards).
      if (!deletedRef.current && !editor.isDestroyed) {
        deletedRef.current = true
        props.deleteNode()
      }
      return
    }
    setShowSource(false)
  }
  // The document-level capture listener below is registered once per
  // `showSource` toggle, so a plain closure would trap a render that predates
  // the user's edits (and `closeSource` reads `latex`). `useEffectEvent`
  // always dispatches to the newest committed `closeSource`, with no
  // latest-value ref mirror. The JSX `onBlur`
  // calls `closeSource` directly — an effect event must not be called from a
  // React event handler, and it does not need to be: that closure is already
  // this render's.
  const closeSourceFromKeydown = useEffectEvent(() => {
    if (props.selected) writtenMath.add(node)
    closeSource()
  })

  // While the LaTeX source field is shown:
  //  - focus it (revealing it via the rendered-math button preventDefaults the
  //    mousedown, so nothing else moves focus into the field), and
  //  - contain its keydowns. `use-block-keyboard` attaches a CAPTURE-phase
  //    keydown listener on the editor container (an ancestor of this node
  //    view), so Enter/Backspace/arrows typed here would flush/merge/navigate
  //    blocks based on the stale ProseMirror selection before the input ever
  //    sees them. A capture listener on `document` runs before that container
  //    listener — it is the only place the node view can intercept its own
  //    keys. Enter/Escape close the source editor and hand focus back to the
  //    contenteditable; everything else stays a plain input keystroke, and so
  //    does Shift+Enter in a display equation, which starts a line.
  useEffect(() => {
    if (!showSource) return undefined
    const field = inputRef.current
    field?.focus()
    // A text area starts with its caret before the text, an input after it.
    field?.setSelectionRange(field.value.length, field.value.length)
    const containKeys = (e: KeyboardEvent) => {
      if (e.target !== inputRef.current) return
      // Enter and Escape first end the word an input method is composing.
      // oxlint-disable-next-line typescript/no-deprecated -- WebKit fires compositionend before the confirming Enter, whose keydown is marked only by keyCode 229
      const composing = e.isComposing || e.keyCode === 229
      const closes = (e.key === 'Enter' && !(display && e.shiftKey)) || e.key === 'Escape'
      if (closes && !composing) {
        e.preventDefault()
        // Closing may drop an empty atom instead of just hiding the
        // source field; either way return focus to the contenteditable.
        closeSourceFromKeydown()
        editor.commands.focus()
      }
      e.stopPropagation()
    }
    document.addEventListener('keydown', containKeys, true)
    return () => document.removeEventListener('keydown', containKeys, true)
  }, [showSource, editor, display])

  const field = {
    className: 'rounded-sm border border-input bg-background px-1 font-mono text-sm',
    'data-testid': 'math-source-input',
    'aria-label': t('math.editSource'),
    value: latex,
    // stopPropagation so ProseMirror's own mousedown handling ignores
    // clicks in the field; the browser default still focuses the input
    // (the data-editor-portal tag below keeps the editor mounted).
    onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      updateAttributes({ latex: e.target.value }),
    // Enter/Escape live in the document-level capture listener above —
    // a React onKeyDown here would never fire (propagation is stopped
    // before React's root listener sees the event).
  }

  const wrapperClass = display ? 'math-block-node-view' : 'math-inline-node-view'
  // As `withChipEdges`; an equation is no part of a line.
  const edge = !display && isAndroid() && (
    <span className="chip-edge" data-find-skip="">
      {'\u00A0'}
    </span>
  )
  const testId = display ? 'math-block-node-view' : 'math-inline-node-view'

  return (
    <NodeViewWrapper
      as={display ? 'div' : 'span'}
      className={wrapperClass}
      data-testid={testId}
      // contentEditable=false — the LaTeX is an atom edited only via the source
      // field below, never as inline ProseMirror text.
      contentEditable={false}
    >
      {edge}
      {showSource ? (
        <span
          className={cn('math-source-editor', display ? 'block' : 'inline-flex items-center gap-1')}
          // The roving editor's blur guard (useEditorBlur Step 4a)
          // keeps the block mounted when focus moves into a `data-editor-portal`
          // element. Without it, focusing the input blurs the contenteditable,
          // which saves + unmounts the block and destroys this input under the
          // pointer before a single character can be typed.
          data-editor-portal=""
        >
          {display ? (
            // As tall as its lines and as wide as its text, in the column. `rows` counts the
            // lines where the WebView has no `field-sizing`.
            <textarea
              ref={inputRef}
              {...field}
              onBlur={() => closeSource()}
              rows={latex.split('\n').length}
              className={cn(field.className, 'block field-sizing-content w-full resize-none')}
            />
          ) : (
            <input ref={inputRef} {...field} onBlur={() => closeSource()} type="text" />
          )}
        </span>
      ) : (
        <button
          type="button"
          // A button sizes to its content, so a display equation's own scroller
          // never overflows and the column clips it; fill the column instead.
          className={cn(
            'math-rendered cursor-pointer focus-ring-visible',
            display && 'block w-full',
          )}
          data-testid="math-rendered"
          data-math-open
          aria-label={t('math.editSource')}
          // preventDefault on mousedown so clicking the math does not blur the
          // editor (a blur flushes the block + unmounts this node view).
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setShowSource(true)}
        >
          {latex.trim().length > 0 ? (
            <Suspense
              fallback={
                <span aria-busy="true" className="text-muted-foreground">
                  {latex}
                </span>
              }
            >
              <KatexMath latex={latex} display={display} />
            </Suspense>
          ) : (
            <span className="text-muted-foreground">{t('math.empty')}</span>
          )}
        </button>
      )}
      {edge}
    </NodeViewWrapper>
  )
}

export function MathInlineNodeView(props: NodeViewProps): React.ReactElement {
  return <MathNodeViewBody props={props} display={false} />
}

export function MathBlockNodeView(props: NodeViewProps): React.ReactElement {
  return <MathNodeViewBody props={props} display />
}
