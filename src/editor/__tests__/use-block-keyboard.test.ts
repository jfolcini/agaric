import { renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import Blockquote from '@tiptap/extension-blockquote'
import Bold from '@tiptap/extension-bold'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import { BulletList, ListItem } from '@tiptap/extension-list'
import Paragraph from '@tiptap/extension-paragraph'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import Text from '@tiptap/extension-text'
import { Selection } from '@tiptap/pm/state'
import { common, createLowlight } from 'lowlight'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { BlockLink } from '@/editor/extensions/block-link'
import { BlockRef } from '@/editor/extensions/block-ref'
import { ExternalLink } from '@/editor/extensions/external-link'
import { MarkdownReveal } from '@/editor/extensions/markdown-reveal'
import { MathBlock } from '@/editor/extensions/math'
import { setSelectionProbe } from '@/editor/pm-selection-probe'
import { writtenMath } from '@/editor/selected-math'
import {
  type BlockKeyboardCallbacks,
  type DeleteBlockOpts,
  type EditorLike,
  handleBlockKeyDown,
  useBlockKeyboard,
} from '@/editor/use-block-keyboard'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { PREFERENCES, writePreference } from '@/lib/preferences'

// In production the editor-runtime chunk registers the ProseMirror
// boundary probe on load (so `use-block-keyboard` stays TipTap-free on the
// cold-start path). These tests drive REAL ProseMirror docs, so register the
// same probe here; otherwise `isAtDocStart/isAtDocEnd` fall back to the numeric
// heuristic, which is wrong inside blockquote/list docs (the very cases the
// structural tests below assert).
beforeAll(() => {
  setSelectionProbe({
    atStartFrom: (doc) => Selection.atStart(doc as never).from,
    atEndTo: (doc) => Selection.atEnd(doc as never).to,
  })
})

// -- Helpers ------------------------------------------------------------------

function makeEditor(
  overrides: Partial<{
    from: number
    to: number
    selectionEmpty: boolean
    docSize: number
    isEmpty: boolean
  }>,
): EditorLike {
  const { from = 5, to = 5, selectionEmpty = true, docSize = 20, isEmpty = false } = overrides
  return {
    state: {
      selection: { from, to, empty: selectionEmpty },
      doc: { content: { size: docSize } },
    },
    isEmpty,
  }
}

function makeCallbacks(overrides: { isLastBlock?: () => boolean } = {}): BlockKeyboardCallbacks & {
  _calls: Record<string, number>
  _deleteBlockArgs: DeleteBlockOpts[]
} {
  const _calls: Record<string, number> = {}
  const _deleteBlockArgs: DeleteBlockOpts[] = []
  const track = (name: string) => () => {
    _calls[name] = (_calls[name] ?? 0) + 1
  }
  return {
    onFocusPrev: track('onFocusPrev'),
    onFocusNext: track('onFocusNext'),
    onDeleteBlock: (opts: DeleteBlockOpts) => {
      _calls['onDeleteBlock'] = (_calls['onDeleteBlock'] ?? 0) + 1
      _deleteBlockArgs.push(opts)
    },
    onIndent: track('onIndent'),
    onDedent: track('onDedent'),
    onFlush: () => {
      _calls['onFlush'] = (_calls['onFlush'] ?? 0) + 1
      return null
    },
    onMergeWithPrev: track('onMergeWithPrev'),
    onMergeWithNext: track('onMergeWithNext'),
    onEnterSave: track('onEnterSave'),
    onEscapeSave: track('onEscapeSave'),
    onMoveUp: track('onMoveUp'),
    onMoveDown: track('onMoveDown'),
    onToggleTodo: track('onToggleTodo'),
    onToggleCollapse: track('onToggleCollapse'),
    onShowProperties: track('onShowProperties'),
    onShowHistory: track('onShowHistory'),
    onDuplicate: track('onDuplicate'),
    onTurnInto: track('onTurnInto'),
    onPageStep: track('onPageStep'),
    onFocusEdge: track('onFocusEdge'),
    onCopyBlock: () => {
      track('onCopyBlock')()
      return true
    },
    isLastBlock: overrides.isLastBlock,
    _calls,
    _deleteBlockArgs,
  }
}

function makeEvent(
  key: string,
  opts: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {},
): Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'preventDefault'> {
  return {
    key,
    shiftKey: opts.shiftKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    altKey: opts.altKey ?? false,
    preventDefault: vi.fn(),
  }
}

// -- Tests --------------------------------------------------------------------

describe('handleBlockKeyDown', () => {
  describe('ArrowUp / ArrowLeft at position 0', () => {
    it('ArrowUp at from=1 calls onFocusPrev, which saves the block itself', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusPrev']).toBe(1)
      expect(cbs._calls['onFocusNext']).toBeUndefined()
    })

    it('ArrowLeft at from=0 calls onFocusPrev, which saves the block itself', () => {
      const editor = makeEditor({ from: 0, to: 0, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowLeft')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusPrev']).toBe(1)
    })

    it('ArrowUp at from=1 (with docSize=2 for empty doc) triggers', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusPrev']).toBe(1)
    })

    it('ArrowUp NOT at start does nothing', () => {
      const editor = makeEditor({ from: 5, to: 5, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
      expect(cbs._calls['onFlush']).toBeUndefined()
    })

    it('ArrowLeft with non-empty selection does nothing', () => {
      const editor = makeEditor({ from: 0, to: 5, selectionEmpty: false })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowLeft')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })
  })

  describe('ArrowDown / ArrowRight at end', () => {
    it('ArrowDown at end calls onFocusNext, which saves the block itself', () => {
      const editor = makeEditor({ from: 19, to: 19, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusNext']).toBe(1)
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })

    it('ArrowRight at end calls onFocusNext, which saves the block itself', () => {
      const editor = makeEditor({ from: 20, to: 20, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowRight')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusNext']).toBe(1)
    })

    it('ArrowDown NOT at end does nothing', () => {
      const editor = makeEditor({ from: 5, to: 5, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusNext']).toBeUndefined()
    })

    it('ArrowRight with non-empty selection at end does nothing', () => {
      const editor = makeEditor({ from: 15, to: 20, selectionEmpty: false, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowRight')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusNext']).toBeUndefined()
    })
  })

  // Shift+Arrow at a block boundary must EXTEND the selection (defer to
  // ProseMirror) instead of navigating to the adjacent block and dropping it.
  describe('Shift+Arrow at a boundary does not navigate (#910)', () => {
    it('Shift+ArrowUp at start does NOT focus the previous block', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })

    it('Shift+ArrowLeft at start does NOT focus the previous block', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowLeft', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })

    it('Shift+ArrowDown at end does NOT focus the next block', () => {
      const editor = makeEditor({ from: 19, to: 19, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusNext']).toBeUndefined()
    })

    it('Shift+ArrowRight at end does NOT focus the next block', () => {
      const editor = makeEditor({ from: 19, to: 19, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowRight', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusNext']).toBeUndefined()
    })
  })

  // Line-wise modifiers (Cmd+Arrow, Alt+ArrowUp) at a boundary must defer to native
  // caret motion, not jump to the adjacent block. Word-wise ones leave (`by word` in
  // use-block-keyboard-lines.test.ts).
  describe('Meta/Alt+Arrow at a boundary does not navigate (#921)', () => {
    it('Meta+ArrowLeft at start does NOT focus the previous block', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowLeft', { metaKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })

    it('Alt+ArrowUp at start does NOT focus the previous block', () => {
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp', { altKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onFocusPrev']).toBeUndefined()
    })

    it('plain ArrowRight at end still focuses the next block (guard not over-broad)', () => {
      const editor = makeEditor({ from: 19, to: 19, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowRight')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusNext']).toBe(1)
    })
  })

  describe('indent / dedent', () => {
    afterEach(resetAllShortcuts)

    // Word selection, as in any text field.
    it.each(['ArrowRight', 'ArrowLeft'])(
      'Ctrl+Shift+%s and its Meta twin are left alone',
      (key) => {
        for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
          const cbs = makeCallbacks()
          const event = makeEvent(key, { ...mod, shiftKey: true })

          handleBlockKeyDown(event, makeEditor({}), cbs)

          expect(event.preventDefault).not.toHaveBeenCalled()
          expect(cbs._calls).toEqual({})
        }
      },
    )

    it.each([
      ['indentBlock', 'onIndent'],
      ['dedentBlock', 'onDedent'],
    ])('a key set for %s calls %s WITHOUT flushing first', (id, callback) => {
      setCustomShortcut(id, 'Ctrl + Alt + J')
      const cbs = makeCallbacks()
      const event = makeEvent('j', { ctrlKey: true, altKey: true })

      handleBlockKeyDown(event, makeEditor({}), cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls).toEqual({ [callback]: 1 })
    })

    // Ctrl+Tab goes to the next tab; Alt+Tab and Meta+Tab are the system's.
    it.each([{ ctrlKey: true }, { metaKey: true }, { altKey: true }])(
      'Tab and Shift+Tab with %o are left alone',
      (mod) => {
        for (const shiftKey of [false, true]) {
          const cbs = makeCallbacks()
          const event = makeEvent('Tab', { ...mod, shiftKey })

          handleBlockKeyDown(event, makeEditor({}), cbs)

          expect(event.preventDefault).not.toHaveBeenCalled()
          expect(cbs._calls).toEqual({})
        }
      },
    )

    // Tab / Shift+Tab are now the primary outliner indent/dedent keys.
    it('Tab calls onIndent WITHOUT flushing first', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Tab')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onIndent']).toBe(1)
      expect(cbs._calls['onDedent']).toBeUndefined()
    })

    it('Shift+Tab calls onDedent WITHOUT flushing first', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Tab', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onDedent']).toBe(1)
      expect(cbs._calls['onIndent']).toBeUndefined()
    })

    it('Ctrl+ArrowRight without Shift does NOT call onIndent', () => {
      const editor = makeEditor({ from: 5, to: 5 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowRight', { ctrlKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onIndent']).toBeUndefined()
    })
  })

  describe('Backspace on empty', () => {
    it('Backspace on empty block calls onDeleteBlock with cursorPlacement end', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onDeleteBlock']).toBe(1)
      expect(cbs._deleteBlockArgs[0]).toEqual({ cursorPlacement: 'end' })
    })

    it('Backspace on non-empty block at middle does nothing', () => {
      const editor = makeEditor({ isEmpty: false, from: 5, to: 5, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onDeleteBlock']).toBeUndefined()
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
    })

    it('Backspace on empty does not flush (nothing to flush)', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFlush']).toBeUndefined()
    })

    it('Backspace on sole remaining block is a no-op (last-block guard)', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks({ isLastBlock: () => true })
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onDeleteBlock']).toBeUndefined()
      expect(cbs._deleteBlockArgs).toHaveLength(0)
    })

    it('Backspace on empty block when isLastBlock returns false proceeds with deletion', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks({ isLastBlock: () => false })
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onDeleteBlock']).toBe(1)
      expect(cbs._deleteBlockArgs[0]).toEqual({ cursorPlacement: 'end' })
    })

    it('Backspace on empty block when isLastBlock is not provided proceeds with deletion', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onDeleteBlock']).toBe(1)
      expect(cbs._deleteBlockArgs[0]).toEqual({ cursorPlacement: 'end' })
    })
  })

  describe('Enter / Shift+Enter', () => {
    it('Enter calls onEnterSave', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Enter')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onEnterSave']).toBe(1)
    })

    // `insertLineBreak` (Shift+Enter). The block key handler must NOT
    // claim Shift+Enter: it deliberately falls through (no preventDefault, no
    // onEnterSave) so TipTap's HardBreak extension keymap (`Shift-Enter` →
    // setHardBreak) inserts a soft line break instead of splitting the block.
    // The extension-side wiring is asserted in `use-roving-editor`'s HardBreak
    // coverage; here we pin the fall-through contract.
    it('Shift+Enter does nothing (TipTap default handles line break)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Enter', { shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onEnterSave']).toBeUndefined()
    })

    it('Ctrl+Shift+Enter is also left to TipTap (Mod-Enter hard break)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      // HardBreak's other keymap is `Mod-Enter`. The block handler's Enter rule
      // requires a bare Enter (no shift), and Ctrl+Enter is `cycleTaskState`
      // (onToggleTodo). With BOTH ctrl AND shift, neither the Enter-save rule
      // nor the task-cycle rule should fire — it passes through to TipTap.
      const event = makeEvent('Enter', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onEnterSave']).toBeUndefined()
    })
  })

  // `openBlockHistory` (#976 item 15, default Ctrl/Cmd+Shift+Y) and
  // `openPropertiesDrawer` (Ctrl/Cmd+Shift+P). These chord rules route through
  // `matchesShortcutBinding` against the default catalog, so the test exercises
  // the real key→action path end to end.
  describe('Block drawers (history / properties)', () => {
    it('Ctrl+Shift+Y calls onShowHistory (openBlockHistory)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Y', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onShowHistory']).toBe(1)
      expect(cbs._calls['onShowProperties']).toBeUndefined()
    })

    it('Meta+Shift+Y calls onShowHistory (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Y', { metaKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onShowHistory']).toBe(1)
    })

    it('plain Y does NOT open the history drawer', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Y')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onShowHistory']).toBeUndefined()
    })

    it('Ctrl+Shift+P calls onShowProperties (openPropertiesDrawer)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('P', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onShowProperties']).toBe(1)
      expect(cbs._calls['onShowHistory']).toBeUndefined()
    })
  })

  // The duplicate / turn-into block bindings. Like the
  // drawers above, these go through the real `matchesShortcutBinding` catalog
  // path, so the test pins the default key → action mapping end to end.
  describe('Duplicate / Turn into (#976 items 13/14)', () => {
    it('Ctrl+Shift+J calls onDuplicate (duplicateBlock)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('J', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onDuplicate']).toBe(1)
      expect(cbs._calls['onTurnInto']).toBeUndefined()
    })

    it('Meta+Shift+J calls onDuplicate (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('J', { metaKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onDuplicate']).toBe(1)
    })

    it('plain J does NOT duplicate', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('J'), editor, cbs)
      expect(cbs._calls['onDuplicate']).toBeUndefined()
    })

    it('Ctrl+Shift+L calls onTurnInto (turnIntoBlock)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('L', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onTurnInto']).toBe(1)
      expect(cbs._calls['onDuplicate']).toBeUndefined()
    })

    it('Meta+Shift+L calls onTurnInto (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('L', { metaKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onTurnInto']).toBe(1)
    })

    it('plain L, and Ctrl+Shift+T (reopen closed tab), do NOT open turn-into', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('L'), editor, cbs)
      handleBlockKeyDown(makeEvent('T', { ctrlKey: true, shiftKey: true }), editor, cbs)
      expect(cbs._calls['onTurnInto']).toBeUndefined()
    })
  })

  describe('Escape', () => {
    it('Escape calls onEscapeSave', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Escape')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onEscapeSave']).toBe(1)
    })
  })

  // Ctrl+Space in the editor leaves the block the way Escape does, which
  // selects it and puts the block-select cursor on it.
  describe('Ctrl+Space (toggleBlockSelectionKbd)', () => {
    afterEach(() => {
      document.querySelectorAll('.suggestion-popup').forEach((el) => {
        el.remove()
      })
    })

    it('Ctrl+Space calls onEscapeSave', () => {
      const cbs = makeCallbacks()
      const event = makeEvent(' ', { ctrlKey: true })

      handleBlockKeyDown(event, makeEditor({}), cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onEscapeSave']).toBe(1)
    })

    it('bare Space is left to the editor', () => {
      const cbs = makeCallbacks()
      const event = makeEvent(' ')

      handleBlockKeyDown(event, makeEditor({}), cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onEscapeSave']).toBeUndefined()
    })

    it('an open picker keeps Ctrl+Space', () => {
      const popup = document.createElement('div')
      popup.className = 'suggestion-popup'
      popup.checkVisibility = () => true
      document.body.append(popup)
      const cbs = makeCallbacks()
      const event = makeEvent(' ', { ctrlKey: true })

      handleBlockKeyDown(event, makeEditor({}), cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onEscapeSave']).toBeUndefined()
    })
  })

  describe('unhandled keys', () => {
    it('regular character key does nothing', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('a')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
    })
  })

  describe('edge cases', () => {
    it('cursor at both start and end of single-char doc triggers ArrowUp as prev', () => {
      // Doc with one paragraph, one character: positions 0=before-p, 1=before-char, 2=after-char, 3=after-p
      // docSize = 3, so atEnd = to >= 2. With from=1, to=1, atStart=true, atEnd=false
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true, docSize: 3 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusPrev']).toBe(1)
    })

    it('empty doc (docSize=2): cursor at 1 is both at start and end — ArrowDown → next', () => {
      // Empty paragraph: positions 0=before-p, 1=inside-p (cursor), 2=after-p
      // docSize = 2, atStart = 1 <= 1, atEnd = 1 >= 1. Both true!
      // ArrowUp checks first in code order, so ArrowDown should also work
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusNext']).toBe(1)
    })
  })

  describe('Backspace merge with previous (p2-t11)', () => {
    it('Backspace at start of non-empty block calls onMergeWithPrev', () => {
      // Non-empty, cursor at position 1 (start of text), docSize > 2
      const editor = makeEditor({
        isEmpty: false,
        from: 1,
        to: 1,
        selectionEmpty: true,
        docSize: 10,
      })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onMergeWithPrev']).toBe(1)
      expect(cbs._calls['onDeleteBlock']).toBeUndefined()
    })

    it('Backspace at position 0 of non-empty block calls onMergeWithPrev', () => {
      const editor = makeEditor({
        isEmpty: false,
        from: 0,
        to: 0,
        selectionEmpty: true,
        docSize: 10,
      })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onMergeWithPrev']).toBe(1)
    })

    it('Backspace on empty block still calls onDeleteBlock with cursorPlacement end (no regression)', () => {
      const editor = makeEditor({ isEmpty: true, from: 1, to: 1, docSize: 2 })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onDeleteBlock']).toBe(1)
      expect(cbs._deleteBlockArgs[0]).toEqual({ cursorPlacement: 'end' })
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
    })

    it('Backspace in middle of text does NOT trigger merge', () => {
      const editor = makeEditor({
        isEmpty: false,
        from: 5,
        to: 5,
        selectionEmpty: true,
        docSize: 20,
      })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
      expect(cbs._calls['onDeleteBlock']).toBeUndefined()
    })

    it('Backspace at start with selection does NOT trigger merge', () => {
      const editor = makeEditor({
        isEmpty: false,
        from: 1,
        to: 5,
        selectionEmpty: false,
        docSize: 20,
      })
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
    })
  })

  describe('Delete at the end of a block', () => {
    const end = { from: 19, to: 19, docSize: 20 }
    function press(editor: Parameters<typeof makeEditor>[0], init: KeyboardEventInit = {}) {
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('Delete', init), makeEditor(editor), cbs)
      return cbs._calls
    }

    it('joins the next block', () => {
      expect(press(end)).toEqual({ onMergeWithNext: 1 })
    })

    it('is the editor’s inside the text, over a selection and with Shift', () => {
      expect(press({ ...end, from: 5, to: 5 })).toEqual({})
      expect(press({ ...end, from: 5, selectionEmpty: false })).toEqual({})
      expect(press(end, { shiftKey: true })).toEqual({})
    })
  })

  describe('Ctrl+Enter (toggle todo)', () => {
    it('Ctrl+Enter calls onToggleTodo', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Enter', { ctrlKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onToggleTodo']).toBe(1)
      expect(cbs._calls['onEnterSave']).toBeUndefined()
    })

    it('Meta+Enter calls onToggleTodo (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Enter', { metaKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onToggleTodo']).toBe(1)
      expect(cbs._calls['onEnterSave']).toBeUndefined()
    })

    it('Ctrl+L, as in Obsidian, calls onToggleTodo', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('l', { ctrlKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onToggleTodo']).toBe(1)
    })

    it('plain Enter does NOT call onToggleTodo', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('Enter')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onToggleTodo']).toBeUndefined()
      expect(cbs._calls['onEnterSave']).toBe(1)
    })
  })

  describe('Ctrl+Z / Ctrl+Y the editor history cannot take (#6556)', () => {
    const withHistory = (undo: boolean, redo: boolean): EditorLike => ({
      ...makeEditor({}),
      can: () => ({ undo: () => undo, redo: () => redo }),
    })

    it.each([
      ['Ctrl+Z', makeEvent('z', { ctrlKey: true }), 'undo'],
      ['Ctrl+Y', makeEvent('y', { ctrlKey: true }), 'redo'],
      ['Ctrl+Shift+Z', makeEvent('Z', { ctrlKey: true, shiftKey: true }), 'redo'],
    ] as const)('%s with no editor history goes to the page', (_, event, direction) => {
      const onPageHistory = vi.fn(() => true)

      handleBlockKeyDown(event, withHistory(false, false), { ...makeCallbacks(), onPageHistory })

      expect(onPageHistory.mock.calls).toEqual([[direction]])
      expect(event.preventDefault).toHaveBeenCalledOnce()
    })

    it.each([
      ['Ctrl+Z', makeEvent('z', { ctrlKey: true })],
      ['Ctrl+Y', makeEvent('y', { ctrlKey: true })],
    ])('%s the editor history can take stays in the editor', (_, event) => {
      const onPageHistory = vi.fn(() => true)

      handleBlockKeyDown(event, withHistory(true, true), { ...makeCallbacks(), onPageHistory })

      expect(onPageHistory).not.toHaveBeenCalled()
      expect(event.preventDefault).not.toHaveBeenCalled()
    })

    it('a press the page declines goes on to ProseMirror', () => {
      const event = makeEvent('z', { ctrlKey: true })

      handleBlockKeyDown(event, withHistory(false, false), {
        ...makeCallbacks(),
        onPageHistory: () => false,
      })

      expect(event.preventDefault).not.toHaveBeenCalled()
    })
  })

  describe('Ctrl+. (toggle collapse)', () => {
    it('Ctrl+. calls onToggleCollapse', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('.', { ctrlKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onToggleCollapse']).toBe(1)
    })

    it('Meta+. calls onToggleCollapse (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('.', { metaKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onToggleCollapse']).toBe(1)
    })

    it('plain . does NOT call onToggleCollapse', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('.')

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(cbs._calls['onToggleCollapse']).toBeUndefined()
    })
  })

  describe('Ctrl+Shift+Arrow (move block)', () => {
    it('Ctrl+Shift+ArrowUp calls onMoveUp WITHOUT flushing first', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onMoveUp']).toBe(1)
    })

    it('Ctrl+Shift+ArrowDown calls onMoveDown WITHOUT flushing first', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown', { ctrlKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onMoveDown']).toBe(1)
    })

    it('Meta+Shift+ArrowUp calls onMoveUp (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp', { metaKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onMoveUp']).toBe(1)
    })

    it('Meta+Shift+ArrowDown calls onMoveDown (macOS)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown', { metaKey: true, shiftKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(cbs._calls['onMoveDown']).toBe(1)
    })

    it('Ctrl+ArrowUp without Shift does NOT call onMoveUp', () => {
      const editor = makeEditor({ from: 5, to: 5 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp', { ctrlKey: true })

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onMoveUp']).toBeUndefined()
    })
  })

  describe('arrow keys suppressed when suggestion popup is visible', () => {
    afterEach(() => {
      // Clean up any popup elements added to the DOM
      document.querySelectorAll('.suggestion-popup').forEach((el) => {
        el.remove()
      })
    })

    function addVisiblePopup() {
      const popup = document.createElement('div')
      popup.className = 'suggestion-popup'
      // jsdom doesn't implement checkVisibility or offsetParent, so mock it
      popup.checkVisibility = () => true
      document.body.append(popup)
      return popup
    }

    it('ArrowUp at start does NOT switch blocks when popup is visible', () => {
      addVisiblePopup()
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusPrev']).toBeUndefined()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
    })

    it('ArrowDown at end does NOT switch blocks when popup is visible', () => {
      addVisiblePopup()
      const editor = makeEditor({ from: 19, to: 19, selectionEmpty: true, docSize: 20 })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowDown')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusNext']).toBeUndefined()
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
    })

    it('ArrowUp at start switches blocks when popup is absent', () => {
      // No popup added — should work normally
      const editor = makeEditor({ from: 1, to: 1, selectionEmpty: true })
      const cbs = makeCallbacks()
      const event = makeEvent('ArrowUp')

      handleBlockKeyDown(event, editor, cbs)

      expect(cbs._calls['onFocusPrev']).toBe(1)
      expect(event.preventDefault).toHaveBeenCalled()
    })

    // -- useBlockKeyboard hook-level popup-yield (Enter / Escape / Backspace) --
    //
    // Lines 272-284 of use-block-keyboard.ts implement a capture-phase guard
    // that yields to a visible .suggestion-popup for Enter, Escape, and
    // Backspace (AGENTS.md pitfall #14). The arrow-key cases above exercise
    // the same behaviour through `handleBlockKeyDown`; these three cases drive
    // the full hook so the early-return at the top of `handleKeyDown` is
    // covered. Tab is intentionally pass-through (no rule + no early-return),
    // so no Tab case is needed here.
    function setupHookWithRealEditor(opts: { content?: string } = {}) {
      const element = document.createElement('div')
      document.body.append(element)
      const editor = new Editor({
        element,
        extensions: [Document, Paragraph, Text],
        content: opts.content
          ? {
              type: 'doc',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: opts.content }] }],
            }
          : { type: 'doc', content: [{ type: 'paragraph' }] },
      })
      const callbacks = makeCallbacks()
      const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
      // The hook attaches its listener on editor.view.dom.parentElement with
      // capture:true. Dispatch on the parent itself so ProseMirror's own
      // bubble-phase listener (attached to view.dom, a descendant) never sees
      // the event — that way only the wrapper hook's preventDefault path is
      // observable.
      const target = editor.view.dom.parentElement as HTMLElement
      const cleanup = () => {
        unmount()
        editor.destroy()
        element.remove()
      }
      return { editor, callbacks, target, cleanup }
    }

    it('Enter goes to the block when the visible popup has nothing to choose', () => {
      addVisiblePopup()
      const { callbacks, target, editor, cleanup } = setupHookWithRealEditor()
      editor.view.dom.setAttribute('aria-expanded', 'false')

      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )

      expect(callbacks._calls['onEnterSave']).toBe(1)

      cleanup()
    })

    it.each(['Enter', 'Tab'])(
      '%s is the menu’s that a command opened, with nothing to choose too',
      (key) => {
        addVisiblePopup()
        const { callbacks, target, editor, cleanup } = setupHookWithRealEditor()
        editor.view.dom.setAttribute('aria-expanded', 'false')
        editor.storage.slashCommand = { isPickerOpen: () => true, openPicker: vi.fn() }

        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

        expect(callbacks._calls).toEqual({})
        cleanup()
      },
    )

    it.each([
      ['Shift+J', { key: 'J', ctrlKey: true, shiftKey: true }],
      ['Shift+ArrowUp', { key: 'ArrowUp', ctrlKey: true, shiftKey: true }],
      ['Shift+ArrowDown', { key: 'ArrowDown', ctrlKey: true, shiftKey: true }],
      ['C', { key: 'c', ctrlKey: true }],
    ])('Ctrl+%s waits while the menu a command opened has its text in the block', (_, init) => {
      addVisiblePopup()
      const { callbacks, target, editor, cleanup } = setupHookWithRealEditor()
      const isPickerOpen = vi.fn(() => true)
      editor.storage.slashCommand = { isPickerOpen, openPicker: vi.fn() }
      const press = () => {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        return event.defaultPrevented
      }

      expect(press()).toBe(true)
      expect(callbacks._calls).toEqual({})

      isPickerOpen.mockReturnValue(false)
      press()
      expect(Object.values(callbacks._calls)).toEqual([1])
      cleanup()
    })

    it.each([
      ['PageUp', { key: 'PageUp' }],
      ['PageDown', { key: 'PageDown' }],
      ['Ctrl+Home', { key: 'Home', ctrlKey: true }],
      ['Ctrl+End', { key: 'End', ctrlKey: true }],
    ])('%s stays with an open list, and leaves the block without one', (_, init) => {
      const { callbacks, target, cleanup } = setupHookWithRealEditor()
      const press = () =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }),
        )
      const popup = addVisiblePopup()
      press()
      expect(callbacks._calls).toEqual({})

      popup.remove()
      press()
      expect(Object.values(callbacks._calls)).toEqual([1])
      cleanup()
    })

    it('Enter does NOT trigger onEnterSave when popup is visible (hook-level yield)', () => {
      addVisiblePopup()
      const { callbacks, target, editor, cleanup } = setupHookWithRealEditor()
      // As the renderer marks an editor whose popup holds a row.
      editor.view.dom.setAttribute('aria-expanded', 'true')

      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault')

      target.dispatchEvent(event)

      expect(callbacks._calls['onEnterSave']).toBeUndefined()
      expect(preventDefaultSpy).not.toHaveBeenCalled()

      cleanup()
    })

    it('Escape does NOT trigger onEscapeSave when popup is visible (hook-level yield)', () => {
      addVisiblePopup()
      const { callbacks, target, cleanup } = setupHookWithRealEditor()

      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault')

      target.dispatchEvent(event)

      expect(callbacks._calls['onEscapeSave']).toBeUndefined()
      expect(preventDefaultSpy).not.toHaveBeenCalled()

      cleanup()
    })

    it('Backspace does NOT trigger onMergeWithPrev / onDeleteBlock at start of empty block when popup is visible (hook-level yield)', () => {
      addVisiblePopup()
      // Empty block — without the popup-yield, the "Backspace on empty"
      // rule would call onDeleteBlock. With the popup-yield, neither
      // onDeleteBlock nor onMergeWithPrev should fire.
      const { editor, callbacks, target, cleanup } = setupHookWithRealEditor()
      expect(editor.isEmpty).toBe(true)

      const event = new KeyboardEvent('keydown', {
        key: 'Backspace',
        bubbles: true,
        cancelable: true,
      })
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault')

      target.dispatchEvent(event)

      expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
      expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
      expect(preventDefaultSpy).not.toHaveBeenCalled()

      cleanup()
    })
  })
})

