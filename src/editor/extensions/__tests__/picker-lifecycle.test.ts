/**
 * What a picker leaves in the document while a lookup or a create runs.
 *
 * The roving editor is a singleton: switching blocks swaps the document
 * in-place (`replaceDocSilently`) without destroying the editor, so
 * `editor.isDestroyed` never fires on a block switch and an offset taken
 * before the lookup can point into another block when it answers.
 */

import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { inlineOf, pickerEditor, settle } from '@/editor/__tests__/picker-editor'
import {
  AtTagPicker,
  atTagPickerPluginKey,
  hashTagPickerPluginKey,
} from '@/editor/extensions/at-tag-picker'
import { BlockLinkPicker, blockLinkPickerPluginKey } from '@/editor/extensions/block-link-picker'
import {
  resolveAndInsertPickerToken,
  type ResolveAndInsertPickerTokenOptions,
} from '@/editor/extensions/picker-plugin'
import { type as typeText } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import type { PickerItem } from '@/editor/SuggestionList'
import { logger } from '@/lib/logger'

// The popup is SuggestionList's, tested there. Here a picker's last props
// stand in for it: `command(item)` is what a tap, click or Enter on a row runs.
const rows = vi.hoisted(() => new Map<unknown, { command: (item: PickerItem) => void }>())
vi.mock('@/editor/suggestion-renderer', () => ({
  createSuggestionRenderer: (_label: string, pluginKey: unknown) => ({
    onStart: (props: { command: (item: PickerItem) => void }) => rows.set(pluginKey, props),
    onUpdate: (props: { command: (item: PickerItem) => void }) => rows.set(pluginKey, props),
    onKeyDown: () => false,
    onExit: () => rows.delete(pluginKey),
  }),
  cleanupOrphanedPopups: () => 0,
}))

const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

afterEach(() => {
  rows.clear()
  warn.mockClear()
})

/** The roving handoff's document swap, one transaction on the same editor. */
function swapDoc(editor: Editor, text: string) {
  const { schema, tr, doc } = editor.state
  const next = schema.nodeFromJSON({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  editor.view.dispatch(tr.replaceWith(0, doc.content.size, next.content))
}

/** An answer the test gives when it wants to. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const OTHER = 'another block, long enough to hold every offset of the first'

describe('resolveAndInsertPickerToken', () => {
  const link = (id: string) => ({ type: 'block_link', attrs: { id } })

  /** `[[Page]]` after `see `, being looked up; the lookup answers when the test says. */
  function lookUp(options: Partial<ResolveAndInsertPickerTokenOptions> = {}) {
    const editor = pickerEditor(BlockLinkPicker.configure({}), 'see [[Page]]')
    const items = deferred<PickerItem[]>()
    const done = resolveAndInsertPickerToken({
      editor,
      text: 'Page',
      typed: '[[Page]]',
      range: { from: 5, to: 13 },
      items: () => items.promise,
      matchItem: (found, text) => found.find((item) => item.label === text),
      tokenFor: link,
      loggerComponent: 'TestPicker',
      errorMessage: 'lookup failed',
      ...options,
    })
    return { editor, items, done }
  }
  const PAGE = [{ id: 'PAGE', label: 'Page' }]

  it('puts the match where the text was', async () => {
    const { editor, items, done } = lookUp()
    items.resolve(PAGE)
    await done
    expect(inlineOf(editor)).toEqual(['see ', link('PAGE')])
    expect(warn).not.toHaveBeenCalled()
  })

  it('follows the text through edits around it', async () => {
    const { editor, items, done } = lookUp()
    editor.commands.insertContentAt(1, 'now ')
    editor.commands.insertContentAt(9, 'the ')
    editor.commands.insertContentAt(21, ' ok')
    items.resolve(PAGE)
    await done
    expect(inlineOf(editor)).toEqual(['now see the ', link('PAGE'), ' ok'])
  })

  it('stops following the text once it has its answer', async () => {
    const { editor, items, done } = lookUp()
    const off = vi.spyOn(editor, 'off')
    items.resolve(PAGE)
    await done
    expect(off).toHaveBeenCalledExactlyOnceWith('transaction', expect.any(Function))
  })

  it('leaves the text when its end was deleted, creating nothing', async () => {
    const onCreate = vi.fn(async () => 'NEW')
    const { editor, items, done } = lookUp({ onCreate })
    editor.commands.deleteRange({ from: 9, to: 13 })
    items.resolve([])
    await done
    expect(inlineOf(editor)).toEqual(['see [[Pa'])
    expect(onCreate).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'TestPicker',
      'typed text edited or left before its lookup answered',
      { text: 'Page' },
    )
  })

  it('opens the picker for a name typed right before it', async () => {
    const { editor } = lookUp()
    editor.commands.setTextSelection(5)
    typeText(editor, '[[Oth')
    await vi.waitFor(() => expect(rows.get(blockLinkPickerPluginKey)).toBeDefined())
  })

  it('opens the picker in the block that took its place', async () => {
    const { editor } = lookUp()
    swapDoc(editor, 'x')
    editor.commands.setTextSelection(1)
    typeText(editor, '[[Oth')
    await vi.waitFor(() => expect(rows.get(blockLinkPickerPluginKey)).toBeDefined())
  })

  it('creates what no item matches', async () => {
    const onCreate = vi.fn(async (name: string) => `NEW_${name}`)
    const { editor, items, done } = lookUp({ onCreate })
    items.resolve([])
    await done
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('Page')
    expect(inlineOf(editor)).toEqual(['see ', link('NEW_Page')])
  })

  it('leaves the text when nothing matches and it cannot create', async () => {
    const { editor, items, done } = lookUp()
    items.resolve([])
    await done
    expect(inlineOf(editor)).toEqual(['see [[Page]]'])
  })

  it('leaves the text and logs when the lookup fails', async () => {
    const { editor, items, done } = lookUp()
    const down = new Error('down')
    items.reject(down)
    await done
    expect(inlineOf(editor)).toEqual(['see [[Page]]'])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'TestPicker',
      'lookup failed',
      { text: 'Page' },
      down,
    )
  })

  // `editor.view.isDestroyed` is a proxy that says `false` once TipTap has
  // destroyed the editor, whose `chain()` then throws.
  it.each(['the lookup', 'the create'])(
    'inserts nothing into an editor destroyed during %s',
    async (during) => {
      const created = deferred<string>()
      const onCreate = vi.fn(() => created.promise)
      const { editor, items, done } = lookUp({ onCreate })
      const chain = vi.spyOn(editor, 'chain')
      if (during === 'the lookup') {
        editor.destroy()
        items.resolve(PAGE)
      } else {
        items.resolve([])
        await vi.waitFor(() => expect(onCreate).toHaveBeenCalledOnce())
        editor.destroy()
        created.resolve('NEW')
      }
      await done
      expect(chain).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['matches', PAGE],
    ['matches nothing', []],
  ])('leaves another block alone when the answer %s, creating nothing', async (_what, found) => {
    const onCreate = vi.fn(async () => 'NEW')
    const { editor, items, done } = lookUp({ onCreate })
    swapDoc(editor, OTHER)
    items.resolve(found)
    await done
    expect(onCreate).not.toHaveBeenCalled()
    expect(inlineOf(editor)).toEqual([OTHER])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'TestPicker',
      'typed text edited or left before its lookup answered',
      { text: 'Page' },
    )
  })

  it('leaves a block holding the same text at the same place alone', async () => {
    const { editor, items, done } = lookUp()
    swapDoc(editor, 'see [[Page]]')
    items.resolve(PAGE)
    await done
    expect(inlineOf(editor)).toEqual(['see [[Page]]'])
  })
})

