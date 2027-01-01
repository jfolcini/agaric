/**
 * Tests PdfViewerDialog (prebuilt pdf.js viewer + annotation editor).
 *
 * Validates:
 * - Renders the dialog filename in the title when open
 * - Shows loading state while the PDF loads
 * - Mounts the prebuilt PDFViewer (text + annotation layers) and renders the
 *   page indicator after load
 * - Prev/next navigation drives the viewer's current page
 * - The annotation toolbar appears only when blockId + attachmentId are given
 * - Save bakes annotations via pdfDocument.saveDocument(), writes a NEW
 *   attachment (addAttachmentWithBytes), deletes the original, and notifies
 * - Save moves the owning block's `attachment:` links to the copy before the
 *   original goes, and keeps the original when the block's text cannot be read
 *   or that edit is refused
 * - Save forgets the original's cached image URL with the original
 * - Save adds a child block per new highlight pointing at the copy, and points
 *   the older highlight blocks at it before the original goes
 * - `initialPage` opens the reader on that page, and without it the page the file was left at
 * - Turning Highlight on marks what is selected already
 * - Download, also for a file that cannot be shown
 * - The pages have the focus at once; the app's zoom and find keys mean the PDF
 * - Closes the dialog on close button click, and asks first when it holds marks that are not saved
 * - axe() accessibility audit
 */

import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { deferred } from '@/__tests__/helpers/invoke'
import { useIsMobile } from '@/hooks/useIsMobile'
import { t } from '@/lib/i18n'
import { rebasedOnto } from '@/lib/tauri-mock/edit-rebase'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))
const mockedUseIsMobile = vi.mocked(useIsMobile)

// Mock the attachment IPC so the save path can be asserted without a backend.
const mockAddAttachmentWithBytes = vi.fn()
const mockDeleteAttachment = vi.fn()
const mockEditBlock = vi.fn()
const mockGetBlock = vi.fn()
const mockCreateBlocksBatch = vi.fn()
const mockQueryByProperty = vi.fn()
const mockSetProperty = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    addAttachmentWithBytes: (...args: unknown[]) => mockAddAttachmentWithBytes(...args),
    deleteAttachment: (...args: unknown[]) => mockDeleteAttachment(...args),
    editBlock: (...args: unknown[]) => mockEditBlock(...args),
    getBlock: (...args: unknown[]) => mockGetBlock(...args),
    createBlocksBatch: (...args: unknown[]) => mockCreateBlocksBatch(...args),
    queryByProperty: (...args: unknown[]) => mockQueryByProperty(...args),
    setProperty: (...args: unknown[]) => mockSetProperty(...args),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T,>(data: T) => ({ status: 'ok' as const, data })

const mockNotify = {
  loading: vi.fn(() => 'toast-id'),
  success: vi.fn(),
  error: vi.fn(),
  dismiss: vi.fn(),
}
vi.mock('@/lib/notify', () => ({ notify: mockNotify }))

const mockDownload = vi.fn()
vi.mock('@/components/attachments/recording-section', () => ({
  downloadAttachment: (...args: unknown[]) => mockDownload(...args),
}))

/** The block holds `text`, written since the dialog read it, when the edit lands. Returns what it holds after. */
function anotherWriteFirst(text: string): () => string {
  let stored = text
  mockEditBlock.mockImplementation((id: string, toText: string, baseText: string | null) => {
    stored = rebasedOnto(stored, baseText, toText)
    return Promise.resolve(ok({ id, content: stored, op_refs: [] }))
  })
  return () => stored
}

// ─── pdfjs-dist core (getDocument + saveDocument) ──────────────────────────
// pdf.js resolves a `Uint8Array`.
const mockSaveDocument = vi.fn(() => Promise.resolve(new Uint8Array([1, 2, 3])))
/** pdf.js's storage of the reader's annotations; empty, it serializes without a map. */
const emptyStorage = () => ({
  serializable: { map: null as Map<string, unknown> | null },
  getRawValue: (_key: string): unknown => undefined,
})
const mockPdfDoc = {
  numPages: 5,
  saveDocument: mockSaveDocument,
  annotationStorage: emptyStorage(),
}
const mockGetDocument = vi.fn()
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (...args: unknown[]) => mockGetDocument(...args),
  TouchManager: class {
    destroy(): void {}
  },
}))

// ─── pdfjs-dist prebuilt viewer component ──────────────────────────────────
// A tiny EventBus stand-in so the component can register + fire handlers.
class MockEventBus {
  handlers = new Map<string, ((evt: unknown) => void)[]>()
  on(name: string, cb: (evt: unknown) => void): void {
    const list = this.handlers.get(name) ?? []
    list.push(cb)
    this.handlers.set(name, list)
  }
  off(): void {}
  dispatch(name: string, evt: unknown): void {
    for (const cb of this.handlers.get(name) ?? []) cb(evt)
  }
}

