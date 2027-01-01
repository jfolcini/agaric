import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

vi.mock('@tauri-apps/api/core', async () => {
  const { ignoreUnsetOptions, strictInvokeFallback } = await import('@/__tests__/helpers/invoke')
  return {
    invoke: ignoreUnsetOptions(vi.fn(strictInvokeFallback)),
  }
})

// Rendering now reads raw bytes over IPC and wraps them in a
// blob URL. Mock the wrapper so each test controls the returned bytes.
//
// Both `ImageResizeToolbar` (rendered inside this component) and
// `AttachmentRenderer`'s own width-drag and caption persistence now call
// `commands.setProperty` from `@/lib/bindings`, so one spy covers
// both, wrapped in the `{status:'ok', data}` envelope `unwrap` expects.
const mockSetProperty = vi.fn().mockResolvedValue({})
const mockDeleteProperty = vi.fn().mockResolvedValue({})
// `readAttachment` moved to `@/lib/ipc-helpers` (the migration floor —
// the sanctioned raw-invoke seam). `vi.hoisted` so the `vi.mock` factory
// below (itself hoisted to the top of the file) can reference it.
const mockedReadAttachment = vi.hoisted(() => vi.fn())
const mockSaveToDownloads = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return {
    ...mod,
    readAttachment: mockedReadAttachment,
  }
})

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      saveToDownloads: mockSaveToDownloads,
      setProperty: (...args: unknown[]) =>
        mockSetProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      deleteProperty: (...args: unknown[]) =>
        mockDeleteProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { AttachmentRenderer } from '@/components/attachments/AttachmentRenderer'
import { _resetAttachmentObjectUrlsForTest } from '@/lib/attachment-object-urls'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { leaveUnsavedField } from '@/lib/unsaved-field'

let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))
afterEach(() => {
  touch = false
})

const mockedSetProperty = mockSetProperty

function makeAttachment(
  overrides: Partial<{
    id: string
    filename: string
    fs_path: string
    mime_type: string
    size_bytes: number
  }> = {},
) {
  return {
    id: 'att-1',
    filename: 'photo.png',
    fs_path: 'attachments/att-1',
    mime_type: 'image/png',
    size_bytes: 1024,
    ...overrides,
  }
}

/**
 * Controllable IntersectionObserver mock.
 *
 * The shared test-setup.ts stub is a no-op that never reports intersection.
 * AttachmentImage now viewport-gates its IPC byte read, so images would
 * never load under the no-op stub. Default `autoEnter = true` reports
 * intersection synchronously on observe() (existing tests behave as
 * before); the viewport-gate tests flip it off and call `enterAll()`.
 */
