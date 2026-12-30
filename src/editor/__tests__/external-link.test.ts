/**
 * Tests for the ExternalLink extension:
 * - isValidHttpUrl pure function
 * - Paste-to-link behavior (bare URL -> linked text when selection is empty)
 * Link metadata prefetch on paste
 */

import { Editor, Node } from '@tiptap/core'
import Code from '@tiptap/extension-code'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { closeHistory } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { ExternalLink, isOneAddress, isValidHttpUrl } from '@/editor/extensions/external-link'
import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'

// ── Mocks ────────────────────────────────────────────────────────────────

const mockFetchLinkMetadata = vi.fn().mockResolvedValue({ status: 'ok', data: {} })

vi.mock('@/lib/bindings', () => ({
  commands: {
    fetchLinkMetadata: (...args: unknown[]) => mockFetchLinkMetadata(...args),
  },
}))

const mockOpenUrl = vi.fn().mockResolvedValue(true)

vi.mock('@/lib/open-url', () => ({
  openUrl: (...args: unknown[]) => mockOpenUrl(...args),
}))

const mockOpenAttachmentLink = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/attachment-utils', () => ({
  openAttachmentLink: (...args: unknown[]) => mockOpenAttachmentLink(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}))

// -- isValidHttpUrl -----------------------------------------------------------

describe('isValidHttpUrl', () => {
  it('accepts https URLs', () => {
    expect(isValidHttpUrl('https://example.com')).toBe(true)
  })

  it('accepts http URLs', () => {
    expect(isValidHttpUrl('http://example.com')).toBe(true)
  })

  it('accepts URLs with path, query, and hash', () => {
    expect(isValidHttpUrl('https://example.com/path?q=1#hash')).toBe(true)
  })

  it('rejects ftp protocol', () => {
    expect(isValidHttpUrl('ftp://example.com')).toBe(false)
  })

  it('rejects javascript protocol', () => {
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false)
  })

  it('rejects plain text that is not a URL', () => {
    expect(isValidHttpUrl('not a url')).toBe(false)
  })

  it('rejects empty string', () => {
    expect(isValidHttpUrl('')).toBe(false)
  })

  it('rejects URL without protocol', () => {
    expect(isValidHttpUrl('example.com')).toBe(false)
  })

  it('handles leading/trailing whitespace (trims before validation)', () => {
    expect(isValidHttpUrl('  https://example.com  ')).toBe(true)
  })
})

describe('isOneAddress', () => {
  it('takes an address, spaces around it or not', () => {
    expect(isOneAddress(' https://example.com/a\n')).toBe(true)
    expect(isOneAddress('words')).toBe(false)
  })

  it.each(['https://example.com/a\nhttps://example.com/b', 'https://example.com/a look at this'])(
    'rejects an address with more after it: %j',
    (text) => {
      expect(isOneAddress(text)).toBe(false)
    },
  )
})

// -- Paste behavior -----------------------------------------------------------

function createEditor(): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [Document, Paragraph, Text, ExternalLink],
    content: {
      type: 'doc',
      content: [{ type: 'paragraph' }],
    },
  })
}

/**
 * Helper: simulate a paste event via the ProseMirror view's handlePaste.
 *
 * jsdom doesn't support real clipboard events well, so we build a
 * minimal ClipboardEvent with the text/plain data and invoke each
 * plugin's handlePaste prop directly.
 */
function simulatePaste(editor: Editor, text: string): boolean {
  // jsdom doesn't have DataTransfer — use a minimal mock clipboardData.
  const mockClipboardData = { getData: (type: string) => (type === 'text/plain' ? text : '') }
  const event = { clipboardData: mockClipboardData } as unknown as ClipboardEvent

  const plugins = editor.view.state.plugins
  for (const plugin of plugins) {
    const handlePaste = plugin.props.handlePaste
    if (handlePaste) {
      const result = handlePaste.call(
        plugin,
        editor.view,
        event,
        editor.view.state.doc.resolve(0).parent.slice(0),
      )
      if (result) return true
    }
  }
  return false
}

