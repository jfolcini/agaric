import { Editor } from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import { BulletList, ListItem } from '@tiptap/extension-list'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CheckboxInputRule } from '@/editor/extensions/checkbox-input-rule'
import { ListMarkerDecoration, setListMarkerMeta } from '@/editor/extensions/list-marker-decoration'
import { GivenByMarker, MarkerBefore } from '@/editor/extensions/typed-marker'

describe('CheckboxInputRule extension', () => {
  it('creates without error', () => {
    const ext = CheckboxInputRule.configure({})
    expect(ext).toBeDefined()
  })

  it('has name "checkboxInputRule"', () => {
    const ext = CheckboxInputRule.configure({})
    expect(ext.name).toBe('checkboxInputRule')
  })

  it('is an Extension type (not Node or Mark)', () => {
    expect(CheckboxInputRule.type).toBe('extension')
  })

  it('has the expected default options', () => {
    const ext = CheckboxInputRule.configure({})
    expect(ext.options.onCheckbox).toBeNull()
  })

  it('accepts onCheckbox callback', () => {
    const cb = () => {}
    const ext = CheckboxInputRule.configure({ onCheckbox: cb })
    expect(ext.options.onCheckbox).toBe(cb)
  })
})

/** The extension's two rules: the direct `- [ ] ` one, then the bare `[ ] ` one. */
function rulesOf(onCheckbox: ((state: string | null) => void) | null) {
  const ext = CheckboxInputRule.configure({ onCheckbox })
  const storage = { before: new MarkerBefore(() => false), given: new GivenByMarker() }
  const context = {
    options: ext.options,
    storage,
    editor: { state: { doc: { child: () => ({ textContent: '' }) } } },
  }
  const rules = ext.config.addInputRules?.call(context as any)
  const direct = rules?.[0]
  const bare = rules?.[1]
  if (!direct || !bare) throw new Error('the extension has two rules')
  return { direct, bare, count: rules.length }
}

describe('Checkbox rule patterns (#5160 D6)', () => {
  const { direct, bare } = rulesOf(null)
  const directRe = direct.find as RegExp
  const bareRe = bare.find as RegExp

  it('the direct rule matches every checkbox of the alphabet after `- `', () => {
    for (const marker of [' ', '/', 'x', 'X', '-']) {
      expect(directRe.test(`- [${marker}] `)).toBe(true)
      expect(bareRe.test(`- [${marker}] `)).toBe(false)
    }
  })

  it('the bare rule matches every checkbox of the alphabet at the start', () => {
    for (const marker of [' ', '/', 'x', 'X', '-']) {
      expect(bareRe.test(`[${marker}] `)).toBe(true)
      expect(directRe.test(`[${marker}] `)).toBe(false)
    }
  })

  it('neither matches an unknown marker, a missing space, or leading text', () => {
    for (const text of [
      '- []',
      '- [ ]x',
      '- [ ]',
      '- [?] ',
      'text - [ ] ',
      '[ ]',
      '[?] ',
      'x [x] ',
    ]) {
      expect(directRe.test(text)).toBe(false)
      expect(bareRe.test(text)).toBe(false)
    }
  })
})

describe('CheckboxInputRule input rules', () => {
  it('extension has exactly 2 input rules (direct `- [ ] ` and bare `[ ] `)', () => {
    expect(rulesOf(null).count).toBe(2)
  })

  it.each([
    ['- [ ] ', 'TODO'],
    ['- [/] ', 'DOING'],
    ['- [x] ', 'DONE'],
    ['- [X] ', 'DONE'],
    ['- [-] ', 'CANCELLED'],
  ])(
    'the direct handler of %j deletes the trigger and calls onCheckbox with %s',
    (typed, state) => {
      const onCheckbox = vi.fn()
      const { direct } = rulesOf(onCheckbox)
      const mockState = {
        selection: { $from: { parent: { textBetween: () => typed }, parentOffset: 6 } },
        doc: {},
        tr: { delete: vi.fn() },
      }
      const mockRange = { from: 1, to: 7 }
      direct.handler({
        state: mockState,
        range: mockRange,
        match: typed.match(direct.find as RegExp) as RegExpMatchArray,
      } as unknown as Parameters<typeof direct.handler>[0])
      expect(mockState.tr.delete).toHaveBeenCalledWith(1, 7)
      expect(onCheckbox).toHaveBeenCalledWith(state)
    },
  )
})

