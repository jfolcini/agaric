/**
 * Enter or Tab pressed in a picker whose results are still loading, and what
 * is done before they arrive: the pick is made from the results of the query
 * the key was pressed on, at that place. Both editors, on their own popup.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  blockId,
  press,
  rowsOf,
  type as typeText,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { pageDocContent } from '@/editor/page-mode/page-document'
import { pageModeExtensions } from '@/editor/page-mode/page-mode-extensions'
import { linesContent, sourceBufferExtensions } from '@/editor/source-buffer'
import { SourceBufferPickers } from '@/editor/source-buffer-pickers'
import type { PickerItem } from '@/editor/SuggestionList'
import { useBlockKeyboard } from '@/editor/use-block-keyboard'
import { useRovingEditor } from '@/editor/use-roving-editor'
import { logger } from '@/lib/logger'
import { NO_CHOICES } from '@/lib/property-fit'

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ'
const OTHER_ID = '01HYYYYYYYYYYYYYYYYYYYYYYY'
const QUICK: PickerItem[] = [
  { id: ID, label: 'Quick Notes' },
  { id: '__create__', label: 'Quick', isCreate: true },
]

/** Each query's lookups, waiting until the test answers them. */
let lookups: Map<string, { resolve: (items: PickerItem[]) => void; reject: (err: Error) => void }[]>
const search = (query: string) =>
  new Promise<PickerItem[]>((resolve, reject) => {
    lookups.set(query, [...(lookups.get(query) ?? []), { resolve, reject }])
  })
vi.mock('@/editor/emoji-data', async (original) => ({
  ...(await original<typeof import('@/editor/emoji-data')>()),
  searchEmoji: async (query: string) =>
    (await search(query)).map(({ label }) => ({ name: label, char: '\u{1F602}', keywords: [] })),
}))
const create = vi.fn(async (_name: string) => OTHER_ID)
const slash = vi.fn((_item: PickerItem) => {})