describe('ExternalLink paste-to-link', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  it('registers the externalLinkPaste plugin', () => {
    editor = createEditor()
    const pluginKeys = editor.view.state.plugins.map((p) => (p as unknown as { key: string }).key)
    expect(pluginKeys.some((k) => k.includes('externalLinkPaste'))).toBe(true)
  })

  it('pasting a URL with empty selection inserts linked text', () => {
    editor = createEditor()
    // Cursor is in the empty paragraph (selection is empty)
    const handled = simulatePaste(editor, 'https://example.com')
    expect(handled).toBe(true)

    // The doc should now contain a text node with the link mark
    const doc = editor.state.doc
    const paragraph = doc.child(0)
    expect(paragraph.childCount).toBe(1)

    const textNode = paragraph.child(0)
    expect(textNode.text).toBe('https://example.com')

    const linkMark = textNode.marks.find((m) => m.type.name === 'link')
    expect(linkMark).toBeDefined()
    expect(linkMark?.attrs['href']).toBe('https://example.com')
  })

  it('pasting non-URL text with empty selection does not create a link', () => {
    editor = createEditor()
    const handled = simulatePaste(editor, 'just some text')
    expect(handled).toBe(false)
  })

  it('pasting a URL with leading/trailing whitespace still creates a link', () => {
    editor = createEditor()
    const handled = simulatePaste(editor, '  https://example.com/path  ')
    expect(handled).toBe(true)

    const doc = editor.state.doc
    const paragraph = doc.child(0)
    const textNode = paragraph.child(0)
    // The inserted text should be the trimmed URL
    expect(textNode.text).toBe('https://example.com/path')

    const linkMark = textNode.marks.find((m) => m.type.name === 'link')
    expect(linkMark).toBeDefined()
    expect(linkMark?.attrs['href']).toBe('https://example.com/path')
  })

  it('pasting a URL with non-empty selection returns false (delegates to linkOnPaste)', () => {
    editor = createEditor()
    // Insert some text first, then select it
    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'select me' }],
        },
      ],
    })
    editor.commands.selectAll()

    const handled = simulatePaste(editor, 'https://example.com')
    expect(handled).toBe(false)
  })

  it('cursor after paste does not carry the link mark', () => {
    editor = createEditor()
    simulatePaste(editor, 'https://example.com')

    // The stored marks on the state should NOT include the link mark
    const storedMarks = editor.state.storedMarks
    const hasLinkMark = storedMarks?.some((m) => m.type.name === 'link') ?? false
    expect(hasLinkMark).toBe(false)
  })

  it('text typed after pasting a URL does not get the link mark', () => {
    editor = createEditor()
    simulatePaste(editor, 'https://example.com')

    // Simulate typing a character after the pasted link
    const { tr } = editor.state
    const textNode = editor.state.schema.text(' hello')
    const insertPos = editor.state.selection.from
    editor.view.dispatch(tr.insert(insertPos, textNode))

    // Get the paragraph content
    const paragraph = editor.state.doc.child(0)
    // The last text node should NOT have a link mark
    const lastChild = paragraph.child(paragraph.childCount - 1)
    const hasLink = lastChild.marks.some((m) => m.type.name === 'link')
    expect(hasLink).toBe(false)
  })

  it('triggers metadata prefetch after pasting a URL', () => {
    editor = createEditor()
    simulatePaste(editor, 'https://example.com')
    expect(mockFetchLinkMetadata).toHaveBeenCalledWith('https://example.com')
  })

  it('does not trigger metadata prefetch for non-URL paste', () => {
    editor = createEditor()
    mockFetchLinkMetadata.mockClear()
    simulatePaste(editor, 'just some text')
    expect(mockFetchLinkMetadata).not.toHaveBeenCalled()
  })
})

