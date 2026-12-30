import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { convertBlockContent, sourceAsCode } from '@/lib/block-type-convert'

/**
 * Shared "toggle code block" chain used by the keyboard shortcut, toolbar
 * buttons, language picker, and slash command. Centralised so the
 * `focus('end')` workaround for tiptap 3.23.6's `deleteSelection`
 * regression (PR ueberdosis/tiptap#7848) lives in exactly one place.
 *
 * The regression: after `deleteSelection` on an emptied doc, the
 * selection collapses to position 0 — outside the first node. The
 * subsequent `toggleCodeBlock` creates the code block but the cursor
 * stays outside it, so the next keystroke / `insertContent` lands in a
 * fresh paragraph above the empty code block instead of inside it.
 *
 * Re-anchoring with `focus('end')` is sound only while the roving doc
 * holds a SINGLE top-level node (then doc-end ≡ end-of-toggled-node).
 * The doc can transiently hold several paragraphs — a plain-text paste
 * with blank lines parses to a multi-paragraph doc that the blur path
 * splits into sibling blocks (`shouldSplitOnBlur`/`splitBlock`) — and
 * there `focus('end')` would yank the caret out of the new code block
 * into the LAST node. The re-anchor is therefore gated on
 * `doc.childCount === 1`, the state the upstream regression actually
 * produces.
 *
 * Lives in its own module (rather than alongside the `CodeBlockWithShortcut`
 * extension in `use-roving-editor.ts`) so consumer modules — toolbar,
 * slash-command, etc. — can import the helper without pulling in the
 * full set of TipTap extensions and the `Extension` re-export from
 * `@tiptap/react` that lives in `use-roving-editor.ts`. Tests that
 * mock `@tiptap/react` minimally then don't need to mirror that whole
 * surface.
 *
 * Remove when upstream tiptap restores selection-after-delete to land
 * inside the post-delete node, or when we move to a multi-block editor
 * (where doc-end is no longer the toggled node's end).
 */
export function toggleCodeBlockSafely(editor: Editor, attributes?: { language: string }): void {
  if (quoteToCode(editor, attributes)) return
  let chain = editor.chain().focus()
  let allMadeCode = () => true
  if (editor.state?.selection) {
    chain = chain.command(({ tr, state }) => {
      allMadeCode = spellOut(tr, state)
      return true
    })
  }
  chain = chain.toggleCodeBlock(attributes)
  if (editor.state?.selection) {
    // A line the toggle leaves as it is, as one with a list under it, keeps its chips and marks.
    chain = chain.command(({ tr }) => {
      if (!allMadeCode()) tr.setMeta('preventDispatch', true)
      return true
    })
  }
  // Single-node doc: doc-end is the toggled node's end, so the workaround is
  // safe. Multi-node doc: skip it — toggleCodeBlock keeps the caret inside
  // the toggled node, and re-anchoring would move it into the last node.
  // Chain-recording editor stubs in component tests don't model `state`;
  // they keep the historical single-node chain shape (same fallback pattern
  // as use-block-keyboard's structural probes for test doubles).
  // With text in the node the caret is in it, and stays where it is.
  const doc = editor.state?.doc
  if ((doc?.childCount ?? 1) === 1 && !doc?.firstChild?.content.size) {
    chain.focus('end')
  }
  chain.run()
}

/** Write what code cannot hold in the selected lines, a chip, a picture or a mark, as its Markdown: toggled, it would be dropped. Returns whether all of it was then made code. */
function spellOut(tr: Transaction, state: EditorState): () => boolean {
  const { codeBlock } = state.schema.nodes
  if (!codeBlock) return () => true
  // The toggle takes a line out of its list only where no selected line can be made code in place.
  let lifts = true
  const { from, to } = tr.selection
  tr.doc.nodesBetween(from, to, (block, _pos, parent, index) => {
    if (block.isTextblock && parent?.canReplaceWith(index, index + 1, codeBlock)) lifts = false
  })
  const runs: { from: number; to: number; source: string }[] = []
  tr.doc.nodesBetween(from, to, (block, pos, parent, index) => {
    if (!block.isTextblock) return true
    // A line in a table cell is never made code.
    if (block.type.spec.code || parent?.type.spec['tableRole']) return false
    if (!lifts && !parent?.canReplaceWith(index, index + 1, codeBlock)) return false
    let run: PMNode[] = []
    const end = (at: number) => {
      const source = serialize({
        type: 'doc',
        content: [{ type: 'paragraph', content: run.map((node) => node.toJSON()) }],
      } as DocNode)
      if (run.length > 0) {
        const size = run.reduce((sum, { nodeSize }) => sum + nodeSize, 0)
        runs.push({ from: at - size, to: at, source: sourceAsCode(source) })
      }
      run = []
    }
    block.forEach((node, offset) => {
      if (node.isText && node.marks.length === 0) end(pos + 1 + offset)
      else run.push(node)
    })
    end(pos + 1 + block.content.size)
    return false
  })
  for (const run of runs.toReversed()) {
    tr.replaceWith(run.from, run.to, tr.doc.type.schema.text(run.source))
  }
  const written = runs.map((run) => tr.mapping.map(run.from, -1) + 1)
  const before = tr.steps.length
  return () =>
    written.every((at) => {
      const { parent } = tr.doc.resolve(tr.mapping.slice(before).map(at))
      return parent.type.spec.code === true
    })
}

/** Make the quote or callout the caret is in one code block of its source: toggled inside it, only the caret's line would be. */
function quoteToCode(editor: Editor, attributes?: { language: string }): boolean {
  const $from = editor.state?.selection?.$from
  if (!$from || $from.parent.type.spec.code) return false
  for (let depth = 1; depth < $from.depth; depth += 1) {
    const quote = $from.node(depth)
    if (quote.type.name !== 'blockquote') continue
    const from = $from.before(depth)
    const source = serialize({ type: 'doc', content: [quote.toJSON()] } as DocNode)
    const text = convertBlockContent(source, 'code').split('\n').slice(1, -1).join('\n')
    return editor
      .chain()
      .focus()
      .command(({ tr, state }) => {
        const { codeBlock } = state.schema.nodes
        if (!codeBlock) return false
        const code = codeBlock.create(attributes, text === '' ? null : state.schema.text(text))
        tr.replaceWith(from, from + quote.nodeSize, code)
        return true
      })
      .setTextSelection(from + 1 + text.length)
      .run()
  }
  return false
}