const settle = (run: () => void) =>
  act(async () => {
    run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const answer = (query: string, items: PickerItem[]) =>
  settle(() => {
    const waiting = lookups.get(query) ?? []
    expect(waiting).not.toEqual([])
    for (const { resolve } of waiting) resolve(items)
  })

const popups = () => document.querySelectorAll('.suggestion-popup').length

beforeEach(() => {
  lookups = new Map()
  create.mockClear()
  slash.mockClear()
})

interface Opened {
  editor: Editor
  /** The block's text, or the page's blocks' joined by a line. */
  read: () => string
}

async function roving(text: string): Promise<Opened & { leave: () => string | null }> {
  const { result, unmount } = renderHook(() =>
    useRovingEditor({
      searchPages: search,
      searchTags: search,
      searchBlockRefs: search,
      searchPropertyKeys: search,
      searchSlashCommands: () => [{ id: 'todo', label: 'TODO' }],
      onSlashCommand: slash,
      propertyChoices: () => NO_CHOICES,
      onCreatePage: create,
      onCreateTag: create,
    }),
  )
  await waitFor(() => expect(result.current.editor).not.toBeNull())
  const editor = result.current.editor as Editor
  onTestFinished(() => {
    editor.destroy()
    unmount()
  })
  document.body.append(editor.view.dom)
  act(() => result.current.mount('block', text, { cursorPlacement: 'end' }))
  editor.view.focus()
  return {
    editor,
    read: () => result.current.getMarkdown() ?? '',
    leave: () => {
      let left: string | null = null
      act(() => {
        left = result.current.unmount()
      })
      return left
    },
  }
}

async function page(text: string): Promise<Opened> {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor({
    element: host,
    extensions: pageModeExtensions({
      resolveTagName: (id) => `#${id}`,
      resolveBlockTitle: (id) => id,
      resolveBlockStatus: () => 'active',
      resolveTagStatus: () => 'active',
      searchTags: search,
      searchPages: search,
      searchBlockRefs: search,
      onCreatePage: create,
      onCreateTag: create,
      onNavigate: () => {},
      onTagClick: () => {},
      placeholder: '',
      commands: {
        searchSlashCommands: () => [{ id: 'todo', label: 'TODO' }],
        onSlashCommand: slash,
        searchPropertyKeys: search,
        propertyChoices: () => NO_CHOICES,
      },
    }),
    content: pageDocContent([{ id: blockId(1), depth: 0, content: text }], () => blockId(2)),
  })
  onTestFinished(() => {
    editor.destroy()
    host.remove()
  })
  editor.view.focus()
  editor.commands.setTextSelection(editor.state.doc.content.size - 2)
  return {
    editor,
    read: () =>
      rowsOf(editor.state.doc)
        .map(([, , markdown]) => markdown)
        .join('\n'),
  }
}

describe.each([
  ['the roving editor', roving],
  ['page mode', page],
])('%s', (_name, open) => {
  /** `typed` after `see `, and `key` pressed on it. */
  async function pressed(typed = '[[Quick', key = 'Enter', text = 'see ') {
    const opened = await open(text)
    act(() => typeText(opened.editor, typed))
    act(() => {
      expect(press(opened.editor, key)).toBe(true)
    })
    return opened
  }

  it.each(['Enter', 'Tab'])(
    '%s and more typed: the link goes where it was pressed',
    async (key) => {
      const { editor, read } = await pressed('[[Quick', key)
      act(() => typeText(editor, ' and'))
      await answer('Quick', QUICK)
      expect(read()).toBe(`see [[${ID}]] and`)
      act(() => typeText(editor, ' on'))
      expect(read()).toBe(`see [[${ID}]] and on`)
    },
  )

  it('closes the popup at the first key typed after it, and leaves it closed', async () => {
    const { editor } = await pressed()
    expect(popups()).toBe(1)
    act(() => typeText(editor, ' '))
    expect(popups()).toBe(0)
    act(() => {
      editor.commands.deleteRange({
        from: editor.state.selection.from - 1,
        to: editor.state.selection.from,
      })
    })
    expect(popups()).toBe(0)
    await answer('Quick', QUICK)
    expect(popups()).toBe(0)
  })

  // One character right after the query touches the pick, so undo could take both at once.
  it.each([' and', '!'])('one undo brings back the text, %j typed since with it', async (since) => {
    const { editor, read } = await pressed()
    act(() => typeText(editor, since))
    await answer('Quick', QUICK)
    act(() => {
      editor.commands.undo()
    })
    expect(read()).toBe(`see \\[\\[Quick${since}`)
    act(() => typeText(editor, '.'))
    expect(read()).toBe(`see \\[\\[Quick${since}.`)
  })

  it('with nothing typed since, one undo takes back what it does for any pick', async () => {
    // Undo takes changes made close together as one.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    onTestFinished(() => now.mockRestore())
    const { editor, read } = await pressed()
    await answer('Quick', QUICK)
    expect(read()).toBe(`see [[${ID}]]`)
    act(() => {
      editor.commands.undo()
    })
    expect(read()).toBe('see \\[\\[Quick')
  })

  it('makes the page of a Create row, the caret after what was typed since', async () => {
    const { editor, read } = await pressed('[[New')
    act(() => typeText(editor, ' and'))
    await answer('New', [{ id: '__create__', label: 'New', isCreate: true }])
    act(() => typeText(editor, '!'))
    expect(create.mock.calls).toEqual([['New']])
    expect(read()).toBe(`see [[${OTHER_ID}]] and!`)
  })

  it('leaves the text when nothing matches, or the results fail to load', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const none = await pressed('((zz')
    act(() => typeText(none.editor, ' and'))
    await answer('zz', [])
    expect(none.read()).toBe('see ((zz and')

    const failed = await pressed('[[down')
    act(() => typeText(failed.editor, ' and'))
    await settle(() => lookups.get('down')?.[0]?.reject(new Error('down')))
    expect(failed.read()).toBe('see \\[\\[down and')
  })

  it.each([
    ['Escape', (editor: Editor) => press(editor, 'Escape')],
    [
      'a click outside',
      () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    ],
  ])('%s before more is typed takes the pick back', async (_what, dismiss) => {
    const { editor, read } = await pressed()
    // The click listener waits for a frame.
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))))
    act(() => {
      dismiss(editor)
    })
    act(() => typeText(editor, ' and'))
    await answer('Quick', QUICK)
    expect(read()).toBe('see \\[\\[Quick and')
  })

  it('Backspace into the query takes the pick back, and the popup goes on', async () => {
    const { editor, read } = await pressed()
    act(() => {
      const { from } = editor.state.selection
      editor.commands.deleteRange({ from: from - 1, to: from })
    })
    expect(popups()).toBe(1)
    act(() => typeText(editor, 'te'))
    expect(popups()).toBe(1)
    await answer('Quick', QUICK)
    expect(read()).toBe('see \\[\\[Quicte')
    await answer('Quicte', [])
    expect(read()).toBe('see \\[\\[Quicte')
  })

  it('a second Enter before more is typed is the same pick', async () => {
    const { editor, read } = await pressed()
    act(() => {
      expect(press(editor, 'Enter')).toBe(true)
    })
    act(() => typeText(editor, ' and'))
    await answer('Quick', QUICK)
    expect(read()).toBe(`see [[${ID}]] and`)
  })

  it.each([
    ['in order', ['Quick', 'wor']],
    ['the later first', ['wor', 'Quick']],
  ])('two picks held one after the other both go in, answered %s', async (_how, order) => {
    const { editor, read } = await pressed()
    act(() => typeText(editor, ' @wor'))
    act(() => {
      expect(press(editor, 'Enter')).toBe(true)
    })
    act(() => typeText(editor, ' and'))
    for (const query of order) {
      await answer(query, query === 'Quick' ? QUICK : [{ id: OTHER_ID, label: 'work' }])
    }
    act(() => typeText(editor, '!'))
    expect(create).not.toHaveBeenCalled()
    expect(read()).toBe(`see [[${ID}]] #[${OTHER_ID}] and!`)
  })

  it('a pick held in the next picker outlasts the first one going in', async () => {
    const { editor, read } = await pressed()
    act(() => typeText(editor, ' @wor'))
    act(() => {
      expect(press(editor, 'Enter')).toBe(true)
    })
    const popup = document.querySelector('.suggestion-popup')
    await answer('Quick', QUICK)
    expect(document.querySelector('.suggestion-popup')).toBe(popup)
    await answer('wor', [{ id: OTHER_ID, label: 'work' }])
    expect(read()).toBe(`see [[${ID}]] #[${OTHER_ID}]`)
  })

  it.each([
    ['[[', '[[Quick', ' and [[Foo]]', `see [[${ID}]] and [[${OTHER_ID}]]`],
    ['((', '((Quick', ' and ((Foo))', `see ((${ID})) and ((${OTHER_ID}))`],
  ])('%s closed by hand after the pick is a token of its own', async (_t, typed, since, both) => {
    const { editor, read } = await pressed(typed)
    act(() => typeText(editor, since))
    await answer('Foo', [{ id: OTHER_ID, label: 'Foo' }])
    await answer('Quick', QUICK)
    expect(create).not.toHaveBeenCalled()
    expect(read()).toBe(both)
  })

  it.each([
    ['see [[Foo]] and', ' [[Bar]]', `see \\[\\[Foo\\]\\] and [[${OTHER_ID}]]`],
    ['see ((Foo)) and', ' ((Bar))', `see ((Foo)) and ((${OTHER_ID}))`],
  ])('a token closed by hand goes in behind %j', async (text, typed, both) => {
    const { editor, read } = await open(text)
    act(() => typeText(editor, typed))
    await answer('Bar', [{ id: OTHER_ID, label: 'Bar' }])
    expect(read()).toBe(both)
  })

  it('goes in when the caret has moved in front of it', async () => {
    const { editor, read } = await pressed()
    act(() => {
      editor.commands.setTextSelection(editor.state.selection.from - '[[Quick'.length)
    })
    expect(popups()).toBe(0)
    act(() => typeText(editor, 'x'))
    await answer('Quick', QUICK)
    act(() => typeText(editor, 'y'))
    expect(read()).toBe(`see xy[[${ID}]]`)
  })

  it('a picker opens in front of the held text', async () => {
    const { editor } = await pressed()
    act(() => {
      typeText(editor, ' and')
      editor.commands.setTextSelection(editor.state.selection.from - ' [[Quick and'.length)
    })
    expect(popups()).toBe(0)
    act(() => typeText(editor, ' @wor'))
    expect([popups(), [...lookups.keys()].at(-1)]).toEqual([1, 'wor'])
  })

  it('is the typed link once its brackets are closed', async () => {
    const { editor, read } = await pressed()
    act(() => typeText(editor, ']] and'))
    await answer('Quick', QUICK)
    expect(create.mock.calls).toEqual([['Quick']])
    expect(read()).toBe(`see [[${OTHER_ID}]] and`)
  })

  it('#name takes the pick, not the tag the space after it would end', async () => {
    const { editor, read } = await pressed('#wor')
    act(() => typeText(editor, ' and'))
    await answer('wor', [
      { id: ID, label: 'work' },
      { id: '__create__', label: 'wor', isCreate: true },
    ])
    act(() => typeText(editor, '!'))
    expect(create).not.toHaveBeenCalled()
    expect(read()).toBe(`see #[${ID}] and!`)
  })

  it('leaves the text when the editor has lost the focus, which it does not take back', async () => {
    const { editor, read } = await pressed()
    act(() => typeText(editor, ' and'))
    // `mount` focuses the editor a frame later.
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))))
    const field = document.createElement('input')
    document.body.append(field)
    onTestFinished(() => field.remove())
    act(() => field.focus())
    await answer('Quick', QUICK)
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))))
    expect(read()).toBe('see \\[\\[Quick and')
    expect(document.activeElement).toBe(field)
  })

  it('leaves a destroyed editor alone', async () => {
    const { editor } = await pressed()
    act(() => typeText(editor, ' and'))
    const chain = vi.spyOn(editor, 'chain')
    act(() => editor.destroy())
    await answer('Quick', QUICK)
    expect(chain).not.toHaveBeenCalled()
  })

  it.each([
    ['@', '@wor', [{ id: ID, label: 'work' }], `#[${ID}]`],
    ['((', '((wor', [{ id: ID, label: 'work' }], `((${ID}))`],
    [':', ':wor', [{ id: 'work', label: 'work' }], '\u{1F602}'],
    ['{{embed', '{{embed wor', [{ id: ID, label: 'work', isBlock: true }], `{{embed ((${ID}))}}`],
  ])('%s takes the pick where it was pressed too', async (_trigger, typed, items, token) => {
    const { editor, read } = await pressed(typed)
    act(() => typeText(editor, ' and'))
    await answer('wor', items)
    act(() => typeText(editor, '!'))
    expect(read()).toBe(`see ${token} and!`)
  })

  it(':: takes the pick where it was pressed too, at the start of its line', async () => {
    const { editor, read } = await pressed('::wor', 'Enter', '')
    act(() => typeText(editor, ' and'))
    await answer('wor', [{ id: 'work', label: 'work' }])
    expect(read()).toBe('work::  and')
  })
})