// ── Real-editor integration ─────────────────────────────────────────────
//
// These tests boot a real TipTap Editor with the CheckboxInputRule wired
// up and drive the input rule by typing/inserting text via the official
// `applyInputRules: true` option on `insertContent`. The TipTap input
// rule plugin schedules its `run()` via setTimeout(0), so each test
// awaits a microtask flush before asserting.
//
// We cover:
//   1. Type `- [ ] ` at the start of a paragraph  → onCheckbox(TODO)
//   2. Type `- [x] ` at the start                 → onCheckbox(DONE)
//   3. Type `- [X] ` (uppercase X)                → onCheckbox(DONE)
//   4. Mid-line typing of `- [ ] `                → does NOT trigger
//   5. Inside an existing checkbox-prefixed paragraph (not at start) →
//      does NOT re-trigger
//   6. Inside a code block                        → does NOT trigger
//   7. Pasting `- [ ] ` (no applyInputRules meta) → does NOT trigger
//   8. Undo after the rule fires                  → text is restored
//   9. With onCheckbox null (default), text is still deleted, no crash
//  10. Plugin is registered on the editor view
//  11. Boot does not leave orphaned popups (Pitfall 23)

describe('CheckboxInputRule real-editor integration', () => {
  let editor: Editor | undefined

  afterEach(() => {
    editor?.destroy()
    editor = undefined
  })

  /**
   * Build a minimal editor with the rule wired up. Includes UndoRedo so
   * we can drive Ctrl+Z (`editor.commands.undo()`) tests, and CodeBlock
   * so we can verify the rule does NOT fire inside code blocks.
   */
  function buildEditor(
    onCheckbox: ((state: string | null) => void) | null,
    initialText = '',
  ): Editor {
    return new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        CodeBlock,
        CheckboxInputRule.configure({ onCheckbox }),
      ],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: initialText ? [{ type: 'text', text: initialText }] : [],
          },
        ],
      },
    })
  }

  /**
   * The input rule plugin defers `run()` via setTimeout(0) when fired
   * from the `applyInputRules` meta path. Flush both microtasks and the
   * timer queue so assertions see the post-rule state.
   */
  async function flushInputRule(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it('typing "- [ ] " at the start of a paragraph fires onCheckbox(TODO) and removes the trigger', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    // Cursor sits at start of empty paragraph (position 1).
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()

    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    // After the input rule deletes the trigger, the paragraph is empty.
    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  /** Put `text` in as one piece, as a phone's keyboard sends the space with the next word. */
  async function typePiece(ed: Editor, text: string): Promise<void> {
    const { view } = ed
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(text, from, to)
    if (!view.someProp('handleTextInput', (f) => f(view, from, to, text, insert))) {
      view.dispatch(insert())
    }
  }

  /** Put `text` in as a composition, whose rule runs once it is in the document. */
  async function compose(ed: Editor, text: string): Promise<void> {
    const { view } = ed
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText(text))
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    await flushInputRule()
  }

  it.each([
    ['[ ]', ' call', 'TODO'],
    ['[]', ' call', 'TODO'],
    ['- []', ' call', 'TODO'],
    ['- [x]', ' call', 'DONE'],
    ['', '- [/] call', 'DOING'],
  ])('%j and then %j in one piece is a task that keeps the words', async (typed, piece, state) => {
    for (const put of [typePiece, compose]) {
      const onCheckbox = vi.fn()
      editor?.destroy()
      editor = buildEditor(onCheckbox, typed)
      editor.commands.focus('end')
      await put(editor, piece)
      expect(onCheckbox.mock.calls).toEqual([[state]])
      expect(editor.state.doc.textContent).toBe('call')
      expect(editor.state.selection.from).toBe(5)
    }
  })

  it('leaves a checkbox the block keeps as text, however the text after it comes', async () => {
    const onCheckbox = vi.fn()
    for (const kept of ['[ ] one', '- [ ] one']) {
      editor?.destroy()
      editor = buildEditor(onCheckbox, kept)
      editor.commands.focus('end')
      await typePiece(editor, ' two')
      await compose(editor, ' three')
      expect(editor.state.doc.textContent).toBe(`${kept} two three`)
    }
    expect(onCheckbox).not.toHaveBeenCalled()
  })

  it('typing "- [x] " fires onCheckbox(DONE)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [x] ', { applyInputRules: true })
    await flushInputRule()

    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('DONE')
    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  it('typing "- [X] " (uppercase) fires onCheckbox(DONE)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [X] ', { applyInputRules: true })
    await flushInputRule()

    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('DONE')
    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  it.each([
    ['- [/] ', 'DOING'],
    ['- [-] ', 'CANCELLED'],
  ])('typing %j fires onCheckbox(%s) (#5160 P9)', async (typed, state) => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent(typed, { applyInputRules: true })
    await flushInputRule()

    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith(state)
    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  it.each([
    ['[ ] ', 'TODO'],
    ['[] ', 'TODO'],
    ['[/] ', 'DOING'],
    ['[X] ', 'DONE'],
    ['[-] ', 'CANCELLED'],
  ])(
    'a bare %j at the start of the block fires onCheckbox(%s), as in the buffer (X11)',
    async (typed, state) => {
      const onCheckbox = vi.fn()
      editor = buildEditor(onCheckbox)
      editor.commands.insertContent(typed, { applyInputRules: true })
      await flushInputRule()

      expect(onCheckbox).toHaveBeenCalledTimes(1)
      expect(onCheckbox).toHaveBeenCalledWith(state)
      expect(editor.state.doc.child(0).textContent).toBe('')
    },
  )

  it('a bare "[ ] " at the start of a LATER paragraph of the block stays literal', async () => {
    const onCheckbox = vi.fn()
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        CheckboxInputRule.configure({ onCheckbox }),
      ],
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'first' }] },
          { type: 'paragraph' },
        ],
      },
    })
    editor.commands.focus('end')
    editor.commands.insertContent('[ ] ', { applyInputRules: true })
    await flushInputRule()

    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(1).textContent).toBe('[ ] ')
  })

  it('typing "- [ ] " mid-line does NOT trigger the rule (regex anchors at start of textblock)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox, 'hello ')
    // Move cursor to end of 'hello ' so the next insert is mid-line.
    editor.commands.focus('end')
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()

    // textBefore = 'hello - [ ] ' which does NOT match /^- \[ \] $/.
    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('hello - [ ] ')
  })

  it('appending after a paragraph that already starts with "- [ ] " does NOT re-trigger', async () => {
    // Initial paragraph already contains "- [ ] task". The cursor is at
    // the end; typing a single space should not refire the input rule
    // because the checkbox was there before it.
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox, '- [ ] task')
    editor.commands.focus('end')
    await typePiece(editor, ' ')

    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('- [ ] task ')
  })

  it('typing "- [ ] " inside a code block does NOT trigger', async () => {
    const onCheckbox = vi.fn()
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        CodeBlock,
        CheckboxInputRule.configure({ onCheckbox }),
      ],
      content: {
        type: 'doc',
        content: [{ type: 'codeBlock', content: [] }],
      },
    })
    editor.commands.focus('end')
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()

    // The InputRule plugin's run() bails out for code-marked / code-block
    // contexts ($from.parent.type.spec.code), so the rule must not fire.
    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('- [ ] ')
  })

  it('pasting (no applyInputRules meta) does NOT trigger the rule', async () => {
    // Default insertContent does not set the applyInputRules meta —
    // mirrors paste behavior, which dispatches text without going through
    // handleTextInput. The rule must remain inert.
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [ ] ') // no { applyInputRules: true }
    await flushInputRule()

    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('- [ ] ')
  })

  it('undoInputRule restores the typed text in a single step', async () => {
    // ProseMirror's standard "undo input rule" command (bound to
    // Backspace by default, immediately after a rule fires) restores
    // the user's literal typed text. This is the behaviour the user
    // sees when they hit Ctrl+Z / Backspace right after `- [ ] `
    // disappears: the trigger comes back so they can correct it.
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()

    // Pre-undo: rule fired, paragraph is empty.
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    expect(editor.state.doc.child(0).textContent).toBe('')

    const undid = editor.commands.undoInputRule()
    expect(undid).toBe(true)

    // After undoInputRule, the typed text reappears.
    expect(editor.state.doc.child(0).textContent).toBe('- [ ] ')
  })

  it('rule with onCheckbox=null still deletes the trigger text without crashing', async () => {
    // Default options have `onCheckbox: null`. The handler uses optional
    // chaining (`this.options.onCheckbox?.(...)`) so the deletion still
    // runs even when no callback is registered.
    editor = buildEditor(null)
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()

    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  it('extension registers an inputRules ProseMirror plugin on the editor view', () => {
    editor = buildEditor(vi.fn())
    // The TipTap input-rules plugin sets `isInputRules: true` on its
    // PluginSpec (see core/src/InputRule.ts).
    const hasInputRulesPlugin = editor.view.state.plugins.some(
      (p) => (p as unknown as { spec: { isInputRules?: boolean } }).spec.isInputRules === true,
    )
    expect(hasInputRulesPlugin).toBe(true)
  })

  it('booting the extension does not leave orphaned suggestion-popup elements (Pitfall 23)', () => {
    // CheckboxInputRule has no popup / portal — it's a pure text rule.
    // This regression-guards against a future change accidentally
    // wiring a portal in without registering it via
    // EDITOR_PORTAL_SELECTORS.
    editor = buildEditor(vi.fn())
    expect(document.querySelectorAll('.suggestion-popup').length).toBe(0)
    expect(document.querySelectorAll('[data-editor-portal]').length).toBe(0)
  })

  it('rule fires only once for a single matching insert (no double-fire)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flushInputRule()
    // A single matching insert must produce exactly one onCheckbox call.
    expect(onCheckbox).toHaveBeenCalledTimes(1)
  })
})

