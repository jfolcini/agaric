import { describe, expect, it, vi } from 'vitest'

import {
  blobToBase64,
  extractFileInfo,
  guessMimeType,
  isAttachmentAllowed,
  MAX_ATTACHMENT_BYTES,
} from '@/lib/file-utils'

describe('guessMimeType', () => {
  it('returns correct MIME type for common image extensions', () => {
    expect(guessMimeType('photo.jpg')).toBe('image/jpeg')
    expect(guessMimeType('photo.jpeg')).toBe('image/jpeg')
    expect(guessMimeType('photo.png')).toBe('image/png')
    expect(guessMimeType('photo.gif')).toBe('image/gif')
    expect(guessMimeType('icon.svg')).toBe('image/svg+xml')
    expect(guessMimeType('image.webp')).toBe('image/webp')
  })

  it('returns correct MIME type for document extensions', () => {
    expect(guessMimeType('doc.pdf')).toBe('application/pdf')
    expect(guessMimeType('notes.txt')).toBe('text/plain')
    expect(guessMimeType('README.md')).toBe('text/markdown')
    expect(guessMimeType('data.json')).toBe('application/json')
    expect(guessMimeType('page.html')).toBe('text/html')
    expect(guessMimeType('style.css')).toBe('text/css')
    expect(guessMimeType('app.js')).toBe('application/javascript')
  })

  it('returns correct MIME type for office extensions', () => {
    expect(guessMimeType('report.docx')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    expect(guessMimeType('data.xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
  })

  it('returns correct MIME type for media extensions', () => {
    expect(guessMimeType('video.mp4')).toBe('video/mp4')
    expect(guessMimeType('clip.mov')).toBe('video/quicktime')
    expect(guessMimeType('song.mp3')).toBe('audio/mpeg')
    expect(guessMimeType('audio.wav')).toBe('audio/wav')
  })

  it('returns correct MIME type for archive extensions', () => {
    expect(guessMimeType('archive.zip')).toBe('application/zip')
    expect(guessMimeType('backup.tar')).toBe('application/x-tar')
  })

  it('returns application/octet-stream for unknown extensions', () => {
    expect(guessMimeType('file.xyz')).toBe('application/octet-stream')
    expect(guessMimeType('file.rar')).toBe('application/octet-stream')
  })

  it('handles files with no extension', () => {
    expect(guessMimeType('Makefile')).toBe('application/octet-stream')
  })

  it('is case-insensitive', () => {
    expect(guessMimeType('PHOTO.JPG')).toBe('image/jpeg')
    expect(guessMimeType('Doc.PDF')).toBe('application/pdf')
  })
})

describe('extractFileInfo', () => {
  it('extracts info from file with Tauri path', async () => {
    const file = new File(['content'], 'test.png', { type: 'image/png' })
    Object.defineProperty(file, 'path', { value: '/tmp/test.png' })
    const info = await extractFileInfo(file)
    expect(info.filename).toBe('test.png')
    expect(info.mimeType).toBe('image/png')
    expect(info.sizeBytes).toBe(7)
    expect(info.fsPath).toBe('/tmp/test.png')
  })

  it('returns null fsPath when path is not available', async () => {
    const file = new File(['data'], 'doc.pdf', { type: 'application/pdf' })
    const info = await extractFileInfo(file)
    expect(info.fsPath).toBeNull()
  })

  it('generates fallback filename for unnamed files', async () => {
    const file = new File(['pixels'], '', { type: 'image/png' })
    const info = await extractFileInfo(file)
    expect(info.filename).toMatch(/^pasted-\d+$/)
  })

  it('uses guessMimeType when file.type is empty', async () => {
    const file = new File(['data'], 'photo.jpg', { type: '' })
    Object.defineProperty(file, 'path', { value: '/tmp/photo.jpg' })
    const info = await extractFileInfo(file)
    expect(info.mimeType).toBe('image/jpeg')
  })

  it('prefers file.type over guessMimeType', async () => {
    const file = new File(['data'], 'doc.txt', { type: 'text/html' })
    const info = await extractFileInfo(file)
    expect(info.mimeType).toBe('text/html')
  })

  // Matroska names each track's codec in the header; the bytes around it do not matter here.
  const webm = (...codecs: string[]) =>
    new Uint8Array([
      0x1a,
      0x45,
      0xdf,
      0xa3,
      ...codecs
        .join('\u0086')
        .split('')
        .map((c) => c.charCodeAt(0)),
    ])

  it.each([
    ['one Opus track', ['A_OPUS'], 'audio/webm'],
    ['one Vorbis track', ['A_VORBIS'], 'audio/webm'],
    ['VP9 and Opus', ['V_VP9', 'A_OPUS'], 'video/webm'],
    ['Opus, then AV1', ['A_OPUS', 'V_AV1'], 'video/webm'],
    ['VP8 alone', ['V_VP8'], 'video/webm'],
    ['H.264 and Opus', ['V_MPEG4/ISO/AVC', 'A_OPUS'], 'video/webm'],
    ['no track it knows', [], 'video/webm'],
  ])('reads what a .webm holds: %s', async (_label, codecs, mimeType) => {
    const labelled = new File([webm(...codecs)], 'note.webm', { type: 'video/webm' })
    expect((await extractFileInfo(labelled)).mimeType).toBe(mimeType)
    const unlabelled = new File([webm(...codecs)], 'note.webm', { type: '' })
    expect((await extractFileInfo(unlabelled)).mimeType).toBe(mimeType)
  })

  it('calls a .webm it cannot read a video, so the caller refuses it with a message', async () => {
    const file = new File([webm('A_OPUS')], 'note.webm', { type: 'video/webm' })
    vi.spyOn(file, 'slice').mockReturnValue({
      text: () => Promise.reject(new DOMException('moved', 'NotReadableError')),
    } as unknown as Blob)
    expect((await extractFileInfo(file)).mimeType).toBe('video/webm')
  })

  it('reads the start of a .webm only', async () => {
    const audio = webm('A_OPUS')
    const late = (gap: number) =>
      new File([audio, new Uint8Array(gap), webm('V_AV1')], 'long.webm', { type: 'video/webm' })
    // The codec's name ends on the last byte read, then one past it.
    const fits = 65_536 - audio.length - webm('V_AV1').length
    expect((await extractFileInfo(late(fits))).mimeType).toBe('video/webm')
    expect((await extractFileInfo(late(fits + 1))).mimeType).toBe('audio/webm')
  })
})

describe('isAttachmentAllowed', () => {
  it('accepts image/* subtypes', () => {
    expect(isAttachmentAllowed('file', 'image/png', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'image/jpeg', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'image/svg+xml', 1024)).toEqual({ ok: true })
  })

  it('accepts text/* subtypes', () => {
    expect(isAttachmentAllowed('file', 'text/plain', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'text/markdown', 1024)).toEqual({ ok: true })
  })

  it('accepts audio/* subtypes', () => {
    expect(isAttachmentAllowed('file', 'audio/mpeg', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'audio/webm', 1024)).toEqual({ ok: true })
  })

  it('accepts the exact application allow-list', () => {
    expect(isAttachmentAllowed('file', 'application/pdf', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'application/json', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'application/zip', 1024)).toEqual({ ok: true })
    expect(isAttachmentAllowed('file', 'application/x-tar', 1024)).toEqual({ ok: true })
  })

  it('rejects disallowed MIME types with a reason', () => {
    const result = isAttachmentAllowed('file', 'application/octet-stream', 1024)
    expect(result.ok).toBe(false)
    expect(result).toEqual({
      ok: false,
      reason: 'blockTree.attachmentTypeNotAllowed',
      i18nContext: { filename: 'file' },
    })
  })

  it('rejects other disallowed application subtypes', () => {
    expect(isAttachmentAllowed('file', 'application/x-msdownload', 1024).ok).toBe(false)
    expect(isAttachmentAllowed('file', 'video/mp4', 1024).ok).toBe(false)
  })

  it('accepts a file exactly at the size cap', () => {
    expect(isAttachmentAllowed('file', 'image/png', MAX_ATTACHMENT_BYTES)).toEqual({ ok: true })
  })

  it('rejects oversize files (over 50 MB) with a reason', () => {
    const result = isAttachmentAllowed('file', 'image/png', MAX_ATTACHMENT_BYTES + 1)
    expect(result).toMatchObject({ ok: false, reason: 'blockTree.attachmentTooLarge' })
    if (!result.ok) expect(result.i18nContext['size']).toMatch(/MB$/)
  })

  it('checks MIME before size (disallowed + oversize reports type reason)', () => {
    const result = isAttachmentAllowed('file', 'video/mp4', MAX_ATTACHMENT_BYTES + 1)
    expect(result).toEqual({
      ok: false,
      reason: 'blockTree.attachmentTypeNotAllowed',
      i18nContext: { filename: 'file' },
    })
  })
})

describe('blobToBase64', () => {
  it('encodes every byte value, padding included', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    const text = await blobToBase64(new Blob([bytes, new Uint8Array([7])]))
    const decoded = Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
    expect(Array.from(decoded)).toEqual([...bytes, 7])
    expect(text.endsWith('=')).toBe(true)
  })

  it('encodes a File without its MIME type leaking into the text', async () => {
    const file = new File(['hi\n'], 'note.txt', { type: 'text/plain' })
    expect(await blobToBase64(file)).toBe('aGkK')
  })

  it('encodes an empty blob as the empty string, without the reader', async () => {
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    expect(await blobToBase64(new Blob([]))).toBe('')
    expect(read).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('rejects when the blob cannot be read', async () => {
    const unreadable = new Blob(['x'])
    const failure = new Error('gone')
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      Object.defineProperty(this, 'error', { value: failure })
      this.dispatchEvent(new ProgressEvent('error'))
    })
    await expect(blobToBase64(unreadable)).rejects.toBe(failure)
    vi.restoreAllMocks()
  })
})