describe('useBlockKeyboard — IME / composition guard', () => {
  function setup() {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    const target = editor.view.dom.parentElement as HTMLElement
    const cleanup = () => {
      unmount()
      editor.destroy()
      element.remove()
    }
    return { callbacks, target, cleanup }
  }

  it('Enter during IME composition does NOT split the block', () => {
    const { callbacks, target, cleanup } = setup()

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    // jsdom doesn't honour `isComposing` from the init dict, so force it on
    // the instance (shadows the prototype getter).
    Object.defineProperty(event, 'isComposing', { value: true })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')

    target.dispatchEvent(event)

    expect(callbacks._calls['onEnterSave']).toBeUndefined()
    expect(preventDefaultSpy).not.toHaveBeenCalled()

    cleanup()
  })

  it('Enter outside composition still triggers onEnterSave (guard does not over-fire)', () => {
    const { callbacks, target, cleanup } = setup()

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    target.dispatchEvent(event)

    expect(callbacks._calls['onEnterSave']).toBe(1)

    cleanup()
  })
})

// Accessibility opt-out: when "Tab indents blocks" is OFF, Tab must pass
// through for focus navigation instead of indenting (no keyboard trap).
describe('useBlockKeyboard — Tab-indent accessibility opt-out', () => {
  function setup() {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    const target = editor.view.dom.parentElement as HTMLElement
    const cleanup = () => {
      unmount()
      editor.destroy()
      element.remove()
      localStorage.removeItem('agaric-tab-indents-blocks')
    }
    return { callbacks, target, cleanup }
  }

  it('Tab indents by default (preference absent)', () => {
    const { callbacks, target, cleanup } = setup()

    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    target.dispatchEvent(event)

    expect(callbacks._calls['onIndent']).toBe(1)
    cleanup()
  })

  it('Tab does NOT indent and is not preventDefault-ed when the opt-out is off', () => {
    localStorage.setItem('agaric-tab-indents-blocks', 'false')
    const { callbacks, target, cleanup } = setup()

    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
    target.dispatchEvent(event)

    // Tab passes through for browser focus navigation.
    expect(callbacks._calls['onIndent']).toBeUndefined()
    expect(callbacks._calls['onDedent']).toBeUndefined()
    expect(preventDefaultSpy).not.toHaveBeenCalled()
    cleanup()
  })

  // WebKitGTK (the Linux webview) reports Shift+Tab, keysym `ISO_Left_Tab`, this way.
  const webkitGtkShiftTab = (): KeyboardEvent =>
    new KeyboardEvent('keydown', {
      key: 'Unidentified',
      code: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })

  it('Shift+Tab as WebKitGTK reports it dedents by default', () => {
    const { callbacks, target, cleanup } = setup()

    const event = webkitGtkShiftTab()
    target.dispatchEvent(event)

    expect(callbacks._calls['onDedent']).toBe(1)
    expect(callbacks._calls['onIndent']).toBeUndefined()
    expect(event.defaultPrevented).toBe(true)
    cleanup()
  })

  it('Shift+Tab as WebKitGTK reports it passes through when the opt-out is off', () => {
    localStorage.setItem('agaric-tab-indents-blocks', 'false')
    const { callbacks, target, cleanup } = setup()

    const event = webkitGtkShiftTab()
    target.dispatchEvent(event)

    expect(callbacks._calls['onDedent']).toBeUndefined()
    expect(event.defaultPrevented).toBe(false)
    cleanup()
  })
})

