/**
 * Tests for the BlockLink extension.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Editor, type JSONContent } from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { Slice } from '@tiptap/pm/model'
import { EditorContent } from '@tiptap/react'
import { createElement } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BlockLink } from '@/editor/extensions/block-link'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { watchPageIcon } from '@/hooks/usePageIcons'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { setPageDragData } from '@/lib/page-drag'
import { pageIconsQueryKey } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

describe('BlockLink', () => {
  it('creates an extension with the correct name', () => {
    const ext = BlockLink.configure({})
    expect(ext.name).toBe('block_link')
  })

  it('has a default resolveTitle that truncates the ULID', () => {
    const ext = BlockLink.configure({})
    const result = ext.options.resolveTitle('01ABCDEF1234567890ABCDEF12')
    expect(result).toBe('[[01ABCDEF...]]')
  })

  it('has onNavigate undefined by default', () => {
    const ext = BlockLink.configure({})
    expect(ext.options.onNavigate).toBeUndefined()
  })

  it('has resolveStatus undefined by default', () => {
    const ext = BlockLink.configure({})
    expect(ext.options.resolveStatus).toBeUndefined()
  })

  it('accepts a custom resolveTitle option', () => {
    const resolveTitle = (id: string) => `Page:${id}`
    const ext = BlockLink.configure({ resolveTitle })
    expect(ext.options.resolveTitle('abc')).toBe('Page:abc')
  })

  it('accepts a custom onNavigate option', () => {
    const onNavigate = (_id: string) => {}
    const ext = BlockLink.configure({ resolveTitle: (id) => id, onNavigate })
    expect(ext.options.onNavigate).toBe(onNavigate)
  })
})

describe('BlockLink Backspace deletes the chip cleanly (#1739)', () => {
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  function createEditor(content: Record<string, unknown>): Editor {
    return new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        BlockLink.configure({ resolveTitle: (id: string) => `[[${id}]]` }),
      ],
      content,
    })
  }

  it('registers a Backspace keyboard shortcut', () => {
    const ext = BlockLink.configure({ resolveTitle: (id) => `Title:${id}` })
    expect(ext.config.addKeyboardShortcuts).toBeDefined()
  })

  it('removes the whole chip and leaves NO inert [[title text behind', () => {
    editor = createEditor({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_link', attrs: { id: 'ROADMAP' } }],
        },
      ],
    })

    // Sanity: chip is mounted before Backspace.
    expect(editor.view.dom.querySelector('[data-type="block-link"]')).not.toBeNull()

    // Place the caret immediately after the chip, then fire Backspace.
    editor.commands.setTextSelection(editor.state.doc.content.size)
    const handled = editor.view.someProp('handleKeyDown', (f) =>
      f(editor.view, new KeyboardEvent('keydown', { key: 'Backspace' })),
    )

    expect(handled).toBe(true)
    // Chip is gone...
    expect(editor.view.dom.querySelector('[data-type="block-link"]')).toBeNull()
    // ...and no block_link node remains in the doc...
    let hasBlockLink = false
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'block_link') hasBlockLink = true
    })
    expect(hasBlockLink).toBe(false)
    // ...and crucially, no inert "[[title" text (with dangling bracket) remains.
    expect(editor.getText()).toBe('')
  })

  it('does nothing when the caret is not immediately after a chip', () => {
    editor = createEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    })

    editor.commands.setTextSelection(editor.state.doc.content.size)
    const handled = editor.view.someProp('handleKeyDown', (f) =>
      f(editor.view, new KeyboardEvent('keydown', { key: 'Backspace' })),
    )

    // Our chip handler does not claim the key (returns false); ProseMirror's
    // someProp resolves to undefined when no registered handler returns true.
    expect(handled).toBeFalsy()
  })
})

describe('BlockLink broken link removal (#5736, #6895)', () => {
  const DEAD = '01DEAD00000000000000000000'
  const LIVE = '01L1VE00000000000000000000'
  let editor: Editor
  const onNavigate = vi.fn()
  let status: (id: string) => 'active' | 'deleted'

  beforeEach(() => {
    vi.clearAllMocks()
    status = (id) => (id === DEAD ? 'deleted' : 'active')
  })

  afterEach(() => {
    editor.destroy()
  })

  /** The editor, mounted through `EditorContent`, which hosts the broken chip's React. */
  function build(content: JSONContent[]): Editor {
    editor = new Editor({
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        BlockLink.configure({
          resolveTitle: (id) => `Title:${id}`,
          resolveStatus: (id) => status(id),
          onNavigate,
        }),
      ],
      content: { type: 'doc', content: [{ type: 'paragraph', content }] },
    })
    render(createElement(EditorContent, { editor }))
    return editor
  }

  const brokenName = (label: string) => `${label} ${t('editor.brokenLinkState')}`
  const brokenChip = (label = `Title:${DEAD}`) =>
    screen.findByRole('button', { name: brokenName(label) })
  const removeButton = () => screen.findByRole('button', { name: t('editor.brokenLinkRemove') })

  const markdown = () => serialize(editor.getJSON() as DocNode)

  /** Open the chip's popover and press its Remove. */
  async function removeVia(user: ReturnType<typeof userEvent.setup>, label?: string) {
    await user.click(await brokenChip(label))
    await user.click(await removeButton())
  }

  it('a broken chip is the static broken chip, named by its text and state, with no title; a live one is not', async () => {
    build([
      { type: 'block_link', attrs: { id: DEAD } },
      { type: 'block_link', attrs: { id: LIVE } },
    ])
    const chip = await brokenChip()
    expect(chip.classList.contains('block-link-deleted')).toBe(true)
    expect(chip.closest('[title]')).toBeNull()
    const live = editor.view.dom.querySelector(`[data-id="${LIVE}"]`) as HTMLElement
    expect(live.classList.contains('block-link-deleted')).toBe(false)
    expect(live.getAttribute('title')).toBeNull()
    expect(live.hasAttribute('role')).toBe(false)
  })

  it('a labelled broken chip is named by its label', async () => {
    build([{ type: 'block_link', attrs: { id: DEAD, label: 'the plan' } }])
    expect(await brokenChip('the plan')).toBeInTheDocument()
  })

  it('a click explains the link in a popover that keeps the editor, and removes nothing', async () => {
    const user = userEvent.setup()
    build([
      { type: 'text', text: 'a ' },
      { type: 'block_link', attrs: { id: DEAD } },
    ])
    await user.click(await brokenChip())
    expect(markdown()).toBe(`a [[${DEAD}]]`)
    const popover = await screen.findByRole('dialog', { name: brokenName(`Title:${DEAD}`) })
    expect(popover).toHaveTextContent(t('editor.brokenLinkExplanation'))
    expect(popover.hasAttribute('data-editor-portal')).toBe(true)
    expect(toast.success).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('Enter on the chip opens it, and Escape closes it and hands the editor its focus', async () => {
    const user = userEvent.setup()
    build([{ type: 'block_link', attrs: { id: DEAD } }])
    ;(await brokenChip()).focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(document.activeElement).toBe(editor.view.dom)
    })
    expect(markdown()).toBe(`[[${DEAD}]]`)
  })

  it('a removal right after typing before the chip, with its popover open, is an undo step of its own', async () => {
    const user = userEvent.setup()
    build([
      { type: 'text', text: 'a ' },
      { type: 'block_link', attrs: { id: DEAD } },
    ])
    await user.click(await brokenChip())
    const remove = await removeButton()
    // Moves the chip: Remove finds it where it is at the press.
    editor.view.dispatch(editor.state.tr.insertText('x', 3))
    await user.click(remove)
    expect(markdown()).toBe('a x')
    editor.commands.undo()
    expect(markdown()).toBe(`a x[[${DEAD}]]`)
  })

  it('Remove removes exactly that chip, toasts, and undo puts it back', async () => {
    const user = userEvent.setup()
    build([
      { type: 'text', text: 'a ' },
      { type: 'block_link', attrs: { id: DEAD } },
      { type: 'text', text: ' b ' },
      { type: 'block_link', attrs: { id: LIVE } },
    ])
    await removeVia(user)
    expect(markdown()).toBe(`a  b [[${LIVE}]]`)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(t('editor.brokenLinkRemoved'))
    expect(onNavigate).not.toHaveBeenCalled()
    editor.commands.undo()
    expect(markdown()).toBe(`a [[${DEAD}]] b [[${LIVE}]]`)
  })

  it('a labelled broken chip leaves its label as text', async () => {
    const user = userEvent.setup()
    build([
      { type: 'text', text: 'see ' },
      { type: 'block_link', attrs: { id: DEAD, label: 'the plan' } },
    ])
    await removeVia(user, 'the plan')
    expect(markdown()).toBe('see the plan')
  })

  it('Remove after the link stopped being broken leaves it and warns', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const user = userEvent.setup()
    build([{ type: 'block_link', attrs: { id: DEAD } }])
    await user.click(await brokenChip())
    const remove = await removeButton()
    status = () => 'active'
    await user.click(remove)
    expect(markdown()).toBe(`[[${DEAD}]]`)
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('Remove pressed after the chip was deleted, before its popover unmounts, does nothing and warns', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const user = userEvent.setup()
    build([
      { type: 'text', text: 'a ' },
      { type: 'block_link', attrs: { id: DEAD } },
    ])
    await user.click(await brokenChip())
    const remove = await removeButton()
    editor.view.dispatch(editor.state.tr.delete(3, 4))
    remove.click()
    expect(markdown()).toBe('a ')
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('a live chip still navigates and leaves the content alone', () => {
    build([{ type: 'block_link', attrs: { id: LIVE } }])
    ;(editor.view.dom.querySelector(`[data-id="${LIVE}"]`) as HTMLElement).click()
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(LIVE)
    expect(markdown()).toBe(`[[${LIVE}]]`)
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('BlockLink page icon', () => {
  const PLAN = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const NOTES = '01ARZ3NDEKTSV4RRFFQ69G5FAW'
  const KEY = pageIconsQueryKey('SPACE')
  const { currentSpaceId } = useSpaceStore.getState()
  let editor: Editor

  const icons = (held: Record<string, string>) =>
    queryClient.setQueryData(KEY, new Map(Object.entries(held)))
  const chip = () => editor.view.dom.querySelector('[data-testid="block-link-chip"]')
  const icon = () => chip()?.getAttribute('data-icon') ?? null

  beforeEach(() => {
    queryClient.setQueryDefaults(KEY, { staleTime: Number.POSITIVE_INFINITY })
    useSpaceStore.setState({ currentSpaceId: 'SPACE' })
    icons({ [PLAN]: '🍄', [NOTES]: '🌲' })
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, BlockLink],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'block_link', attrs: { id: PLAN } }] }],
      },
    })
  })

  afterEach(() => {
    editor.destroy()
    queryClient.removeQueries({ queryKey: KEY })
    useSpaceStore.setState({ currentSpaceId })
  })

  it('shows the page’s icon, follows it as it changes, and shows none once it is gone', async () => {
    expect(icon()).toBe('🍄')
    icons({ [PLAN]: '🌱' })
    await waitFor(() => expect(icon()).toBe('🌱'))
    icons({})
    await waitFor(() => expect(chip()?.hasAttribute('data-icon')).toBe(false))
  })

  it('follows the page the link is changed to', async () => {
    editor.view.dispatch(editor.state.tr.setNodeAttribute(1, 'id', NOTES))
    expect(icon()).toBe('🌲')
    icons({ [PLAN]: '🍄', [NOTES]: '🌳' })
    await waitFor(() => expect(icon()).toBe('🌳'))
  })

  it('stops following either page once the editor is gone', async () => {
    editor.view.dispatch(editor.state.tr.setNodeAttribute(1, 'id', NOTES))
    const last = chip()
    const seen = vi.fn()
    const stop = watchPageIcon(PLAN, seen)
    editor.destroy()
    icons({ [PLAN]: '🌱', [NOTES]: '🌳' })
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith('🌱'))
    stop()
    expect(last?.getAttribute('data-icon')).toBe('🌲')
  })
})

