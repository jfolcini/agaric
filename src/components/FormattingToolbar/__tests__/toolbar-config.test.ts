/**
 * Tests for toolbar-config — exported constants and factory functions.
 *
 * Validates:
 *  - Constants (CODE_LANGUAGES, LANG_SHORT) have expected values
 *  - Factory functions return arrays with the correct length and shape
 *  - Each ToolbarButtonConfig has required fields (icon, label, tip, action)
 *  - Editor-dependent factories call editor chain methods when actions are invoked
 *  - Event-only factories dispatch expected block events
 */

import { Editor as TipTapEditor } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import Document from '@tiptap/extension-document'
import Highlight from '@tiptap/extension-highlight'
import Italic from '@tiptap/extension-italic'
import Paragraph from '@tiptap/extension-paragraph'
import Strike from '@tiptap/extension-strike'
import Text from '@tiptap/extension-text'
import { describe, expect, it, vi } from 'vitest'

import type { ToolbarButtonConfig } from '@/components/FormattingToolbar/toolbar-config'
import {
  CODE_LANGUAGES,
  createHistoryButtons,
  createMarkToggles,
  createDateButtons,
  createRefsAndBlocks,
  createStructureButtons,
  createTaskButtons,
  LANG_SHORT,
  MARK_TOGGLE_SHORTCUT_IDS,
  markToggleState,
} from '@/components/FormattingToolbar/toolbar-config'
import { Underline } from '@/editor/extensions/underline'

// `dispatchBlockCommand` no longer broadcasts a legacy document
// CustomEvent (the broadcast had zero production listeners; the focus-keyed
// command bus is the only delivery path). These tests observe producer
// dispatches as document events, so shim the bus back onto `document`: the
// existing assertions keep pinning the producer contract — typed
// BLOCK_EVENTS key mapped to the expected event name, plus the detail
// payload — and fail if a producer stops dispatching or changes its detail.
vi.mock('@/stores/block-command-bus', async () => {
  const actual = await vi.importActual<typeof import('@/stores/block-command-bus')>(
    '@/stores/block-command-bus',
  )
  const { BLOCK_EVENTS } =
    await vi.importActual<typeof import('@/lib/block-event-names')>('@/lib/block-event-names')
  return {
    ...actual,
    dispatchBlockCommand: (name: keyof typeof BLOCK_EVENTS, detail?: unknown) => {
      document.dispatchEvent(new CustomEvent(BLOCK_EVENTS[name], { detail }))
    },
  }
})

// ── Mock editor ─────────────────────────────────────────────────────────

const mockRun = vi.fn()
const mockSetHardBreak = vi.fn(() => ({ run: mockRun }))
const mockFocus = vi.fn(() => ({
  toggleBold: vi.fn(() => ({ run: mockRun })),
  toggleItalic: vi.fn(() => ({ run: mockRun })),
  toggleCode: vi.fn(() => ({ run: mockRun })),
  toggleStrike: vi.fn(() => ({ run: mockRun })),
  toggleHighlight: vi.fn(() => ({ run: mockRun })),
  toggleUnderline: vi.fn(() => ({ run: mockRun })),
  toggleBlockquote: vi.fn(() => ({ run: mockRun })),
  insertContent: vi.fn(() => ({ run: mockRun })),
  undo: vi.fn(() => ({ run: mockRun })),
  redo: vi.fn(() => ({ run: mockRun })),
  setHardBreak: mockSetHardBreak,
}))
const mockChain = vi.fn(() => ({ focus: mockFocus }))

function makeEditor() {
  return { chain: mockChain } as never
}

// ── Helpers ─────────────────────────────────────────────────────────────

function assertValidConfig(btn: ToolbarButtonConfig): void {
  expect(typeof btn.label).toBe('string')
  expect(btn.label.length).toBeGreaterThan(0)
  expect(typeof btn.tip).toBe('string')
  expect(btn.tip.length).toBeGreaterThan(0)
  expect(typeof btn.action).toBe('function')
  expect(btn.icon).toBeDefined()
}