// A focused control inside a node view (an image's collapse toggle or resize
// handle) sits inside the editor's DOM, under the capture listener, while the
// editor's selection stays wherever the caret was.
describe('useBlockKeyboard — keys typed into a control inside a node view', () => {
  function setup() {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
      },
    })
    // Caret at the start of a non-empty block, where every key below acts.
    editor.commands.setTextSelection(1)
    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    const control = document.createElement('button')
    editor.view.dom.append(control)
    const cleanup = () => {
      control.remove()
      unmount()
      editor.destroy()
      element.remove()
    }
    return { editor, callbacks, control, cleanup }
  }

  /** Whether a keydown on `target` reaches it with its default action intact. */
  function reachesTarget(target: HTMLElement, key: string): boolean {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    let reached = false
    target.addEventListener('keydown', () => (reached = !event.defaultPrevented), { once: true })
    target.dispatchEvent(event)
    return reached
  }

  it('leaves the control its keys: no block rule runs', () => {
    const { callbacks, control, cleanup } = setup()

    for (const key of ['Enter', 'ArrowLeft', 'ArrowUp', 'Backspace', 'Tab']) {
      expect(reachesTarget(control, key)).toBe(true)
    }

    expect(callbacks._calls).toEqual({})
    cleanup()
  })

  it('still leaves editing on Escape from the control', () => {
    const { callbacks, control, cleanup } = setup()

    expect(reachesTarget(control, 'Escape')).toBe(false)

    expect(callbacks._calls).toEqual({ onEscapeSave: 1 })
    cleanup()
  })

  it('still runs the block rules for a key typed in the contenteditable itself', () => {
    const { editor, callbacks, cleanup } = setup()

    expect(reachesTarget(editor.view.dom, 'Enter')).toBe(false)

    expect(callbacks._calls).toEqual({ onEnterSave: 1 })
    cleanup()
  })

  /** Whether a Backspace `beforeinput` on `target` keeps its default action. */
  function backspaceInputReachesTarget(target: HTMLElement): boolean {
    const event = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(event)
    return !event.defaultPrevented
  }

  it('leaves the control its Backspace input: the block does not merge', () => {
    const { callbacks, control, cleanup } = setup()

    expect(backspaceInputReachesTarget(control)).toBe(true)

    expect(callbacks._calls).toEqual({})
    cleanup()
  })

  it('still merges on a Backspace input in the contenteditable itself', () => {
    const { editor, callbacks, cleanup } = setup()

    expect(backspaceInputReachesTarget(editor.view.dom)).toBe(false)

    expect(callbacks._calls).toEqual({ onMergeWithPrev: 1 })
    cleanup()
  })
})