describe('BlockLink label (#5160 D9)', () => {
  const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  let editor: Editor

  afterEach(() => {
    editor.destroy()
  })

  /** The attrs of the first paragraph's inline nodes, as `getJSON` reports them. */
  function inlineAttrs(): Array<Record<string, unknown>> {
    const inline = (editor.getJSON().content?.[0]?.content ?? []) as Array<{
      attrs?: Record<string, unknown>
    }>
    return inline.map((node) => node.attrs ?? {})
  }

  function build(content: JSONContent[]): Editor {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        BlockLink.configure({ resolveTitle: () => 'Quarterly Plan' }),
      ],
      content: { type: 'doc', content: [{ type: 'paragraph', content }] },
    })
    return editor
  }

  it('the chip shows the label in place of the title, with the title as its tooltip', () => {
    build([{ type: 'block_link', attrs: { id: ID, label: 'the plan' } }])
    const chip = editor.view.dom.querySelector('[data-testid="block-link-chip"]')
    expect(chip?.textContent).toBe('the plan')
    expect(chip?.getAttribute('title')).toBe('Quarterly Plan')
    expect(chip?.getAttribute('data-label')).toBe('the plan')
  })

  it('an unlabelled chip shows the title and carries no data-label', () => {
    build([{ type: 'block_link', attrs: { id: ID } }])
    const chip = editor.view.dom.querySelector('[data-testid="block-link-chip"]')
    expect(chip?.textContent).toBe('Quarterly Plan')
    expect(chip?.hasAttribute('data-label')).toBe(false)
  })

  it('insertBlockLink stores a label only when given one', () => {
    build([])
    editor.commands.insertBlockLink(ID, 'the plan')
    editor.commands.insertBlockLink(ID)
    expect(inlineAttrs()).toEqual([
      { id: ID, label: 'the plan' },
      { id: ID, label: null },
    ])
  })

  it('setBlockLinkLabel trims, drops an empty or title-equal label, and needs a selected chip', () => {
    build([{ type: 'block_link', attrs: { id: ID } }])
    const labelOf = () => inlineAttrs()[0]?.['label']
    expect(editor.commands.setBlockLinkLabel('x')).toBe(false)
    expect(labelOf()).toBeNull()

    // Re-selected before each call: the node the update replaces the chip
    // with is what the popover selects too (`LinkEditPopover`).
    const set = (label: string) => {
      editor.commands.setNodeSelection(1)
      return editor.commands.setBlockLinkLabel(label)
    }
    expect(set('  the plan  ')).toBe(true)
    expect(labelOf()).toBe('the plan')
    expect(set('Quarterly Plan')).toBe(true)
    expect(labelOf()).toBeNull()
    set('again')
    expect(labelOf()).toBe('again')
    expect(set('   ')).toBe(true)
    expect(labelOf()).toBeNull()
  })

  it('insertBlockLink drops a ] from the label, so a picked link stays a link', () => {
    build([])
    editor.commands.insertBlockLink(ID, 'see [1]')
    editor.commands.insertBlockLink(ID, ' ] ')
    const stored = serialize(editor.getJSON() as DocNode)
    expect(stored).toBe(`[[${ID}|see [1]][[${ID}]]`)
    expect(parse(stored).content?.[0]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'block_link', attrs: { id: ID, label: 'see [1' } },
        { type: 'block_link', attrs: { id: ID } },
      ],
    })
  })

  it('setBlockLinkLabel drops a ], which would end the stored token and leave it text', () => {
    build([{ type: 'block_link', attrs: { id: ID } }])
    editor.commands.setNodeSelection(1)
    editor.commands.setBlockLinkLabel('[WIP] spec')
    const stored = serialize(editor.getJSON() as DocNode)
    expect(stored).toBe(`[[${ID}|[WIP spec]]`)
    expect(parse(stored).content?.[0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'block_link', attrs: { id: ID, label: '[WIP spec' } }],
    })
  })
})

