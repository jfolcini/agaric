/**
 * `insertPageLinkInto` liveness guard for the active-editor branch.
 *
 * Mirrors the CommandPalette active-editor insertion test: register a fluent
 * `chain().focus().insertBlockLink().run()` stub and assert the link is routed
 * through it on a LIVE editor, but that a destroyed/absent editor degrades
 * cleanly (it must not throw into the swallowing catch, and must not drive the
 * dead chain). We use `Editor.isDestroyed`, not `editor.view.isDestroyed`.
 */

import type { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  insertPageLinkAtHeldCaret,
  insertPageLinkInto,
} from '@/components/palette/insert-page-link'
import { setActiveEditor } from '@/editor/active-editor'

const ALPHA = { id: 'PAGE_A', title: 'Alpha' }

afterEach(() => {
  setActiveEditor(null)
  document.body.innerHTML = ''
})

function makeChainSpy({ isDestroyed = false, code = false } = {}) {
  const calls = { focus: vi.fn(), insertBlockLink: vi.fn(), insertContent: vi.fn(), run: vi.fn() }
  const chainObj: any = {
    focus: (...a: unknown[]) => {
      calls.focus(...a)
      return chainObj
    },
    insertContent: (...a: unknown[]) => {
      calls.insertContent(...a)
      return chainObj
    },
    insertBlockLink: (...a: unknown[]) => {
      calls.insertBlockLink(...a)
      return chainObj
    },
    run: (...a: unknown[]) => {
      calls.run(...a)
      return true
    },
  }
  const state = { selection: { $from: { parent: { type: { spec: { code } } } } } }
  return { calls, editor: { isDestroyed, state, chain: () => chainObj } as unknown as Editor }
}

/** A `.ProseMirror` contenteditable host standing in for the focused block. */
function makeProseMirrorTarget(): HTMLElement {
  const pm = document.createElement('div')
  pm.className = 'ProseMirror'
  pm.contentEditable = 'true'
  document.body.append(pm)
  return pm
}

describe('insertPageLinkInto active-editor branch (#1064)', () => {
  it('inserts through the live editor chain (undo-history path)', () => {
    const { calls, editor } = makeChainSpy()
    setActiveEditor(editor)
    const pm = makeProseMirrorTarget()

    expect(insertPageLinkInto(pm, ALPHA, null)).toBe(true)
    expect(calls.focus).toHaveBeenCalled()
    expect(calls.insertBlockLink).toHaveBeenCalledWith('PAGE_A')
    expect(calls.run).toHaveBeenCalled()
  })

  it('no-ops gracefully on a destroyed active editor — no throw, dead chain untouched', () => {
    // `getActiveEditor()` nulls the destroyed handle at the chokepoint, so the
    // ProseMirror branch is skipped and we fall through to the (caret-less)
    // Selection/Range fallback, which returns false here. Crucially the dead
    // editor's chain is never driven.
    const { calls } = makeChainSpy({ isDestroyed: true })
    const dead = {
      isDestroyed: true,
      chain: () => {
        throw new Error('editor destroyed')
      },
    } as unknown as Editor
    setActiveEditor(dead)
    const pm = makeProseMirrorTarget()

    expect(() => insertPageLinkInto(pm, ALPHA, null)).not.toThrow()
    expect(insertPageLinkInto(pm, ALPHA, null)).toBe(false)
    expect(calls.run).not.toHaveBeenCalled()
  })

  it('no-ops gracefully when there is no active editor at all', () => {
    setActiveEditor(null)
    const pm = makeProseMirrorTarget()
    // No selection planted → the Selection/Range fallback finds no range and
    // returns false, without throwing.
    expect(() => insertPageLinkInto(pm, ALPHA, null)).not.toThrow()
    expect(insertPageLinkInto(pm, ALPHA, null)).toBe(false)
  })
})

describe('insertPageLinkAtHeldCaret', () => {
  it('links the page in the reopened block', () => {
    const { calls, editor } = makeChainSpy()
    expect(insertPageLinkAtHeldCaret(() => editor, ALPHA)).toBe(true)
    expect(calls.insertBlockLink).toHaveBeenCalledWith('PAGE_A')
    expect(calls.run).toHaveBeenCalledTimes(1)
  })

  it('writes the link as text in code, which a chip would split', () => {
    const { calls, editor } = makeChainSpy({ code: true })
    expect(insertPageLinkAtHeldCaret(() => editor, ALPHA)).toBe(true)
    expect(calls.insertContent).toHaveBeenCalledWith({ type: 'text', text: '[[Alpha]]' })
    expect(calls.insertBlockLink).not.toHaveBeenCalled()
    expect(calls.run).toHaveBeenCalledTimes(1)
  })

  it('reports that no block was reopened', () => {
    expect(insertPageLinkAtHeldCaret(null, ALPHA)).toBe(false)
    expect(insertPageLinkAtHeldCaret(() => null, ALPHA)).toBe(false)
  })
})
