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

/** Drag `from` over the text: a drag as Chromium starts it, which gives a picture as a file too. */
function dragOverText(from: string): { taken: boolean; dropEffect: string } {
  const types = ['text/uri-list', 'text/html', 'Files']
  const dataTransfer = { types, setData: (type: string) => types.push(type), dropEffect: 'copy' }
  const fire = (at: string, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    document.querySelector(at)?.dispatchEvent(event)
  }
  fire(from, 'dragstart')
  fire('p', 'dragover')
  return { taken: heard.mock.calls.length > 0, dropEffect: dataTransfer.dropEffect }
}

it('takes a picture of the page nowhere', () => {
  expect(dragOverText('img')).toEqual({ taken: false, dropEffect: 'none' })
})

it('leaves every other drag to what it is over', () => {
  expect(dragOverText('p')).toEqual({ taken: true, dropEffect: 'copy' })
})
