import { writeFile } from 'node:fs/promises'

import type { Page, TestInfo } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeSuggestionList,
  expect,
  focusBlockById,
  ipc,
  openPage,
  pasteFile,
  reopenPage,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * `/voice` on both recording routes. Where `MediaRecorder` records no format,
 * as on WebKitGTK, the dialog captures through an `AudioWorklet`,
 * encodes with WebCodecs `AudioEncoder('opus')` and writes Ogg itself;
 * Chromium's `MediaRecorder` is removed to force that route. Left in place, it
 * records WebM, as on Android and Windows. The fake microphone plays a tone.
 * The vitest DOM has no audio stack, so this is the lane where a real encoder
 * and a real `<audio>` read the file.
 */
// Merged into the config's launch options, which carry a cloud session's Chromium path.
test.use({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({
        ...launchOptions,
        args: [
          ...(launchOptions.args ?? []),
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
        ],
      })
    },
    { scope: 'worker' },
  ],
  permissions: ['microphone'],
})

/** BLOCK_GS_1, the first child of "Getting Started" in the mock seed. */
const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

interface AttachmentRow {
  id: string
  filename: string
  mime_type: string
  size_bytes: number
}

/** The attachments on BLOCK_GS_1, read back from the backend. */
async function attachmentsOnBlock(page: Page) {
  return page.evaluate(async (blockId) => {
    const { invoke } = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__
    return (await invoke('list_attachments', { blockId })) as AttachmentRow[]
  }, BLOCK_GS_1)
}

async function openVoiceDialog(page: Page) {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlockById(page, BLOCK_GS_1)
  await typeSlashCommand(page, 'voice')
  await activeSuggestionList(page)
    .locator('[data-testid="suggestion-item"]', { hasText: 'VOICE' })
    .click()
  return activeDialog(page)
}

/**
 * Records a note of `seconds` into BLOCK_GS_1 and saves it; checks the player
 * that appears, then again after leaving the page and coming back, and returns
 * the attachment row.
 */
async function recordVoiceNote(page: Page, seconds = 1) {
  // Every `timeupdate` an `<audio>` fires, which is what moves the native controls' playhead.
  await page.addInitScript(() => {
    const seen: number[] = []
    Object.assign(window, { __audioTimeUpdates: seen })
    document.addEventListener(
      'timeupdate',
      (event) => seen.push((event.target as HTMLMediaElement).currentTime),
      true,
    )
  })
  const dialog = await openVoiceDialog(page)
  const started = Date.now()
  await dialog.getByRole('button', { name: 'Record' }).click()
  const heard = dialog.getByTestId('microphone-level').locator('span')
  await expect.poll(async () => (await heard.boundingBox())?.width ?? 0).toBeGreaterThan(10)
  await expect(dialog.getByRole('timer', { name: 'Recording time' })).toHaveText(
    new RegExp(`^0:0[${seconds}-9]$`),
  )
  await dialog.getByRole('button', { name: 'Stop and save' }).click()
  await expect(dialog).toBeHidden()
  const longest = (Date.now() - started) / 1000
  await expectLengthBeforePlay(page, seconds, longest)

  await reopenPage(page, 'Getting Started')
  await expectLengthBeforePlay(page, seconds, longest)
  const rows = await attachmentsOnBlock(page)
  expect(rows).toHaveLength(1)
  return rows[0]
}

/**
 * The player knows the note's length, the `seconds` recorded and at most
 * `longest`, without being played, and its playhead never left the start.
 */
async function expectLengthBeforePlay(page: Page, seconds: number, longest: number) {
  const player = page.getByLabel(/^Audio voice-note-/)
  await expect(player).toBeAttached()
  await expect
    .poll(() => player.evaluate((audio: HTMLAudioElement) => audio.duration))
    .toBeLessThan(longest)
  const state = await player.evaluate((audio: HTMLAudioElement) => ({
    duration: audio.duration,
    currentTime: audio.currentTime,
    paused: audio.paused,
    played: audio.played.length,
    timeUpdates: (window as unknown as { __audioTimeUpdates: number[] }).__audioTimeUpdates,
  }))
  expect(state.duration).toBeGreaterThan(seconds - 0.5)
  expect(state.currentTime).toBe(0)
  expect(state.paused).toBe(true)
  expect(state.played).toBe(0)
  expect(state.timeUpdates.filter((time) => time !== 0)).toEqual([])
}

test('records a voice note as Ogg Opus where MediaRecorder cannot record @attachments', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: undefined })
  })
  const row = await recordVoiceNote(page)
  expect(row?.mime_type).toBe('audio/ogg')
  expect(row?.filename).toMatch(/^voice-note-.*\.ogg$/)
  expect(row?.size_bytes).toBeGreaterThan(1000)
})

/**
 * Chromium's `MediaRecorder` (Android, Windows) writes WebM with no Duration
 * element, so `<audio>` reports `Infinity` until it has played the note to the
 * end, unless the player has the element find the length on load.
 */
