/**
 * Unit tests for `toggleCodeBlockSafely` (T1 / #1022).
 *
 * The helper centralises the `focus('end')` workaround for tiptap 3.23.6's
 * `deleteSelection` regression (PR ueberdosis/tiptap#7848): after toggling a
 * code block on an emptied doc the selection collapses outside the node, so
 * we re-anchor to doc-end. Because the roving editor hosts ONE block per
 * instance, doc-end ≡ end-of-toggled-node.
 *
 * These tests pin the exact command chain and ordering with a minimal mock
 * editor — TipTap internals (what `toggleCodeBlock` actually mutates) are left
 * to TipTap's own suite.
 */

import { Editor } from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { describe, expect, it } from 'vitest'

import { fenceToCode } from '@/editor/fence-to-code'
import { openPage, rowsOf } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { toggleCodeBlockSafely } from '@/editor/toggle-code-block-safely'

/**
 * Minimal chainable editor stub. Every chain method records its name (and any
 * args) into `calls` and returns the proxy, so we can assert the exact chain
 * and ordering a single `toggleCodeBlockSafely` call produced.
 *
 * `childCount` models `editor.state.doc.childCount` — the re-anchor guard
 * only applies `focus('end')` on single-node docs.
 */
function makeMockEditor(childCount = 1) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const chainProxy: Record<string, unknown> = {
    focus: (...args: unknown[]) => {
      calls.push({ method: 'focus', args })
      return chainProxy
    },
    toggleCodeBlock: (...args: unknown[]) => {
      calls.push({ method: 'toggleCodeBlock', args })
      return chainProxy
    },
    run: (...args: unknown[]) => {
      calls.push({ method: 'run', args })
      return true
    },
  }
  const editor = {
    chain: () => chainProxy,
    state: { doc: { childCount } },
  } as unknown as Editor
  return { editor, calls }
}

/** Real TipTap editor attached to the DOM (mirrors use-block-keyboard tests). */
function makeRealEditor(content: Record<string, unknown>) {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, CodeBlock],
    content,
  })
  const cleanup = () => {
    editor.destroy()
    element.remove()
  }
  return { editor, cleanup }
}