describe('the roving editor under the block keys', () => {
  async function underBlockKeys() {
    const { editor, read } = await roving('see ')
    const ran: string[] = []
    const run = (name: string) => () => {
      ran.push(name)
    }
    const { unmount } = renderHook(() =>
      useBlockKeyboard(editor, {
        onFocusPrev: run('prev'),
        onFocusNext: run('next'),
        onDeleteBlock: run('delete'),
        onIndent: run('indent'),
        onDedent: run('dedent'),
        onFlush: () => null,
        onEnterSave: run('split'),
        onMergeWithPrev: run('merge'),
        onMergeWithNext: run('mergeNext'),
        onEscapeSave: run('escape'),
        onToggleTodo: run('todo'),
      }),
    )
    onTestFinished(unmount)
    act(() => typeText(editor, '[[Quick'))
    expect(document.querySelector<HTMLElement>('.suggestion-popup')?.style.visibility).toBe(
      'hidden',
    )
    const strike = (key: string, held: KeyboardEventInit = {}) =>
      act(() => {
        editor.view.dom.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...held }),
        )
      })
    return { editor, read, ran, strike }
  }

  it.each([
    ['Enter', 'split'],
    ['Tab', 'indent'],
  ])(
    '%s before the first results, the popup still hidden, is the picker’s and not the block’s',
    async (key, blockAction) => {
      const { editor, read, ran, strike } = await underBlockKeys()
      strike(key)
      expect(ran).toEqual([])
      act(() => typeText(editor, ' and'))
      await answer('Quick', QUICK)
      expect(read()).toBe(`see [[${ID}]] and`)

      // With the picker closed the key is the block's again.
      strike(key)
      expect(ran).toEqual([blockAction])
    },
  )

  it.each<[string, KeyboardEventInit, string]>([
    ['Tab', { shiftKey: true }, 'dedent'],
    ['Enter', { ctrlKey: true }, 'todo'],
    ['Enter', { metaKey: true }, 'todo'],
    ['Enter', { altKey: true }, 'split'],
    ['Escape', {}, 'escape'],
  ])('%s with %o is the block’s before the first results', async (key, held, blockAction) => {
    const { ran, strike } = await underBlockKeys()
    strike(key, held)
    expect(ran).toEqual([blockAction])
  })

  it('leaves a phone keyboard’s Enter to the picker before the first results', async () => {
    const { editor, ran } = await underBlockKeys()
    const event = new InputEvent('beforeinput', {
      inputType: 'insertParagraph',
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      editor.view.dom.dispatchEvent(event)
    })
    expect([ran, event.defaultPrevented]).toEqual([[], false])
  })
})