describe('ExternalLink Ctrl+K shortcut', () => {
  interface ShortcutContext {
    editor: unknown
    options: unknown
  }
  type ShortcutMap = Record<string, (() => boolean) | undefined>

  function callAddKeyboardShortcuts(
    dom: HTMLElement,
    selection: { from: number; to: number },
  ): ShortcutMap {
    const addKb = ExternalLink.config.addKeyboardShortcuts as
      | ((this: ShortcutContext) => ShortcutMap)
      | undefined
    expect(addKb).toBeDefined()
    return (addKb as (this: ShortcutContext) => ShortcutMap).call({
      editor: { view: { dom }, state: { selection } },
      options: ExternalLink.options,
    })
  }

  it('addKeyboardShortcuts returns Mod-k handler', () => {
    expect(ExternalLink.config.addKeyboardShortcuts).toBeDefined()
    const shortcuts = callAddKeyboardShortcuts(document.createElement('div'), { from: 0, to: 0 })
    expect(shortcuts).toBeDefined()
    expect(shortcuts['Mod-k']).toBeDefined()
    expect(typeof shortcuts['Mod-k']).toBe('function')
  })

  it('Mod-k handler dispatches open-link-popover CustomEvent with bubbles', () => {
    const mockDom = document.createElement('div')
    const events: Event[] = []
    mockDom.addEventListener('open-link-popover', (e) => events.push(e))

    const shortcuts = callAddKeyboardShortcuts(mockDom, { from: 5, to: 10 })
    const handler = shortcuts['Mod-k']
    expect(handler).toBeDefined()

    const result = (handler as () => boolean)()
    expect(result).toBe(true)
    expect(events).toHaveLength(1)
    expect((events[0] as CustomEvent).bubbles).toBe(true)
    expect((events[0] as CustomEvent).detail).toEqual({ from: 5, to: 10 })
  })
})

describe('Mod-k on a selected chip', () => {
  it.each([
    ['tag_ref', false],
    ['block_ref', false],
    ['block_link', true],
  ])('%s: opens the link form is %s', (name, opens) => {
    const chip = Node.create({
      name,
      group: 'inline',
      inline: true,
      atom: true,
      renderHTML: () => ['i'],
    })
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, chip, ExternalLink],
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: name }] }] },
    })
    const heard = vi.fn()
    editor.view.dom.addEventListener('open-link-popover', heard)
    editor.commands.setNodeSelection(1)
    expect(editor.commands.keyboardShortcut('Mod-k')).toBe(true)
    expect(heard).toHaveBeenCalledTimes(opens ? 1 : 0)
    editor.destroy()
  })
})

describe('ExternalLink mark exit after setLink', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  /** Helper — the link mark is always registered via ExternalLink extension. */
  function getLinkMarkType(ed: Editor) {
    const mt = ed.schema.marks['link']
    expect(mt).toBeDefined()
    return mt as import('@tiptap/pm/model').MarkType
  }

  it('stored marks do not include link after setLink + removeStoredMark', () => {
    editor = createEditor()
    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'click here' }],
        },
      ],
    })
    editor.commands.selectAll()

    // Apply link (simulating what LinkEditPopover does)
    editor.chain().focus().setLink({ href: 'https://example.com' }).run()

    // Remove stored marks (the fix)
    const linkMarkType = getLinkMarkType(editor)
    editor.view.dispatch(editor.state.tr.removeStoredMark(linkMarkType))

    // Verify stored marks do not include link
    const storedMarks = editor.state.storedMarks
    const hasLinkMark = storedMarks?.some((m) => m.type.name === 'link') ?? false
    expect(hasLinkMark).toBe(false)
  })

  it('text typed after setLink + removeStoredMark is not linked', () => {
    editor = createEditor()
    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'click here' }],
        },
      ],
    })
    editor.commands.selectAll()

    // Apply link
    editor.chain().focus().setLink({ href: 'https://example.com' }).run()

    // Remove stored marks (fix)
    const linkMarkType = getLinkMarkType(editor)
    editor.view.dispatch(editor.state.tr.removeStoredMark(linkMarkType))

    // Move cursor to end of the link
    const endPos = editor.state.doc.content.size - 1
    editor.commands.setTextSelection(endPos)

    // Re-remove stored marks at new position (simulating what happens after popover close)
    editor.view.dispatch(editor.state.tr.removeStoredMark(linkMarkType))

    // Insert text after the link
    const textNode = editor.state.schema.text(' unlinked')
    editor.view.dispatch(editor.state.tr.insert(endPos, textNode))

    // The inserted text should NOT have the link mark
    const paragraph = editor.state.doc.child(0)
    const lastChild = paragraph.child(paragraph.childCount - 1)
    const hasLink = lastChild.marks.some((m) => m.type.name === 'link')
    expect(hasLink).toBe(false)
  })
})