// `beforeinput` fallback so Android Gboard (keyCode 229) can still
// create/delete/merge blocks even when `handleKeyDown` bails.
describe('useBlockKeyboard — beforeinput fallback (#915)', () => {
  function setup(
    markdownContent?: string,
    callbackOverrides: { isLastBlock?: () => boolean } = {},
  ) {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: markdownContent
        ? {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: markdownContent }] }],
          }
        : { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const callbacks = makeCallbacks(callbackOverrides)
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    const dom = editor.view.dom as HTMLElement
    const cleanup = () => {
      unmount()
      editor.destroy()
      element.remove()
    }
    return { editor, callbacks, dom, cleanup }
  }

  function fireBeforeInput(dom: HTMLElement, inputType: string) {
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
    dom.dispatchEvent(event)
    return preventDefaultSpy
  }

  it('insertParagraph triggers onEnterSave (Gboard Enter)', () => {
    const { callbacks, dom, cleanup } = setup()
    const spy = fireBeforeInput(dom, 'insertParagraph')
    expect(callbacks._calls['onEnterSave']).toBe(1)
    expect(spy).toHaveBeenCalled()
    cleanup()
  })

  it('deleteContentBackward on an empty block triggers onDeleteBlock', () => {
    const { callbacks, dom, cleanup } = setup()
    const spy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onDeleteBlock']).toBe(1)
    expect(spy).toHaveBeenCalled()
    cleanup()
  })

  it('deleteContentBackward on the sole empty block is a no-op (last-block guard fires)', () => {
    // #915 + last-block guard: the Gboard `deleteContentBackward` path on an
    // EMPTY block must respect `isLastBlock` exactly like the keydown path —
    // when it's the only block on the page, deletion is suppressed so the page
    // can never be left empty. This is the guard at use-block-keyboard.ts ~545
    // (`if (isLastBlock?.()) return`) inside `handleBeforeInput`; without it the
    // empty page would lose its last block. preventDefault still fires (the
    // structural delete is claimed) but onDeleteBlock must NOT.
    const { callbacks, dom, cleanup } = setup(undefined, { isLastBlock: () => true })
    const spy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
    expect(spy).toHaveBeenCalled()
    cleanup()
  })

  it('deleteContentBackward on an empty block deletes when isLastBlock is false', () => {
    // Counterpart to the guard test above: with more than one block on the page
    // the same Gboard path proceeds to delete, proving the no-op above is the
    // guard firing rather than the path being dead.
    const { callbacks, dom, cleanup } = setup(undefined, { isLastBlock: () => false })
    const spy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onDeleteBlock']).toBe(1)
    expect(spy).toHaveBeenCalled()
    cleanup()
  })

  it('deleteContentBackward at the start of a non-empty block triggers onMergeWithPrev', () => {
    const { editor, callbacks, dom, cleanup } = setup('hello')
    editor.commands.setTextSelection(1) // caret at the very start
    const spy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onMergeWithPrev']).toBe(1)
    expect(spy).toHaveBeenCalled()
    cleanup()
  })

  it('deleteContentBackward mid-text is left to ProseMirror (no callback, no preventDefault)', () => {
    const { editor, callbacks, dom, cleanup } = setup('hello')
    editor.commands.setTextSelection(3) // caret in the middle
    const spy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
    expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
    expect(spy).not.toHaveBeenCalled()
    cleanup()
  })

  it('ignores non-structural input types (insertText)', () => {
    const { callbacks, dom, cleanup } = setup()
    const spy = fireBeforeInput(dom, 'insertText')
    expect(callbacks._calls['onEnterSave']).toBeUndefined()
    expect(spy).not.toHaveBeenCalled()
    cleanup()
  })

  it('ignores input while an IME composition is active', () => {
    const { dom, callbacks, cleanup } = setup()
    const event = new InputEvent('beforeinput', {
      inputType: 'insertParagraph',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(event, 'isComposing', { value: true })
    dom.dispatchEvent(event)
    expect(callbacks._calls['onEnterSave']).toBeUndefined()
    cleanup()
  })

  // The Gboard (Android) path: a Backspace/Enter arrives as a keydown
  // with `keyCode === 229` (the IME sentinel). `handleKeyDown` must BAIL on that
  // keydown (no callback, no preventDefault) so it is the FOLLOWING `beforeinput`
  // — which carries a reliable semantic `inputType` — that drives the structural
  // delete/merge/split. These tests assert both halves of the documented
  // contract: keydown swallowed, beforeinput acts.
  // oxlint-disable-next-line typescript/no-deprecated -- the code under test reads keyCode 229, Gboard's only mark
  const GBOARD_KEYDOWN: KeyboardEventInit = { keyCode: 229 }

  function fireKeydown(target: HTMLElement, key: string, extra?: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
    target.dispatchEvent(event)
    return preventDefaultSpy
  }

  it('keyCode-229 Backspace keydown is swallowed; beforeinput drives the delete (empty block)', () => {
    const { callbacks, dom, cleanup } = setup()
    const container = dom.parentElement as HTMLElement

    // 1. The Gboard keydown (keyCode 229) bails before KEY_RULES run: no
    //    callback fires and the event is NOT preventDefault-ed (so the browser
    //    still emits the matching `beforeinput`).
    const keydownSpy = fireKeydown(container, 'Backspace', GBOARD_KEYDOWN)
    expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
    expect(keydownSpy).not.toHaveBeenCalled()

    // 2. The follow-up beforeinput (deleteContentBackward) is what actually
    //    drives the block delete on an empty block.
    const beforeInputSpy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onDeleteBlock']).toBe(1)
    expect(beforeInputSpy).toHaveBeenCalled()
    cleanup()
  })

  it('keyCode-229 Backspace keydown is swallowed; beforeinput drives the merge (start of non-empty block)', () => {
    const { editor, callbacks, dom, cleanup } = setup('hello')
    editor.commands.setTextSelection(1) // caret at the very start
    const container = dom.parentElement as HTMLElement

    const keydownSpy = fireKeydown(container, 'Backspace', GBOARD_KEYDOWN)
    expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
    expect(keydownSpy).not.toHaveBeenCalled()

    const beforeInputSpy = fireBeforeInput(dom, 'deleteContentBackward')
    expect(callbacks._calls['onMergeWithPrev']).toBe(1)
    expect(beforeInputSpy).toHaveBeenCalled()
    cleanup()
  })

  it('keyCode-229 Enter keydown is swallowed; beforeinput drives the split (insertParagraph)', () => {
    const { callbacks, dom, cleanup } = setup()
    const container = dom.parentElement as HTMLElement

    const keydownSpy = fireKeydown(container, 'Enter', GBOARD_KEYDOWN)
    expect(callbacks._calls['onEnterSave']).toBeUndefined()
    expect(keydownSpy).not.toHaveBeenCalled()

    const beforeInputSpy = fireBeforeInput(dom, 'insertParagraph')
    expect(callbacks._calls['onEnterSave']).toBe(1)
    expect(beforeInputSpy).toHaveBeenCalled()
    cleanup()
  })
})

