import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { activeDialog, attachFile, expect, openPage, test, waitForBoot } from './helpers'
import { SCANNED_PDF } from './helpers/scanned-pdf'

// Pdfjs-dist v5 → v6 major bump. The worker is hand-vendored at
// public/pdf.worker.min.mjs and pdfjs requires the API and worker versions
// to match EXACTLY, or getDocument() throws "The API version … does not
// match the Worker version …". This smoke test drives the *same* call shape
// PdfViewerDialog.tsx uses (workerSrc='/pdf.worker.min.mjs' + getDocument →
// getPage → getViewport → render{canvasContext,viewport,canvas:null}) against
// a real 1-page PDF, in the real browser, served by vite. It asserts the
// version match, that the page parses, and that pixels actually get painted.
//
// EVERY pdfjs-dist bump (including Dependabot's) must re-vendor the worker in
// the same commit, or this spec goes red and PDF attachments stop opening:
//   cp node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs public/pdf.worker.min.mjs
//   printf '\n' >> public/pdf.worker.min.mjs
// then update the pinned `result.version` assertion below to the new version.
// The trailing newline is NOT optional: npm's build output ends without one,
// the repo's end-of-file-fixer hook adds it, and a bare `cp` therefore aborts
// the commit. The vendored file is the npm artifact plus exactly one \n —
// verified by sha256 of `head -c -1 public/pdf.worker.min.mjs` against
// node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs. The legacy build,
// because the other one calls built-ins an older WebView lacks (#8334).
//
// When this spec fails, Playwright surfaces only a bare `UnknownErrorException`
// — the version-mismatch text never reaches the log. Do not go hunting for a
// rendering bug; check the worker version first.

// Minimal valid 1-page PDF ("Hi 6.0"), generated offline.
const PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAyMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAzNyA+PgpzdHJlYW0KQlQgL0YxIDI0IFRmIDUwIDEwMCBUZCAoSGkgNi4wKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMyOCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjM5OAolJUVPRg=='

test('pdfjs v6 worker + API render the vendored worker without version mismatch @attachments', async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))

  await page.goto('/')

  const result = await page.evaluate(async (b64) => {
    // Import the same package the app imports; vite serves it in dev.
    // Non-literal specifier so tsc doesn't try to resolve the runtime URL.
    const pdfPath = '/node_modules/pdfjs-dist/legacy/build/pdf.min.mjs'
    const pdfjs = (await import(/* @vite-ignore */ pdfPath)) as typeof import('pdfjs-dist')
    // Same worker the app wires up — the hand-vendored file under public/.
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)

    const doc = await pdfjs.getDocument({ data: bytes }).promise
    const numPages = doc.numPages
    const pg = await doc.getPage(1)
    const viewport = pg.getViewport({ scale: 1.5 })

    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d canvas context')
    // Exact render-param shape from PdfViewerDialog.tsx.
    await pg.render({ canvasContext: ctx, viewport, canvas: null }).promise

    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let paintedPixels = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) paintedPixels++

    return { version: pdfjs.version, numPages, w: canvas.width, h: canvas.height, paintedPixels }
  }, PDF_B64)

  // API version must equal the vendored worker version (else getDocument would
  // have rejected before we got here).
  expect(result.version).toBe('6.5.438')
  expect(result.numPages).toBe(1)
  expect(result.w).toBeGreaterThan(0)
  expect(result.h).toBeGreaterThan(0)
  // The page actually rasterised (text "Hi 6.0" paints pixels).
  expect(result.paintedPixels).toBeGreaterThan(0)
  // No "API version does not match the Worker version" (or any) page error.
  expect(pageErrors.join('\n')).not.toMatch(/does not match the Worker version/i)
})

/** Takes away what pdf.js calls and WebView 125, the oldest a PDF shows in, lacks (#8334). */
const LIKE_WEBVIEW_125 = `
  delete Map.prototype.getOrInsert
  delete Map.prototype.getOrInsertComputed
  delete WeakMap.prototype.getOrInsert
  delete WeakMap.prototype.getOrInsertComputed
  delete Math.sumPrecise
  delete Promise.try
  delete RegExp.escape
  delete URL.parse
  delete Uint8Array.fromBase64
  delete Uint8Array.prototype.toBase64
  delete Uint8Array.prototype.toHex
`

test('the reader opens and searches a PDF in an older WebView @attachments', async ({ page }) => {
  await page.addInitScript(LIKE_WEBVIEW_125)
  await page.route('**/pdf.worker.min.mjs', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: LIKE_WEBVIEW_125 + (await response.text()) })
  })
  await waitForBoot(page)
  await attachFile(
    page,
    SEED_IDS.BLOCK_GS_1,
    'report.pdf',
    'application/pdf',
    Buffer.from(PDF_B64, 'base64'),
  )
  await openPage(page, 'Getting Started')
  await page.getByRole('button', { name: 'Open file report.pdf' }).click()

  const reader = activeDialog(page)
  await expect(reader.getByTestId('pdf-page-indicator')).toHaveText('Page 1 / 1', {
    timeout: 15000,
  })
  await expect(reader.locator('.textLayer')).toHaveText('Hi 6.0')

  await page.keyboard.press('Control+f')
  // The full stop goes through `RegExp.escape`.
  await reader.getByRole('textbox', { name: 'Find in PDF' }).fill('6.0')
  await expect(reader.getByTestId('pdf-find-counter')).toHaveText('1 of 1')
})

test('the reader shows scanned pages and Japanese text without its font @attachments', async ({
  page,
}) => {
  await waitForBoot(page)
  await attachFile(
    page,
    SEED_IDS.BLOCK_GS_1,
    'scan.pdf',
    'application/pdf',
    Buffer.from(SCANNED_PDF),
  )
  await openPage(page, 'Getting Started')
  await page.getByRole('button', { name: 'Open file scan.pdf' }).click()

  const reader = activeDialog(page)
  await expect(reader.locator('.textLayer')).toHaveText('日本語', { timeout: 15000 })
  /** The colour at a point of the 200 x 200 page, from its top left. */
  const colourAt = (x: number, y: number) =>
    reader.locator('.page canvas').evaluate(
      (canvas, [px, py]) => {
        const { width, height } = canvas as HTMLCanvasElement
        const context = (canvas as HTMLCanvasElement).getContext('2d')
        return [
          ...(context?.getImageData((px / 200) * width, (py / 200) * height, 1, 1).data ?? []),
        ]
      },
      [x, y] as const,
    )
  await expect.poll(() => colourAt(50, 50)).toEqual([0, 0, 0, 255])
  await expect.poll(() => colourAt(150, 50)).toEqual([200, 0, 0, 255])
})