type IOCallback = (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = []
  static autoEnter = true
  callback: IOCallback
  rootMargin: string
  observed = new Set<Element>()

  constructor(callback: IOCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.rootMargin = typeof options?.rootMargin === 'string' ? options.rootMargin : '0px'
    MockIntersectionObserver.instances.push(this)
  }

  observe(el: Element): void {
    this.observed.add(el)
    if (MockIntersectionObserver.autoEnter) this.fireFor([el])
  }
  unobserve(el: Element): void {
    this.observed.delete(el)
  }
  disconnect(): void {
    this.observed.clear()
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  fireFor(targets: Element[]): void {
    const entries = targets.map(
      (target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry,
    )
    this.callback(entries, this as unknown as IntersectionObserver)
  }

  /** Report `isIntersecting: true` for every observed element. */
  enterAll(): void {
    this.fireFor(Array.from(this.observed))
  }
}

const baseProps = {
  blockId: 'B1',
  imageWidth: '100',
  imageAlignment: 'center' as const,
  imageCaption: '',
  onImageWidthChange: vi.fn(),
  onImageAlignmentChange: vi.fn(),
  onImageCaptionChange: vi.fn(),
  onLightboxOpen: vi.fn(),
  onImageUrlChange: vi.fn(),
  onPdfOpen: vi.fn(),
}

describe('AttachmentRenderer', () => {
  let createSpy: ReturnType<typeof vi.spyOn>
  let revokeSpy: ReturnType<typeof vi.spyOn>
  let urlCounter: number

  beforeEach(() => {
    vi.clearAllMocks()
    _resetAttachmentObjectUrlsForTest()
    urlCounter = 0
    createSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:mock/${++urlCounter}`)
    revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    mockedReadAttachment.mockResolvedValue(new Uint8Array([137, 80, 78, 71]))
    // The image byte read is viewport-gated. Auto-report
    // intersection so the pre-existing tests see images load immediately.
    MockIntersectionObserver.instances = []
    MockIntersectionObserver.autoEnter = true
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    createSpy.mockRestore()
    revokeSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('returns null when attachments array is empty', () => {
    const { container } = render(<AttachmentRenderer {...baseProps} attachments={[]} />)
    expect(container.querySelector('[data-testid="attachment-section"]')).not.toBeInTheDocument()
  })

  it('renders an image from bytes returned by read_attachment', async () => {
    const { container } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} imageWidth="50" />,
    )

    // Loading state first, then the image after the bytes resolve.
    const img = await screen.findByRole('img')
    expect(img).toBeInTheDocument()
    expect(img.getAttribute('alt')).toBe('photo.png')
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    expect(mockedReadAttachment).toHaveBeenCalledWith('att-1')
    expect(createSpy).toHaveBeenCalledTimes(1)

    const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]') as HTMLElement
    expect(wrapper.style.maxWidth).toBe('50%')
  })

  it('shows a remounted image at once, before the viewport gate, without reading again', async () => {
    const { unmount } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    unmount()
    expect(revokeSpy).not.toHaveBeenCalled()

    MockIntersectionObserver.autoEnter = false
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:mock/1')
    expect(screen.queryByTestId('attachment-image-loading')).not.toBeInTheDocument()
    expect(mockedReadAttachment).toHaveBeenCalledTimes(1)
  })

  it('shows the new attachment’s own URL when the attachment id changes', async () => {
    const { rerender } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment({ id: 'att-1' })]} />,
    )
    await screen.findByRole('img')
    expect(createSpy).toHaveBeenCalledTimes(1)

    rerender(<AttachmentRenderer {...baseProps} attachments={[makeAttachment({ id: 'att-2' })]} />)
    await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toBe('blob:mock/2'))
    expect(mockedReadAttachment).toHaveBeenCalledWith('att-2')
    expect(createSpy).toHaveBeenCalledTimes(2)
  })

  it('shows an error state when reading bytes fails', async () => {
    mockedReadAttachment.mockRejectedValueOnce(new Error('boom'))
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    expect(await screen.findByTestId('attachment-image-error')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('offers the file for download when its bytes are no image the webview can draw', async () => {
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    fireEvent.error(await screen.findByRole('img'))
    expect(screen.getByTestId('attachment-image-error')).toHaveTextContent(
      t('attachment.imageLoadFailed'),
    )
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /photo\.png/ })).toBeInTheDocument()
  })

  it('keeps the place of a picture seen before while its bytes are read', async () => {
    const { unmount } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment({ id: 'seen' })]} />,
    )
    const picture = await screen.findByRole('img')
    Object.defineProperties(picture, {
      naturalWidth: { value: 640 },
      naturalHeight: { value: 480 },
    })
    fireEvent.load(picture)
    unmount()

    _resetAttachmentObjectUrlsForTest()
    MockIntersectionObserver.autoEnter = false
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment({ id: 'seen' })]} />)
    const place = decodeURIComponent(screen.getByRole('img').getAttribute('src') ?? '')
    expect(place).toContain('width="640" height="480"')
    expect(screen.getByRole('button', { name: /full/i })).toBeDisabled()

    act(() => {
      for (const observer of MockIntersectionObserver.instances) observer.enterAll()
    })
    await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toMatch(/^blob:/))
  })

  it('puts a file on a line of its own under the pictures, at the start whatever their alignment', () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="right"
        attachments={[
          makeAttachment({ id: 'pdf', filename: 'a.pdf', mime_type: 'application/pdf' }),
          makeAttachment(),
        ]}
      />,
    )
    const [pictures, files] = Array.from(screen.getByTestId('attachment-section').children)
    expect(pictures).toHaveClass('justify-end')
    expect(files).toHaveTextContent('a.pdf')
    expect(files?.className).not.toMatch(/justify-/)
  })

  it('shows the image resize toolbar on the hovered picture of two alone, then on the focused one again', async () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[makeAttachment({ id: 'A' }), makeAttachment({ id: 'B' })]}
      />,
    )
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2))
    const [first, second] = screen.getAllByTestId('image-resize-wrapper') as [
      HTMLElement,
      HTMLElement,
    ]
    // The first keeps the focus it got back from the viewer.
    act(() => first.focus())
    fireEvent.pointerEnter(second, { pointerType: 'mouse' })
    expect(screen.getAllByTestId('image-resize-toolbar')).toEqual([
      within(second).getByTestId('image-resize-toolbar'),
    ])
    fireEvent.pointerLeave(second, { pointerType: 'mouse' })
    expect(screen.getAllByTestId('image-resize-toolbar')).toEqual([
      within(first).getByTestId('image-resize-toolbar'),
    ])
  })

  // ---- #218: resize-hint badge ----

  it('renders a faint resize-hint badge on images (discoverability cue)', async () => {
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    await screen.findByRole('img')
    const hint = screen.getByTestId('image-resize-hint')
    expect(hint).toBeInTheDocument()
    // Decorative cue: hidden from the a11y tree (the focusable group + toolbar
    // carry the real semantics) and never intercepts the image/lightbox click.
    expect(hint.getAttribute('aria-hidden')).toBe('true')
    expect(hint.className).toContain('pointer-events-none')
  })

  it('hides the resize-hint badge once the resize toolbar is open', async () => {
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    await screen.findByRole('img')
    expect(screen.getByTestId('image-resize-hint')).toBeInTheDocument()
    fireEvent.pointerEnter(screen.getByTestId('image-resize-wrapper'), { pointerType: 'mouse' })
    // The toolbar already communicates resizability — no redundant badge.
    expect(screen.getByTestId('image-resize-toolbar')).toBeInTheDocument()
    expect(screen.queryByTestId('image-resize-hint')).not.toBeInTheDocument()
  })

  it.each([
    ['touch', 0],
    ['mouse', 1],
  ])(
    'a %s pointer over a picture opens %i toolbar, gone once it leaves',
    async (pointerType, open) => {
      render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
      await screen.findByRole('img')
      const wrapper = screen.getByTestId('image-resize-wrapper')
      fireEvent.pointerEnter(wrapper, { pointerType })
      expect(screen.queryAllByTestId('image-resize-toolbar')).toHaveLength(open)
      fireEvent.pointerLeave(wrapper, { pointerType })
      expect(screen.queryAllByTestId('image-resize-toolbar')).toHaveLength(0)
    },
  )

  it('on touch its arrows open and close the toolbar', async () => {
    touch = true
    const { container } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const arrows = screen.getByRole('button', { name: t('attachment.toggleResizeToolbar') })
    expect(arrows).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('image-resize-hint')).not.toBeInTheDocument()
    // The focus a tap brings comes before its click, which would then close what it opened.
    fireEvent.focus(arrows)
    expect(screen.queryByTestId('image-resize-toolbar')).not.toBeInTheDocument()
    fireEvent.click(arrows)
    expect(screen.getByTestId('image-resize-toolbar')).toBeInTheDocument()
    expect(arrows).toHaveAttribute('aria-expanded', 'true')
    expect(await axe(container)).toHaveNoViolations()
    fireEvent.click(arrows)
    expect(screen.queryByTestId('image-resize-toolbar')).not.toBeInTheDocument()
  })

  it('does not render a resize-hint badge for non-image attachments', () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({
            id: 'att-pdf',
            filename: 'document.pdf',
            mime_type: 'application/pdf',
            size_bytes: 2048,
          }),
        ]}
      />,
    )
    expect(screen.queryByTestId('image-resize-hint')).not.toBeInTheDocument()
  })

  it('image click opens the lightbox at that image, whose blob URL was reported', async () => {
    const onLightboxOpen = vi.fn()
    const onImageUrlChange = vi.fn()
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[makeAttachment()]}
        onLightboxOpen={onLightboxOpen}
        onImageUrlChange={onImageUrlChange}
      />,
    )
    const img = await screen.findByRole('img')
    expect(img.closest('button')).toHaveClass('focus-ring-visible')
    // Reported by an effect, which can run after the picture shows.
    await waitFor(() =>
      expect(onImageUrlChange.mock.calls).toEqual([['att-1', img.getAttribute('src')]]),
    )
    fireEvent.click(img)
    expect(onLightboxOpen.mock.calls).toEqual([['att-1']])
  })

  it('caps inline image height at min(400px, 60vh) with auto width (#212 item 1)', async () => {
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    const img = await screen.findByRole('img')
    // jsdom's CSSOM drops the CSS `min()` function from computed style, so assert
    // against the raw inline style attribute instead of toHaveStyle().
    const style = img.getAttribute('style') ?? ''
    expect(style).toContain('max-height: min(400px, 60vh)')
    expect(style).toContain('width: auto')
    expect(style).toContain('max-width: 100%')
  })

  it('renders non-image attachments as file chips (no IPC read)', () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({
            id: 'att-pdf',
            filename: 'document.pdf',
            mime_type: 'application/pdf',
            size_bytes: 2048,
          }),
        ]}
      />,
    )
    expect(screen.getByText('document.pdf')).toBeInTheDocument()
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open file document.pdf' })).toBeInTheDocument()
    // Non-image chips don't eagerly read bytes — only on click.
    expect(mockedReadAttachment).not.toHaveBeenCalled()
  })

  it('PDF chip click reads bytes and opens the viewer with a blob URL', async () => {
    const onPdfOpen = vi.fn()
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({
            id: 'att-pdf',
            filename: 'report.pdf',
            mime_type: 'application/pdf',
            size_bytes: 4096,
          }),
        ]}
        onPdfOpen={onPdfOpen}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open file report.pdf' }))
    await waitFor(() => expect(onPdfOpen).toHaveBeenCalled())
    expect(mockedReadAttachment).toHaveBeenCalledWith('att-pdf')
    // The attachment id is forwarded so the viewer can persist an
    // annotated copy and delete the original on save.
    expect(onPdfOpen).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), 'report.pdf', 'att-pdf')
  })

  it('non-PDF file chip click reads the bytes over IPC (download), not openUrl', async () => {
    // fs_path is backend-relative now, so the chip downloads the bytes via a
    // blob instead of trying to open a relative path externally.
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({
            id: 'att-zip',
            filename: 'bundle.zip',
            fs_path: 'attachments/att-zip',
            mime_type: 'application/zip',
            size_bytes: 4096,
          }),
        ]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open file bundle.zip' }))
    await waitFor(() => expect(mockedReadAttachment).toHaveBeenCalledWith('att-zip'))
    // A blob URL is created from the bytes to drive the download.
    expect(createSpy).toHaveBeenCalled()
  })

  // The blob object URL must be revoked on a LATER tick, not on the
  // synchronous line after `anchor.click()`. On WebKitGTK / WKWebView the
  // download can start asynchronously, so a synchronous revoke races (and can
  // abort) it. Assert the revoke is deferred: pending after the download runs,
  // fired only once the timer queue drains.
  it('defers the object-URL revoke to a later tick so async downloads are not aborted (#2275)', async () => {
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    vi.useFakeTimers()
    try {
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[
            makeAttachment({
              id: 'att-defer',
              filename: 'file.bin',
              fs_path: 'attachments/att-defer',
              mime_type: 'application/octet-stream',
              size_bytes: 3,
            }),
          ]}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Open file file.bin' }))
      // Flush the readAttachment promise + triggerDownload's synchronous work
      // (blob URL create + anchor click) WITHOUT draining the timer queue.
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(createSpy).toHaveBeenCalled()
      // The revoke is scheduled (setTimeout), not yet executed.
      expect(revokeSpy).not.toHaveBeenCalled()
      // Draining the timer queue fires the deferred revoke.
      await act(async () => {
        await vi.runAllTimersAsync()
      })
      expect(revokeSpy).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  // macOS saves through the backend, and a save it refuses is not silent.
  describe('on macOS, a save the backend refuses', () => {
    let platform: { mockRestore: () => void }
    beforeEach(() => {
      platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
      __resetPlatformCacheForTests()
      mockSaveToDownloads.mockResolvedValue({
        status: 'error',
        error: { kind: 'Io', message: 'disk full' },
      })
    })
    afterEach(() => {
      platform.mockRestore()
      __resetPlatformCacheForTests()
      mockSaveToDownloads.mockReset()
    })

    it('is toasted from the file chip', async () => {
      mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[
            makeAttachment({
              id: 'att-zip',
              filename: 'bundle.zip',
              mime_type: 'application/zip',
            }),
          ]}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Open file bundle.zip' }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('attachments.loadFailed'))
      })
      expect(mockSaveToDownloads).toHaveBeenCalledWith('bundle.zip', 'AQID')
    })

    it('is toasted from the Markdown preview’s download button', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode('# T\n'))
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[
            makeAttachment({ id: 'att-md', filename: 'notes.md', mime_type: 'text/markdown' }),
          ]}
        />,
      )
      await screen.findByTestId('markdown-attachment-body')

      fireEvent.click(screen.getByRole('button', { name: /Download notes\.md/ }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('attachments.loadFailed'))
      })
      expect(mockSaveToDownloads).toHaveBeenCalledWith('notes.md', btoa('# T\n'))
    })
  })

  // ---- #1451: inline rich-text preview for .md / text attachments ----

  describe('markdown / text attachment inline preview (#1451)', () => {
    const MD_SOURCE = '# Title\n\nSome **bold** text\n\n- one\n- two\n'

    function mdAttachment(overrides = {}) {
      return makeAttachment({
        id: 'att-md',
        filename: 'notes.md',
        fs_path: 'attachments/att-md',
        mime_type: 'text/markdown',
        size_bytes: MD_SOURCE.length,
        ...overrides,
      })
    }

    it('renders parsed markdown inline via renderRichContent (heading/bold/list)', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(MD_SOURCE))
      render(<AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />)

      // Lazy byte read fires once the viewport gate enters.
      await waitFor(() => expect(mockedReadAttachment).toHaveBeenCalledWith('att-md'))

      const body = await screen.findByTestId('markdown-attachment-body')
      // Heading is rendered as a real heading element (rich render, not raw md).
      const heading = await within(body).findByRole('heading', { name: 'Title' })
      expect(heading).toBeInTheDocument()
      // Bold + list items surface as formatted text (no leading "#"/"-").
      expect(within(body).getByText('bold')).toBeInTheDocument()
      expect(within(body).getByText('one')).toBeInTheDocument()
      expect(within(body).getByText('two')).toBeInTheDocument()
      // The raw markdown source is not shown verbatim.
      expect(body.textContent).not.toContain('# Title')
    })

    it('keeps the paragraphs of a preview apart, and jumps to its own headings', async () => {
      const user = userEvent.setup()
      const scrollIntoView = vi
        .spyOn(Element.prototype, 'scrollIntoView')
        .mockImplementation(() => {})
      onTestFinished(() => scrollIntoView.mockRestore())
      mockedReadAttachment.mockResolvedValue(
        new TextEncoder().encode('[Next](#next)\n\nFirst.\n\n## Next'),
      )
      render(<AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />)

      const body = await screen.findByTestId('markdown-attachment-body')
      await within(body).findByText('First.')
      expect(Array.from(body.querySelectorAll('p'), (p) => p.textContent)).toEqual([
        'Next',
        'First.',
      ])
      await user.click(within(body).getByRole('link', { name: 'Next' }))
      expect(scrollIntoView.mock.contexts).toEqual([within(body).getByRole('heading')])
    })

    it('detects markdown by .md extension even with a generic mime type', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(MD_SOURCE))
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[mdAttachment({ mime_type: 'application/octet-stream' })]}
        />,
      )
      const card = await screen.findByTestId('markdown-attachment')
      expect(
        within(card)
          .getAllByRole('button')
          .map((button) => button.classList.contains('focus-ring-visible')),
      ).toEqual([true, true])
      await waitFor(() => expect(mockedReadAttachment).toHaveBeenCalledWith('att-md'))
    })

    it('renders text/plain attachments inline too', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode('plain text body'))
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[mdAttachment({ filename: 'log.txt', mime_type: 'text/plain' })]}
        />,
      )
      const body = await screen.findByTestId('markdown-attachment-body')
      await waitFor(() => expect(body.textContent).toContain('plain text body'))
    })

    it('collapse/expand toggle hides and shows the preview body', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(MD_SOURCE))
      render(<AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />)
      await screen.findByTestId('markdown-attachment-body')

      const toggle = screen.getByRole('button', { name: /Collapse preview of notes\.md/ })
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(toggle)
      expect(screen.queryByTestId('markdown-attachment-body')).not.toBeInTheDocument()
      // Re-expandable.
      fireEvent.click(screen.getByRole('button', { name: /Expand preview of notes\.md/ }))
      expect(await screen.findByTestId('markdown-attachment-body')).toBeInTheDocument()
    })

    it('download affordance reads the bytes and triggers a blob download', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(MD_SOURCE))
      render(<AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />)
      await screen.findByTestId('markdown-attachment-body')
      mockedReadAttachment.mockClear()

      fireEvent.click(screen.getByRole('button', { name: /Download notes\.md/ }))
      await waitFor(() => expect(mockedReadAttachment).toHaveBeenCalledWith('att-md'))
      expect(createSpy).toHaveBeenCalled()
    })

    it('truncates very large previews and shows a download hint', async () => {
      const big = `# Big\n\n${'x'.repeat(300 * 1024)}`
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(big))
      render(
        <AttachmentRenderer
          {...baseProps}
          attachments={[mdAttachment({ size_bytes: big.length })]}
        />,
      )
      expect(await screen.findByTestId('markdown-attachment-truncated')).toBeInTheDocument()
    })

    it('falls back to a file chip when the byte read fails', async () => {
      mockedReadAttachment.mockRejectedValueOnce(new Error('boom'))
      render(<AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />)
      // Chip fallback exposes the generic open-file affordance.
      expect(await screen.findByRole('button', { name: 'Open file notes.md' })).toBeInTheDocument()
      expect(screen.queryByTestId('markdown-attachment-body')).not.toBeInTheDocument()
    })

    it('has no a11y violations for a rendered markdown preview', async () => {
      mockedReadAttachment.mockResolvedValue(new TextEncoder().encode(MD_SOURCE))
      const { container } = render(
        <AttachmentRenderer {...baseProps} attachments={[mdAttachment()]} />,
      )
      await screen.findByTestId('markdown-attachment-body')
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('audio attachments (#5364)', () => {
    const audio = () =>
      makeAttachment({
        id: 'att-audio',
        filename: 'voice-note.webm',
        fs_path: 'attachments/att-audio',
        mime_type: 'audio/webm',
      })

    async function findPlayer(container: HTMLElement): Promise<HTMLAudioElement> {
      await waitFor(() => expect(container.querySelector('audio')).not.toBeNull())
      return container.querySelector('audio') as HTMLAudioElement
    }

    it('plays inline from the attachment bytes, named after the file', async () => {
      const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)

      const player = await findPlayer(container)
      // The app draws the controls, so they look the same in every webview.
      expect(player).not.toHaveAttribute('controls')
      expect(
        screen.getByRole('button', {
          name: t('attachment.playFile', { filename: 'voice-note.webm' }),
        }),
      ).toBeEnabled()
      // WebKitGTK reads an Ogg note's duration wrong under `metadata`.
      expect(player).toHaveAttribute('preload', 'auto')
      expect(player.getAttribute('src')).toBe('blob:mock/1')
      expect(player).toHaveAttribute(
        'aria-label',
        t('attachment.audioLabel', { filename: 'voice-note.webm' }),
      )
      expect(mockedReadAttachment).toHaveBeenCalledWith('att-audio')
      const blob = createSpy.mock.calls[0]?.[0] as Blob | undefined
      expect(blob?.type).toBe('audio/webm')
    })

    it('revokes the blob URL on unmount', async () => {
      const { container, unmount } = render(
        <AttachmentRenderer {...baseProps} attachments={[audio()]} />,
      )
      await findPlayer(container)
      expect(revokeSpy).not.toHaveBeenCalled()

      unmount()
      expect(revokeSpy).toHaveBeenCalledWith('blob:mock/1')
    })

    it('does not read the bytes before the player nears the viewport', () => {
      MockIntersectionObserver.autoEnter = false
      render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)

      expect(screen.getByTestId('attachment-audio-loading')).toBeInTheDocument()
      expect(mockedReadAttachment).not.toHaveBeenCalled()
    })

    it('falls back to the download chip when the bytes cannot be read', async () => {
      mockedReadAttachment.mockRejectedValueOnce(new Error('boom'))
      const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)

      expect(
        await screen.findByRole('button', {
          name: t('attachment.openFile', { filename: 'voice-note.webm' }),
        }),
      ).toHaveClass('focus-ring-visible')
      expect(container.querySelector('audio')).toBeNull()
    })

    it('keeps touches on the player from reaching the block row', async () => {
      const rowTouch = vi.fn()
      const { container } = render(
        <div onTouchStart={rowTouch} onTouchMove={rowTouch} onTouchEnd={rowTouch}>
          <AttachmentRenderer {...baseProps} attachments={[audio()]} />
        </div>,
      )
      const player = await findPlayer(container)

      fireEvent.touchStart(player)
      fireEvent.touchMove(player)
      fireEvent.touchEnd(player)

      expect(rowTouch).not.toHaveBeenCalled()
    })

    /**
     * jsdom has no media stack: stands in for the element's `duration`, and
     * records every `currentTime` the player sets.
     */
    function fakeMedia(player: HTMLAudioElement, duration: number) {
      const media = { duration, seeks: [] as number[], currentTime: 0 }
      Object.defineProperty(player, 'duration', { get: () => media.duration })
      Object.defineProperty(player, 'currentTime', {
        get: () => media.currentTime,
        set: (time: number) => {
          media.seeks.push(time)
          media.currentTime = time
        },
      })
      return media
    }

    it('finds the length of a note whose header has none, then goes back to the start', async () => {
      const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)
      const player = await findPlayer(container)
      const media = fakeMedia(player, Infinity)

      fireEvent(player, new Event('loadedmetadata'))
      expect(media.seeks).toEqual([Number.MAX_SAFE_INTEGER])
      fireEvent(player, new Event('durationchange'))
      expect(media.seeks).toEqual([Number.MAX_SAFE_INTEGER])

      media.duration = 3.2
      fireEvent(player, new Event('durationchange'))
      expect(media.seeks).toEqual([Number.MAX_SAFE_INTEGER, 0])

      // A later length update, while the note plays, leaves the playhead alone.
      media.currentTime = 1.5
      fireEvent(player, new Event('durationchange'))
      expect(media.seeks).toEqual([Number.MAX_SAFE_INTEGER, 0])
    })

    it('does not seek a note whose length is known', async () => {
      const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)
      const player = await findPlayer(container)
      const media = fakeMedia(player, 3.2)

      fireEvent(player, new Event('loadedmetadata'))
      expect(media.seeks).toEqual([])
    })

    it('stops waiting for the length once the player unmounts', async () => {
      const { container, unmount } = render(
        <AttachmentRenderer {...baseProps} attachments={[audio()]} />,
      )
      const player = await findPlayer(container)
      const media = fakeMedia(player, Infinity)
      fireEvent(player, new Event('loadedmetadata'))

      unmount()
      media.duration = 3.2
      fireEvent(player, new Event('durationchange'))
      fireEvent(player, new Event('loadedmetadata'))
      expect(media.seeks).toEqual([Number.MAX_SAFE_INTEGER])
    })

    it('has no a11y violations with a loaded player', async () => {
      const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)
      await findPlayer(container)
      expect(await axe(container)).toHaveNoViolations()
    })

    it('falls back to the download chip, and warns, when the player cannot play the file', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      try {
        const { container } = render(<AttachmentRenderer {...baseProps} attachments={[audio()]} />)
        const player = await findPlayer(container)

        fireEvent.error(player)
        const mediaError = player.error

        expect(
          await screen.findByRole('button', {
            name: t('attachment.openFile', { filename: 'voice-note.webm' }),
          }),
        ).toBeInTheDocument()
        expect(container.querySelector('audio')).toBeNull()
        expect(warn).toHaveBeenCalledWith(
          'AttachmentAudio',
          'player cannot play the audio',
          { id: 'att-audio', mimeType: 'audio/webm' },
          mediaError,
        )
      } finally {
        warn.mockRestore()
      }
    })
  })

  describe('recording layout (#5364)', () => {
    const files = {
      audio: makeAttachment({ id: 'att-rec', filename: 'rec.ogg', mime_type: 'audio/ogg' }),
      summary: makeAttachment({
        id: 'att-sum',
        filename: 'rec.summary.md',
        mime_type: 'text/markdown',
      }),
      transcript: makeAttachment({
        id: 'att-tr',
        filename: 'rec.transcript.md',
        mime_type: 'text/markdown',
      }),
      other: makeAttachment({
        id: 'att-pdf',
        filename: 'slides.pdf',
        mime_type: 'application/pdf',
      }),
    }
    type Part = keyof typeof files

    function partOf(element: Element): Part {
      const part = (Object.keys(files) as Part[]).find((key) =>
        element.outerHTML.includes(files[key].filename),
      )
      if (!part) throw new Error(`unrecognised attachment child: ${element.outerHTML}`)
      return part
    }

    /**
     * Which file each child of the attachment section shows, in order; the
     * recording card as the list of its sections.
     */
    function layoutOf(container: HTMLElement): Array<Part | Part[]> {
      const section = container.querySelector('[data-testid="attachment-section"]') as HTMLElement
      return Array.from(section.children).map((child) =>
        child.getAttribute('data-testid') === 'recording-card'
          ? Array.from(child.children, partOf)
          : partOf(child),
      )
    }

    it.each([
      { stored: ['audio'], layout: [['audio']] },
      { stored: ['other', 'audio'], layout: [['audio'], 'other'] },
      { stored: ['summary', 'audio'], layout: [['audio', 'summary']] },
      { stored: ['transcript', 'audio'], layout: [['audio', 'transcript']] },
      {
        stored: ['transcript', 'summary', 'audio'],
        layout: [['audio', 'summary', 'transcript']],
      },
      { stored: ['other', 'summary', 'audio'], layout: [['audio', 'summary'], 'other'] },
      { stored: ['other', 'transcript', 'audio'], layout: [['audio', 'transcript'], 'other'] },
      {
        stored: ['transcript', 'other', 'summary', 'audio'],
        layout: [['audio', 'summary', 'transcript'], 'other'],
      },
    ] as Array<{ stored: Part[]; layout: Array<Part | Part[]> }>)(
      'lays out $stored as $layout: one card of player, summary open and transcript closed, then the rest',
      async ({ stored, layout }) => {
        mockedReadAttachment.mockResolvedValue(new TextEncoder().encode('# Heard'))
        const { container } = render(
          <AttachmentRenderer {...baseProps} attachments={stored.map((part) => files[part])} />,
        )
        await waitFor(() => expect(container.querySelector('audio')).not.toBeNull())
        if (stored.includes('summary')) await screen.findByTestId('recording-summary-body')

        expect(layoutOf(container)).toEqual(layout)
        if (stored.includes('transcript')) {
          expect(screen.getByRole('button', { name: t('attachment.transcript') })).toHaveAttribute(
            'aria-expanded',
            'false',
          )
        }
        expect(await axe(container)).toHaveNoViolations()
      },
    )
  })

  it('has no a11y violations with file attachments', async () => {
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({
            id: 'att-pdf',
            filename: 'report.pdf',
            mime_type: 'application/pdf',
            size_bytes: 2048,
          }),
        ]}
      />,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with a rendered image', async () => {
    const { container } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('image-resize wrapper exposes aria-label, role=group, and tabindex', async () => {
    const { container } = render(
      <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]') as HTMLElement
    expect(wrapper.getAttribute('role')).toBe('group')
    expect(wrapper.getAttribute('aria-label')).toBe('photo.png')
    expect(wrapper.getAttribute('tabindex')).toBe('0')
  })

  // ---- #294 item 6: inline drag-to-resize ----

  /**
   * jsdom has no layout engine, so wire up the minimum the resize math reads:
   * the image row's content width (clientWidth, padding resolves to 0 without a
   * stylesheet) and pointer-capture no-ops on the handle.
   */
  function primeResize(handle: HTMLElement, container: HTMLElement, rowWidth: number): void {
    const row = container.querySelector('[data-testid="attachment-section"]')?.firstElementChild
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: rowWidth })
    ;(handle as unknown as { setPointerCapture: () => void }).setPointerCapture = vi.fn()
    ;(handle as unknown as { releasePointerCapture: () => void }).releasePointerCapture = vi.fn()
  }

  it('renders a pointer-only, aria-hidden resize handle on images (#294 item 6)', async () => {
    render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    expect(handle.getAttribute('aria-hidden')).toBe('true')
  })

  it('does not render a resize handle for non-image attachments', () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        attachments={[
          makeAttachment({ id: 'att-pdf', filename: 'doc.pdf', mime_type: 'application/pdf' }),
        ]}
      />,
    )
    expect(screen.queryByTestId('image-resize-handle')).not.toBeInTheDocument()
  })

  it('left-aligned: the right handle tracks the right edge (x=100 of 200 → 50%)', async () => {
    const onImageWidthChange = vi.fn()
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="left"
        imageWidth="100"
        onImageWidthChange={onImageWidthChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    primeResize(handle, container, 200)

    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 1 })
    expect(screen.getByTestId('image-resize-live')).toHaveTextContent('50%')

    fireEvent.pointerUp(handle, { clientX: 100, pointerId: 1 })
    expect(onImageWidthChange).toHaveBeenCalledWith('50')
    expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_width', {
      value_text: '50',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    // Live readout is gone once the drag ends.
    expect(screen.queryByTestId('image-resize-live')).not.toBeInTheDocument()
  })

  it('center-aligned (default): width grows symmetrically (x=150 of 200 → 50%)', async () => {
    const onImageWidthChange = vi.fn()
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="center"
        imageWidth="100"
        onImageWidthChange={onImageWidthChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    primeResize(handle, container, 200)

    // Centre is at x=100; the right edge at x=150 means a 50px half-width → 50%.
    fireEvent.pointerDown(handle, { clientX: 150, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 150, pointerId: 1 })
    expect(screen.getByTestId('image-resize-live')).toHaveTextContent('50%')
    fireEvent.pointerUp(handle, { clientX: 150, pointerId: 1 })
    expect(onImageWidthChange).toHaveBeenCalledWith('50')
  })

  it('right-aligned: the handle moves to the left edge (x=50 of 200 → 75%)', async () => {
    const onImageWidthChange = vi.fn()
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="right"
        imageWidth="100"
        onImageWidthChange={onImageWidthChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    // Right alignment places the handle on the left corner.
    expect(handle.className).toContain('left-1')
    primeResize(handle, container, 200)

    // Right edge pinned at x=200; left edge at x=50 → 150px width → 75%.
    fireEvent.pointerDown(handle, { clientX: 50, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientX: 50, pointerId: 1 })
    expect(onImageWidthChange).toHaveBeenCalledWith('75')
  })

  it('snaps a near-edge drag to the closest preset (70% → 75%)', async () => {
    const onImageWidthChange = vi.fn()
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="left"
        imageWidth="100"
        onImageWidthChange={onImageWidthChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    primeResize(handle, container, 200)

    fireEvent.pointerDown(handle, { clientX: 140, pointerId: 1 }) // 70%
    fireEvent.pointerUp(handle, { clientX: 140, pointerId: 1 })
    expect(onImageWidthChange).toHaveBeenCalledWith('75')
  })

  it('does not persist when the drag snaps back to the current width', async () => {
    const onImageWidthChange = vi.fn()
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="left"
        imageWidth="50"
        onImageWidthChange={onImageWidthChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    primeResize(handle, container, 200)

    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 }) // 50% — unchanged
    fireEvent.pointerUp(handle, { clientX: 100, pointerId: 1 })
    expect(onImageWidthChange).not.toHaveBeenCalled()
    expect(mockedSetProperty).not.toHaveBeenCalled()
  })

  it.each([
    ['Escape', () => void fireEvent.keyDown(document.body, { key: 'Escape' })],
    [
      'a touch the system takes away',
      () => void fireEvent.pointerCancel(screen.getByTestId('image-resize-handle')),
    ],
  ])('%s gives a drag up: the width stays, and nothing is saved', async (_how, giveUp) => {
    const { container } = render(
      <AttachmentRenderer {...baseProps} imageWidth="100" attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const handle = screen.getByTestId('image-resize-handle')
    primeResize(handle, container, 200)
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    onTestFinished(() => document.removeEventListener('keydown', heard))

    fireEvent.pointerDown(handle, { clientX: 150, pointerId: 1 })
    expect(screen.getByTestId('image-resize-live')).toBeInTheDocument()
    giveUp()
    expect(screen.queryByTestId('image-resize-live')).toBeNull()
    fireEvent.pointerUp(handle, { clientX: 150, pointerId: 1 })
    expect(mockedSetProperty).not.toHaveBeenCalled()
    // The block's own Escape, which leaves the editor, does not hear this one.
    expect(heard).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(heard).toHaveBeenCalledOnce()
  })

  // ---- #212 item 3: captions / alt-text ----

  it('uses the filename as alt when there is no caption', async () => {
    render(<AttachmentRenderer {...baseProps} imageCaption="" attachments={[makeAttachment()]} />)
    const img = await screen.findByRole('img')
    expect(img.getAttribute('alt')).toBe('photo.png')
  })

  it('renders the caption as a low-chrome input and uses it as the image alt (#212 item 3)', async () => {
    render(
      <AttachmentRenderer
        {...baseProps}
        imageCaption="A red bicycle"
        attachments={[makeAttachment()]}
      />,
    )
    const img = await screen.findByRole('img')
    // Caption doubles as alt text (filename fallback only when empty).
    expect(img.getAttribute('alt')).toBe('A red bicycle')

    const caption = screen.getByTestId('image-caption-input') as HTMLInputElement
    expect(caption.value).toBe('A red bicycle')
    expect(caption.getAttribute('placeholder')).toBe('Add a caption…')
  })

  it('rings the caption input on keyboard focus, as every field does (#7155)', async () => {
    render(<AttachmentRenderer {...baseProps} imageCaption="" attachments={[makeAttachment()]} />)
    await screen.findByRole('img')
    const caption = screen.getByTestId('image-caption-input')
    expect(caption).toHaveClass('focus-ring-visible')
    expect(caption.className).not.toMatch(/outline-none/)
  })

  it('persists image_caption on blur and reports the change to the parent', async () => {
    const onImageCaptionChange = vi.fn()
    render(
      <AttachmentRenderer
        {...baseProps}
        imageCaption=""
        onImageCaptionChange={onImageCaptionChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const caption = screen.getByTestId('image-caption-input') as HTMLInputElement

    fireEvent.change(caption, { target: { value: 'Sunset over the bay' } })
    expect(caption.value).toBe('Sunset over the bay')
    fireEvent.blur(caption)

    expect(onImageCaptionChange).toHaveBeenCalledWith('Sunset over the bay')
    expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_caption', {
      value_text: 'Sunset over the bay',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
  })

  it('Escape in the caption brings the stored one back and leaves the field', async () => {
    const user = userEvent.setup()
    render(
      <AttachmentRenderer {...baseProps} imageCaption="Sunset" attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const caption = screen.getByTestId('image-caption-input')
    await user.click(caption)
    await user.type(caption, ' over the bay{Escape}')
    expect(caption).not.toHaveFocus()
    expect(caption).toHaveValue('Sunset')
    expect(mockedSetProperty).not.toHaveBeenCalled()
  })

  it('leaves the app its own keys in the caption, and is saved when one leaves the page', async () => {
    render(<AttachmentRenderer {...baseProps} imageCaption="" attachments={[makeAttachment()]} />)
    await screen.findByRole('img')
    const caption = screen.getByTestId('image-caption-input')
    await userEvent.setup().type(caption, 'Sunset')
    expect(keyReachesWindow(caption, { key: 'q' })).toBe(false)
    expect(keyReachesWindow(caption, CTRL_Q)).toBe(true)
    expect(mockedSetProperty).not.toHaveBeenCalled()

    act(leaveUnsavedField)
    await waitFor(() =>
      expect(mockedSetProperty).toHaveBeenCalledWith(
        'B1',
        'image_caption',
        expect.objectContaining({ value_text: 'Sunset' }),
      ),
    )
  })

  it('does not persist the caption when it is unchanged on blur', async () => {
    render(
      <AttachmentRenderer {...baseProps} imageCaption="kept" attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const caption = screen.getByTestId('image-caption-input') as HTMLInputElement
    fireEvent.blur(caption)
    expect(mockedSetProperty).not.toHaveBeenCalled()
  })

  // ---- #2214: caption input must not clobber a stored caption with '' ----

  describe('caption race (#2214)', () => {
    it('populates the field when a caption resolves after the image mounts', async () => {
      // Image bytes win the race: the input mounts with the not-yet-loaded
      // (empty) caption.
      const { rerender } = render(
        <AttachmentRenderer {...baseProps} imageCaption="" attachments={[makeAttachment()]} />,
      )
      await screen.findByRole('img')
      const caption = screen.getByTestId('image-caption-input') as HTMLInputElement
      expect(caption.value).toBe('')

      // Caption fetch resolves late → the parent passes it down as a prop.
      rerender(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="Resolved late"
          attachments={[makeAttachment()]}
        />,
      )
      // The unedited, unfocused field re-seeds to the arrived caption.
      expect(caption.value).toBe('Resolved late')
    })

    it('never persists an empty overwrite from an unedited field focused during the fetch', async () => {
      const onImageCaptionChange = vi.fn()
      const { rerender } = render(
        <AttachmentRenderer
          {...baseProps}
          imageCaption=""
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      await screen.findByRole('img')
      const caption = screen.getByTestId('image-caption-input') as HTMLInputElement

      // User focuses the (still empty) field before the caption arrives.
      fireEvent.focus(caption)
      // Caption resolves late while focused → must NOT overwrite the field.
      rerender(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="Real stored caption"
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      expect(caption.value).toBe('')

      // Blurring without ever editing must not persist '' over the real caption.
      fireEvent.blur(caption)
      expect(mockedSetProperty).not.toHaveBeenCalled()
      expect(onImageCaptionChange).not.toHaveBeenCalled()
    })

    it('does not let a late fetch clobber an edit in progress, and persists the edit on blur', async () => {
      const onImageCaptionChange = vi.fn()
      const { rerender } = render(
        <AttachmentRenderer
          {...baseProps}
          imageCaption=""
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      await screen.findByRole('img')
      const caption = screen.getByTestId('image-caption-input') as HTMLInputElement

      // User starts typing before the caption fetch lands.
      fireEvent.change(caption, { target: { value: 'My edit' } })
      expect(caption.value).toBe('My edit')

      // Late caption arrives → must not overwrite the in-progress edit.
      rerender(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="Late fetch caption"
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      expect(caption.value).toBe('My edit')

      // Blur commits the user's edit.
      fireEvent.blur(caption)
      expect(onImageCaptionChange).toHaveBeenCalledWith('My edit')
      expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_caption', {
        value_text: 'My edit',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    })

    it.each(['', '  '])('a caption emptied to %j is deleted, not stored empty', async (emptied) => {
      const onImageCaptionChange = vi.fn()
      render(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="Old caption"
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      await screen.findByRole('img')
      const caption = screen.getByTestId('image-caption-input') as HTMLInputElement
      expect(caption.value).toBe('Old caption')

      // Deleting all text is an edit — the dirty flag must distinguish this
      // deliberate clear from the never-touched '' of the race.
      fireEvent.change(caption, { target: { value: emptied } })
      fireEvent.blur(caption)

      expect(onImageCaptionChange).toHaveBeenCalledWith('')
      expect(mockDeleteProperty).toHaveBeenCalledWith('B1', 'image_caption')
      expect(mockedSetProperty).not.toHaveBeenCalled()
    })

    it('skips the persist when an edit lands back on the original caption', async () => {
      const onImageCaptionChange = vi.fn()
      const { rerender } = render(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="kept"
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      await screen.findByRole('img')
      const caption = screen.getByTestId('image-caption-input') as HTMLInputElement

      // Edit away and back to the committed value — dirty, but a no-op commit.
      fireEvent.change(caption, { target: { value: 'kept?' } })
      fireEvent.change(caption, { target: { value: 'kept' } })
      fireEvent.blur(caption)
      expect(mockedSetProperty).not.toHaveBeenCalled()
      expect(onImageCaptionChange).not.toHaveBeenCalled()

      // The no-op blur must also reset the dirty flag so later external
      // updates (e.g. sync) re-seed the idle field again.
      rerender(
        <AttachmentRenderer
          {...baseProps}
          imageCaption="external update"
          onImageCaptionChange={onImageCaptionChange}
          attachments={[makeAttachment()]}
        />,
      )
      expect(caption.value).toBe('external update')
    })
  })

  // ---- #212 item 4: alignment ----

  it('defaults the image row to center alignment', async () => {
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="center"
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const row = container.querySelector('[data-testid="attachment-section"]') as HTMLElement
    expect(row.getAttribute('data-alignment')).toBe('center')
    expect(row.firstElementChild).toHaveClass('justify-center')
  })

  it('applies the stored alignment to the image row (#212 item 4)', async () => {
    const { container } = render(
      <AttachmentRenderer {...baseProps} imageAlignment="right" attachments={[makeAttachment()]} />,
    )
    await screen.findByRole('img')
    const row = container.querySelector('[data-testid="attachment-section"]') as HTMLElement
    expect(row.getAttribute('data-alignment')).toBe('right')
    expect(row.firstElementChild).toHaveClass('justify-end')
  })

  it('setting alignment via the toolbar persists image_alignment and re-renders (#212 item 4)', async () => {
    const onImageAlignmentChange = vi.fn()
    const { container, rerender } = render(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="center"
        onImageAlignmentChange={onImageAlignmentChange}
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')

    await userEvent.hover(screen.getByTestId('image-resize-wrapper'))
    await userEvent.click(screen.getByTestId('image-align-left'))
    expect(onImageAlignmentChange).toHaveBeenCalledWith('left')
    // `ImageResizeToolbar` calls `commands.setProperty` positionally.
    expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_alignment', {
      value_text: 'left',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })

    // Parent state flows back down → the row reflects the new alignment.
    rerender(
      <AttachmentRenderer
        {...baseProps}
        imageAlignment="left"
        onImageAlignmentChange={onImageAlignmentChange}
        attachments={[makeAttachment()]}
      />,
    )
    const row = container.querySelector('[data-testid="attachment-section"]') as HTMLElement
    expect(row.firstElementChild).toHaveClass('justify-start')
  })

  // ---- #758 item 5: viewport-gated byte read ----

  describe('viewport-gated image loading (#758 item 5)', () => {
    it('does not read attachment bytes before the placeholder enters the viewport', () => {
      MockIntersectionObserver.autoEnter = false

      render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)

      // Placeholder is shown and observed, but no IPC read has fired.
      expect(screen.getByTestId('attachment-image-loading')).toBeInTheDocument()
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
      expect(mockedReadAttachment).not.toHaveBeenCalled()

      const observed = MockIntersectionObserver.instances.flatMap((o) => Array.from(o.observed))
      expect(observed).toHaveLength(1)
      expect(observed[0]).toBe(screen.getByTestId('attachment-image-loading'))
    })

    it('starts the byte read once the placeholder enters the viewport', async () => {
      MockIntersectionObserver.autoEnter = false

      render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)
      expect(mockedReadAttachment).not.toHaveBeenCalled()

      act(() => {
        for (const observer of MockIntersectionObserver.instances) observer.enterAll()
      })

      const img = await screen.findByRole('img')
      expect(img.getAttribute('src')).toMatch(/^blob:/)
      expect(mockedReadAttachment).toHaveBeenCalledWith('att-1')
      expect(mockedReadAttachment).toHaveBeenCalledTimes(1)
    })

    // The no-`IntersectionObserver` fallback is a `useState`
    // initializer, not an effect write. Reddens if the initializer stops
    // opening the gate: with no observer nothing else can ever flip it, so
    // the placeholder never resolves and no byte read fires.
    it('loads eagerly in a runtime without IntersectionObserver', async () => {
      vi.stubGlobal('IntersectionObserver', undefined)

      render(<AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />)

      const img = await screen.findByRole('img')
      expect(img.getAttribute('src')).toMatch(/^blob:/)
      expect(mockedReadAttachment).toHaveBeenCalledWith('att-1')
    })

    it('has no a11y violations in the gated placeholder state', async () => {
      MockIntersectionObserver.autoEnter = false

      const { container } = render(
        <AttachmentRenderer {...baseProps} attachments={[makeAttachment()]} />,
      )
      expect(screen.getByTestId('attachment-image-loading')).toBeInTheDocument()

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with a caption present', async () => {
    const { container } = render(
      <AttachmentRenderer
        {...baseProps}
        imageCaption="A caption"
        attachments={[makeAttachment()]}
      />,
    )
    await screen.findByRole('img')
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