describe('BlockLink takes a page dropped on the editor (#5691)', () => {
  const PAGE = '01HZ00000000000000000PAGE1'
  let editor: Editor

  afterEach(() => {
    editor?.destroy()
  })

  /** Run the editor's drop props as ProseMirror's drop does, the pointer over `pos`. */
  function drop(data: DataTransfer, pos: number, markdown = 'see here'): boolean {
    editor = new Editor({
      extensions: [Document, Paragraph, Text, CodeBlock, BlockLink],
      content: parse(markdown) as unknown as JSONContent,
    })
    const at = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos, inside: -1 })
    // happy-dom's DragEvent drops the data and point it is built with.
    const event = { dataTransfer: data, clientX: 10, clientY: 20 } as unknown as DragEvent
    const taken =
      editor.view.someProp('handleDrop', (handle) =>
        handle(editor.view, event, Slice.empty, false),
      ) ?? false
    if (taken) expect(at).toHaveBeenCalledWith({ left: 10, top: 20 })
    return taken
  }

  it('links the page where it is dropped', () => {
    const data = new DataTransfer()
    setPageDragData(data, PAGE)

    expect(drop(data, 5)).toBe(true)
    expect(serialize(editor.getJSON() as DocNode)).toBe(`see [[${PAGE}]]here`)
  })

  it('takes a drop on a code block and changes nothing', () => {
    const data = new DataTransfer()
    setPageDragData(data, PAGE)
    const code = '```\nlet a = 1\n```'

    expect(drop(data, 4, code)).toBe(true)
    expect(serialize(editor.getJSON() as DocNode)).toBe(code)
  })

  it('leaves a drop of anything else to ProseMirror', () => {
    const data = new DataTransfer()
    data.setData('text/plain', 'hello')

    expect(drop(data, 5)).toBe(false)
    expect(serialize(editor.getJSON() as DocNode)).toBe('see here')
  })
})

describe('BlockLink: the title of the page it links to, renamed while the block is open', () => {
  const PLAN = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  it.each([
    ['is the chip’s text', null, 'text'],
    ['is the hint of a chip with its own label', 'my plan', 'title'],
  ])('%s', (_, label, where) => {
    const titles = new Map([[PLAN, 'Plan']])
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        BlockLink.configure({ resolveTitle: (id) => titles.get(id) ?? '' }),
      ],
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'block_link', attrs: { id: PLAN, label } }] },
        ],
      },
    })
    const chip = editor.view.dom.querySelector('[data-testid="block-link-chip"]')
    const shown = () => (where === 'text' ? chip?.textContent : chip?.getAttribute('title'))
    expect(shown()).toBe('Plan')

    titles.set(PLAN, 'Garden plan')
    useResolveStore.setState({})
    expect(shown()).toBe('Garden plan')

    editor.destroy()
    titles.set(PLAN, 'Shed')
    useResolveStore.setState({})
    expect(shown()).toBe('Garden plan')
  })
})