// ── Constants ───────────────────────────────────────────────────────────

describe('CODE_LANGUAGES', () => {
  it('contains 17 languages', () => {
    expect(CODE_LANGUAGES).toHaveLength(17)
  })

  it('includes core languages', () => {
    for (const lang of ['javascript', 'typescript', 'python', 'rust', 'bash', 'sql']) {
      expect(CODE_LANGUAGES).toContain(lang)
    }
  })

  it('entries are all unique', () => {
    expect(new Set(CODE_LANGUAGES).size).toBe(CODE_LANGUAGES.length)
  })
})

describe('LANG_SHORT', () => {
  it('has an entry for every CODE_LANGUAGE', () => {
    for (const lang of CODE_LANGUAGES) {
      expect(LANG_SHORT[lang]).toBeDefined()
      expect(typeof LANG_SHORT[lang]).toBe('string')
    }
  })

  it('maps javascript to JS', () => {
    expect(LANG_SHORT['javascript']).toBe('JS')
  })

  it('maps typescript to TS', () => {
    expect(LANG_SHORT['typescript']).toBe('TS')
  })
})

// ── createMarkToggles ───────────────────────────────────────────────────

describe('createMarkToggles', () => {
  it('returns 6 buttons', () => {
    const buttons = createMarkToggles(makeEditor())
    expect(buttons).toHaveLength(6)
  })

  it('each button has valid config shape', () => {
    const buttons = createMarkToggles(makeEditor())
    for (const btn of buttons) {
      assertValidConfig(btn)
      expect(btn.activeKey).toBeDefined()
    }
  })

  it('includes bold, italic, code, strikethrough, highlight, underline', () => {
    const buttons = createMarkToggles(makeEditor())
    const labels = buttons.map((b) => b.label)
    expect(labels).toEqual([
      'toolbar.bold',
      'toolbar.italic',
      'toolbar.code',
      'toolbar.strikethrough',
      'toolbar.highlight',
      'toolbar.underline',
    ])
  })

  it('actions invoke editor chain', () => {
    const editor = makeEditor()
    const buttons = createMarkToggles(editor)
    buttons[0]?.action()
    expect(mockChain).toHaveBeenCalled()
    expect(mockFocus).toHaveBeenCalled()
  })

  // Close the weak-coverage gap: each non-Bold mark toggle's
  // `action()` was only asserted for config shape, never invoked. Drive each
  // button's action individually and assert it calls the correct
  // `editor.chain().focus().toggleX().run()` command (not just `chain`/`focus`).
  // Uses a dedicated editor mock with STABLE per-command spies (the shared
  // `mockFocus` above recreates its toggle fns each call, so they can't be
  // asserted by reference).
  describe('each mark toggle invokes its specific editor chain command', () => {
    function makeMarkEditor() {
      const run = vi.fn()
      const toggles = {
        toggleBold: vi.fn(() => ({ run })),
        toggleItalic: vi.fn(() => ({ run })),
        toggleCode: vi.fn(() => ({ run })),
        toggleStrike: vi.fn(() => ({ run })),
        toggleHighlight: vi.fn(() => ({ run })),
        toggleUnderline: vi.fn(() => ({ run })),
      }
      const focus = vi.fn(() => toggles)
      const chain = vi.fn(() => ({ focus }))
      const editor = { chain } as never
      return { editor, chain, focus, run, toggles }
    }

    const cases = [
      { label: 'toolbar.bold', command: 'toggleBold' },
      { label: 'toolbar.italic', command: 'toggleItalic' },
      { label: 'toolbar.code', command: 'toggleCode' },
      { label: 'toolbar.strikethrough', command: 'toggleStrike' },
      { label: 'toolbar.highlight', command: 'toggleHighlight' },
      { label: 'toolbar.underline', command: 'toggleUnderline' },
    ] as const

    for (const { label, command } of cases) {
      it(`${label} action calls editor.chain().focus().${command}().run()`, () => {
        const { editor, chain, focus, run, toggles } = makeMarkEditor()
        const buttons = createMarkToggles(editor)
        const btn = buttons.find((b) => b.label === label)
        expect(btn).toBeDefined()

        btn?.action()

        expect(chain).toHaveBeenCalledTimes(1)
        expect(focus).toHaveBeenCalledTimes(1)
        expect(toggles[command]).toHaveBeenCalledTimes(1)
        expect(run).toHaveBeenCalledTimes(1)

        // The action must NOT invoke any sibling mark command.
        for (const other of Object.keys(toggles) as (keyof typeof toggles)[]) {
          if (other !== command) expect(toggles[other]).not.toHaveBeenCalled()
        }
      })
    }
  })
})