test('a WebM voice note shows its length before it is played @attachments', async ({ page }) => {
  // Of a shorter one Chromium often knows the length by itself.
  const row = await recordVoiceNote(page, 3)
  expect(row?.mime_type).toBe('audio/webm')
  expect(row?.filename).toMatch(/^voice-note-.*\.webm$/)
})

/** Type `/attach` on BLOCK_GS_2 and pick the file at `path`, whose type is the browser's to say. */
async function attachToSecondBlock(page: Page, path: string) {
  await focusBlockById(page, SEED_IDS.BLOCK_GS_2)
  await typeSlashCommand(page, 'attach')
  const chooserOpened = page.waitForEvent('filechooser')
  await activeSuggestionList(page)
    .locator('[data-testid="suggestion-item"]', { hasText: 'ATTACH' })
    .click()
  await (await chooserOpened).setFiles(path)
}

async function savedAs(testInfo: TestInfo, name: string, base64: string) {
  const path = testInfo.outputPath(name)
  await writeFile(path, Buffer.from(base64, 'base64'))
  return path
}

test('a voice note saved to disk attaches again, picked or pasted @attachments', async ({
  page,
}, testInfo) => {
  const note = await recordVoiceNote(page)
  const base64 = await page.evaluate(async (attachmentId) => {
    const { invoke } = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<ArrayBuffer> }
      }
    ).__TAURI_INTERNALS__
    const bytes = new Uint8Array(await invoke('read_attachment', { attachmentId }))
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  }, note?.id)

  const stored = async () =>
    (await ipc<AttachmentRow[]>(page, 'list_attachments', { blockId: SEED_IDS.BLOCK_GS_2 })).map(
      (row) => [row.filename, row.mime_type, row.size_bytes],
    )
  const picked = ['picked.webm', 'audio/webm', note?.size_bytes]
  await attachToSecondBlock(page, await savedAs(testInfo, 'picked.webm', base64))
  await expect.poll(stored).toEqual([picked])
  // Chromium labels every `.webm` file video.
  await pasteFile(page.locator('[data-testid="block-editor"] [contenteditable="true"]'), {
    name: 'pasted.webm',
    type: 'video/webm',
    base64,
  })
  await expect.poll(stored).toEqual([picked, ['pasted.webm', 'audio/webm', note?.size_bytes]])

  await reopenPage(page, 'Getting Started')
  await expect(page.getByLabel('Audio picked.webm')).toBeAttached()
  await expect(page.getByLabel('Audio pasted.webm')).toBeAttached()
})

test('a WebM with a picture is refused as a video @attachments', async ({ page }, testInfo) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    const paint = setInterval(() => canvas.getContext('2d')?.fillRect(0, 0, 9, 9), 20)
    const recorder = new MediaRecorder(canvas.captureStream(), { mimeType: 'video/webm' })
    const recorded = new Promise<Blob>((resolve) => {
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) resolve(event.data)
      })
    })
    recorder.start(200)
    const bytes = new Uint8Array(await (await recorded).arrayBuffer())
    recorder.stop()
    clearInterval(paint)
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  })

  await attachToSecondBlock(page, await savedAs(testInfo, 'clip.webm', base64))
  await expect(
    page.locator('[data-sonner-toast]').getByText('clip.webm cannot be attached'),
  ).toBeVisible()
  expect(await ipc(page, 'list_attachments', { blockId: SEED_IDS.BLOCK_GS_2 })).toEqual([])
})

test('cancelling a recording attaches nothing and releases the microphone @attachments', async ({
  page,
}) => {
  // Every track the dialog opens, so the test can see whether it was stopped.
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = []
    Object.assign(window, { __micTracks: tracks })
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints)
      tracks.push(...stream.getTracks())
      return stream
    }
  })
  const dialog = await openVoiceDialog(page)
  await dialog.getByRole('button', { name: 'Record' }).click()
  await expect(dialog.getByRole('timer', { name: 'Recording time' })).toHaveText('0:02', {
    timeout: 10_000,
  })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __micTracks: MediaStreamTrack[] }).__micTracks.map(
          (track) => track.readyState,
        ),
      ),
    )
    .toEqual(['ended'])
  await reopenPage(page, 'Getting Started')
  expect(await attachmentsOnBlock(page)).toEqual([])
})

/**
 * Chromium under Playwright never reports a blocked microphone the way a user
 * sees it: the fake prompt grants it whatever the permission says, and without
 * the prompt it answers `NotSupportedError`. So the request is stubbed to reject
 * as a blocked site does, with `NotAllowedError`.
 */
test('a denied microphone says so and records nothing @attachments', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
  })
  const dialog = await openVoiceDialog(page)
  await dialog.getByRole('button', { name: 'Record' }).click()
  await expect(
    page.locator('[data-sonner-toast]').getByText('Microphone access was denied', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Record' })).toBeEnabled()
  await expect(dialog.getByRole('timer', { name: 'Recording time' })).toHaveText('0:00')

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await reopenPage(page, 'Getting Started')
  expect(await attachmentsOnBlock(page)).toEqual([])
})
