import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import type { OutsideFile } from '@/lib/bindings'
import { rememberCopy } from '@/lib/clipboard'
import { holdPastesUntil } from '@/lib/copy-in-flight'
import { carriesFiles } from '@/lib/file-drag'
import { filesOnClipboard, installGtkClipboard } from '@/lib/gtk-clipboard'

const WEBKIT_GTK =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const WEBVIEW2 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0'
const PICTURE: OutsideFile = { name: 'leaf.png', size_bytes: 5, bytes: btoa('green') }

let outside: { files: OutsideFile[]; dragged: OutsideFile[]; selection: string }
let uninstall: () => void
let editor: HTMLElement
/** What the page heard. */
let heard: Array<{ type: string; text: string; files: string[]; x: number | undefined }>

/** A `DataTransfer` as WebKitGTK fills one: what it hides is a type without data. */
function holding(data: Record<string, string>): DataTransfer {
  return {
    types: Object.keys(data),
    files: [],
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer
}

/** happy-dom's is a plain `Event`. */
class FakeDragEvent extends MouseEvent {
  readonly dataTransfer: DataTransfer | null
  constructor(type: string, init: DragEventInit) {
    super(type, init as MouseEventInit)
    this.dataTransfer = init.dataTransfer ?? null
  }
}

function paste(at: Element, data: Record<string, string>): boolean {
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: holding(data) })
  return at.dispatchEvent(event)
}

function drop(at: Element, data: Record<string, string>): boolean {
  const init = { bubbles: true, cancelable: true, clientX: 30, dataTransfer: holding(data) }
  return at.dispatchEvent(new FakeDragEvent('drop', init))
}

const press = (button: number) =>
  editor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button }))

beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WEBKIT_GTK)
  vi.stubGlobal('DragEvent', FakeDragEvent)
  outside = { files: [], dragged: [], selection: '' }
  stubInvoke(vi.mocked(invoke), {
    read_primary_selection: () => outside.selection,
    read_outside_files: (args) =>
      (args as { dragged: boolean }).dragged ? outside.dragged : outside.files,
  })
  document.body.innerHTML = '<div id="editor"></div><input id="field" />'
  editor = document.querySelector('#editor') as HTMLElement
  heard = []
  for (const type of ['paste', 'drop']) {
    document.body.addEventListener(type, (e) => {
      const { clipboardData, dataTransfer, clientX } = e as ClipboardEvent & DragEvent
      const data = (clipboardData ?? dataTransfer) as DataTransfer
      const files = Array.from(data.files).map((file) => `${file.name} ${file.type} ${file.size}`)
      heard.push({ type, text: data.getData('text/plain'), files, x: clientX })
    })
  }
  uninstall = installGtkClipboard()
})

afterEach(() => {
  uninstall()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceWith(document.createElement('body'))
})

describe('a middle click', () => {
  it('pastes the text selected last, and not the clipboard', async () => {
    outside.selection = 'selected'
    press(1)
    expect(paste(editor, { 'text/plain': 'copied hours ago' })).toBe(false)
    await vi.waitFor(() =>
      expect(heard).toEqual([{ type: 'paste', text: 'selected', files: [], x: undefined }]),
    )
  })

  it.each([
    [
      'Ctrl+V after it',
      () => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'v' })),
    ],
    ['a click of another button after it', () => press(2)],
    ['a paste after its own', () => void paste(editor, { 'text/plain': 'x' })],
  ])('leaves %s to paste the clipboard', async (_, then) => {
    press(1)
    then()
    expect(paste(editor, { 'text/plain': 'copied' })).toBe(true)
    expect(heard.at(-1)?.text).toBe('copied')
  })

  it('is left to a text field, which pastes the right text itself', () => {
    press(1)
    expect(paste(document.querySelector('#field') as Element, { 'text/plain': 'x' })).toBe(true)
  })
})