// ── MARK_TOGGLE_SHORTCUT_IDS ─────────────────────────────────────────────

// The mark-toggle label → shortcut-id map was previously re-declared
// locally in both FormatMenu and SelectionBubbleMenu. It now lives here as the
// single source of truth shared by both surfaces, so pin its exact entries to
// guard against silent divergence.
describe('MARK_TOGGLE_SHORTCUT_IDS', () => {
  it('maps the configurable mark toggles to their shortcut ids', () => {
    expect(MARK_TOGGLE_SHORTCUT_IDS).toEqual({
      'toolbar.bold': 'bold',
      'toolbar.italic': 'italic',
      'toolbar.underline': 'underline',
      'toolbar.code': 'inlineCode',
      'toolbar.strikethrough': 'strikethrough',
      'toolbar.highlight': 'highlight',
    })
  })

  // Every configurable mark in the map must correspond to a real button
  // produced by createMarkToggles, so the shortcut hints never target a
  // button that no longer renders.
  it('every mapped label is a real mark-toggle button', () => {
    const labels = new Set(createMarkToggles(makeEditor()).map((b) => b.label))
    for (const label of Object.keys(MARK_TOGGLE_SHORTCUT_IDS)) {
      expect(labels).toContain(label)
    }
  })
})

// ── createRefsAndBlocks ─────────────────────────────────────────────────