let lastViewer: MockPDFViewer | null = null
let lastEventBus: MockEventBus | null = null
/** What the viewer does with a document: lays its pages out, unless a test has it wait or fail. */
let layOutPages: (viewer: MockPDFViewer) => void
class MockPDFViewer {
  setDocument = vi.fn((doc: unknown) => {
    if (doc !== null) layOutPages(this)
  })
  pagesCount = 5
  pagesPromise: Promise<void> = Promise.resolve()
  currentPageNumber = 1
  currentScaleValue = ''
  updateScale = vi.fn()
  annotationEditorMode: { mode: number } = { mode: 0 }
  eventBus: MockEventBus
  constructor(opts: { eventBus: MockEventBus }) {
    this.eventBus = opts.eventBus
    // The test needs a handle to the constructed viewer instance to assert
    // against; record it via a static factory hook rather than aliasing `this`.
    MockPDFViewer.onConstruct(this, opts.eventBus)
  }
  static onConstruct: (viewer: MockPDFViewer, bus: MockEventBus) => void = (viewer, bus) => {
    lastViewer = viewer
    lastEventBus = bus
  }
}
vi.mock('pdfjs-dist/legacy/web/pdf_viewer.mjs', () => ({
  EventBus: MockEventBus,
  GenericL10n: class {
    constructor(_lang: string) {}
  },
  PDFFindController: class {},
  PDFLinkService: class {
    constructor(_opts: unknown) {}
    setViewer(): void {}
    setDocument(): void {}
  },
  PDFViewer: MockPDFViewer,
}))
vi.mock('pdfjs-dist/legacy/web/pdf_viewer.css', () => ({}))

// Import AFTER mocks so the component picks them up.
const { PdfViewerDialog } = await import('@/components/dialogs/PdfViewerDialog')
const { createPageBlockStore, getPageStore, PageBlockContext, PageBlockStoreProvider } =
  await import('@/stores/page-blocks')
const { useSpaceStore } = await import('@/stores/space')
const { useUndoStore } = await import('@/stores/undo')
const { logger } = await import('@/lib/logger')

/** Render inside a page store, as every host renders the dialog. */
function render(ui: React.ReactElement, store = createPageBlockStore('PAGE_1')) {
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <PageBlockContext.Provider value={store}>{children}</PageBlockContext.Provider>
    ),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  lastViewer = null
  lastEventBus = null
  layOutPages = (viewer) => viewer.eventBus.dispatch('pagesinit', {})
  mockGetDocument.mockReturnValue({
    promise: Promise.resolve(mockPdfDoc),
    destroy: vi.fn(),
  })
  mockSaveDocument.mockResolvedValue(new Uint8Array([1, 2, 3]))
  mockAddAttachmentWithBytes.mockResolvedValue(ok({ id: 'new-att-id' }))
  mockDeleteAttachment.mockResolvedValue(ok(null))
  mockGetBlock.mockResolvedValue(ok({ id: 'block-1', content: 'Reading list' }))
  mockPdfDoc.annotationStorage = emptyStorage()
  mockNotify.loading.mockReturnValue('toast-id')
  mockedUseIsMobile.mockReturnValue(false)
})

