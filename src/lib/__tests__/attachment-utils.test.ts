import { afterEach, describe, expect, it, vi } from 'vitest'

const mockReadAttachmentMeta = vi.hoisted(() => vi.fn())
const mockReadAttachment = vi.hoisted(() => vi.fn())
const mockSaveToDownloads = vi.hoisted(() => vi.fn())
const mockSaveExportZip = vi.hoisted(() => vi.fn())
const mockNotifyError = vi.hoisted(() => vi.fn())
const mockNotifySuccess = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', () => ({
  commands: {
    readAttachmentMeta: mockReadAttachmentMeta,
    saveExportZip: mockSaveExportZip,
    saveToDownloads: mockSaveToDownloads,
  },
}))
vi.mock('@/lib/ipc-helpers', () => ({ readAttachment: mockReadAttachment }))
vi.mock('@/lib/notify', () => ({
  notify: { error: mockNotifyError, success: mockNotifySuccess },
}))

import { openAttachmentLink, saveBlob, saveExportZip } from '@/lib/attachment-utils'
import { t } from '@/lib/i18n'
import { __resetPlatformCacheForTests } from '@/lib/platform'

describe('attachment-utils', () => {
  describe('openAttachmentLink (#6032)', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      mockReadAttachmentMeta.mockReset()
      mockReadAttachment.mockReset()
      mockNotifyError.mockReset()
    })

    /** The `download` name and blob type of each download the page starts. */
    function captureDownloads(): Array<{ name: string; type: string }> {
      const blobs = new Map<string, Blob>()
      vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        const url = `blob:${blobs.size}`
        blobs.set(url, blob as Blob)
        return url
      })
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const downloads: Array<{ name: string; type: string }> = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloads.push({ name: this.download, type: blobs.get(this.href)?.type ?? '' })
      })
      return downloads
    }

    it('downloads the attachment under its stored name and type', async () => {
      const downloads = captureDownloads()
      mockReadAttachmentMeta.mockResolvedValue({
        status: 'ok',
        data: { filename: 'paper.pdf', mime_type: 'application/pdf' },
      })
      mockReadAttachment.mockResolvedValue(new Uint8Array([37, 80, 68, 70]))

      await openAttachmentLink('01ATT')

      expect(mockReadAttachmentMeta).toHaveBeenCalledWith('01ATT')
      expect(downloads).toEqual([{ name: 'paper.pdf', type: 'application/pdf' }])
      expect(mockNotifyError).not.toHaveBeenCalled()
    })

    it('toasts and starts no download when the attachment cannot be read', async () => {
      const downloads = captureDownloads()
      mockReadAttachmentMeta.mockResolvedValue({
        status: 'error',
        error: { kind: 'NotFound', message: 'attachment 01GONE' },
      })

      await openAttachmentLink('01GONE')

      expect(downloads).toEqual([])
      expect(mockNotifyError).toHaveBeenCalledWith(t('attachments.loadFailed'))
    })
  })

  describe('saveExportZip', () => {
    const attachments = [{ attachment_id: '01A', path: 'assets/01A/a.png' }]

    it('hands the backend the notes and the attachments it adds, and answers the saved name', async () => {
      mockSaveExportZip.mockResolvedValueOnce({ status: 'ok', data: 'export (1).zip' })

      await expect(saveExportZip(new Blob(['PK']), attachments, 'export.zip')).resolves.toBe(
        'export (1).zip',
      )

      expect(mockSaveExportZip).toHaveBeenCalledExactlyOnceWith(
        'export.zip',
        btoa('PK'),
        attachments,
      )
    })

    it('rejects with what the backend refused', async () => {
      const full = { kind: 'storage_full', message: 'The disk is full' }
      mockSaveExportZip.mockResolvedValueOnce({ status: 'error', error: full })
      await expect(saveExportZip(new Blob(['PK']), attachments, 'export.zip')).rejects.toBe(full)
    })
  })

  describe('saveBlob', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      vi.useRealTimers()
      mockSaveToDownloads.mockReset()
      mockNotifySuccess.mockReset()
      __resetPlatformCacheForTests()
    })

    function onMac(): void {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
      __resetPlatformCacheForTests()
    }

    function onAndroid(): void {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
      )
      __resetPlatformCacheForTests()
    }

    it('clicks a temporary anchor while attached, detaches it, and revokes the URL a tick later', async () => {
      vi.useFakeTimers()
      const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:agaric/x')
      const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      // The anchor is detached again after the click, so `attached` is read inside it.
      const clicks: { tag: string; href: string; download: string; attached: boolean }[] = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        clicks.push({
          tag: this.tagName,
          href: this.getAttribute('href') ?? '',
          download: this.getAttribute('download') ?? '',
          attached: document.body.contains(this),
        })
      })
      const blob = new Blob(['zip bytes'])

      await saveBlob(blob, 'agaric-export.zip')

      expect(createObjectURL).toHaveBeenCalledWith(blob)
      expect(clicks).toEqual([
        { tag: 'A', href: 'blob:agaric/x', download: 'agaric-export.zip', attached: true },
      ])
      expect(document.body.querySelector('a')).toBeNull()
      expect(revokeObjectURL).not.toHaveBeenCalled()
      vi.runAllTimers()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:agaric/x')
      expect(mockSaveToDownloads).not.toHaveBeenCalled()
    })

    // WKWebView cancels the anchor's download, so macOS saves through the backend.
    it('on macOS hands the bytes to the backend and clicks no anchor', async () => {
      onMac()
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      mockSaveToDownloads.mockResolvedValue({ status: 'ok', data: 'Notes.md' })

      await saveBlob(new Blob(['# Notes\n'], { type: 'text/markdown' }), 'Notes.md')

      expect(mockSaveToDownloads).toHaveBeenCalledWith('Notes.md', btoa('# Notes\n'))
      expect(click).not.toHaveBeenCalled()
      // The caller toasts on macOS; only Android's save says where the file went.
      expect(mockNotifySuccess).not.toHaveBeenCalled()
    })

    // The Android WebView handles no `blob:` download, and shows none of
    // its own, so the save says where the file went.
    it('on Android hands the bytes to the backend, clicks no anchor, and names the file as the OS saved it', async () => {
      onAndroid()
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      // The OS renames a file whose name is taken.
      mockSaveToDownloads.mockResolvedValue({ status: 'ok', data: 'Notes (1).md' })

      await saveBlob(new Blob(['# Notes\n'], { type: 'text/markdown' }), 'Notes.md')

      expect(mockSaveToDownloads).toHaveBeenCalledWith('Notes.md', btoa('# Notes\n'))
      expect(click).not.toHaveBeenCalled()
      expect(mockNotifySuccess).toHaveBeenCalledTimes(1)
      expect(mockNotifySuccess).toHaveBeenCalledWith(
        t('data.savedToDownloads', { fileName: 'Notes (1).md' }),
      )
    })

    it('on Android rejects and toasts no success when the backend could not save', async () => {
      onAndroid()
      const failure = { kind: 'Io', message: 'no space left' }
      mockSaveToDownloads.mockResolvedValue({ status: 'error', error: failure })

      await expect(saveBlob(new Blob(['x']), 'x.zip')).rejects.toBe(failure)
      expect(mockNotifySuccess).not.toHaveBeenCalled()
    })

    it('on Android a failed attachment save is toasted', async () => {
      onAndroid()
      mockReadAttachmentMeta.mockResolvedValue({
        status: 'ok',
        data: { filename: 'paper.docx', mime_type: 'application/msword' },
      })
      mockReadAttachment.mockResolvedValue(new Uint8Array([37, 80]))
      mockSaveToDownloads.mockResolvedValue({
        status: 'error',
        error: { kind: 'Io', message: 'no space left' },
      })

      await openAttachmentLink('01ATT')

      expect(mockSaveToDownloads).toHaveBeenCalledWith('paper.docx', btoa('%P'))
      expect(mockNotifyError).toHaveBeenCalledWith(t('attachments.loadFailed'))
      expect(mockNotifySuccess).not.toHaveBeenCalled()
      mockNotifyError.mockReset()
      mockReadAttachmentMeta.mockReset()
      mockReadAttachment.mockReset()
    })

    it('on macOS rejects when the backend could not save', async () => {
      onMac()
      const failure = { kind: 'Io', message: 'disk full' }
      mockSaveToDownloads.mockResolvedValue({ status: 'error', error: failure })

      await expect(saveBlob(new Blob(['x']), 'x.md')).rejects.toBe(failure)
    })

    it('on macOS a failed attachment save is toasted', async () => {
      onMac()
      mockReadAttachmentMeta.mockResolvedValue({
        status: 'ok',
        data: { filename: 'paper.pdf', mime_type: 'application/pdf' },
      })
      mockReadAttachment.mockResolvedValue(new Uint8Array([37, 80]))
      mockSaveToDownloads.mockResolvedValue({
        status: 'error',
        error: { kind: 'Io', message: 'disk full' },
      })

      await openAttachmentLink('01ATT')

      expect(mockSaveToDownloads).toHaveBeenCalledWith('paper.pdf', btoa('%P'))
      expect(mockNotifyError).toHaveBeenCalledWith(t('attachments.loadFailed'))
      mockNotifyError.mockReset()
      mockReadAttachmentMeta.mockReset()
      mockReadAttachment.mockReset()
    })
  })
})