describe('createRefsAndBlocks', () => {
  it('returns 5 buttons', () => {
    const buttons = createRefsAndBlocks(makeEditor())
    expect(buttons).toHaveLength(5)
  })

  it('each button has valid config shape', () => {
    const buttons = createRefsAndBlocks(makeEditor())
    for (const btn of buttons) {
      assertValidConfig(btn)
    }
  })

  // Blockquote moved to the Turn into menu, so this group is now just
  // the inline ref/insert buttons (no block-type toggle).
  it('includes internalLink, insertBlockRef, insertTag, insertQuery, emoji', () => {
    const buttons = createRefsAndBlocks(makeEditor())
    const labels = buttons.map((b) => b.label)
    expect(labels).toEqual([
      'toolbar.internalLink',
      'toolbar.insertBlockRef',
      'toolbar.insertTag',
      'toolbar.insertQuery',
      'toolbar.emoji',
    ])
  })

  // Block-ref creation parity (mirrors the page-link button).
  describe('insertBlockRef button', () => {
    it('inserts the "((" trigger when there is no selection', () => {
      const editor = {
        chain: mockChain,
        state: { selection: { from: 3, to: 3 } },
      } as never
      const [, blockRef] = createRefsAndBlocks(editor)
      blockRef?.action()
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith('((')
    })

    it('resolves the selection into a block-ref when text is selected', () => {
      const resolveBlockRefFromSelection = vi.fn()
      const editor = {
        chain: mockChain,
        state: { selection: { from: 1, to: 5 } },
        commands: { resolveBlockRefFromSelection },
      } as never
      const [, blockRef] = createRefsAndBlocks(editor)
      blockRef?.action()
      expect(resolveBlockRefFromSelection).toHaveBeenCalledTimes(1)
    })
  })

  // Regression coverage for the "Insert tag" button: the AtTagPicker
  // extension requires `@` to be preceded by whitespace / NBSP / newline
  // (or be at the start of a block) to open the picker. If the button
  // inserts a bare `@` in the middle of a word, the picker silently no-ops
  // and the user sees an orphan `@` glyph instead of the suggestion popup.
  // See `src/editor/extensions/at-tag-picker.ts :: allowedPrefixes`.
  describe('insertTag button', () => {
    function makeTagEditor(opts: { from: number; prevChar: string }) {
      return {
        chain: mockChain,
        state: {
          selection: { from: opts.from },
          doc: {
            textBetween: (_f: number, _t: number) => opts.prevChar,
          },
        },
      } as never
    }

    it('inserts a bare "@" when the cursor is at the start of the block', () => {
      const editor = makeTagEditor({ from: 0, prevChar: '' })
      const [, , insertTag] = createRefsAndBlocks(editor)
      insertTag?.action()
      // Find the most recent insertContent call
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith('@')
    })

    it('inserts a bare "@" when the previous char is a space', () => {
      const editor = makeTagEditor({ from: 5, prevChar: ' ' })
      const [, , insertTag] = createRefsAndBlocks(editor)
      insertTag?.action()
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith('@')
    })

    it('inserts a bare "@" when the previous char is NBSP', () => {
      const editor = makeTagEditor({ from: 5, prevChar: '\u00A0' })
      const [, , insertTag] = createRefsAndBlocks(editor)
      insertTag?.action()
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith('@')
    })

    it('inserts a bare "@" when the previous char is a newline', () => {
      const editor = makeTagEditor({ from: 5, prevChar: '\n' })
      const [, , insertTag] = createRefsAndBlocks(editor)
      insertTag?.action()
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith('@')
    })

    it('prepends a space when the previous char is a letter (so the picker opens)', () => {
      const editor = makeTagEditor({ from: 5, prevChar: 'x' })
      const [, , insertTag] = createRefsAndBlocks(editor)
      insertTag?.action()
      const focusResult = mockFocus.mock.results.at(-1)?.value as {
        insertContent: ReturnType<typeof vi.fn>
      }
      expect(focusResult.insertContent).toHaveBeenCalledWith(' @')
    })
  })
})

// ── createStructureButtons ──────────────────────────────────────────────

describe('createStructureButtons', () => {
  // #1960 moved the block-type transforms into the Turn into menu; #5160 D2
  // put the "new line" insert here (Shift+Enter has no key on a phone).
  it('returns the New line and Attach file buttons', () => {
    const buttons = createStructureButtons(makeEditor())
    expect(buttons.map((b) => b.label)).toEqual(['toolbar.newLine', 'toolbar.attachFile'])
    for (const btn of buttons) assertValidConfig(btn)
  })

  it('Attach file sends its block command', () => {
    const heard = vi.fn()
    document.addEventListener('attach-file', heard)
    createStructureButtons(makeEditor())
      .find((b) => b.label === 'toolbar.attachFile')
      ?.action()
    document.removeEventListener('attach-file', heard)
    expect(heard).toHaveBeenCalledOnce()
  })

  it('New line inserts a hard break at the caret', () => {
    const [newLine] = createStructureButtons(makeEditor())
    newLine?.action()
    expect(mockSetHardBreak).toHaveBeenCalledOnce()
    expect(mockRun).toHaveBeenCalled()
  })

  it('New line outranks the long-tail inserts so it stays on a phone-width bar', () => {
    const [newLine] = createStructureButtons(makeEditor())
    const longTail = Math.max(
      ...[...createDateButtons(), ...createTaskButtons().slice(1)].map((b) => b.priority ?? 0),
    )
    expect(newLine?.priority ?? 0).toBeGreaterThan(longTail)
  })
})