// -- #2209: Ctrl/Cmd+Click scheme guard ---------------------------------------
// Ctrl/Cmd+Click opens an external link via `openUrl`. A stored link mark can
// carry a disallowed scheme (markdown import / peer sync bypass input-time
// validation), so `handleClick` re-checks `isAllowedUrl` before handing the href
// to the OS shell — mirroring the static render sink (marks/text.tsx).
describe('ExternalLink Ctrl/Cmd+Click scheme guard (#2209)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
    mockOpenUrl.mockClear()
  })

  /**
   * Find the `handleClick` prop of OUR `externalLinkPaste` plugin specifically.
   * The base Link extension registers its own (no-op when openOnClick:false)
   * plugin earlier in the list, so pick by key rather than "first with a
   * handleClick".
   */
  function findHandleClick(ed: Editor) {
    for (const plugin of ed.view.state.plugins) {
      const key = (plugin as unknown as { key?: string }).key ?? ''
      if (key.includes('externalLinkPaste') && plugin.props.handleClick) {
        return plugin.props.handleClick
      }
    }
    return undefined
  }

  /** Simulate a click on an `a.external-link` anchor with the given modifier. */
  function simulateClick(
    ed: Editor,
    href: string,
    mods: { ctrlKey?: boolean; metaKey?: boolean } = { ctrlKey: true },
  ): boolean {
    const anchor = document.createElement('a')
    anchor.className = 'external-link'
    anchor.setAttribute('href', href)
    const event = {
      ctrlKey: mods.ctrlKey ?? false,
      metaKey: mods.metaKey ?? false,
      target: anchor,
      preventDefault: vi.fn(),
    } as unknown as MouseEvent
    const handleClick = findHandleClick(ed) as
      | ((view: unknown, pos: number, ev: unknown) => boolean | void)
      | undefined
    expect(handleClick).toBeDefined()
    return handleClick?.(ed.view, 0, event) ?? false
  }

  it('opens an allowed https link on Ctrl+Click', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'https://example.com')
    expect(handled).toBe(true)
    expect(mockOpenUrl).toHaveBeenCalledWith('https://example.com')
  })

  it('opens an allowed https link on Cmd/Meta+Click', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'https://example.com', { metaKey: true })
    expect(handled).toBe(true)
    expect(mockOpenUrl).toHaveBeenCalledWith('https://example.com')
  })

  it('does NOT open a javascript: link (blocked scheme)', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'javascript:alert(1)')
    expect(handled).toBe(false)
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })

  it('does NOT open a file: link (blocked scheme)', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'file:///etc/passwd')
    expect(handled).toBe(false)
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })

  it('does NOT open a data: link (blocked scheme)', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'data:text/html,<script>alert(1)</script>')
    expect(handled).toBe(false)
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })

  it('ignores a plain click (no modifier) and does not open', () => {
    editor = createEditor()
    const handled = simulateClick(editor, 'https://example.com', {})
    expect(handled).toBe(false)
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })

  it('downloads the attachment an `attachment:<id>` link names on Ctrl+Click (#6032)', () => {
    editor = createEditor()
    mockOpenAttachmentLink.mockClear()
    const handled = simulateClick(editor, 'attachment:01ATT0000000000000000AT01')
    expect(handled).toBe(true)
    expect(mockOpenAttachmentLink).toHaveBeenCalledWith('01ATT0000000000000000AT01')
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })

  it('scrolls to the heading a `#slug` link names on Ctrl+Click, without opening it', () => {
    editor = createEditor()
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    onTestFinished(() => scrollIntoView.mockRestore())
    const scope = document.createElement('div')
    scope.setAttribute('data-anchor-scope', '')
    scope.innerHTML = '<h2>Action items</h2>'
    const anchor = document.createElement('a')
    anchor.className = 'external-link'
    anchor.setAttribute('href', '#action-items')
    scope.append(anchor)
    const handleClick = findHandleClick(editor) as (v: unknown, p: number, e: unknown) => boolean

    const handled = handleClick(editor.view, 0, {
      ctrlKey: true,
      metaKey: false,
      target: anchor,
      preventDefault: vi.fn(),
    })

    expect(handled).toBe(true)
    expect(scrollIntoView.mock.contexts).toEqual([scope.querySelector('h2')])
    expect(mockOpenUrl).not.toHaveBeenCalled()
  })
})

describe('ExternalLink attachment hrefs (#6032)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  /** The rendered href of a one-link paragraph whose link is `href`. */
  function renderedHref(href: string): string | null | undefined {
    editor = createEditor()
    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'paper', marks: [{ type: 'link', attrs: { href } }] }],
        },
      ],
    })
    return editor.view.dom.querySelector('a')?.getAttribute('href')
  }

  it('keeps the href of a link to an attachment id', () => {
    expect(renderedHref('attachment:01ATT0000000000000000AT01')).toBe(
      'attachment:01ATT0000000000000000AT01',
    )
  })

  it('blanks an `attachment:` href naming no id, as any unknown scheme', () => {
    expect(renderedHref('attachment:../etc')).toBe('')
  })
})