// -- #725: Enter/Backspace inside code blocks and tables ------------------------
//
// The Enter rule used to fire unconditionally on the capture-phase listener,
// so ProseMirror's `newlineInCode` (code blocks) and `splitBlock` (table
// cells) never ran — pressing Enter inside a fence flushed the whole block.
// These tests drive BOTH halves of the pipeline with a REAL editor:
//   1. `handleBlockKeyDown` (the capture-phase wrapper) must NOT intercept,
//   2. the key dispatched through the editor's real ProseMirror keymap
//      (`view.someProp('handleKeyDown', …)` — the pattern) must insert
//      a newline / paragraph inside the node.

describe('#725 — node-type guards (code block / table)', () => {
  const lowlight = createLowlight(common)

  /** Run a keydown through the editor's ProseMirror keymap plugins. */
  function dispatchKeydown(ed: Editor, key: string, opts: { shiftKey?: boolean } = {}): boolean {
    return (
      ed.view.someProp('handleKeyDown', (handler) =>
        handler(ed.view, new KeyboardEvent('keydown', { key, shiftKey: opts.shiftKey ?? false })),
      ) ?? false
    )
  }

  function makeCodeBlockEditor(codeText: string): { editor: Editor; cleanup: () => void } {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, CodeBlockLowlight.configure({ lowlight })],
      content: {
        type: 'doc',
        content: [
          codeText.length > 0
            ? { type: 'codeBlock', content: [{ type: 'text', text: codeText }] }
            : { type: 'codeBlock' },
        ],
      },
    })
    return {
      editor,
      cleanup: () => {
        editor.destroy()
        element.remove()
      },
    }
  }

  function makeTableEditor(): { editor: Editor; cleanup: () => void } {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, Table, TableRow, TableHeader, TableCell],
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cell one' }] }],
                  },
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cell two' }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    })
    return {
      editor,
      cleanup: () => {
        editor.destroy()
        element.remove()
      },
    }
  }

  describe('Enter inside a code block', () => {
    it('is NOT intercepted by the block rule and inserts a newline via the real keymap', () => {
      const { editor, cleanup } = makeCodeBlockEditor('const x = 1')
      try {
        // Caret at the end of the code text (inside the fence).
        editor.commands.setTextSelection(1 + 'const x = 1'.length)
        expect(editor.isActive('codeBlock')).toBe(true)

        // 1. Capture-phase wrapper: must yield (no flush, no preventDefault).
        const cbs = makeCallbacks()
        const event = makeEvent('Enter')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onEnterSave']).toBeUndefined()

        // 2. Real ProseMirror keymap: newlineInCode handles Enter.
        expect(dispatchKeydown(editor, 'Enter')).toBe(true)
        expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock')
        expect(editor.state.doc.firstChild?.textContent).toBe('const x = 1\n')
        // Still a single block — nothing was split or flushed.
        expect(editor.state.doc.childCount).toBe(1)
      } finally {
        cleanup()
      }
    })

    it('mid-text Enter inserts the newline at the caret', () => {
      const { editor, cleanup } = makeCodeBlockEditor('ab')
      try {
        editor.commands.setTextSelection(2) // between a and b
        const cbs = makeCallbacks()
        handleBlockKeyDown(makeEvent('Enter'), editor, cbs)
        expect(cbs._calls['onEnterSave']).toBeUndefined()
        expect(dispatchKeydown(editor, 'Enter')).toBe(true)
        expect(editor.state.doc.firstChild?.textContent).toBe('a\nb')
      } finally {
        cleanup()
      }
    })

    it('Backspace at the start of a code block does NOT merge with the previous block', () => {
      const { editor, cleanup } = makeCodeBlockEditor('const x = 1')
      try {
        editor.commands.setTextSelection(1) // start of the code text → ctx.atStart
        const cbs = makeCallbacks()
        const event = makeEvent('Backspace')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
        expect(cbs._calls['onDeleteBlock']).toBeUndefined()
      } finally {
        cleanup()
      }
    })

    it('Backspace in an EMPTY code block defers to ProseMirror (clears the fence, not the block)', () => {
      const { editor, cleanup } = makeCodeBlockEditor('')
      try {
        editor.commands.setTextSelection(1)
        expect(editor.isEmpty).toBe(true) // would have matched the delete-block rule
        const cbs = makeCallbacks()
        const event = makeEvent('Backspace')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onDeleteBlock']).toBeUndefined()
        // The real keymap converts the empty fence back to a paragraph.
        expect(dispatchKeydown(editor, 'Backspace')).toBe(true)
        expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      } finally {
        cleanup()
      }
    })
  })

  describe('Enter inside a table', () => {
    it('is NOT intercepted by the block rule and adds a paragraph in the cell via the real keymap', () => {
      const { editor, cleanup } = makeTableEditor()
      try {
        // Place the caret inside the first cell's text.
        const cellOnePos = 5 // doc(0) table(1) row(2) cell(3) para(4) text(5…)
        editor.commands.setTextSelection(cellOnePos + 'cell one'.length)
        expect(editor.isActive('table')).toBe(true)

        // 1. Capture-phase wrapper must yield.
        const cbs = makeCallbacks()
        const event = makeEvent('Enter')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onEnterSave']).toBeUndefined()

        // 2. Real keymap: splitBlock adds a second paragraph INSIDE the cell.
        expect(dispatchKeydown(editor, 'Enter')).toBe(true)
        const cell = editor.state.doc.firstChild?.firstChild?.firstChild
        expect(cell?.type.name).toBe('tableCell')
        expect(cell?.childCount).toBe(2)
        // The table itself is intact (single top-level block).
        expect(editor.state.doc.childCount).toBe(1)
        expect(editor.state.doc.firstChild?.type.name).toBe('table')
      } finally {
        cleanup()
      }
    })
  })

  // Tab / Shift+Tab inside a table must advance/retreat cells via
  // ProseMirror's own `goToNextCell`/`goToPreviousCell` keymap instead of
  // indenting/dedenting the whole block, mirroring the Enter-inside-a-table
  // guard directly above.
  describe('Tab inside a table (#3276)', () => {
    it('Tab is NOT intercepted by the block rule and moves the selection to the next cell', () => {
      const { editor, cleanup } = makeTableEditor()
      try {
        const cellOnePos = 5 // doc(0) table(1) row(2) cell(3) para(4) text(5…)
        editor.commands.setTextSelection(cellOnePos + 'cell one'.length)
        expect(editor.isActive('table')).toBe(true)

        // 1. Capture-phase wrapper must yield (no flush, no indent, no
        //    preventDefault) so the event can reach ProseMirror's keymap.
        const cbs = makeCallbacks()
        const event = makeEvent('Tab')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onFlush']).toBeUndefined()
        expect(cbs._calls['onIndent']).toBeUndefined()

        // 2. Real keymap: goToNextCell moves the selection into cell two.
        expect(dispatchKeydown(editor, 'Tab')).toBe(true)
        const { $from } = editor.state.selection
        const cellNode = $from.node(-1)
        expect(cellNode.type.name).toBe('tableCell')
        expect(cellNode.textContent).toBe('cell two')
      } finally {
        cleanup()
      }
    })

    it('Shift+Tab is NOT intercepted by the block rule and moves the selection to the previous cell', () => {
      const { editor, cleanup } = makeTableEditor()
      try {
        // Place the caret inside the SECOND cell's text — found by walking the
        // doc rather than a hardcoded offset, so it doesn't depend on the
        // exact node-open accounting the first-cell magic number relies on.
        let cellTwoTextPos = -1
        editor.state.doc.descendants((node, pos) => {
          if (node.isText && node.text === 'cell two') cellTwoTextPos = pos
        })
        expect(cellTwoTextPos).toBeGreaterThan(-1)
        editor.commands.setTextSelection(cellTwoTextPos + 'cell two'.length)
        expect(editor.isActive('table')).toBe(true)

        const cbs = makeCallbacks()
        const event = makeEvent('Tab', { shiftKey: true })
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onFlush']).toBeUndefined()
        expect(cbs._calls['onDedent']).toBeUndefined()

        expect(dispatchKeydown(editor, 'Tab', { shiftKey: true })).toBe(true)
        const { $from } = editor.state.selection
        const cellNode = $from.node(-1)
        expect(cellNode.type.name).toBe('tableCell')
        expect(cellNode.textContent).toBe('cell one')
      } finally {
        cleanup()
      }
    })
  })

  describe('Enter inside a pasted list (#2276)', () => {
    function makeListEditor(): { editor: Editor; cleanup: () => void } {
      const element = document.createElement('div')
      document.body.append(element)
      const editor = new Editor({
        element,
        extensions: [Document, Paragraph, Text, BulletList, ListItem],
        content: {
          type: 'doc',
          content: [
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
                },
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }],
                },
              ],
            },
          ],
        },
      })
      return {
        editor,
        cleanup: () => {
          editor.destroy()
          element.remove()
        },
      }
    }

    it('is NOT intercepted by the block rule; the real keymap splits the list item', () => {
      const { editor, cleanup } = makeListEditor()
      try {
        editor.commands.setTextSelection(4) // inside the first list item's "one"
        expect(editor.isActive('listItem')).toBe(true)
        const before = editor.state.doc.firstChild?.childCount ?? 0

        // 1. Capture-phase wrapper must yield (no flush, no preventDefault).
        const cbs = makeCallbacks()
        const event = makeEvent('Enter')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onEnterSave']).toBeUndefined()

        // 2. Real keymap: splitListItem adds a new item INSIDE the list, so the
        // pasted multi-item list gains an item instead of flushing the block.
        expect(dispatchKeydown(editor, 'Enter')).toBe(true)
        expect(editor.state.doc.firstChild?.type.name).toBe('bulletList')
        expect(editor.state.doc.firstChild?.childCount).toBe(before + 1)
        // Still a single top-level block — no sibling block was created.
        expect(editor.state.doc.childCount).toBe(1)
      } finally {
        cleanup()
      }
    })
  })

  describe('plain paragraphs are unaffected (control)', () => {
    it('Enter in a paragraph still flushes via onEnterSave (real editor)', () => {
      const element = document.createElement('div')
      document.body.append(element)
      const editor = new Editor({
        element,
        extensions: [Document, Paragraph, Text],
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
        },
      })
      try {
        editor.commands.setTextSelection(3)
        const cbs = makeCallbacks()
        const event = makeEvent('Enter')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).toHaveBeenCalledOnce()
        expect(cbs._calls['onEnterSave']).toBe(1)
      } finally {
        editor.destroy()
        element.remove()
      }
    })

    it('Enter on a selected equation is the editor’s, which opens its LaTeX', () => {
      const editor = new Editor({
        extensions: [Document, Paragraph, Text, MathBlock.extend({ addNodeView: () => null })],
        content: { type: 'doc', content: [{ type: 'math_block', attrs: { latex: 'x' } }] },
      })
      try {
        editor.commands.setNodeSelection(0)
        const cbs = makeCallbacks()
        const event = makeEvent('Enter')
        handleBlockKeyDown(event, editor, cbs)
        expect(event.preventDefault).not.toHaveBeenCalled()
        expect(cbs._calls['onEnterSave']).toBeUndefined()

        writtenMath.add(editor.state.doc.child(0))
        handleBlockKeyDown(makeEvent('Enter'), editor, cbs)
        expect(cbs._calls['onEnterSave']).toBe(1)
      } finally {
        editor.destroy()
      }
    })

    it('mock editors without isActive keep the legacy behaviour (guards default off)', () => {
      const editor = makeEditor({})
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('Enter'), editor, cbs)
      expect(cbs._calls['onEnterSave']).toBe(1)
    })

    it('mock editor reporting codeBlock suppresses Enter and Backspace rules', () => {
      const editor: EditorLike = {
        ...makeEditor({ from: 1, to: 1, isEmpty: true }),
        isActive: (name: string) => name === 'codeBlock',
      }
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('Enter'), editor, cbs)
      handleBlockKeyDown(makeEvent('Backspace'), editor, cbs)
      expect(cbs._calls['onEnterSave']).toBeUndefined()
      expect(cbs._calls['onDeleteBlock']).toBeUndefined()
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
    })

    it('mock editor reporting listItem suppresses Enter but NOT Backspace (#2276)', () => {
      const editor: EditorLike = {
        ...makeEditor({ from: 1, to: 1, isEmpty: true }),
        isActive: (name: string) => name === 'listItem',
      }
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('Enter'), editor, cbs)
      handleBlockKeyDown(makeEvent('Backspace'), editor, cbs)
      // Enter defers to ProseMirror (splitListItem) — the block rule stays out.
      expect(cbs._calls['onEnterSave']).toBeUndefined()
      // Backspace is intentionally NOT list-guarded — block delete still fires.
      expect(cbs._calls['onDeleteBlock']).toBe(1)
    })
  })
})