describe.each([
  ['[[New', 'New', blockLinkPickerPluginKey, 'block_link'],
  ['@New', 'New', atTagPickerPluginKey, 'tag_ref'],
  ['#New', 'New', hashTagPickerPluginKey, 'tag_ref'],
])('the Create row after typing %s', (typed, name, key, token) => {
  /** `see ` and the trigger typed, its Create row picked, the create not yet answered. */
  async function pickCreate(label = name, items: PickerItem[] = []) {
    const created = deferred<string>()
    const onCreate = vi.fn((_name: string) => created.promise)
    const options = { items: () => items, onCreate }
    const editor = pickerEditor(
      key === blockLinkPickerPluginKey
        ? BlockLinkPicker.configure(options)
        : AtTagPicker.configure(options),
      'see ',
    )
    typeText(editor, typed)
    await vi.waitFor(() => expect(rows.get(key)).toBeDefined())
    const pick = () => rows.get(key)?.command({ id: '__create__', label, isCreate: true })
    pick()
    return { editor, created, onCreate, pick }
  }

  it('keeps the text and closes the popup, so a second pick does not create twice', async () => {
    const { editor, created, onCreate, pick } = await pickCreate()
    expect(inlineOf(editor)).toEqual([`see ${typed}`])
    pick()
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(name)

    created.resolve('NEW')
    await settle()
    expect(inlineOf(editor)).toEqual(['see ', { type: token, attrs: { id: 'NEW' } }])
  })

  it('leaves another block alone', async () => {
    const { editor, created } = await pickCreate()
    swapDoc(editor, OTHER)
    created.resolve('NEW')
    await settle()
    expect(inlineOf(editor)).toEqual([OTHER])
  })

  it('leaves the text when the create fails', async () => {
    const { editor, created } = await pickCreate()
    created.reject(new Error('down'))
    await settle()
    expect(inlineOf(editor)).toEqual([`see ${typed}`])
  })

  it('opens again on the same text once the create failed', async () => {
    const { editor, created } = await pickCreate()
    created.reject(new Error('down'))
    await settle()
    typeText(editor, 'er')
    await vi.waitFor(() => expect(rows.get(key)).toBeDefined())
  })
})

describe('a Create row from the previous fetch', () => {
  async function pickStale(typed: string, label: string, items: PickerItem[]) {
    const onCreate = vi.fn(async (_name: string) => 'NEW')
    const editor = pickerEditor(AtTagPicker.configure({ items: () => items, onCreate }))
    typeText(editor, typed)
    await vi.waitFor(() => expect(rows.get(atTagPickerPluginKey)).toBeDefined())
    rows.get(atTagPickerPluginKey)?.command({ id: '__create__', label, isCreate: true })
    await settle()
    return { editor, onCreate }
  }

  it('creates the tag as typed now', async () => {
    const { editor, onCreate } = await pickStale('@newtag', 'newta', [])
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('newtag')
    expect(inlineOf(editor)).toEqual([{ type: 'tag_ref', attrs: { id: 'NEW' } }])
  })

  it('links the tag the typed name already is', async () => {
    const { editor, onCreate } = await pickStale('@work', 'wor', [{ id: 'WORK', label: 'Work' }])
    expect(onCreate).not.toHaveBeenCalled()
    expect(inlineOf(editor)).toEqual([{ type: 'tag_ref', attrs: { id: 'WORK' } }])
  })
})