// ── createTaskButtons / createDateButtons ───────

describe('the Task group configs', () => {
  it('each button has valid config shape', () => {
    for (const btn of [...createTaskButtons(), ...createDateButtons()]) {
      assertValidConfig(btn)
    }
  })

  it('the state toggle, the Date menu’s rows, then Properties', () => {
    expect(createTaskButtons().map((b) => b.label)).toEqual([
      'toolbar.todoToggle',
      'toolbar.properties',
    ])
    expect(createDateButtons().map((b) => b.label)).toEqual([
      'toolbar.insertDate',
      'toolbar.setDueDate',
      'toolbar.setScheduledDate',
    ])
  })

  // The three date pickers have `/date`, `/due`, `/scheduled` slash
  // twins (their canonical home), so they are demoted below the
  // high-frequency TODO toggle and drop into the overflow popover first.
  it('demotes the three date pickers below the TODO toggle so they overflow first (#265)', () => {
    const todo = createTaskButtons()[0]?.priority ?? 0
    for (const date of createDateButtons()) {
      expect(date.priority ?? 0).toBeLessThan(todo)
    }
  })

  it.each([
    ['toolbar.insertDate', 'open-date-picker'],
    ['toolbar.setDueDate', 'open-due-date-picker'],
    ['toolbar.setScheduledDate', 'open-scheduled-date-picker'],
  ])('%s dispatches %s', (label, event) => {
    const spy = vi.fn()
    document.addEventListener(event, spy)
    createDateButtons()
      .find((b) => b.label === label)
      ?.action()
    expect(spy).toHaveBeenCalledOnce()
    document.removeEventListener(event, spy)
  })
})

// ── markToggleState ─────────────────────────────────────────────────────

describe('markToggleState', () => {
  const able = (ed: TipTapEditor) =>
    Object.entries(markToggleState(ed)).flatMap(([key, on]) =>
      on && key.startsWith('can') ? [key] : [],
    )

  it('in inline code only code can be toggled, in plain text every mark', () => {
    const ed = new TipTapEditor({
      element: document.createElement('div'),
      // Code takes no other mark, as in the app's schema.
      extensions: [Document, Paragraph, Text, Bold, Italic, Strike, Highlight, Underline, Code],
      content: '<p>plain <code>some code</code></p>',
    })
    ed.commands.setTextSelection({ from: 1, to: 6 })
    expect(able(ed)).toHaveLength(6)
    ed.commands.setTextSelection({ from: 8, to: 12 })
    expect(able(ed)).toEqual(['canCode'])
    expect(markToggleState(ed)['code']).toBe(true)
    ed.destroy()
  })

  it('is all off for an editor not there yet', () => {
    expect(Object.values(markToggleState(null))).toEqual(Array(12).fill(false))
  })
})

// ── createHistoryButtons ────────────────────────────────────────────────

describe('createHistoryButtons', () => {
  it('returns 2 buttons', () => {
    const buttons = createHistoryButtons(makeEditor())
    expect(buttons).toHaveLength(2)
  })

  it('each button has valid config shape', () => {
    const buttons = createHistoryButtons(makeEditor())
    for (const btn of buttons) {
      assertValidConfig(btn)
    }
  })

  it('includes undo and redo, and no discard (#6541)', () => {
    const buttons = createHistoryButtons(makeEditor())
    const labels = buttons.map((b) => b.label)
    expect(labels).toEqual(['toolbar.undo', 'toolbar.redo'])
  })

  it('undo and redo have disabledWhenFalse keys', () => {
    const buttons = createHistoryButtons(makeEditor())
    expect(buttons[0]?.disabledWhenFalse).toBe('canUndo')
    expect(buttons[1]?.disabledWhenFalse).toBe('canRedo')
  })
})