// -- Typed markdown links -------------------------------------------

/**
 * Type `text` so the input rules see it: everything before the last char is
 * inserted, and the last char goes through `handleTextInput`, the real typing
 * path, falling back to a plain insert when no rule claims it.
 */
function typeText(editor: Editor, typed: string): void {
  editor.chain().focus().insertContent(typed.slice(0, -1)).run()
  const last = typed.slice(-1)
  const { from } = editor.state.selection
  const handled = editor.view.someProp('handleTextInput', (f) =>
    f(editor.view, from, from, last, () => editor.state.tr.insertText(last, from)),
  )
  if (!handled) editor.commands.insertContent(last)
}

describe('ExternalLink typed markdown links (#5160 N11)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  it('typing `[t](url)` makes a link, stored as the markdown link', () => {
    editor = createEditor()
    typeText(editor, 'see [docs](https://example.com)')
    const textNode = editor.state.doc.child(0).child(1)
    expect(textNode.text).toBe('docs')
    expect(textNode.marks.find((m) => m.type.name === 'link')?.attrs['href']).toBe(
      'https://example.com',
    )
    expect(serialize(editor.getJSON() as DocNode)).toBe('see [docs](https://example.com)')
  })

  it('a typed title is kept in the stored link (#6530)', () => {
    editor = createEditor()
    typeText(editor, '[docs](https://example.com "Docs")')
    expect(serialize(editor.getJSON() as DocNode)).toBe('[docs](https://example.com "Docs")')
  })

  it('a disallowed scheme stays literal text', () => {
    editor = createEditor()
    typeText(editor, '[x](javascript:alert(1))')
    expect(editor.state.doc.textContent).toBe('[x](javascript:alert(1))')
    const marks = editor.state.doc.child(0).child(0).marks
    expect(marks.some((m) => m.type.name === 'link')).toBe(false)
  })
})