describe('a middle click on a line at rest', () => {
  /** A line that a click opens an editor in, as a block's text does. */
  function line(inside = 'words'): HTMLElement {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="block-static cursor-text"><span>${inside}</span></div>`,
    )
    const at = document.body.lastElementChild as HTMLElement
    at.addEventListener('click', (e) => {
      const opened = document.createElement('div')
      opened.className = 'ProseMirror'
      opened.tabIndex = 0
      opened.dataset['x'] = String(e.clientX)
      opened.dataset['selected'] = String(getSelection())
      at.replaceChildren(opened)
      opened.focus()
    })
    return at
  }
  const middleClick = (on: Element) => {
    const init = { bubbles: true, cancelable: true, button: 1, clientX: 40 }
    for (const type of ['mousedown', 'mouseup']) on.dispatchEvent(new MouseEvent(type, init))
  }

  it('opens the line where the click is and pastes the text selected last', async () => {
    outside.selection = 'selected'
    const at = line()
    getSelection()?.selectAllChildren(at)
    middleClick(at.firstElementChild as Element)
    await vi.waitFor(() =>
      expect(heard).toEqual([{ type: 'paste', text: 'selected', files: [], x: undefined }]),
    )
    const { x, selected } = at.querySelector<HTMLElement>('.ProseMirror')?.dataset ?? {}
    expect(x).toBe('40')
    // The paste would replace words selected in the line.
    expect(selected).toBe('')
  })

  it('opens nothing when no text is selected', async () => {
    const at = line()
    middleClick(at.firstElementChild as Element)
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('read_primary_selection'))
    await Promise.resolve()
    expect(at.textContent).toBe('words')
  })

  it('is left to a link in the line', () => {
    const at = line('<a href="#x">there</a>')
    middleClick(at.querySelector('a') as Element)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('pastes nothing once a key was pressed before the line opened', async () => {
    outside.selection = 'selected'
    const at = line()
    at.addEventListener('click', (e) => e.stopImmediatePropagation(), { capture: true })
    const clicked = vi.fn<() => void>()
    window.addEventListener('click', clicked, { capture: true, once: true })
    middleClick(at)
    await vi.waitFor(() => expect(clicked).toHaveBeenCalled())
    at.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'x' }))
    editor.className = 'ProseMirror'
    editor.tabIndex = 0
    editor.focus()
    await new Promise((resolve) => setTimeout(resolve))
    expect(heard).toEqual([])
  })
})

describe('Ctrl+Z in a text field', () => {
  let command: ReturnType<typeof vi.fn>
  const key = (on: Element, init: KeyboardEventInit) =>
    on.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, ...init }),
    )
  const field = () => document.querySelector('#field') as Element

  beforeEach(() => {
    command = vi.fn()
    Object.assign(document, { execCommand: command })
  })

  it.each([
    ['Ctrl+Z', { key: 'z' }, 'undo'],
    ['Ctrl+Z on a Russian layout', { key: 'я', code: 'KeyZ' }, 'undo'],
    ['Ctrl+Shift+Z', { key: 'Z', shiftKey: true }, 'redo'],
    ['Ctrl+Y', { key: 'y' }, 'redo'],
  ])('%s is the webview’s own', (_, init, name) => {
    expect(key(field(), init)).toBe(false)
    expect(command.mock.calls).toEqual([[name]])
  })

  it.each([
    ['another key', () => key(field(), { key: 'x' })],
    ['a letter without Ctrl', () => key(field(), { key: 'z', ctrlKey: false })],
    ['no text field', () => key(document.body, { key: 'z' })],
    [
      'an editor, which has an undo of its own',
      () => {
        editor.className = 'ProseMirror'
        editor.contentEditable = 'true'
        key(editor, { key: 'z' })
      },
    ],
    [
      'a field that takes the key itself',
      () => {
        field().addEventListener('keydown', (e) => e.preventDefault())
        key(field(), { key: 'z' })
      },
    ],
  ])('is left alone on %s', (_, pressed) => {
    pressed()
    expect(command).not.toHaveBeenCalled()
  })
})

describe('a paste of files', () => {
  it.each([
    ['hidden', { 'text/uri-list': '' }],
    ['as a path', { 'text/plain': '/home/ann/leaf.png' }],
    ['as an address', { 'text/plain': 'file:///home/ann/leaf.png' }],
  ])('given %s holds the files', async (_, data: Record<string, string>) => {
    outside.files = [PICTURE]
    expect(paste(editor, data)).toBe(false)
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect(heard[0]).toMatchObject({ type: 'paste', text: '', files: ['leaf.png image/png 5'] })
  })

  it('is the text when a path was copied as text', async () => {
    paste(editor, { 'text/plain': '/usr/bin/env' })
    await vi.waitFor(() => expect(heard.map((e) => e.text)).toEqual(['/usr/bin/env']))
  })

  it.each([
    ['words', { 'text/plain': 'and/or' }],
    ['a copy with formatting', { 'text/plain': '/a', 'text/html': '<b>/a</b>' }],
  ])('leaves %s alone', (_, data: Record<string, string>) => {
    expect(paste(editor, data)).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('refuses a file too large to attach', async () => {
    outside.files = [{ name: 'huge.png', size_bytes: 60 * 1_048_576, bytes: null }]
    paste(editor, { 'text/uri-list': '' })
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('60.0 MB')),
    )
  })

  it('says when one cannot be read, and pastes the others', async () => {
    const unread = { size_bytes: 0, bytes: null }
    outside.files = [{ name: 'gone.png', ...unread }, { name: 'folder', ...unread }, PICTURE]
    paste(editor, { 'text/uri-list': '' })
    await vi.waitFor(() => expect(heard.map((e) => e.files)).toEqual([['leaf.png image/png 5']]))
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['Failed to attach file'],
      [expect.stringContaining('cannot be attached')],
    ])
  })

  it('says nothing over the title, which takes no files', async () => {
    outside.files = [{ name: 'folder', size_bytes: 0, bytes: null }]
    editor.className = 'page-header'
    editor.innerHTML = '<div id="title"></div>'
    paste(editor.firstElementChild as Element, { 'text/uri-list': '' })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    await Promise.resolve()
    expect(toast.error).not.toHaveBeenCalled()
    expect(heard).toEqual([])
  })

  it('is left alone after Ctrl+Shift+V, which wants the text', () => {
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'V', ctrlKey: true, shiftKey: true }),
    )
    expect(paste(editor, { 'text/plain': '/usr/bin/env' })).toBe(true)
    press(0)
    expect(paste(editor, { 'text/plain': '/usr/bin/env' })).toBe(false)
  })

  it('is one after Shift+Insert', () => {
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Insert', shiftKey: true }),
    )
    expect(paste(editor, { 'text/uri-list': '' })).toBe(false)
  })

  it('says when they cannot be read', async () => {
    stubInvoke(vi.mocked(invoke), {
      read_outside_files: () => {
        throw new Error('gone')
      },
    })
    paste(editor, { 'text/uri-list': '' })
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to attach file'))
    expect(heard).toEqual([])
  })
})

describe('a paste of a picture', () => {
  const SCREENSHOT: OutsideFile = { name: 'image.png', size_bytes: 5, bytes: btoa('green') }
  const IMG = '<meta charset="utf-8"><img src="https://a.example/leaf.png" alt="leaf">'

  it.each([
    ['of which the page is told nothing', {}],
    ['beside the address a web browser gives it', { 'text/html': IMG }],
  ])('%s holds it as a file', async (_, data: Record<string, string>) => {
    outside.files = [SCREENSHOT]
    expect(paste(editor, data)).toBe(false)
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect(heard[0]).toMatchObject({ type: 'paste', text: '', files: ['image.png image/png 5'] })
  })

  it('is its address where the clipboard has no more', async () => {
    const html: string[] = []
    document.body.addEventListener('paste', (e) => {
      html.push(e.clipboardData?.getData('text/html') ?? '')
    })
    paste(editor, { 'text/html': IMG })
    await vi.waitFor(() => expect(html).toEqual([IMG]))
  })

  it('is not pasted for what is being copied over it', async () => {
    outside.files = [SCREENSHOT]
    editor.className = 'ProseMirror'
    editor.tabIndex = 0
    editor.focus()
    let copied = (): void => undefined
    const copy = holdPastesUntil(new Promise<void>((resolve) => (copied = resolve)))
    paste(editor, {})
    rememberCopy({ documentText: '- new\n', html: '<p>new</p>', text: 'new' })
    copied()
    await copy
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect(heard[0]).toMatchObject({ text: 'new', files: [] })
  })

  it('is nothing on an empty clipboard', async () => {
    expect(paste(editor, {})).toBe(false)
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('read_outside_files', expect.anything()),
    )
    await Promise.resolve()
    expect(heard).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('the files a paste with no event reads', () => {
  const names = async (text: string) => (await filesOnClipboard(text))?.map((file) => file.name)

  it.each([
    ['a picture', ''],
    ['files, whose text is where they are', '/home/ann/leaf.png'],
  ])('are %s', async (_, text) => {
    outside.files = [PICTURE]
    expect(await names(text)).toEqual(['leaf.png'])
  })

  it('are none beside words, and none where there are none', async () => {
    outside.files = [PICTURE]
    expect(await filesOnClipboard('and/or')).toBeNull()
    outside.files = []
    expect(await filesOnClipboard('/usr/bin/env')).toBeNull()
  })

  it('are not asked for in another webview', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WEBVIEW2)
    outside.files = [PICTURE]
    expect(await filesOnClipboard('')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('leave no path to paste as text when one is refused', async () => {
    outside.files = [{ name: 'gone.png', size_bytes: 0, bytes: null }]
    expect(await names('/home/ann/gone.png')).toEqual([])
    expect(toast.error).toHaveBeenCalledWith('Failed to attach file')
  })
})

describe('a drop', () => {
  it('of files holds them, where they were let go', async () => {
    outside.dragged = [PICTURE]
    expect(drop(editor, { 'text/uri-list': '', 'text/html': '<a href="file:///leaf.png">' })).toBe(
      false,
    )
    await vi.waitFor(() =>
      expect(heard).toEqual([{ type: 'drop', text: '', files: ['leaf.png image/png 5'], x: 30 }]),
    )
  })

  it('says so when the line was drawn anew while they were read', async () => {
    outside.dragged = [PICTURE]
    drop(editor, { 'text/uri-list': '' })
    editor.remove()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to attach file'))
    expect(heard).toEqual([])
  })

  it('of a link or of text goes through', () => {
    const link = { 'text/uri-list': 'https://a.example', 'text/plain': 'https://a.example' }
    expect(drop(editor, link)).toBe(true)
    expect(drop(editor, { 'text/plain': 'words' })).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('carriesFiles', () => {
  const FILES = holding({ 'text/uri-list': '', 'text/html': '' })
  const LINK = holding({ 'text/uri-list': '', 'text/html': '', 'text/plain': '' })

  it('tells files from a link in WebKitGTK', () => {
    expect(carriesFiles(FILES)).toBe(true)
    expect(carriesFiles(LINK)).toBe(false)
  })

  it('goes by the files elsewhere, where a picture of the page is an address alone', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WEBVIEW2)
    expect(carriesFiles(FILES)).toBe(false)
    expect(carriesFiles(holding({ Files: '' }))).toBe(true)
  })
})