// When BulletList is registered, its `- ` rule fires on the space
// after the dash and wraps the line in a bulletList before `- [ ] ` can
// match. These tests drive the realistic char-by-char typed path (each
// character a separate input) with BulletList + ListItem present, asserting
// the bullet-unwrap rules recover the task and don't fire spuriously.
describe('CheckboxInputRule — typed path under BulletList shadowing (#1494)', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  function buildEditor(
    onCheckbox: ((state: string | null) => void) | null,
    content: Array<Record<string, unknown>> = [{ type: 'paragraph' }],
  ): Editor {
    return new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        BulletList,
        ListItem,
        CheckboxInputRule.configure({ onCheckbox }),
      ],
      content: { type: 'doc', content },
    })
  }

  // Type one character at a time through the SAME synchronous path real
  // keystrokes take: ProseMirror calls `handleTextInput` per character and
  // returns on the first plugin that handles it (`view.someProp` short-
  // circuits). We replicate that here instead of `insertContent(ch, {
  // applyInputRules: true })`.
  //
  // The `applyInputRules` meta path is NOT equivalent: it defers each input-
  // rule plugin's `run()` to an independent `setTimeout(0)` with NO cross-
  // plugin short-circuit. With BulletList + CheckboxInputRule both present,
  // the trigger space queues two timers; the first fires the unwrap and
  // collapses the one-item list, then the second resolves the now-stale
  // cursor position against the shrunken doc and throws an unhandled
  // `RangeError: Position N out of range`. That escapes into the timer queue
  // and fails the whole suite (vitest exits 1) even though every assertion
  // passes. Production never hits it because `handleTextInput` short-circuits
  // synchronously — so we drive that path and keep the test honest.
  function typeChars(ed: Editor, s: string): void {
    const { view } = ed
    for (const ch of s) {
      const { from, to } = view.state.selection
      // Insert the literal character first (mirrors the DOM mutation), then
      // run the input-rule handlers synchronously over it.
      const handled = view.someProp('handleTextInput', (f) =>
        f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
      )
      if (!handled) {
        view.dispatch(view.state.tr.insertText(ch, from, to))
      }
    }
  }

  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it('typing "- [ ] " char-by-char fires onCheckbox(TODO) and leaves a single empty paragraph', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    typeChars(editor, '- [ ] ')
    await flush()
    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it.each(['[] ', '[ ] ', '- [ ] '])(
    'the undo of %j gives the sign back and asks for the state before it, and a redo takes both again',
    (sign) => {
      const onCheckbox = vi.fn()
      editor = buildEditor(onCheckbox)
      const text = () => editor?.state.doc.textContent
      const asked = () => onCheckbox.mock.calls.flat()
      typeChars(editor, sign)
      expect([text(), asked()]).toEqual(['', ['TODO']])

      editor.commands.undo()
      expect([text(), asked()]).toEqual([sign.replace('- ', ''), ['TODO', null]])
      editor.commands.redo()
      expect([text(), asked()]).toEqual(['', ['TODO', null, 'TODO']])
      // A later change and its undo are neither.
      typeChars(editor, 'call')
      editor.commands.undo()
      expect([text(), asked()]).toEqual(['', ['TODO', null, 'TODO']])
    },
  )

  it('the undo of a checkbox typed on a bullet gives the bullet back too, and a redo takes it', async () => {
    const calls: unknown[] = []
    editor = new Editor({
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        ListMarkerDecoration,
        CheckboxInputRule.configure({
          onCheckbox: (state) => calls.push(state),
          onListStyle: (style) => calls.push(style),
        }),
      ],
      content: '<p>milk</p>',
    })
    const { view } = editor
    view.dispatch(setListMarkerMeta(view.state.tr, { style: 'bullet', ordinal: undefined }))
    typeChars(editor, '[] ')
    editor.commands.undo()
    await flush()
    expect(calls).toEqual(['TODO', null, 'bullet'])
    editor.commands.redo()
    await flush()
    expect(calls).toEqual(['TODO', null, 'bullet', 'TODO'])
  })

  it('typing "- [x] " char-by-char fires onCheckbox(DONE)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    typeChars(editor, '- [x] ')
    await flush()
    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('DONE')
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('typing "- [X] " (uppercase) char-by-char fires onCheckbox(DONE)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    typeChars(editor, '- [X] ')
    await flush()
    expect(onCheckbox).toHaveBeenCalledWith('DONE')
  })

  it('bulk-inserted "- [ ] " still hits the direct rule with BulletList present', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    editor.commands.insertContent('- [ ] ', { applyInputRules: true })
    await flush()
    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('typing "- [/] " and "- [-] " char-by-char fires DOING and CANCELLED (#5160 P9)', async () => {
    for (const [typed, state] of [
      ['- [/] ', 'DOING'],
      ['- [-] ', 'CANCELLED'],
    ] as const) {
      const onCheckbox = vi.fn()
      editor?.destroy()
      editor = buildEditor(onCheckbox)
      typeChars(editor, typed)
      await flush()
      expect(onCheckbox, typed).toHaveBeenCalledTimes(1)
      expect(onCheckbox, typed).toHaveBeenCalledWith(state)
      expect(editor.getJSON(), typed).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    }
  })

  it.each([
    ['- [ ] ', 'TODO'],
    ['- [x] ', 'DONE'],
  ])(
    'typing "%s" at the start of "hello world" fires %s and keeps the text',
    async (typed, state) => {
      const onCheckbox = vi.fn()
      editor = buildEditor(onCheckbox, [
        { type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] },
      ])
      editor.commands.focus('start')
      typeChars(editor, typed)
      await flush()
      expect(onCheckbox).toHaveBeenCalledTimes(1)
      expect(onCheckbox).toHaveBeenCalledWith(state)
      expect(editor.getJSON()).toEqual({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }],
      })
      expect(editor.state.selection.from).toBe(1)
    },
  )

  it('bare "[ ] " (no dash) typed at the start of a plain paragraph fires TODO (X11)', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox)
    typeChars(editor, '[ ] ')
    await flush()
    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    expect(editor.state.doc.child(0).textContent).toBe('')
  })

  it('"[ ] " typed mid-paragraph stays literal', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox, [
      { type: 'paragraph', content: [{ type: 'text', text: 'note ' }] },
    ])
    editor.commands.focus('end')
    typeChars(editor, '[ ] ')
    await flush()
    expect(onCheckbox).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('note [ ] ')
  })

  it('"[ ] " typed inside a real multi-item bullet list does NOT unwrap or fire', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox, [
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
          },
          { type: 'listItem', content: [{ type: 'paragraph' }] },
        ],
      },
    ])
    editor.commands.focus('end')
    typeChars(editor, '[ ] ')
    await flush()
    expect(onCheckbox).not.toHaveBeenCalled()
    // Structure stays a bulletList; the second item keeps the literal text.
    expect(editor.state.doc.child(0).type.name).toBe('bulletList')
  })

  it('"[ ] " typed in an only item that holds a nested list keeps the nested list', async () => {
    const onCheckbox = vi.fn()
    editor = buildEditor(onCheckbox, [
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph' },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nested' }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
    editor.commands.setTextSelection(3)
    typeChars(editor, '[ ] ')
    await flush()
    expect(editor.state.doc.textContent).toBe('[ ] nested')
    expect(onCheckbox).not.toHaveBeenCalled()
  })
})