// =========================================================================
// The effect cleanup must not touch a destroyed editor — calling
// editor.off('mount', attach) on a torn-down view can no-op and leak the
// 'mount' listener. The cleanup guards on `editor.isDestroyed` (which returns
// `editorView?.isDestroyed ?? true`) — NOT `editor.view?.isDestroyed`, because
// in TipTap v3 `editor.view` becomes a Proxy stub reporting `isDestroyed: false`
// after destroy, so that check would miss the destroy-before-cleanup case.
// =========================================================================

describe('useBlockKeyboard — cleanup on a destroyed editor (#1017)', () => {
  it('does not throw and skips editor.off() when the editor was destroyed before cleanup', () => {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const offSpy = vi.spyOn(editor, 'off')

    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))

    // Destroy the editor BEFORE React runs the effect cleanup (mirrors a
    // concurrent-render / exception-recovery teardown order). NB: in TipTap
    // v3 `editor.view` becomes a Proxy stub reporting `isDestroyed: false`
    // after destroy; `editor.isDestroyed` is the reliable signal (it returns
    // `editorView?.isDestroyed ?? true`), which is what the cleanup guards on.
    editor.destroy()
    expect(editor.isDestroyed).toBe(true)

    // tiptap 3.30 detaches its own listeners from inside `destroy()`: the new
    // DecorationManager calls `editor.off('beforeTransaction', …)` there. Those
    // calls are the editor tearing itself down, not the hook, so the baseline
    // is taken AFTER destroy — what this test pins is that the effect cleanup
    // adds nothing on top of it.
    const offCallsBeforeCleanup = offSpy.mock.calls.length

    // Effect cleanup runs here — must early-return on the destroyed view.
    expect(() => unmount()).not.toThrow()
    expect(offSpy).toHaveBeenCalledTimes(offCallsBeforeCleanup)
    expect(offSpy).not.toHaveBeenCalledWith('mount', expect.any(Function))

    offSpy.mockRestore()
    element.remove()
  })

  it('still detaches the mount listener when the editor is alive at cleanup', () => {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const offSpy = vi.spyOn(editor, 'off')

    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))

    // Live editor at cleanup → the 'mount' listener is removed normally.
    unmount()
    expect(offSpy).toHaveBeenCalledWith('mount', expect.any(Function))

    offSpy.mockRestore()
    editor.destroy()
    element.remove()
  })
})

