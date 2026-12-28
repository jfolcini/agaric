import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { type CopiedForms, rememberCopy } from '@/lib/clipboard'
import { copyInFlight, holdPastesUntil } from '@/lib/copy-in-flight'

const COPIED: CopiedForms = { documentText: '- new\n', html: '<p>new</p>', text: 'new' }

let editor: HTMLElement
let pasted: string[][]

beforeEach(() => {
  editor = document.createElement('div')
  editor.className = 'ProseMirror'
  editor.tabIndex = 0
  document.body.append(editor)
  editor.focus()
  pasted = []
  editor.addEventListener('paste', ({ clipboardData }) => {
    pasted.push(['text/html', 'text/plain'].map((type) => clipboardData?.getData(type) ?? ''))
  })
})

afterEach(() => {
  editor.remove()
  vi.unstubAllGlobals()
})

/** jsdom has neither class. */
class FakeTransfer {
  private readonly data = new Map<string, string>()
  setData = (type: string, value: string): void => void this.data.set(type, value)
  getData = (type: string): string => this.data.get(type) ?? ''
}
class FakeClipboardEvent extends Event {
  readonly clipboardData: FakeTransfer
  constructor(
    type: string,
    { clipboardData, ...init }: EventInit & { clipboardData: FakeTransfer },
  ) {
    super(type, init)
    this.clipboardData = clipboardData
  }
}

/** Whether the web view's own paste was stopped. */
function pressPaste(target: Element): boolean {
  vi.stubGlobal('DataTransfer', FakeTransfer)
  vi.stubGlobal('ClipboardEvent', FakeClipboardEvent)
  const clipboardData = new FakeTransfer()
  clipboardData.setData('text/plain', 'from before')
  return !target.dispatchEvent(
    new FakeClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
  )
}

it('sends a paste pressed meanwhile on once the copy is done, with what it copied', async () => {
  let done: () => void = () => {}
  const copy = holdPastesUntil(
    new Promise<void>((resolve) => {
      done = resolve
    }),
  )
  expect(pressPaste(editor)).toBe(true)
  await Promise.resolve()
  expect(pasted).toEqual([])

  rememberCopy(COPIED)
  done()
  await copy
  await vi.waitFor(() => expect(pasted).toEqual([['<p>new</p>', 'new']]))
  expect(copyInFlight()).toBeNull()

  pressPaste(editor)
  expect(pasted.at(-1)).toEqual(['', 'from before'])
})

it('sends it on as it was when the copy fails', async () => {
  const copy = holdPastesUntil(Promise.reject(new Error('refused')))
  pressPaste(editor)
  await expect(copy).rejects.toThrow('refused')
  await vi.waitFor(() => expect(pasted).toEqual([['', 'from before']]))
})

it('holds a paste pressed with no field focused for the caret the cut puts in a block', async () => {
  editor.blur()
  const seen = vi.fn()
  document.body.addEventListener('paste', seen)
  const cut = Promise.resolve().then(() => {
    rememberCopy(COPIED)
    editor.focus()
  })
  const copy = holdPastesUntil(cut)
  pressPaste(document.body)
  expect(seen).not.toHaveBeenCalled()
  await copy
  await vi.waitFor(() => expect(pasted).toEqual([['<p>new</p>', 'new']]))

  // Selected blocks: `use-block-paste.ts` reads the clipboard once the copy is done.
  seen.mockClear()
  editor.blur()
  const next = holdPastesUntil(Promise.resolve())
  pressPaste(document.body)
  await next
  await vi.waitFor(() => expect(copyInFlight()).toBeNull())
  await Promise.resolve()
  expect(seen).not.toHaveBeenCalled()
  document.body.removeEventListener('paste', seen)
})

it('leaves a paste into a field alone', async () => {
  const field = document.createElement('input')
  editor.after(field)
  const seen = vi.fn()
  field.addEventListener('paste', seen)
  const copy = holdPastesUntil(Promise.resolve())
  pressPaste(field)
  expect(seen).toHaveBeenCalledTimes(1)
  await copy
  field.remove()
})