describe('PdfViewerDialog', () => {
  it('renders nothing when not open', () => {
    render(
      <PdfViewerDialog
        open={false}
        onOpenChange={vi.fn()}
        fileUrl="blob:test"
        filename="test.pdf"
      />,
    )
    expect(screen.queryByText('test.pdf')).not.toBeInTheDocument()
  })

  it('renders the filename in the title when open', async () => {
    render(
      <PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:report" filename="report.pdf" />,
    )
    await waitFor(() => {
      expect(screen.getByText('report.pdf')).toHaveAttribute('data-slot', 'truncated-text')
    })
    expect(screen.getByRole('heading', { name: 'report.pdf' })).not.toHaveAttribute('title')
  })

  // The viewer host is `flex-1 min-h-0` over an `absolute inset-0` child, so it
  // has no intrinsic height: the sheet's `h-auto` + `max-h` cap alone would
  // resolve it to 0 px. Both paths must therefore set an explicit height, and
  // the mobile one must state it in `dvh` (docs/UX.md).
  it('gives the mobile sheet an explicit dvh height, not the auto-height shell', () => {
    mockedUseIsMobile.mockReturnValue(true)
    render(
      <PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:mobile" filename="mobile.pdf" />,
    )

    const viewer = screen.getByRole('dialog')
    // Anchored as a bottom sheet…
    expect(viewer).toHaveClass('bottom-0')
    expect(viewer).toHaveClass('inset-x-0')
    // …with a real height rather than the primitive's `h-auto`.
    expect(viewer).toHaveClass('h-[90dvh]')
    expect(viewer).not.toHaveClass('h-auto')
    // `vh` is forbidden on the mobile path (docs/UX.md).
    expect(viewer).not.toHaveClass('h-[90vh]')
    expect(viewer).not.toHaveClass('max-h-[90vh]')
  })

  it('retains the near-full-screen desktop dialog sizing', () => {
    render(
      <PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:desktop" filename="desktop.pdf" />,
    )

    const viewer = screen.getByRole('dialog')
    expect(viewer).toHaveClass('sm:max-w-[min(64rem,calc(100%-2rem))]', 'h-[90vh]', 'max-h-[90vh]')
    expect(viewer).not.toHaveClass('bottom-0')
    expect(viewer).not.toHaveClass('h-[90dvh]')
  })

  it('shows loading state while the PDF loads', async () => {
    let resolveDoc: (v: unknown) => void = () => {}
    mockGetDocument.mockReturnValue({
      promise: new Promise((resolve) => {
        resolveDoc = resolve as (v: unknown) => void
      }),
      destroy: vi.fn(),
    })

    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-loading')).toBeInTheDocument()
      expect(screen.getByText('Loading PDF...')).toBeInTheDocument()
    })

    resolveDoc(mockPdfDoc)
  })

  it('mounts the prebuilt PDFViewer and renders the page indicator after load', async () => {
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-page-indicator')).toBeInTheDocument()
      expect(screen.getByText('Page 1 / 5')).toBeInTheDocument()
    })
    // The prebuilt viewer container is present (not a bare <canvas>).
    expect(screen.getByTestId('pdf-viewer-container')).toBeInTheDocument()
    expect(lastViewer?.setDocument).toHaveBeenCalledWith(mockPdfDoc)
  })

  it('shows the page count only once the viewer has laid the pages out', async () => {
    layOutPages = () => {}
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)
    await waitFor(() => expect(lastViewer?.setDocument).toHaveBeenCalledWith(mockPdfDoc))
    await act(async () => {})
    expect(screen.getByTestId('pdf-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-page-indicator')).not.toBeInTheDocument()

    act(() => lastEventBus?.dispatch('pagesinit', {}))
    expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('Page 1 / 5')
    expect(screen.queryByTestId('pdf-loading')).not.toBeInTheDocument()
  })

  it('says so when the pages cannot be laid out', async () => {
    layOutPages = (viewer) => {
      viewer.pagesPromise = Promise.reject(new Error('no first page'))
    }
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)
    expect(await screen.findByTestId('pdf-error')).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-loading')).not.toBeInTheDocument()
  })

  it('takes the document off the viewer when it closes, which ends its listeners', async () => {
    const { rerender } = render(
      <PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />,
    )
    await waitFor(() => expect(lastViewer?.setDocument).toHaveBeenCalledWith(mockPdfDoc))
    rerender(
      <PdfViewerDialog open={false} onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />,
    )
    expect(lastViewer?.setDocument).toHaveBeenLastCalledWith(null)
  })

  it('next button advances the viewer page', async () => {
    const user = userEvent.setup()
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)
    await waitFor(() => {
      expect(screen.getByText('Page 1 / 5')).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    await waitFor(() => {
      expect(screen.getByText('Page 2 / 5')).toBeInTheDocument()
    })
    expect(lastViewer?.currentPageNumber).toBe(2)
  })

  it('previous button is disabled on the first page', async () => {
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)
    await waitFor(() => {
      expect(screen.getByText('Page 1 / 5')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()
  })

  it('shows error state when the PDF fails to load', async () => {
    const rejected = Promise.reject(new Error('Network error'))
    // Pre-attach a no-op catch so a duplicate effect run (React StrictMode)
    // that bails before awaiting doesn't surface an unhandled rejection.
    rejected.catch(() => {})
    mockGetDocument.mockReturnValue({
      promise: rejected,
      destroy: vi.fn(),
    })
    render(
      <PdfViewerDialog
        open
        onOpenChange={vi.fn()}
        fileUrl="blob:bad"
        filename="bad.pdf"
        attachmentId="att-1"
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(t('pdfViewer.cannotShow'))
    expect(screen.queryByText(/Network error/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(mockDownload).toHaveBeenCalledExactlyOnceWith(
      { id: 'att-1', filename: 'bad.pdf', mime_type: 'application/pdf' },
      'PdfViewerDialog',
    )
  })

  it('opens where the file was left, unless it is asked for a page', async () => {
    const reader = (props: { attachmentId: string; initialPage?: number }) => (
      <PdfViewerDialog
        open
        onOpenChange={vi.fn()}
        fileUrl="blob:t"
        filename="report.pdf"
        {...props}
      />
    )
    const pageOnOpen = async (props: { attachmentId: string; initialPage?: number }) => {
      const { unmount } = render(reader(props))
      await screen.findByTestId('pdf-page-indicator')
      return { page: lastViewer?.currentPageNumber, unmount }
    }
    const first = await pageOnOpen({ attachmentId: 'att-1' })
    expect(first.page).toBe(1)
    act(() => lastEventBus?.dispatch('pagechanging', { pageNumber: 4 }))
    first.unmount()

    const other = await pageOnOpen({ attachmentId: 'att-2' })
    expect(other.page).toBe(1)
    other.unmount()
    const asked = await pageOnOpen({ attachmentId: 'att-1', initialPage: 2 })
    expect(asked.page).toBe(2)
    asked.unmount()
    expect((await pageOnOpen({ attachmentId: 'att-1' })).page).toBe(4)
  })

  it('downloads the file, and turns its pages dark for every PDF', async () => {
    const reader = (
      <PdfViewerDialog
        open
        onOpenChange={vi.fn()}
        fileUrl="blob:t"
        filename="report.pdf"
        attachmentId="att-1"
      />
    )
    const { unmount } = render(reader)
    fireEvent.click(
      await screen.findByRole('button', {
        name: t('attachment.downloadFile', { filename: 'report.pdf' }),
      }),
    )
    expect(mockDownload).toHaveBeenCalledTimes(1)

    expect(document.querySelector('.pdfViewer')).not.toHaveClass('pdf-dark-pages')
    fireEvent.click(screen.getByRole('button', { name: t('pdfViewer.darkPages') }))
    unmount()
    render(reader)
    expect(await screen.findByRole('button', { name: t('pdfViewer.darkPages') })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(document.querySelector('.pdfViewer')).toHaveClass('pdf-dark-pages')
  })

  it('closes the dialog on close button click', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <PdfViewerDialog open onOpenChange={onOpenChange} fileUrl="blob:t" filename="test.pdf" />,
    )
    await waitFor(() => {
      expect(screen.getByText('test.pdf')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /close/i }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // ─── Annotation toolbar ──────────────────────────────────────────
  describe('annotation toolbar', () => {
    it('is hidden when blockId / attachmentId are absent (view-only)', async () => {
      render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:t" filename="test.pdf" />)
      await waitFor(() => {
        expect(screen.getByText('Page 1 / 5')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('pdf-annotation-toolbar')).not.toBeInTheDocument()
    })

    it('appears when the owning block is known', async () => {
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="test.pdf"
          blockId="block-1"
          attachmentId="att-1"
        />,
      )
      await waitFor(() => {
        expect(screen.getByTestId('pdf-annotation-toolbar')).toBeInTheDocument()
      })
      expect(screen.getByTestId('pdf-tool-highlight')).toBeInTheDocument()
      expect(screen.getByTestId('pdf-tool-comment')).toBeInTheDocument()
    })

    it('toggling Highlight sets the viewer annotation editor mode', async () => {
      const user = userEvent.setup()
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="test.pdf"
          blockId="block-1"
          attachmentId="att-1"
        />,
      )
      await waitFor(() => {
        expect(screen.getByTestId('pdf-tool-highlight')).toBeInTheDocument()
      })
      await user.click(screen.getByTestId('pdf-tool-highlight'))
      // HIGHLIGHT = 9
      expect(lastViewer?.annotationEditorMode).toEqual({ mode: 9 })
      expect(screen.getByTestId('pdf-tool-highlight')).toHaveAttribute('aria-pressed', 'true')
    })

    it('Save is disabled until an annotation exists', async () => {
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="test.pdf"
          blockId="block-1"
          attachmentId="att-1"
        />,
      )
      await waitFor(() => {
        expect(screen.getByTestId('pdf-save')).toBeInTheDocument()
      })
      expect(screen.getByTestId('pdf-save')).toBeDisabled()
    })

    it('Save follows the text of the comment being typed', async () => {
      const reader = (open: boolean) => (
        <PdfViewerDialog
          open={open}
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="test.pdf"
          blockId="block-1"
          attachmentId="att-1"
        />
      )
      const { rerender } = render(reader(true))
      const save = await screen.findByTestId('pdf-save')
      const viewer = document.querySelector('.pdfViewer') as HTMLElement
      // The field as pdf.js builds it, and a form field of the PDF, whose own text is its options.
      viewer.innerHTML =
        '<div class="freeTextEditor"><div class="internal"></div></div><select><option>Yes</option></select>'
      const field = viewer.querySelector('.internal') as HTMLElement
      const type = (text: string) => {
        field.textContent = text
        fireEvent.input(field)
      }

      expect(save).toBeDisabled()
      type('Ask Ana')
      expect(save).toBeEnabled()
      fireEvent.input(viewer.querySelector('select') as HTMLElement)
      expect(save).toBeDisabled()
      type('Ask Ana')
      type('  ')
      expect(save).toBeDisabled()
      type('Ask Ana')
      fireEvent.blur(field)
      expect(save).toBeDisabled()

      type('Left unsaved')
      rerender(reader(false))
      rerender(reader(true))
      expect(await screen.findByTestId('pdf-save')).toBeDisabled()
    })

    it('Save bakes annotations and creates a new attachment, deleting the old', async () => {
      useUndoStore.setState({ passedOver: false })
      const user = userEvent.setup()
      const onSaved = vi.fn()
      const onOpenChange = vi.fn()
      render(
        <PdfViewerDialog
          open
          onOpenChange={onOpenChange}
          fileUrl="blob:t"
          filename="report.pdf"
          blockId="block-1"
          attachmentId="att-1"
          onSaved={onSaved}
        />,
      )
      await waitFor(() => {
        expect(screen.getByTestId('pdf-save')).toBeInTheDocument()
      })

      // Simulate the viewer reporting that an annotation now exists.
      lastEventBus?.dispatch('editingstateschanged', { details: { isEmpty: false } })

      await waitFor(() => {
        expect(screen.getByTestId('pdf-save')).not.toBeDisabled()
      })
      await user.click(screen.getByTestId('pdf-save'))

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockSaveDocument).toHaveBeenCalled()
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledWith(
        'block-1',
        'report (annotated).pdf',
        'application/pdf',
        'AQID',
      )
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(useUndoStore.getState().passedOver).toBe(true)
    })
  })

  describe('closing while Save runs', () => {
    /** The dialog in a host that closes it when asked, as every host does; Save is on its way. */
    async function saveInHost() {
      // Destroying the document drops the save it is writing, as pdf.js does.
      const bytes = deferred<Uint8Array<ArrayBuffer>>()
      mockSaveDocument.mockReturnValue(bytes.promise)
      mockGetDocument.mockReturnValue({
        promise: Promise.resolve(mockPdfDoc),
        destroy: vi.fn(() => bytes.reject(new Error('Worker was terminated.'))),
      })
      function Host() {
        const [open, setOpen] = useState(true)
        return (
          <PdfViewerDialog
            open={open}
            onOpenChange={setOpen}
            fileUrl="blob:t"
            filename="report.pdf"
            blockId="block-1"
            attachmentId="att-1"
          />
        )
      }
      const user = userEvent.setup()
      render(<Host />)
      await screen.findByTestId('pdf-save')
      act(() => {
        lastEventBus?.dispatch('editingstateschanged', { details: { isEmpty: false } })
      })
      await user.click(screen.getByTestId('pdf-save'))
      return { bytes, user }
    }

    it('keeps the reader open until the copy is written, then closes', async () => {
      const { bytes, user } = await saveInHost()
      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      bytes.resolve(new Uint8Array([1, 2, 3]))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(1)
      expect(mockNotify.error).not.toHaveBeenCalled()
    })

    it('asks on Escape again once the save failed', async () => {
      const { bytes, user } = await saveInHost()
      bytes.reject(new Error('disk full'))
      await waitFor(() => expect(screen.getByTestId('pdf-save')).toBeEnabled())

      await user.keyboard('{Escape}')

      expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    })
  })

  describe('closing with marks not saved', () => {
    /** The dialog in a host that closes it when asked, holding a highlight that is not saved. */
    async function markInHost() {
      const onOpenChange = vi.fn()
      function Host() {
        const [open, setOpen] = useState(true)
        return (
          <PdfViewerDialog
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next)
              setOpen(next)
            }}
            fileUrl="blob:t"
            filename="report.pdf"
            blockId="block-1"
            attachmentId="att-1"
          />
        )
      }
      const user = userEvent.setup()
      const view = render(<Host />)
      await screen.findByTestId('pdf-save')
      act(() => {
        lastEventBus?.dispatch('editingstateschanged', { details: { isEmpty: false } })
      })
      return { onOpenChange, user, view }
    }

    const question = () => screen.findByRole('alertdialog', { name: t('pdfViewer.unsavedTitle') })

    it.each(['the X', 'Escape'])('%s asks, and Keep reading keeps the reader', async (way) => {
      const { onOpenChange, user, view } = await markInHost()
      if (way === 'Escape') await user.keyboard('{Escape}')
      else await user.click(screen.getByRole('button', { name: t('ui.close') }))

      expect(await question()).toBeInTheDocument()
      expect(await axe(view.baseElement)).toHaveNoViolations()
      await user.click(screen.getByRole('button', { name: t('pdfViewer.keepReading') }))

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('Discard closes it with nothing written', async () => {
      const { user } = await markInHost()
      await user.keyboard('{Escape}')
      await question()
      await user.click(screen.getByRole('button', { name: t('pdfViewer.discard') }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(mockAddAttachmentWithBytes).not.toHaveBeenCalled()
    })

    it('Save in the question writes the copy and closes', async () => {
      const { user } = await markInHost()
      await user.keyboard('{Escape}')
      await user.click(within(await question()).getByRole('button', { name: t('pdfViewer.save') }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(mockAddAttachmentWithBytes).toHaveBeenCalledTimes(1)
    })

    it('Escape first ends the tool in use', async () => {
      const { onOpenChange, user } = await markInHost()
      await user.click(screen.getByTestId('pdf-tool-comment'))
      expect(lastViewer?.annotationEditorMode).toEqual({ mode: 3 })
      await user.keyboard('{Escape}')

      expect(lastViewer?.annotationEditorMode).toEqual({ mode: 0 })
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(onOpenChange).not.toHaveBeenCalled()
    })
  })

  // The owning block's `attachment:<id>` links move to the annotated copy
  // before the original goes, through the page store that shows the block.
  describe("Save moves the block's links to the copy (#6629)", () => {
    const LINKED = '[report.pdf](attachment:att-1), p. 2: ![page](attachment:att-1)'
    const REPOINTED = '[report.pdf](attachment:new-att-id), p. 2: ![page](attachment:new-att-id)'

    /** The dialog inside the owning block's page store, with the block's text `content`. */
    function renderInPage(content: string) {
      const onSaved = vi.fn()
      const store = createPageBlockStore('PAGE_1')
      const block = makeBlock({ id: 'block-1', parent_id: 'PAGE_1', page_id: 'PAGE_1', content })
      store.setState({ blocks: [block], blocksById: new Map([[block.id, block]]) })
      mockGetBlock.mockResolvedValue(ok(block))
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="report.pdf"
          blockId="block-1"
          attachmentId="att-1"
          onSaved={onSaved}
        />,
        store,
      )
      const text = (): string | null | undefined =>
        store.getState().getBlockById('block-1')?.content
      return { text, onSaved }
    }

    /** Report an annotation as pdf.js does, then press Save. */
    async function annotateAndSave(): Promise<void> {
      await waitFor(() => {
        expect(screen.getByTestId('pdf-save')).toBeInTheDocument()
      })
      act(() => {
        lastEventBus?.dispatch('editingstateschanged', { details: { isEmpty: false } })
      })
      expect(screen.getByTestId('pdf-save')).toBeEnabled()
      await userEvent.setup().click(screen.getByTestId('pdf-save'))
    }

    it('deletes the original only once the block links the copy', async () => {
      const edit = deferred<unknown>()
      mockEditBlock.mockReturnValue(edit.promise)
      const { text, onSaved } = renderInPage(LINKED)
      await annotateAndSave()

      await waitFor(() => {
        expect(text()).toBe(REPOINTED)
      })
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
      edit.resolve(ok({ id: 'block-1', content: REPOINTED, op_refs: [] }))
      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(text()).toBe(REPOINTED)
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('repoints the text the backend holds, which page mode saves past the store', async () => {
      const saved = `${LINKED} read twice`
      anotherWriteFirst(`${saved}, then lent`)
      const { text, onSaved } = renderInPage(LINKED)
      mockGetBlock.mockResolvedValue(
        ok(makeBlock({ id: 'block-1', page_id: 'PAGE_1', content: saved })),
      )
      await annotateAndSave()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      // With what another write added after that read.
      expect(text()).toBe(`${REPOINTED} read twice, then lent`)
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('keeps the original when the edit is rejected, so the link still opens it', async () => {
      mockEditBlock.mockResolvedValue({
        status: 'error',
        error: { kind: 'database', message: 'x' },
      })
      const { text, onSaved } = renderInPage(LINKED)
      await annotateAndSave()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(text()).toBe(LINKED)
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
    })

    it('keeps the original when the block cannot be read', async () => {
      const { text, onSaved } = renderInPage(LINKED)
      mockGetBlock.mockResolvedValue({ status: 'error', error: { kind: 'database', message: 'x' } })
      await annotateAndSave()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(text()).toBe(LINKED)
      expect(mockEditBlock).not.toHaveBeenCalled()
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
    })

    it('deletes the original with no edit when the block text does not link it', async () => {
      const { text, onSaved } = renderInPage('Reading list')
      await annotateAndSave()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(text()).toBe('Reading list')
      expect(mockEditBlock).not.toHaveBeenCalled()
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('leaves the link and the original alone when the copy is rejected', async () => {
      mockAddAttachmentWithBytes.mockResolvedValue({
        status: 'error',
        error: { kind: 'validation', message: 'x' },
      })
      const { text, onSaved } = renderInPage(LINKED)
      await annotateAndSave()

      await waitFor(() => {
        expect(mockNotify.error).toHaveBeenCalledWith('Failed to save annotated PDF')
      })
      expect(text()).toBe(LINKED)
      expect(mockEditBlock).not.toHaveBeenCalled()
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
      expect(onSaved).not.toHaveBeenCalled()
    })
  })

  // A highlight is in the file only once saved, so Save makes its block: a
  // child of the PDF's owner pointing at the copy. The older highlight blocks
  // move to the copy before the original goes.
  describe('Save turns each new highlight into a block (#6629)', () => {
    /** One box, top edge first, as pdf.js serializes a highlight's quad points. */
    const QUADS = [40, 114, 140, 114, 40, 90, 140, 90]
    const PAGE_TWO_BLOCK = {
      blockType: 'content',
      content: 'Page two',
      parentId: 'block-1',
      position: null,
      properties: {
        pdf_attachment: 'new-att-id',
        pdf_page: '2',
        pdf_boxes: '[[40,90,140,114]]',
      },
    }

    /** The reader holds a new highlight of `passage` on page `pageIndex + 1`. */
    function holdHighlight(passage: string, pageIndex: number): void {
      const div = document.createElement('div')
      div.setAttribute('aria-label', passage)
      mockPdfDoc.annotationStorage = {
        serializable: {
          map: new Map([
            ['editor_0', { annotationType: 9, id: null, pageIndex, quadPoints: QUADS }],
          ]),
        },
        getRawValue: () => ({ div }),
      }
    }

    /** The space holds the blocks `ids` pointing at the original. */
    function highlightBlocks(ids: string[]): void {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
      mockQueryByProperty.mockResolvedValue(
        ok({ items: ids.map((id) => makeBlock({ id })), next_cursor: null, has_more: false }),
      )
    }

    /** The dialog on the owner's PDF, its page store's reads counted. */
    function renderOwner() {
      const store = createPageBlockStore('PAGE_1')
      const load = vi.fn(() => Promise.resolve())
      store.setState({ load })
      const onSaved = vi.fn()
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="report.pdf"
          blockId="block-1"
          attachmentId="att-1"
          onSaved={onSaved}
        />,
        store,
      )
      return { onSaved, load }
    }

    async function save(): Promise<void> {
      await waitFor(() => {
        expect(screen.getByTestId('pdf-save')).toBeInTheDocument()
      })
      act(() => {
        lastEventBus?.dispatch('editingstateschanged', { details: { isEmpty: false } })
      })
      await userEvent.setup().click(screen.getByTestId('pdf-save'))
    }

    beforeEach(() => {
      useUndoStore.setState({ pages: new Map() })
      mockCreateBlocksBatch.mockResolvedValue(
        ok({
          blocks: [makeBlock({ id: 'hl-new', parent_id: 'block-1', page_id: 'PAGE_1' })],
          op_refs: [{ device_id: 'DEV', seq: 7 }],
        }),
      )
      mockSetProperty.mockImplementation((id: string) =>
        Promise.resolve(ok({ ...makeBlock({ id }), op_refs: [] })),
      )
    })

    afterEach(() => {
      useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [] })
    })

    it('adds a child of the owner pointing at the copy, as one undo entry', async () => {
      holdHighlight('Page two', 1)
      const { onSaved, load } = renderOwner()
      await save()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockCreateBlocksBatch).toHaveBeenCalledWith([PAGE_TWO_BLOCK])
      expect(
        useUndoStore
          .getState()
          .pages.get('PAGE_1')
          ?.undoStack.map((e) => e.refs),
      ).toEqual([[{ device_id: 'DEV', seq: 7 }]])
      // Block mode shows the new block from the store's own read.
      expect(load).toHaveBeenCalledTimes(1)
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('sends no block for a save without a new highlight', async () => {
      const { onSaved } = renderOwner()
      await save()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockCreateBlocksBatch).not.toHaveBeenCalled()
    })

    it('still saves the file and replaces the original when the blocks are refused', async () => {
      holdHighlight('Page two', 1)
      mockCreateBlocksBatch.mockResolvedValue({
        status: 'error',
        error: { kind: 'database', message: 'x' },
      })
      const { onSaved } = renderOwner()
      await save()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockNotify.error).toHaveBeenCalledWith(t('pdfViewer.annotationBlocksFailed'))
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'PdfViewerDialog',
        'adding the annotation blocks failed',
        { ownerId: 'block-1' },
        expect.anything(),
      )
      expect(mockNotify.success).toHaveBeenCalledWith(t('pdfViewer.saved'))
      expect(useUndoStore.getState().pages.get('PAGE_1')).toBeUndefined()
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('points the older highlight blocks at the copy before the original goes', async () => {
      highlightBlocks(['hl-1', 'hl-2'])
      const second = deferred<unknown>()
      mockSetProperty.mockImplementation((id: string) =>
        id === 'hl-2' ? second.promise : Promise.resolve(ok({ ...makeBlock({ id }), op_refs: [] })),
      )
      const { onSaved } = renderOwner()
      await save()

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledTimes(2)
      })
      expect(mockQueryByProperty).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'pdf_attachment', valueText: 'att-1', cursor: null }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
      expect(mockSetProperty.mock.calls).toEqual([
        [
          'hl-1',
          'pdf_attachment',
          {
            value_text: 'new-att-id',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
        [
          'hl-2',
          'pdf_attachment',
          {
            value_text: 'new-att-id',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      ])
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
      second.resolve(ok({ ...makeBlock({ id: 'hl-2' }), op_refs: [] }))
      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    // The reader also opens from a highlight block's chip, which can sit on a
    // page other than the owner's: Ctrl+Z there must not take back what Save
    // wrote on the owner's page.
    describe("opened on a page that is not the owner's", () => {
      const LINKED = '[report.pdf](attachment:att-1)'
      const REPOINTED = '[report.pdf](attachment:new-att-id)'
      const EDIT_REF = { device_id: 'DEV', seq: 8 }
      const refsOn = (pageId: string) =>
        useUndoStore
          .getState()
          .pages.get(pageId)
          ?.undoStack.map((e) => e.refs)

      /** The dialog in `PAGE_CHIP`'s store, on a PDF whose owner is on `PAGE_OWNER`. */
      function renderOnChipPage(ownerPage?: React.ReactElement) {
        const owner = makeBlock({ id: 'block-1', page_id: 'PAGE_OWNER', content: LINKED })
        mockGetBlock.mockResolvedValue(ok(owner))
        mockCreateBlocksBatch.mockResolvedValue(
          ok({
            blocks: [makeBlock({ id: 'hl-new', parent_id: 'block-1', page_id: 'PAGE_OWNER' })],
            op_refs: [{ device_id: 'DEV', seq: 7 }],
          }),
        )
        mockEditBlock.mockImplementation((id: string, content: string) =>
          Promise.resolve(ok({ id, content, op_refs: [EDIT_REF] })),
        )
        const onSaved = vi.fn()
        render(
          <>
            {ownerPage}
            <PdfViewerDialog
              open
              onOpenChange={vi.fn()}
              fileUrl="blob:t"
              filename="report.pdf"
              blockId="block-1"
              attachmentId="att-1"
              onSaved={onSaved}
            />
          </>,
          createPageBlockStore('PAGE_CHIP'),
        )
        return { onSaved }
      }

      it('records no undo entry while the owner page is not open', async () => {
        holdHighlight('Page two', 1)
        const { onSaved } = renderOnChipPage()
        const stored = anotherWriteFirst(`${LINKED} read twice`)
        await save()

        await waitFor(() => {
          expect(onSaved).toHaveBeenCalledWith('new-att-id')
        })
        expect(mockCreateBlocksBatch).toHaveBeenCalledWith([PAGE_TWO_BLOCK])
        expect(stored()).toBe(`${REPOINTED} read twice`)
        expect(useUndoStore.getState().pages.size).toBe(0)
        expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
      })

      it("records the undo entries on the owner's page when it is open", async () => {
        holdHighlight('Page two', 1)
        const { onSaved } = renderOnChipPage(
          <PageBlockStoreProvider pageId="PAGE_OWNER">{null}</PageBlockStoreProvider>,
        )
        const load = vi.fn(() => Promise.resolve())
        getPageStore('PAGE_OWNER')?.setState({ load })
        await save()

        await waitFor(() => {
          expect(onSaved).toHaveBeenCalledWith('new-att-id')
        })
        // The owner's page shows the new block from its own read.
        expect(load).toHaveBeenCalledTimes(1)
        // Newest first: the link edit, then the new block.
        expect(refsOn('PAGE_OWNER')).toEqual([[EDIT_REF], [{ device_id: 'DEV', seq: 7 }]])
        expect(refsOn('PAGE_CHIP')).toBeUndefined()
        expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
      })

      it('keeps the original when the edit of an owner on a closed page is refused', async () => {
        const { onSaved } = renderOnChipPage()
        mockEditBlock.mockResolvedValue({
          status: 'error',
          error: { kind: 'database', message: 'x' },
        })
        await save()

        await waitFor(() => {
          expect(onSaved).toHaveBeenCalledWith('new-att-id')
        })
        expect(mockEditBlock).toHaveBeenCalledTimes(1)
        expect(mockDeleteAttachment).not.toHaveBeenCalled()
      })
    })

    it('points the blocks of every space, the active one first', async () => {
      highlightBlocks(['hl-1'])
      useSpaceStore.setState({
        availableSpaces: [
          { id: 'SPACE_2', name: 'Work', accent_color: null },
          { id: 'SPACE_1', name: 'Personal', accent_color: null },
        ],
      })
      const { onSaved } = renderOwner()
      await save()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockQueryByProperty.mock.calls.map(([, scope]) => scope)).toEqual([
        { kind: 'active', space_id: 'SPACE_1' },
        { kind: 'active', space_id: 'SPACE_2' },
      ])
      expect(mockDeleteAttachment).toHaveBeenCalledWith('att-1')
    })

    it('keeps the original when a highlight block cannot be moved to the copy', async () => {
      highlightBlocks(['hl-1', 'hl-2'])
      mockSetProperty.mockImplementation((id: string) =>
        Promise.resolve(
          id === 'hl-2'
            ? { status: 'error', error: { kind: 'database', message: 'x' } }
            : ok({ ...makeBlock({ id }), op_refs: [] }),
        ),
      )
      const { onSaved } = renderOwner()
      await save()

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith('new-att-id')
      })
      expect(mockSetProperty).toHaveBeenCalledTimes(2)
      expect(mockDeleteAttachment).not.toHaveBeenCalled()
    })
  })

  describe('initialPage', () => {
    /** Load the PDF opened on `initialPage`. */
    async function openOn(initialPage: number): Promise<void> {
      render(
        <PdfViewerDialog
          open
          onOpenChange={vi.fn()}
          fileUrl="blob:t"
          filename="report.pdf"
          initialPage={initialPage}
        />,
      )
      await waitFor(() => {
        expect(screen.getByText('Page 1 / 5')).toBeInTheDocument()
      })
    }

    it('opens the reader on that page', async () => {
      await openOn(3)
      expect(lastViewer?.currentPageNumber).toBe(3)
    })

    it('opens on the last page for a page past it', async () => {
      await openOn(9)
      expect(lastViewer?.currentPageNumber).toBe(5)
    })
  })

  // ─── Accessibility ───────────────────────────────────────────────────────
  it('turns the page at a key pressed the moment the page count shows', async () => {
    const pressed = new Promise<void>((resolve) => {
      const drawn = new MutationObserver(() => {
        if (screen.queryByTestId('pdf-page-indicator') === null) return
        drawn.disconnect()
        fireEvent.keyDown(screen.getByTestId('pdf-viewer-container'), { key: 'ArrowRight' })
        resolve()
      })
      drawn.observe(document.body, { childList: true, subtree: true })
    })
    render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:x" filename="a.pdf" />)
    await pressed
    expect(lastViewer?.currentPageNumber).toBe(2)
    expect(await screen.findByText('Page 2 / 5')).toBeInTheDocument()
  })

  describe('its keys', () => {
    /** Presses `init`, and whether the app, which listens on `window`, heard it too. */
    function appHears(init: KeyboardEventInit): boolean {
      const app = vi.fn()
      window.addEventListener('keydown', app)
      fireEvent.keyDown(document.activeElement ?? document.body, init)
      window.removeEventListener('keydown', app)
      return app.mock.calls.length > 0
    }

    beforeEach(async () => {
      render(<PdfViewerDialog open onOpenChange={vi.fn()} fileUrl="blob:x" filename="a.pdf" />)
      await screen.findByTestId('pdf-nav')
    })

    it('go to the pages from the start', () => {
      expect(screen.getByTestId('pdf-viewer-container')).toHaveFocus()
    })

    it('zoom the PDF and not the app', () => {
      expect(appHears({ key: '=', ctrlKey: true })).toBe(false)
      expect(lastViewer?.updateScale).toHaveBeenLastCalledWith({ steps: 1 })
      expect(appHears({ key: '-', ctrlKey: true })).toBe(false)
      expect(lastViewer?.updateScale).toHaveBeenLastCalledWith({ steps: -1 })
      expect(appHears({ key: '0', ctrlKey: true })).toBe(false)
      expect(lastViewer?.currentScaleValue).toBe('page-width')
    })

    it('leave the arrows left and right to a page wider than the reader', () => {
      const pages = screen.getByTestId('pdf-viewer-container')
      Object.defineProperty(pages, 'scrollWidth', { value: 900 })
      fireEvent.keyDown(pages, { key: 'ArrowRight' })
      expect(lastViewer?.currentPageNumber).toBe(1)
      fireEvent.keyDown(pages, { key: 'PageDown' })
      expect(lastViewer?.currentPageNumber).toBe(2)
    })

    it('open the search, which Escape closes before the reader', async () => {
      const user = userEvent.setup()
      expect(appHears({ key: 'f', ctrlKey: true })).toBe(false)
      const field = screen.getByRole('textbox', { name: t('pdfViewer.find') })
      expect(field).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(field).not.toBeInTheDocument()
      expect(screen.getByTestId('pdf-viewer-container')).toHaveFocus()
    })
  })

  it('has no a11y violations when open', async () => {
    const { container } = render(
      <PdfViewerDialog
        open
        onOpenChange={vi.fn()}
        fileUrl="blob:t"
        filename="report.pdf"
        blockId="block-1"
        attachmentId="att-1"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText('report.pdf')).toBeInTheDocument()
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
