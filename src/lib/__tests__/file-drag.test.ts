import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { refuseOwnPictures } from '@/lib/file-drag'

const heard = vi.fn()

beforeEach(() => {
  document.body.innerHTML = '<p>words</p><img alt="leaf" />'
  document.body.addEventListener('dragover', heard)
  refuseOwnPictures()
})

afterEach(() => {
  document.body.removeEventListener('dragover', heard)
  heard.mockClear()
})

/** Drag `from` over the text; Chromium gives the file of a picture in its drag. */
function dragOverText(from: string, files: File[]) {
  const types = ['text/uri-list', 'text/html']
  const setData = vi.fn((type: string) => types.push(type))
  const dataTransfer = { types, files, setData, dropEffect: 'copy' }
  const fire = (at: string, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    document.querySelector(at)?.dispatchEvent(event)
  }
  fire(from, 'dragstart')
  fire('p', 'dragover')
  return {
    taken: heard.mock.calls.length > 0,
    dropEffect: dataTransfer.dropEffect,
    marked: setData.mock.calls.length > 0,
  }
}

const PICTURE = new File(['x'], 'leaf.png')
const LEFT_ALONE = { taken: true, dropEffect: 'copy', marked: false }

it('takes a picture of the page that comes with its file nowhere', () => {
  expect(dragOverText('img', [PICTURE])).toEqual({ taken: false, dropEffect: 'none', marked: true })
})

it('puts no data in a picture’s drag without its file, or WebKitGTK leaves the picture out', () => {
  expect(dragOverText('img', [])).toEqual(LEFT_ALONE)
})

it('leaves every other drag to what it is over', () => {
  expect(dragOverText('p', [PICTURE])).toEqual(LEFT_ALONE)
})
