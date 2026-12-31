/** What a paste brings (`pasted-input.ts`): blocks of ours, the blocks a cut took, other HTML, text. */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { copiedFromBuffer } from '@/editor/__tests__/buffer-copy'
import { ownCopy, pastedFiles, pastedInput, rememberCut, takePictures } from '@/editor/pasted-input'
import { parsePastedText } from '@/editor/source-buffer-document'
import { rememberCopy } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

const SOURCE = '- [ ] tâche\n  - child\n'
const base64 = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
const copyOf = (text: string): string =>
  `<meta charset="utf-8"><div data-agaric-blocks="${base64(text)}"><p>tâche</p></div>`

beforeEach(() => rememberCut([], ''))

describe('blocks copied or cut in Agaric', () => {
  it('are read from the HTML that carries them, not from what it shows', () => {
    expect(ownCopy(copyOf(SOURCE), 'tâche')).toEqual({ kind: 'blocks', text: SOURCE, cut: [] })
  })

  it('are none in any other HTML or text, or when nothing was cut', () => {
    expect(ownCopy('<p>x</p>', SOURCE)).toBeNull()
    expect(ownCopy('', '')).toBeNull()
  })

  it('carry the ids of the last cut in HTML or in text alone', () => {
    rememberCut(['A', 'B'], SOURCE)
    expect(ownCopy(copyOf(SOURCE), 'x')).toMatchObject({ kind: 'blocks', cut: ['A', 'B'] })
    expect(ownCopy('', SOURCE)).toMatchObject({
      kind: 'blocks',
      cut: ['A', 'B'],
    })
  })

  it('carry none once the clipboard holds something else, or another cut was made', () => {
    rememberCut(['A'], SOURCE)
    expect(ownCopy(copyOf('- other\n'), 'other')).toMatchObject({ kind: 'blocks', cut: [] })
    expect(ownCopy('', '- other')).toBeNull()
    rememberCut(['B'], '- other\n')
    expect(ownCopy('', SOURCE)).toBeNull()
  })

  it('carry none once a copy that reads the same was made', () => {
    const forms = { documentText: SOURCE, html: copyOf(SOURCE), text: 'tâche' }
    rememberCopy(forms)
    rememberCut(['A'], SOURCE)
    // Another text copied since leaves the cut in the system's clipboard history.
    rememberCopy({ documentText: '- other\n', html: copyOf('- other\n'), text: 'other' })
    expect(ownCopy(copyOf(SOURCE), 'tâche')).toMatchObject({ cut: ['A'] })

    rememberCopy(forms)

    expect(ownCopy(copyOf(SOURCE), 'tâche')).toEqual({ kind: 'blocks', text: SOURCE, cut: [] })
  })

  it('carry none for a word that reads as the block cut, from here or elsewhere (#7964)', () => {
    rememberCut(['A'], 'apple\n')
    expect(ownCopy(copyOf('apple'), 'apple')).toEqual({ kind: 'text', text: 'apple' })
    expect(ownCopy('', 'apple')).toBeNull()
  })

  it('are text with its links in a copy of words within a block (#7964)', async () => {
    const words = '**big** [[01AAAAAAAAAAAAAAAAAAAAAAAA]]'
    rememberCut([], '')
    await expect(pastedInput(copyOf(words), 'big Page')).resolves.toEqual({
      kind: 'text',
      text: words,
    })
  })

  it('are none in lines copied from Edit as Markdown that read as the block cut', () => {
    rememberCut(['A'], 'apple\n')
    const { text, html } = copiedFromBuffer('apple\n')
    expect(text).toBe('apple\n')
    expect(ownCopy(html, text)).toBeNull()
  })

  it('that cannot be read fall back to the rest of the clipboard, logged', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const html = '<ul data-agaric-blocks="%%"><li>one</li></ul>'
    expect(await pastedInput(html, 'one')).toEqual({ kind: 'text', text: '- one\n' })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('anything else', () => {
  it('is the HTML of a Markdown preview, which numbers its lines in the same attribute', async () => {
    const html = '<h1 data-source-line="1">T</h1><p data-source-line="3">a <b>b</b></p>'
    expect(await pastedInput(html, 'T\n\na b')).toEqual({ kind: 'text', text: '# T\n\na **b**\n' })
  })

  it('is the text of lines copied from Edit as Markdown, not their HTML', async () => {
    const { text, html } = copiedFromBuffer('# Head\n\n- a')
    expect(await pastedInput(html, text)).toEqual({ kind: 'text', text: '# Head\n\n- a' })
  })

  it('is its HTML as Document text, or its text where the HTML says nothing', async () => {
    expect(await pastedInput('<h1>T</h1><p>a</p>', 'T\na')).toEqual({
      kind: 'text',
      text: '# T\n\na\n',
    })
    expect(await pastedInput('<meta charset="utf-8">', '- a')).toEqual({
      kind: 'text',
      text: '- a',
    })
    expect(await pastedInput('', ' \n')).toBeNull()
  })

  it('is blocks for a file’s front matter alone', async () => {
    const input = await pastedInput('', '---\ntitle: x\n---\n')
    expect(parsePastedText(input?.text ?? '').map((block) => block.content)).toEqual([
      '---',
      'title: x',
      '---',
    ])
  })
})

describe('takePictures', () => {
  it.each(['"', "'", ''])('says that pictures named by a file on disk stay behind, in %j', (q) => {
    const said = vi.spyOn(notify, 'info')
    const html = `<p>a</p><img width=1 src=${q}file:///C:/Users/x/image001.png${q}>`
    expect(takePictures(html, 'a')).toMatchObject({ plain: 'a', pictures: [] })
    expect(said).toHaveBeenCalledExactlyOnceWith(t('block.picturesNotPasted'), {
      id: 'pictures-not-pasted',
    })
    takePictures('<p>a</p><img src="https://a.b/c.png">', 'a')
    expect(said).toHaveBeenCalledOnce()
    said.mockRestore()
  })
})

describe('pastedFiles', () => {
  const picture = new File(['x'], 'image.png', { type: 'image/png' })
  const paste = (html: string, files: File[]) =>
    ({
      files,
      getData: (type: string) => (type === 'text/html' ? html : 'x'),
    }) as unknown as DataTransfer

  it('are the files, beside text alone or the HTML of a picture', () => {
    expect(pastedFiles(paste('', [picture]))).toEqual([picture])
    expect(pastedFiles(paste('<img src="https://x.example/a.png">', [picture]))).toEqual([picture])
  })

  it('are none beside HTML that holds text, as the picture Excel gives of its cells', () => {
    expect(pastedFiles(paste('<table><tr><td>Bread</td></tr></table>', [picture]))).toEqual([])
    expect(pastedFiles(paste('', []))).toEqual([])
  })
})