// ---------------------------------------------------------------------------
// atStart/atEnd must be STRUCTURAL, not numeric. Inside a blockquote/callout/
// list doc the first text position is 2+ (extra opening tokens), so the old
// `from <= 1` / `to >= docSize - 1` probes were permanently false: Backspace
// at the visual start never merged (ProseMirror lifted the paragraph out of
// the quote instead) and boundary arrows never navigated — a keyboard
// dead-end at the first/last block.
// ---------------------------------------------------------------------------
describe('structural atStart/atEnd — nested first/last nodes (blockquote / list)', () => {
  function makeNestedEditor(content: object): { editor: Editor; cleanup: () => void } {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, Blockquote, BulletList, ListItem],
      content,
    })
    return {
      editor,
      cleanup: () => {
        editor.destroy()
        element.remove()
      },
    }
  }

  const quoteDoc = {
    type: 'doc',
    content: [
      {
        type: 'blockquote',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted text' }] }],
      },
    ],
  }

  it('Backspace at the visual start of a blockquote doc calls onMergeWithPrev', () => {
    const { editor, cleanup } = makeNestedEditor(quoteDoc)
    try {
      editor.commands.setTextSelection(2) // first text position (doc > blockquote > paragraph)
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')
      handleBlockKeyDown(event, editor, cbs)
      expect(cbs._calls['onMergeWithPrev']).toBe(1)
      expect(event.preventDefault).toHaveBeenCalledOnce()
    } finally {
      cleanup()
    }
  })

  it('ArrowUp at the visual start of a blockquote doc calls onFocusPrev, which saves the block itself', () => {
    const { editor, cleanup } = makeNestedEditor(quoteDoc)
    try {
      editor.commands.setTextSelection(2)
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('ArrowUp'), editor, cbs)
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowDown at the visual end of a blockquote doc calls onFocusNext, which saves the block itself', () => {
    const { editor, cleanup } = makeNestedEditor(quoteDoc)
    try {
      // Last text position: doc(15) − blockquote close(1) − paragraph close(1).
      editor.commands.setTextSelection(editor.state.doc.content.size - 2)
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('ArrowDown'), editor, cbs)
      expect(cbs._calls['onFlush']).toBeUndefined()
      expect(cbs._calls['onFocusNext']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('Backspace mid-quote does NOT merge (structural check does not over-fire)', () => {
    const { editor, cleanup } = makeNestedEditor(quoteDoc)
    try {
      editor.commands.setTextSelection(5)
      const cbs = makeCallbacks()
      const event = makeEvent('Backspace')
      handleBlockKeyDown(event, editor, cbs)
      expect(cbs._calls['onMergeWithPrev']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })

  it('Backspace at the visual start of a bullet-list doc calls onMergeWithPrev', () => {
    const { editor, cleanup } = makeNestedEditor({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }],
            },
          ],
        },
      ],
    })
    try {
      editor.commands.setTextSelection(3) // doc > bulletList > listItem > paragraph
      const cbs = makeCallbacks()
      handleBlockKeyDown(makeEvent('Backspace'), editor, cbs)
      expect(cbs._calls['onMergeWithPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })
})

describe('#5689 — a revealed Markdown marker beside the caret keeps its keys in the block', () => {
  afterEach(() => {
    localStorage.clear()
  })

  /** `**bold** rest`, or `rest **bold**` with `boldLast`; the preference on unless `off`. */
  function setup(opts: { boldLast?: boolean; off?: boolean } = {}) {
    writePreference(PREFERENCES.revealMarkdownSyntax, !opts.off)
    const element = document.createElement('div')
    document.body.append(element)
    const bold = { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }
    const rest = { type: 'text', text: opts.boldLast ? 'rest ' : ' rest' }
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, Bold, MarkdownReveal],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: opts.boldLast ? [rest, bold] : [bold, rest] }],
      },
    })
    const callbacks = makeCallbacks()
    const cleanup = () => {
      editor.destroy()
      element.remove()
    }
    return { editor, callbacks, cleanup }
  }

  it('Backspace after the opening marker at the block start does not merge', () => {
    const { editor, callbacks, cleanup } = setup()
    try {
      editor.commands.setTextSelection(1)
      const event = makeEvent('Backspace')
      handleBlockKeyDown(event, editor, callbacks)
      expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })

  it('Backspace before the opening marker at the block start merges', () => {
    const { editor, callbacks, cleanup } = setup()
    try {
      editor.commands.setTextSelection(1)
      // Typing plain at the start puts the caret outside the opening marker.
      editor.commands.unsetBold()
      handleBlockKeyDown(makeEvent('Backspace'), editor, callbacks)
      expect(callbacks._calls['onMergeWithPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('Backspace at the block start merges with the preference off', () => {
    const { editor, callbacks, cleanup } = setup({ off: true })
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('Backspace'), editor, callbacks)
      expect(callbacks._calls['onMergeWithPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowLeft after the opening marker at the block start stays in the block', () => {
    const { editor, callbacks, cleanup } = setup()
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('ArrowLeft'), editor, callbacks)
      expect(callbacks._calls['onFocusPrev']).toBeUndefined()
      editor.commands.unsetBold()
      handleBlockKeyDown(makeEvent('ArrowLeft'), editor, callbacks)
      expect(callbacks._calls['onFocusPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowUp at the block start still leaves the block with a marker before the caret', () => {
    const { editor, callbacks, cleanup } = setup()
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('ArrowUp'), editor, callbacks)
      expect(callbacks._calls['onFocusPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowRight before the closing marker at the block end stays in the block', () => {
    const { editor, callbacks, cleanup } = setup({ boldLast: true })
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      handleBlockKeyDown(makeEvent('ArrowRight'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBeUndefined()
      // Typing plain at the end puts the caret outside the closing marker.
      editor.commands.unsetBold()
      handleBlockKeyDown(makeEvent('ArrowRight'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('Ctrl+ArrowLeft and Ctrl+ArrowRight leave the block over a marker', () => {
    for (const [key, call] of [
      ['ArrowLeft', 'onFocusPrev'],
      ['ArrowRight', 'onFocusNext'],
    ] as const) {
      const { editor, callbacks, cleanup } = setup({ boldLast: key === 'ArrowRight' })
      try {
        editor.commands.setTextSelection(
          key === 'ArrowLeft' ? 1 : editor.state.doc.content.size - 1,
        )
        handleBlockKeyDown(makeEvent(key, { ctrlKey: true }), editor, callbacks)
        expect(callbacks._calls[call]).toBe(1)
      } finally {
        cleanup()
      }
    }
  })

  it('ArrowDown at the block end still leaves the block with a marker after the caret', () => {
    const { editor, callbacks, cleanup } = setup({ boldLast: true })
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      handleBlockKeyDown(makeEvent('ArrowDown'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('a deleteContentBackward input after the opening marker unbolds instead of merging', () => {
    const { editor, callbacks, cleanup } = setup()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    try {
      editor.commands.setTextSelection(1)
      editor.view.dom.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'deleteContentBackward',
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
      expect(editor.state.doc.textContent).toBe('bold rest')
      expect(editor.isActive('bold')).toBe(false)
    } finally {
      unmount()
      cleanup()
    }
  })
})

describe('#5689 — a revealed heading or link marker beside the caret keeps its keys in the block', () => {
  afterEach(() => {
    localStorage.clear()
  })

  function setup(content: Record<string, unknown>, opts: { off?: boolean } = {}) {
    writePreference(PREFERENCES.revealMarkdownSyntax, !opts.off)
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, Heading, ExternalLink, MarkdownReveal],
      content: { type: 'doc', content: [content] },
    })
    const callbacks = makeCallbacks()
    const cleanup = () => {
      editor.destroy()
      element.remove()
    }
    return { editor, callbacks, cleanup }
  }

  const heading = (text?: string) => ({
    type: 'heading',
    attrs: { level: 2 },
    ...(text ? { content: [{ type: 'text', text }] } : {}),
  })

  /** ArrowLeft through the editor's own handlers: past the `#` run, left of it. */
  function leftOfHashRun(editor: Editor): void {
    const event = new KeyboardEvent('keydown', { key: 'ArrowLeft' })
    editor.view.someProp('handleKeyDown', (f) => f(editor.view, event))
  }

  it('Backspace after a heading’s # run does not merge, and the heading drops a level', () => {
    const { editor, callbacks, cleanup } = setup(heading('Title'))
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    try {
      editor.commands.setTextSelection(1)
      const event = makeEvent('Backspace')
      handleBlockKeyDown(event, editor, callbacks)
      expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
      editor.view.dom.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'deleteContentBackward',
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(callbacks._calls['onMergeWithPrev']).toBeUndefined()
      expect(editor.state.doc.firstChild?.attrs['level']).toBe(1)
    } finally {
      unmount()
      cleanup()
    }
  })

  it('Backspace left of a heading’s # run merges, as at any block start', () => {
    const { editor, callbacks, cleanup } = setup(heading('Title'))
    try {
      editor.commands.setTextSelection(1)
      leftOfHashRun(editor)
      handleBlockKeyDown(makeEvent('Backspace'), editor, callbacks)
      expect(callbacks._calls['onMergeWithPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowLeft after a heading’s # run stays in the block, and left of it leaves', () => {
    const { editor, callbacks, cleanup } = setup(heading('Title'))
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('ArrowLeft'), editor, callbacks)
      expect(callbacks._calls['onFocusPrev']).toBeUndefined()
      leftOfHashRun(editor)
      handleBlockKeyDown(makeEvent('ArrowLeft'), editor, callbacks)
      expect(callbacks._calls['onFocusPrev']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('Backspace in an empty heading lowers it instead of deleting the block', () => {
    const { editor, callbacks, cleanup } = setup(heading())
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    try {
      editor.commands.setTextSelection(1)
      const event = makeEvent('Backspace')
      handleBlockKeyDown(event, editor, callbacks)
      expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
      expect(event.preventDefault).not.toHaveBeenCalled()
      const input = new InputEvent('beforeinput', {
        inputType: 'deleteContentBackward',
        bubbles: true,
        cancelable: true,
      })
      editor.view.dom.dispatchEvent(input)
      expect(callbacks._calls['onDeleteBlock']).toBeUndefined()
      expect(input.defaultPrevented).toBe(true)
      expect(editor.state.doc.firstChild?.attrs['level']).toBe(1)
    } finally {
      unmount()
      cleanup()
    }
  })

  it('Backspace in an empty heading deletes the block with the preference off', () => {
    const { editor, callbacks, cleanup } = setup(heading(), { off: true })
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('Backspace'), editor, callbacks)
      expect(callbacks._calls['onDeleteBlock']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowRight in an empty heading, left of its # run, stays in the block', () => {
    const { editor, callbacks, cleanup } = setup(heading())
    try {
      editor.commands.setTextSelection(1)
      handleBlockKeyDown(makeEvent('ArrowRight'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBe(1)
      leftOfHashRun(editor)
      handleBlockKeyDown(makeEvent('ArrowRight'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('ArrowRight at the end of a link label ending the block stays in the block, to cross its ](url)', () => {
    const { editor, callbacks, cleanup } = setup({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'see ' },
        { type: 'text', text: 'label', marks: [{ type: 'link', attrs: { href: 'https://a.io' } }] },
      ],
    })
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      handleBlockKeyDown(makeEvent('ArrowRight'), editor, callbacks)
      expect(callbacks._calls['onFocusNext']).toBeUndefined()
    } finally {
      cleanup()
    }
  })
})

describe('followLink — Alt+Enter at a page link or block ref follows it', () => {
  const PAGE = '01JPAGE0000000000000000000'
  const REF = '01JREF00000000000000000000'

  function setup() {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, BlockLink, BlockRef],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see ' },
              { type: 'block_link', attrs: { id: PAGE } },
              { type: 'text', text: ' and ' },
              { type: 'block_ref', attrs: { id: REF } },
            ],
          },
        ],
      },
    })
    const followed: string[] = []
    const callbacks = { ...makeCallbacks(), onFollowLink: (id: string) => followed.push(id) }
    return { editor, callbacks, followed }
  }

  afterEach(() => {
    resetAllShortcuts()
  })

  it.each([
    ['before', 5, PAGE],
    ['after', 6, PAGE],
    ['after, ending the block,', 12, REF],
  ])('follows the link the caret is right %s', (_where, pos, id) => {
    const { editor, callbacks, followed } = setup()
    try {
      editor.commands.setTextSelection(pos)
      const event = makeEvent('Enter', { altKey: true })
      handleBlockKeyDown(event, editor, callbacks)
      expect(followed).toEqual([id])
      expect(event.preventDefault).toHaveBeenCalled()
      expect(callbacks._calls['onEnterSave']).toBeUndefined()
    } finally {
      editor.destroy()
    }
  })

  it('follows a selected chip', () => {
    const { editor, callbacks, followed } = setup()
    try {
      editor.commands.setNodeSelection(5)
      handleBlockKeyDown(makeEvent('Enter', { altKey: true }), editor, callbacks)
      expect(followed).toEqual([PAGE])
    } finally {
      editor.destroy()
    }
  })

  it('away from a link, Alt+Enter is Enter as before', () => {
    const { editor, callbacks, followed } = setup()
    try {
      editor.commands.setTextSelection(2)
      handleBlockKeyDown(makeEvent('Enter', { altKey: true }), editor, callbacks)
      expect(followed).toEqual([])
      expect(callbacks._calls['onEnterSave']).toBe(1)
    } finally {
      editor.destroy()
    }
  })

  it('at a link, a plain Enter is Enter as before', () => {
    const { editor, callbacks, followed } = setup()
    try {
      editor.commands.setTextSelection(6)
      handleBlockKeyDown(makeEvent('Enter'), editor, callbacks)
      expect(followed).toEqual([])
      expect(callbacks._calls['onEnterSave']).toBe(1)
    } finally {
      editor.destroy()
    }
  })

  it('follows on the chord the user bound instead', () => {
    setCustomShortcut('followLink', 'Ctrl + Shift + O')
    const { editor, callbacks, followed } = setup()
    try {
      editor.commands.setTextSelection(5)
      handleBlockKeyDown(makeEvent('Enter', { altKey: true }), editor, callbacks)
      handleBlockKeyDown(makeEvent('O', { ctrlKey: true, shiftKey: true }), editor, callbacks)
      expect(followed).toEqual([PAGE])
      expect(callbacks._calls['onEnterSave']).toBe(1)
    } finally {
      editor.destroy()
    }
  })
})

describe('useBlockKeyboard — a caret the DOM moved since ProseMirror last read it', () => {
  /** `two` with ProseMirror's caret at its end and the DOM's after the `t`, as right after a caret key. */
  function setup() {
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }],
      },
    })
    const callbacks = makeCallbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor, callbacks))
    editor.view.dom.focus()
    editor.commands.setTextSelection(4)
    // jsdom sends `selectionchange` inside `collapse`; a browser sends it a task later.
    const hold = (event: Event) => event.stopImmediatePropagation()
    window.addEventListener('selectionchange', hold, true)
    document.getSelection()?.collapse(editor.view.dom.querySelector('p')?.firstChild as Node, 1)
    window.removeEventListener('selectionchange', hold, true)
    const cleanup = () => {
      unmount()
      editor.destroy()
      element.remove()
    }
    return { editor, target: editor.view.dom.parentElement as HTMLElement, cleanup }
  }

  it('a key reads the DOM caret before its rule runs', () => {
    const { editor, target, cleanup } = setup()
    expect(editor.state.selection.from).toBe(4)

    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )

    expect(editor.state.selection.from).toBe(2)

    cleanup()
  })

  it('a key during IME composition leaves the DOM caret unread', () => {
    const { editor, target, cleanup } = setup()

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'isComposing', { value: true })
    target.dispatchEvent(event)

    expect(editor.state.selection.from).toBe(4)

    cleanup()
  })
})