describe('the roving editor, left before the results', () => {
  it('saves the text as typed, and the next block keeps its own', async () => {
    const { editor, leave, read } = await roving('see ')
    act(() => typeText(editor, '[[Quick'))
    act(() => {
      press(editor, 'Enter')
    })
    act(() => typeText(editor, ' and'))
    expect(leave()).toBe('see \\[\\[Quick and')
    const { from } = editor.state.selection
    await answer('Quick', QUICK)
    expect([editor.state.doc.textContent, editor.state.selection.from]).toEqual(['', from])
    expect(read()).toBe('')
  })
})

describe('the Edit as Markdown buffer', () => {
  it('writes the pick where it was pressed', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const editor = new Editor({
      element: host,
      extensions: [
        ...sourceBufferExtensions([]),
        SourceBufferPickers.configure({
          searchPages: search,
          searchHeadings: () => Promise.resolve([]),
        }),
      ],
      content: linesContent({ text: '- see ', lineIds: [ID] }),
    })
    onTestFinished(() => {
      editor.destroy()
      host.remove()
    })
    editor.view.focus()
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    act(() => typeText(editor, '[[Quick'))
    act(() => {
      expect(press(editor, 'Enter')).toBe(true)
    })
    act(() => typeText(editor, ' and'))
    await answer('Quick', QUICK)
    act(() => typeText(editor, '!'))
    expect(editor.state.doc.textContent).toBe('- see [[Quick Notes]] and!')
  })
})