describe('toggleCodeBlockSafely', () => {
  it('chains exactly focus() → toggleCodeBlock() → focus("end") → run()', () => {
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor)

    expect(calls.map((c) => c.method)).toEqual(['focus', 'toggleCodeBlock', 'focus', 'run'])
  })

  it('the first focus() takes no argument; the re-anchoring focus uses "end"', () => {
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor)

    // Two focus calls: the initial one (no arg) and the post-toggle re-anchor.
    const focusCalls = calls.filter((c) => c.method === 'focus')
    expect(focusCalls).toHaveLength(2)
    expect(focusCalls[0]?.args).toEqual([])
    expect(focusCalls[1]?.args).toEqual(['end'])
  })

  it('passes no attributes to toggleCodeBlock when none are given', () => {
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor)

    const toggle = calls.find((c) => c.method === 'toggleCodeBlock')
    // `undefined` (a bare attributes arg) — TipTap treats this as "no attrs".
    expect(toggle?.args).toEqual([undefined])
  })

  it.each([
    ['> one\n> two', '```js\none\ntwo\n```'],
    ['> [!TIP] run *it*', '```js\nrun *it*\n```'],
    ['> **a** and [l](https://e.example)', '```js\n**a** and [l](https://e.example)\n```'],
    ['> - a\n> - b', '```js\n- a\n- b\n```'],
    ['> arr\\[0\\] = a_b_c \\* 2', '```js\narr[0] = a_b_c * 2\n```'],
    ['> **a\\*b** `c\\*d` $\\{x\\}$', '```js\n**a*b** `c\\*d` $\\{x\\}$\n```'],
    ['> y\n> $$\n> \\{x\\} \\\\ a\\,b\n> $$', '```js\ny\n$$\n\\{x\\} \\\\ a\\,b\n$$\n```'],
    ['> see $a\\$b\\_$ \\*', '```js\nsee $a\\$b\\_$ *\n```'],
    ['> see [[01J00000000000000000000009]]', '```js\nsee [[01J00000000000000000000009]]\n```'],
  ])('makes all of %j one code block, the caret at its end', (stored, code) => {
    const editor = openPage([
      ['01J00000000000000000000001', 0, stored],
      ['01J00000000000000000000002', 0, 'next'],
    ])
    editor.commands.setTextSelection(4)

    toggleCodeBlockSafely(editor, { language: 'js' })

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual([code, 'next'])
    editor.commands.insertContent('!')
    expect(rowsOf(editor.state.doc)[0]?.[2]).toBe(code.replace('\n```', '!\n```'))
    editor.destroy()
  })

  it.each([
    [
      'see [[01J00000000000000000000009]] and 2 \\* 3',
      'see [[01J00000000000000000000009]] and 2 * 3',
    ],
    ['#[01J00000000000000000000009] **a `b`** c', '#[01J00000000000000000000009] **a `b`** c'],
    ['## a ![p](https://e.example/p.png)', 'a ![p](https://e.example/p.png)'],
    ['one\\\n**two**', 'one\n**two**'],
  ])('keeps the chips and marks of %j as their Markdown', (stored, code) => {
    const editor = openPage([
      ['01J00000000000000000000001', 0, stored],
      ['01J00000000000000000000002', 0, 'a *b*'],
      ['01J00000000000000000000003', 0, 'a *b*'],
    ])
    const third = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize
    editor.commands.setTextSelection({ from: 3, to: third - 2 })

    toggleCodeBlockSafely(editor)

    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual([
      `\`\`\`\n${code}\n\`\`\``,
      '```\na *b*\n```',
      'a *b*',
    ])
    editor.destroy()
  })

  it.each([
    ['alone', 6, ['```\nsee [[01J00000000000000000000009]] **a**\n```', 'b']],
    ['with the line below', 22, ['- see [[01J00000000000000000000009]] **a**', '```\nb\n```']],
  ])('keeps the chips and marks of a list item selected %s', (_what, to, rows) => {
    const editor = openPage([
      ['01J00000000000000000000001', 0, '- see [[01J00000000000000000000009]] **a**'],
      ['01J00000000000000000000002', 0, 'b'],
    ])
    editor.commands.setTextSelection({ from: 5, to })
    toggleCodeBlockSafely(editor)
    expect(rowsOf(editor.state.doc).map(([, , text]) => text)).toEqual(rows)
    editor.destroy()
  })

  it('leaves a list item with a list under it, which cannot be code, as it is', () => {
    const list = '- see [[01J00000000000000000000009]] **a**\n  - in'
    const editor = openPage([['01J00000000000000000000001', 0, list]])
    editor.commands.setTextSelection(6)
    toggleCodeBlockSafely(editor)
    expect(rowsOf(editor.state.doc)[0]?.[2]).toBe(list)
    editor.destroy()
  })

  it('keeps the words of a table cell, which cannot be code', () => {
    const table = '| a **b** | c |\n| --- | --- |\n| d | e |'
    const editor = openPage([['01J00000000000000000000001', 0, table]])
    editor.commands.setTextSelection(6)
    toggleCodeBlockSafely(editor)
    expect(rowsOf(editor.state.doc)[0]?.[2]).toBe(table)
    editor.destroy()
  })

  it('leaves the caret between the letters of a line that has some', () => {
    const { editor, cleanup } = makeRealEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one two' }] }],
    })
    editor.commands.setTextSelection(4)

    toggleCodeBlockSafely(editor)

    expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock')
    expect(editor.state.selection.head).toBe(4)
    cleanup()
  })

  it('passes the language attribute through to toggleCodeBlock', () => {
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor, { language: 'typescript' })

    const toggle = calls.find((c) => c.method === 'toggleCodeBlock')
    expect(toggle?.args).toEqual([{ language: 'typescript' }])
  })

  it('re-anchors AFTER toggling (focus("end") follows toggleCodeBlock)', () => {
    // The whole point of the helper: the cursor must land inside the freshly
    // toggled node. Assert the re-anchor focus comes strictly after the toggle.
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor, { language: 'rust' })

    const toggleIdx = calls.findIndex((c) => c.method === 'toggleCodeBlock')
    const reanchorIdx = calls.findIndex(
      (c, i) => c.method === 'focus' && i > toggleIdx && c.args[0] === 'end',
    )
    const runIdx = calls.findIndex((c) => c.method === 'run')
    expect(toggleIdx).toBeGreaterThanOrEqual(0)
    expect(reanchorIdx).toBeGreaterThan(toggleIdx)
    expect(runIdx).toBeGreaterThan(reanchorIdx)
  })

  it('does not call run() until the chain is fully built (run is last)', () => {
    const { editor, calls } = makeMockEditor()

    toggleCodeBlockSafely(editor)

    expect(calls.at(-1)?.method).toBe('run')
    expect(calls.filter((c) => c.method === 'run')).toHaveLength(1)
  })

  // `focus('end')` is doc-absolute, so it is only sound when the
  // doc holds a single top-level node (doc-end ≡ end-of-toggled-node). A
  // roving doc can transiently hold several paragraphs (plain-text paste with
  // blank lines, split on blur): re-anchoring there yanks the caret out of
  // the new code block into the LAST node, so subsequent typing lands in the
  // trailing paragraph as prose.
  describe('multi-node docs (finding 46)', () => {
    it('skips the focus("end") re-anchor when the doc has multiple children', () => {
      const { editor, calls } = makeMockEditor(2)

      toggleCodeBlockSafely(editor)

      expect(calls.map((c) => c.method)).toEqual(['focus', 'toggleCodeBlock', 'run'])
    })

    it('leaves the caret inside the new code block when the doc holds multiple paragraphs', () => {
      const { editor, cleanup } = makeRealEditor({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'alpha' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'bravo' }] },
        ],
      })
      try {
        // Caret inside the FIRST paragraph ('al|pha').
        editor.commands.setTextSelection(3)

        toggleCodeBlockSafely(editor)

        const { $from } = editor.state.selection
        expect($from.parent.type.name).toBe('codeBlock')
        expect($from.parent.textContent).toBe('alpha')

        // Typing lands in the code fence, not appended to trailing prose.
        editor.commands.insertContent('typed')
        expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock')
        expect(editor.state.doc.firstChild?.textContent).toContain('typed')
        expect(editor.state.doc.lastChild?.textContent).toBe('bravo')
      } finally {
        cleanup()
      }
    })

    it('re-anchors into the code block on an emptied single-node doc (upstream regression pin)', () => {
      const { editor, cleanup } = makeRealEditor({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '/code' }] }],
      })
      try {
        editor.commands.deleteRange({ from: 1, to: 6 })

        toggleCodeBlockSafely(editor)

        editor.commands.insertContent('typed')
        expect(editor.state.doc.childCount).toBe(1)
        expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock')
        expect(editor.state.doc.firstChild?.textContent).toBe('typed')
      } finally {
        cleanup()
      }
    })
  })
})

describe('fenceToCode', () => {
  const doc = (...texts: string[]) => ({
    type: 'doc',
    content: texts.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  })

  it.each([
    ['```', null],
    ['```js', 'js'],
    ['```c++', 'c++'],
  ])('makes the block %j code in the language %j', (typed, language) => {
    const { editor, cleanup } = makeRealEditor(doc(typed))
    editor.commands.focus('end')
    expect(fenceToCode(editor.state, editor.view.dispatch)).toBe(true)
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [{ type: 'codeBlock', attrs: { language } }],
    })
    editor.commands.insertContent('a')
    expect(editor.state.doc.firstChild?.textContent).toBe('a')
    cleanup()
  })

  it.each([
    ['text around the fence', ['``` and more'], 'end'],
    ['a fourth backtick', ['````'], 'end'],
    ['another paragraph', ['```', 'more'], 4],
    ['the caret before the fence', ['```'], 'start'],
  ] as const)('leaves a block with %s', (_, texts, caret) => {
    const { editor, cleanup } = makeRealEditor(doc(...texts))
    editor.commands.focus(caret)
    expect(fenceToCode(editor.state, editor.view.dispatch)).toBe(false)
    expect(editor.getJSON()).toEqual(doc(...texts))
    cleanup()
  })
})