describe('ExternalLink typed addresses (#8020)', () => {
  let editor: Editor

  /** An editor in which `typed` was typed, a key at a time. */
  function typedIn(typed: string, content = ''): Editor {
    editor?.destroy()
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, Code, UndoRedo, ExternalLink],
      content,
    })
    typeKeys(typed)
    return editor
  }

  function typeKeys(typed: string): void {
    const { view } = editor
    for (const key of typed) {
      const { from, to } = view.state.selection
      const insert = () => view.state.tr.insertText(key, from, to)
      if (!view.someProp('handleTextInput', (f) => f(view, from, to, key, insert))) {
        view.dispatch(insert())
      }
    }
  }

  /** The linked texts, each with its address where the two differ. */
  function links(): string[] {
    const found: string[] = []
    editor.state.doc.descendants((node) => {
      const href = node.marks.find((mark) => mark.type.name === 'link')?.attrs['href']
      if (href) found.push(href === node.text ? href : `${node.text} -> ${href}`)
    })
    return found
  }

  const blur = () => editor.view.dom.dispatchEvent(new FocusEvent('blur'))

  afterEach(() => {
    editor?.destroy()
  })

  it.each([
    ['See https://a.example. ', 'https://a.example'],
    ['(https://a.example/b?c=d), ', 'https://a.example/b?c=d'],
    ['https://a.example/x_(y)! ', 'https://a.example/x_(y)'],
    ['https://a.example/__init__. ', 'https://a.example/__init__'],
    ['https://a.example ', 'https://a.example'],
  ])('%j links the address on its space, without the signs after it', (typed, address) => {
    typedIn(typed.trimEnd())
    expect(links()).toEqual([])
    typeKeys(' ')
    expect(links()).toEqual([address])
  })

  it('links the last address of the text as the editor loses the focus', () => {
    typedIn('at https://a.example.')
    blur()
    expect(links()).toEqual(['https://a.example'])
  })

  it('links the address the caret leaves for another block', () => {
    typedIn('', '<p></p><p>below</p>')
    editor.commands.setTextSelection(1)
    typeKeys('https://a.example')
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    expect(links()).toEqual(['https://a.example'])
  })

  it('leaves an address the user did not just type', () => {
    typedIn('', '<p>https://a.example</p>')
    editor.commands.focus('end')
    blur()
    expect(links()).toEqual([])
  })

  it('leaves the address of a document put in place of the text typed', () => {
    typedIn('text')
    const { state, view } = editor
    view.dispatch(state.tr.insertText(' https://a.example').setMeta('addToHistory', false))
    blur()
    expect(links()).toEqual([])
  })

  it('leaves an address the link was just taken off', () => {
    typedIn('https://a.example ')
    editor.chain().setTextSelection(12).unsetLink().run()
    editor.chain().setTextSelection({ from: 1, to: 18 }).unsetLink().setTextSelection(12).run()
    blur()
    expect(links()).toEqual([])
  })

  it('links the whole of an address corrected in its middle', () => {
    typedIn('see https://ab23.local')
    editor.commands.setTextSelection(15)
    typeKeys('1')
    expect(links()).toEqual([])
    blur()
    expect(links()).toEqual(['https://ab123.local'])
  })

  it('makes no link in code a space is typed in', () => {
    typedIn('`curl http://a.example/b')
    typeKeys(' ')
    expect(links()).toEqual([])
  })

  it('links the address the caret leaves for another place of its line', () => {
    typedIn('see https://a.example')
    editor.commands.setTextSelection(1)
    expect(links()).toEqual(['https://a.example'])
  })

  it.each([
    ['at its end', 'https://exam', 13, 'ple.com', 'https://example.com'],
    ['in its middle', 'https://ab23.local', 11, '1', 'https://ab123.local'],
    ['by a full stop', 'https://a.example', 18, '. Then', 'https://a.example'],
  ])('a link that is its own address follows it when edited %s', (_, was, at, more, is) => {
    typedIn(was)
    blur()
    expect(links()).toEqual([was])
    editor.commands.setTextSelection(at)
    typeKeys(more)
    blur()
    expect(links()).toEqual([is])
  })

  it('follows it as the caret leaves it too', () => {
    typedIn('see https://ab23.local')
    blur()
    editor.commands.setTextSelection(15)
    typeKeys('1')
    expect(links()).toEqual(['https://ab123.local -> https://ab23.local'])
    editor.commands.setTextSelection(1)
    expect(links()).toEqual(['https://ab123.local'])
    // Done once: the caret's next move is no change of the text.
    const { doc } = editor.state
    editor.commands.setTextSelection(2)
    expect(editor.state.doc).toBe(doc)
  })

  it.each([
    [
      'another link’s end',
      '<a href="https://b.example">docs</a>',
      '',
      ['docs -> https://b.example'],
    ],
    [
      'another link’s start',
      '',
      '<a href="https://b.example">docs</a>',
      ['docs -> https://b.example'],
    ],
    [
      'another address',
      '',
      '<a href="https://b.example">https://b.example</a>',
      ['https://b.example'],
    ],
    ['code', '', '<code>x</code>', []],
    [
      'a link and then code',
      '',
      '<a href="https://b.example">docs</a><code>x</code>',
      ['docs -> https://b.example'],
    ],
  ])('follows it where it touches %s', (_, before, after, others) => {
    typedIn('', `<p>${before}<a href="https://a.example">https://a.example</a>${after}</p>`)
    editor.commands.setTextSelection(before ? 21 : 17)
    typeKeys('x')
    blur()
    expect(links()).toHaveLength(others.length + 1)
    expect(links()).toEqual(expect.arrayContaining(['https://a.examplxe', ...others]))
  })

  const deleteLast = () => editor.commands.deleteRange({ from: 12, to: 13 })
  it.each([
    ['typed', () => typeKeys('x'), 13, 'https://a.iox'],
    ['deleted before the caret', deleteLast, 13, 'https://a.i'],
    ['deleted after the caret', deleteLast, 12, 'https://a.i'],
  ])('follows a last letter %s, where another link follows', (_, edit, caret, address) => {
    typedIn(
      '',
      '<p><a href="https://a.io">https://a.io</a><a href="https://b.example">docs</a></p>',
    )
    editor.commands.setTextSelection(caret)
    edit()
    blur()
    expect(links()).toEqual([address, 'docs -> https://b.example'])
  })

  it('leaves the address alone when a space follows it', () => {
    typedIn('', '<p>Link:<a href="https://a.io">https://a.io</a></p>')
    editor.commands.setTextSelection(18)
    typeKeys(' ')
    blur()
    expect(links()).toEqual(['https://a.io'])
  })

  it('leaves the address alone when the link between it and a word goes', () => {
    typedIn(
      '',
      '<p><a href="https://a.io">https://a.io</a><a href="https://b.example">docs</a>word</p>',
    )
    editor.commands.setTextSelection({ from: 13, to: 17 })
    editor.commands.deleteSelection()
    blur()
    expect(links()).toEqual(['https://a.io'])
  })

  it('leaves the link before an address that is deleted', () => {
    typedIn(
      '',
      '<p><a href="https://b.example">docs</a><a href="https://a.io">https://a.io</a></p>',
    )
    editor.commands.setTextSelection(17)
    editor.commands.deleteRange({ from: 5, to: 17 })
    blur()
    expect(links()).toEqual(['docs -> https://b.example'])
  })

  it('takes the link off an address edited to be none', () => {
    typedIn('https://a')
    blur()
    expect(links()).toEqual(['https://a'])
    editor.view.dispatch(editor.state.tr.delete(9, 10))
    blur()
    expect(links()).toEqual([])
  })

  it('keeps the address of a link with words of its own, and one typed in front of', () => {
    typedIn('', '<p><a href="https://a.example">words</a></p>')
    editor.commands.setTextSelection(3)
    typeKeys('x')
    blur()
    expect(links()).toEqual(['woxrds -> https://a.example'])
    typedIn('see https://a.example')
    blur()
    editor.commands.setTextSelection(5)
    typeKeys('x')
    blur()
    expect(links()).toEqual(['https://a.example'])
  })

  it.each([
    ['see https://a.example/b', [' ', ' then'], 'https://a.example/b'],
    ['see https://a.example/b.', [' ', ' T', ' Then'], 'https://a.example/b'],
  ])('links %j once the words composed after it are in', async (typed, steps, address) => {
    typedIn(typed)
    const { view } = editor
    const from = view.state.selection.from
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    for (const step of steps) {
      view.dispatch(view.state.tr.insertText(step, from, view.state.selection.to))
      expect(links()).toEqual([])
    }
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    await vi.waitFor(() => expect(links()).toEqual([address]))
    expect(editor.state.doc.textContent).toBe(typed + steps.at(-1))
  })

  it('keeps the words composed after a link with words of its own out of it', () => {
    typedIn('', '<p><a href="https://a.example">docs</a></p>')
    editor.commands.focus('end')
    const { view } = editor
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText(' '))
    view.dispatch(view.state.tr.insertText('and'))
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    expect(links()).toEqual(['docs -> https://a.example'])
    expect(editor.state.doc.textContent).toBe('docs and')
  })

  it.each([
    ['at the end of its line', ''],
    ['in the middle of it', ' tail'],
  ])('keeps a link for the words that come after it in one piece, %s', (_, tail) => {
    typedIn(`https://a.example/b${tail}`)
    blur()
    expect(links()).toEqual(['https://a.example/b'])
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 20)))
    editor.view.dispatch(editor.state.tr.insertText(' and'))
    editor.view.dispatch(editor.state.tr.insertText(' more'))
    blur()
    expect(links()).toEqual(['https://a.example/b'])
    expect(editor.state.doc.textContent).toBe(`https://a.example/b and more${tail}`)
  })

  it('does not link again what Ctrl+Z unlinked', () => {
    typedIn('https://a.example.')
    editor.view.dispatch(closeHistory(editor.state.tr))
    typeKeys(' ')
    expect(links()).toEqual(['https://a.example'])
    editor.commands.undo()
    expect(links()).toEqual([])
    blur()
    expect(links()).toEqual([])
  })

  it.each([
    'code `https://a.example. ',
    'code `https://a.example ',
    'code `curl http://a.example/b now ',
    '`https://a.example`. ',
    '[a](https://a.example. ',
    'xhttps://a.example. ',
    'https://. ',
  ])('leaves %j as typed', (typed) => {
    typedIn(typed)
    blur()
    expect(links()).toEqual([])
    expect(editor.state.doc.textContent).toBe(
      typed === '`https://a.example`. ' ? 'https://a.example. ' : typed,
    )
  })
})
