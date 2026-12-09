// ---------------------------------------------------------------------------
// Real-webview `/voice` on WebKitGTK (#5730).
//
// WebKitGTK's `MediaRecorder` records no format, so the recorder captures
// through an `AudioWorklet` (a same-origin module, under the app's CSP), encodes
// with WebCodecs `AudioEncoder('opus')` through GStreamer, and writes Ogg
// itself. Under `AGARIC_E2E_SANDBOX` the microphone is WebKitGTK's mock
// capture device, a tone; the first case checks that device delivers a live
// track (#5717). It cannot pin `allow_capture_permission`: under WebDriver,
// WebKit grants `getUserMedia` itself and never asks the app. The mock-backed
// `e2e/voice-note-record.spec.ts` runs Chromium's encoder and player; only this
// lane plays the file in the engine Linux users have, from the bytes on disk.
//
// The last case is the image twin (#5365): a pasted PNG is an `attachments` row
// plus a file, the block holds only an `![name](attachment:<id>)` ref, and
// GatedImage resolves it with `read_attachment` into a `blob:` URL that WebKitGTK
// must decode under the app's real CSP. The same ref kept through an Edit-as-
// Markdown save is `e2e/inline-image-1434.spec.ts`, on the bridge.
//
// Globals (`$`, `browser`, `expect`) come from @wdio/globals — see helpers.ts.
// ---------------------------------------------------------------------------

import {
  ACTION_TIMEOUT,
  NAV_TIMEOUT,
  blockStaticByMarker,
  expectImageRendered,
  invoke,
  navigateTo,
  openNewPage,
  pasteFileIntoFocusedBlock,
  reopenPageByTitle,
  restartApp,
  runScopedMarker,
  typeMarkerVerified,
  waitForAppReady,
  waitForToast,
} from './helpers'

const PAGE = runScopedMarker('wdio-voice-page')
const BLOCK = runScopedMarker('wdio-voice-note')
const IMAGE_PAGE = runScopedMarker('wdio-img-page')
const IMAGE_BLOCK = runScopedMarker('wdio-img-holder')
const IMAGE_FILENAME = 'wdio-image.png'
// A 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

interface AttachmentRow {
  filename: string
  mime_type: string
  size_bytes: number
}

describe('Agaric real-webview voice note (#5730) @attachments @editor', () => {
  it('resolves getUserMedia({ audio: true }) with a live audio track (#5717)', async () => {
    await waitForAppReady()

    const outcome = await browser.execute(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        const states = stream.getAudioTracks().map((track) => track.readyState)
        for (const track of stream.getTracks()) track.stop()
        return { states }
      } catch (err) {
        // Not `error`: WebDriver reads a returned object with that key as a failed command.
        return { failure: err instanceof Error ? `${err.name}: ${err.message}` : String(err) }
      }
    })

    expect(outcome).toEqual({ states: ['live'] })
  })

  it('records Ogg Opus from the microphone, and the note plays after a round trip', async () => {
    await waitForAppReady()
    await openNewPage(PAGE)
    await typeMarkerVerified(BLOCK)
    // One key per call: WebKit coalesces identical adjacent keys sent together.
    for (const key of ' /voice') await browser.keys([key])
    const command = $('[data-testid="suggestion-item"]*=VOICE')
    await command.waitForClickable({ timeout: ACTION_TIMEOUT })
    await command.click()

    const dialog = $('[data-testid="voice-note-dialog"]')
    await dialog.waitForDisplayed({ timeout: ACTION_TIMEOUT })
    const record = dialog.$('button=Record')
    await record.waitForClickable({ timeout: ACTION_TIMEOUT })
    await record.click()
    const timer = dialog.$('[role="timer"]')
    await browser.waitUntil(
      async () => {
        const [minutes = 0, seconds = 0] = (await timer.getText()).split(':').map(Number)
        return minutes * 60 + seconds >= 3
      },
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the recording never reached three seconds' },
    )
    await dialog.$('button=Stop and save').click()
    await waitForToast('Voice note attached')

    await navigateTo('Journal')
    await reopenPageByTitle(PAGE)
    const block = blockStaticByMarker(BLOCK)
    await block.waitForDisplayed({ timeout: NAV_TIMEOUT })
    const blockId = await block.getAttribute('data-block-id')
    if (blockId === null) throw new Error('the voice note block has no data-block-id')

    const rows = await invoke<AttachmentRow[]>('list_attachments', { blockId })
    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row?.mime_type).toBe('audio/ogg')
    expect(row?.filename).toMatch(/^voice-note-.*\.ogg$/)
    expect(row?.size_bytes).toBeGreaterThan(1000)

    const player = `audio[aria-label="Audio ${row?.filename}"]`
    await $(player).waitForExist({ timeout: NAV_TIMEOUT })
    let duration = Number.NaN
    await browser.waitUntil(
      async () => {
        duration = await browser.execute(
          (selector: string) =>
            document.querySelector<HTMLAudioElement>(selector)?.duration ?? Number.NaN,
          player,
        )
        return duration > 0
      },
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the voice note never reported a duration' },
    )
    // Three seconds on the timer, give or take the start-up and the click.
    expect(duration).toBeGreaterThan(2.5)
    expect(duration).toBeLessThan(4.5)
  })

  // The note the case above recorded: an `it` sees the ones before it in its file.
  it('plays the note back after the app restarts', async () => {
    await restartApp()
    await reopenPageByTitle(PAGE)
    const block = blockStaticByMarker(BLOCK)
    await block.waitForDisplayed({ timeout: NAV_TIMEOUT })
    const blockId = await block.getAttribute('data-block-id')
    if (blockId === null) throw new Error('the voice note block has no data-block-id')
    const [row] = await invoke<AttachmentRow[]>('list_attachments', { blockId })
    if (row === undefined) throw new Error('the voice note is gone after the restart')

    const player = `audio[aria-label="Audio ${row.filename}"]`
    await $(player).waitForExist({ timeout: NAV_TIMEOUT })
    // Muted, so the webview's autoplay policy lets a script start it.
    await browser.execute((selector: string) => {
      const audio = document.querySelector<HTMLAudioElement>(selector)
      if (audio === null) throw new Error(`no ${selector}`)
      audio.muted = true
      void audio.play()
    }, player)
    await browser.waitUntil(
      () =>
        browser.execute(
          (selector: string) =>
            (document.querySelector<HTMLAudioElement>(selector)?.currentTime ?? 0) > 1,
          player,
        ),
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the voice note never played after the restart' },
    )
  })

  it('renders a pasted PNG from its stored bytes after leaving the page (#5365)', async () => {
    await openNewPage(IMAGE_PAGE)
    await typeMarkerVerified(IMAGE_BLOCK)
    await pasteFileIntoFocusedBlock(PNG_BASE64, IMAGE_FILENAME, 'image/png')
    await waitForToast(`Attached "${IMAGE_FILENAME}"`)

    await navigateTo('Journal')
    await reopenPageByTitle(IMAGE_PAGE)
    const block = blockStaticByMarker(IMAGE_BLOCK)
    await block.waitForDisplayed({ timeout: NAV_TIMEOUT })
    const id = await block.getAttribute('data-block-id')
    if (id === null) throw new Error('the image block has no data-block-id')
    await expectImageRendered(id, 'after the round trip')
  })
})
