// @real-backend
import { readFile, truncate, writeFile } from 'node:fs/promises'

import type { FileChooser, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionList,
  attachFile,
  blurEditors,
  drawnPng,
  expect,
  expect44,
  focusBlockById,
  navigateToView,
  openPage,
  openPageMobile,
  reopenPage,
  seedSearchBlocks,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for the attachments lifecycle.
 *
 * Covers:
 *   1. Empty state — no attachment badges when blocks have no attachments
 *   2. Attachment section exists — badge appears, toggles list, shows details
 *   3. Delete attachment — two-click confirmation flow removes attachment
 *   4. Rename attachment — survives reopening the page; History lists the op
 *   5. `/attach` through the file chooser — an allowed file attaches; a
 *      disallowed type or an oversized file is refused with a toast and no row
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   BLOCK_GS_1 ('0000000000000000000B10CK01') — first child of "Getting Started"
 *
 * Attachments are added through the real command (`attachFile`) before the
 * page that shows them is opened.
 */

const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

/** A block's attachment rows as the mock backend holds them, not as the UI last rendered them. */
async function listAttachmentRows(
  page: Page,
  blockId: string,
): Promise<Array<{ filename: string; mime_type: string; size_bytes: number }>> {
  return page.evaluate(async (bId) => {
    const invoke = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__.invoke
    const rows = (await invoke('list_attachments', { blockId: bId })) as Array<{
      filename: string
      mime_type: string
      size_bytes: number
    }>
    return rows.map(({ filename, mime_type, size_bytes }) => ({ filename, mime_type, size_bytes }))
  }, blockId)
}

// ===========================================================================
// 1. Empty state — no attachments
// ===========================================================================

test.describe('Attachment empty state @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('no attachment badges when blocks have no attachments', async ({ page }) => {
    await openPage(page, 'Getting Started')
    // When no block has attachments, no attachment badges should render
    await expect(page.getByTestId('attachment-badge')).toHaveCount(0)
  })
})

// ===========================================================================
// 2. Attachment section exists — badge, list, details
// ===========================================================================

test.describe('Attachment section exists @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('attachment badge appears and shows count', async ({ page }) => {
    // Seed an attachment before navigating to the page
    await attachFile(page, BLOCK_GS_1, 'notes.pdf', 'application/pdf', new Uint8Array(24576))

    await openPage(page, 'Getting Started')

    // Badge should be visible on the first block
    const badge = page.getByTestId('attachment-badge').first()
    await expect(badge).toBeVisible()
    await expect(badge).toContainText('1')

    // The file starts where the text above it does.
    const block = page.locator(`[data-testid="sortable-block"][data-block-id="${BLOCK_GS_1}"]`)
    const text = await block.getByTestId('block-static').locator('p, span').first().boundingBox()
    const file = await block.getByTestId('attachment-section').getByRole('button').boundingBox()
    expect(file?.x).toBeCloseTo(text?.x ?? Number.NaN, 0)
  })

  test('clicking badge toggles attachment list open', async ({ page }) => {
    await attachFile(page, BLOCK_GS_1, 'screenshot.png', 'image/png', new Uint8Array(54321))

    await openPage(page, 'Getting Started')

    const badge = page.getByTestId('attachment-badge').first()
    await expect(badge).toBeVisible()

    // aria-expanded should be false before clicking
    await expect(badge).toHaveAttribute('aria-expanded', 'false')

    // Click to expand the attachment list
    await badge.click()

    // aria-expanded should now be true
    await expect(badge).toHaveAttribute('aria-expanded', 'true')

    // The attachment list should show the filename
    const list = page.getByRole('list', { name: 'Attachments' })
    await expect(list).toBeVisible()
    await expect(list.getByText('screenshot.png')).toBeVisible()
  })

  test('attachment list renders file details (name, size, time)', async ({ page }) => {
    // 1 048 576 bytes = exactly 1.0 MB
    await attachFile(page, BLOCK_GS_1, 'document.pdf', 'application/pdf', new Uint8Array(1048576))

    await openPage(page, 'Getting Started')

    // Expand attachment list
    await page.getByTestId('attachment-badge').first().click()

    const list = page.getByRole('list', { name: 'Attachments' })
    await expect(list).toBeVisible()

    // Verify filename
    await expect(list.getByText('document.pdf')).toBeVisible()
    // Verify human-readable size
    await expect(list.getByText('1.0 MB')).toBeVisible()
    // Verify relative timestamp (created just now)
    await expect(list.getByText('just now')).toBeVisible()
  })
})

// ===========================================================================
// 3. Delete attachment
// ===========================================================================

test.describe('Delete attachment @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('delete attachment via two-click confirmation removes it', async ({ page }) => {
    await attachFile(page, BLOCK_GS_1, 'report.pdf', 'application/pdf', new Uint8Array(99999))

    await openPage(page, 'Getting Started')

    // Expand attachment list
    await page.getByTestId('attachment-badge').first().click()

    const list = page.getByRole('list', { name: 'Attachments' })
    await expect(list.getByText('report.pdf')).toBeVisible()

    // Hover the list item to reveal the delete button (`hover-reveal`)
    const listItem = list.getByRole('listitem').filter({ hasText: 'report.pdf' })
    await listItem.hover()

    // First click on delete — shows confirmation toast
    const deleteBtn = page.getByRole('button', { name: /delete attachment report\.pdf/i })
    await deleteBtn.click()

    await expect(page.getByText('Click the delete button again to confirm.')).toBeVisible()

    // Second click — confirms deletion. Arming CHANGES the accessible name
    // (#2281 item 9: aria-label becomes "Click again to confirm deleting …" +
    // aria-pressed), so the original name-based locator no longer matches —
    // re-locate via the armed name.
    const armedBtn = page.getByRole('button', {
      name: /click again to confirm deleting report\.pdf/i,
    })
    await armedBtn.click()

    // Success toast
    await expect(page.getByText(/Deleted report\.pdf/i)).toBeVisible()

    // SortableBlock unmounts both the attachment badge and the AttachmentList
    // when `attachmentCount > 0` becomes false (SortableBlock.tsx:368) — the
    // EmptyState inside AttachmentList is never rendered through this flow.
    // Confirm the deletion by waiting for both surfaces to disappear.
    await expect(page.getByTestId('attachment-badge')).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Attachments' })).toHaveCount(0)
  })
})

// ===========================================================================
// 4. Rename attachment
// ===========================================================================

test.describe('Rename attachment @attachments @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a renamed attachment keeps its new name after reopening the page, and History lists the rename', async ({
    page,
  }) => {
    await attachFile(page, BLOCK_GS_1, 'notes.pdf', 'application/pdf', new Uint8Array(24576))
    await openPage(page, 'Getting Started')

    const paperclip = page.getByRole('button', { name: '1 attachment', exact: true })
    await paperclip.click()
    const list = page.getByRole('list', { name: 'Attachments' })
    await list.getByRole('listitem').filter({ hasText: 'notes.pdf' }).hover()
    await page.getByRole('button', { name: 'Rename attachment notes.pdf', exact: true }).click()
    const input = page.getByRole('textbox', { name: 'Rename attachment notes.pdf', exact: true })
    await input.fill('renamed.pdf')
    // It keeps the focus where it is, so the field goes without losing it first.
    await paperclip.click()

    await expect(list).toHaveCount(0)
    await expect
      .poll(() => listAttachmentRows(page, BLOCK_GS_1))
      .toEqual([{ filename: 'renamed.pdf', mime_type: 'application/pdf', size_bytes: 24576 }])

    await reopenPage(page, 'Getting Started')
    await page.getByRole('button', { name: '1 attachment', exact: true }).click()
    const reopened = page.getByRole('list', { name: 'Attachments' })
    await expect(reopened.getByText('renamed.pdf', { exact: true })).toBeVisible()
    await expect(reopened.getByText('notes.pdf', { exact: true })).toHaveCount(0)

    await navigateToView(page, 'History')
    const renameEntry = page.locator('[data-history-item]').filter({
      has: page.locator('[data-testid="history-type-badge"][data-op-type="rename_attachment"]'),
    })
    await expect(renameEntry).toHaveCount(1)
    await expect(renameEntry).toContainText('notes.pdf → renamed.pdf')
  })
})

// ===========================================================================
// 5. /attach through the file chooser
// ===========================================================================

/** `MAX_ATTACHMENT_BYTES` in `src/lib/file-utils.ts`. */
const MAX_ATTACHMENT_BYTES = 52_428_800

const HELLO_TXT = {
  name: 'hello.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('hello, agaric'),
}

function toast(page: Page, text: string) {
  return page.locator('[data-sonner-toast]').getByText(text, { exact: true })
}

/** Run `/attach` on BLOCK_GS_1 and answer the file chooser it opens with `files`. */
async function attachThroughSlashCommand(
  page: Page,
  files: Parameters<FileChooser['setFiles']>[0],
) {
  await focusBlockById(page, BLOCK_GS_1)
  await typeSlashCommand(page, 'attach')
  const chooserOpened = page.waitForEvent('filechooser')
  await activeSuggestionList(page)
    .getByRole('option', { name: /ATTACH — Attach file to block/ })
    .click()
  await (await chooserOpened).setFiles(files)
}

/**
 * A refusal writes nothing, so there is no event to wait on before reading the
 * block's rows, and a read straight after the toast would run ahead of any
 * upload a broken guard let through. An allowed attach issued afterwards is the
 * anchor: once its row has landed, the block must hold that row alone.
 */
async function expectOnlyALaterAllowedAttachLands(page: Page) {
  await blurEditors(page)
  await attachThroughSlashCommand(page, HELLO_TXT)
  await expect(toast(page, 'Attached "hello.txt"')).toBeVisible()
  const rows = await listAttachmentRows(page, BLOCK_GS_1)
  expect(rows.map((row) => row.filename)).toEqual(['hello.txt'])
}

test.describe('/attach through the file chooser @attachments @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('an allowed file attaches to the block', async ({ page }) => {
    await attachThroughSlashCommand(page, HELLO_TXT)

    await expect(toast(page, 'Attached "hello.txt"')).toBeVisible()
    await expect
      .poll(() => listAttachmentRows(page, BLOCK_GS_1))
      .toEqual([{ filename: 'hello.txt', mime_type: 'text/plain', size_bytes: 13 }])
    await expect(page.getByRole('button', { name: '1 attachment', exact: true })).toBeVisible()
  })

  test('a disallowed type is refused with a toast and leaves no attachment row', async ({
    page,
  }) => {
    await attachThroughSlashCommand(page, {
      name: 'setup.exe',
      mimeType: 'application/x-msdownload',
      buffer: Buffer.from('MZ'),
    })

    await expect(
      toast(
        page,
        'setup.exe cannot be attached. Images, audio, text, PDF, JSON, ZIP and tar files can.',
      ),
    ).toBeVisible()
    await expectOnlyALaterAllowedAttachLands(page)
  })

  test('a file over the size cap is refused with a toast and leaves no attachment row', async ({
    page,
  }, testInfo) => {
    // A path, not a Buffer: Playwright refuses a buffer payload of 50 MiB or
    // more, and the cap is exactly 50 MiB. `truncate` extends the empty file
    // sparsely, so nothing is written to disk.
    const oversized = testInfo.outputPath('oversized.png')
    await writeFile(oversized, '')
    await truncate(oversized, MAX_ATTACHMENT_BYTES + 1)

    await attachThroughSlashCommand(page, oversized)

    await expect(
      toast(page, 'File is 50.0 MB — max is 50 MB. Compress it and try again.'),
    ).toBeVisible()
    await expectOnlyALaterAllowedAttachLands(page)
  })
})

// ===========================================================================
// 6. A transcript seeks its recording
// ===========================================================================

/** `seconds` of 8 kHz, 8-bit mono silence as a WAV file, which Chromium plays. */
function silentWav(seconds: number): number[] {
  const samples = 8000 * seconds
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // one channel
  header.writeUInt32LE(8000, 24) // sample rate
  header.writeUInt32LE(8000, 28) // byte rate
  header.writeUInt16LE(1, 32) // block align
  header.writeUInt16LE(8, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(samples, 40)
  return [...header, ...Array.from({ length: samples }, () => 128)]
}

const STANDUP_TRANSCRIPT = '[00:00] **Alice:** Morning.\n\n[00:12] **Bob:** Hi.'

test.describe('A transcript seeks its recording @attachments', () => {
  test('a timestamp moves the player there and marks its segment current, after reopening too', async ({
    page,
  }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'standup.transcript.md', 'text/markdown', STANDUP_TRANSCRIPT)
    await attachFile(page, BLOCK_GS_1, 'standup.wav', 'audio/wav', silentWav(20))

    const seekFromTranscript = async () => {
      const section = page.getByTestId('attachment-section')
      const player = section.getByLabel('Audio standup.wav')
      // The recording's card comes first, player on top, though the transcript was attached first.
      const card = section.locator(':scope > *').first()
      await expect(card).toHaveAttribute('data-testid', 'recording-card')
      await expect(card.locator(':scope > *').first()).toHaveAttribute(
        'data-testid',
        'attachment-audio',
      )
      const toggle = section.getByRole('button', { name: 'Transcript', exact: true })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await toggle.click()

      await section.getByRole('button', { name: 'Seek to 0:12', exact: true }).click()

      await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(12)
      await expect(
        section.locator('[data-testid="transcript-segment"][aria-current="true"]'),
      ).toHaveText('Bob0:12Hi.')
    }

    await openPage(page, 'Getting Started')
    await seekFromTranscript()

    await reopenPage(page, 'Getting Started')
    await seekFromTranscript()
  })
})

test.describe('The audio player’s controls @attachments', () => {
  test('Play and Pause flip the player, the speed cycles its rate, and Download saves the recording', async ({
    page,
  }) => {
    await waitForBoot(page)
    const wav = silentWav(20)
    await attachFile(page, BLOCK_GS_1, 'standup.wav', 'audio/wav', wav)
    await openPage(page, 'Getting Started')
    const player = page.getByTestId('attachment-audio')
    const audio = player.getByLabel('Audio standup.wav')
    await expect(player.getByText('0:00 / 0:20')).toBeVisible()
    const paused = () => audio.evaluate((el: HTMLAudioElement) => el.paused)
    expect(await paused()).toBe(true)

    await player.getByRole('button', { name: 'Play standup.wav' }).click()
    await expect.poll(paused).toBe(false)
    await player.getByRole('button', { name: 'Pause standup.wav' }).click()
    await expect.poll(paused).toBe(true)
    await expect(player.getByRole('button', { name: 'Play standup.wav' })).toBeVisible()

    const rate = () => audio.evaluate((el: HTMLAudioElement) => el.playbackRate)
    for (const [from, to] of [
      ['1×', 1.25],
      ['1.25×', 1.5],
      ['1.5×', 2],
      ['2×', 1],
    ] as const) {
      await player.getByRole('button', { name: `Playback speed ${from}` }).click()
      await expect.poll(rate).toBe(to)
    }
    await expect(player.getByRole('button', { name: 'Playback speed 1×' })).toBeVisible()

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      player.getByRole('button', { name: 'Download standup.wav' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('standup.wav')
    const saved = await download.path()
    expect([...(await readFile(saved))]).toEqual(wav)
  })
})

test.describe('A recording in a long page @attachments @editor', () => {
  test('plays on, and stays where it was stopped, when it scrolls out of sight', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedSearchBlocks(
      page,
      Array.from({ length: 60 }, (_, i) => ({
        content: `Note ${i}`,
        parentId: SEED_IDS.PAGE_GETTING_STARTED,
      })),
    )
    await attachFile(page, BLOCK_GS_1, 'standup.wav', 'audio/wav', silentWav(60))
    await openPage(page, 'Getting Started')
    const audio = page.getByLabel('Audio standup.wav')
    const state = () =>
      audio.evaluate((el: HTMLAudioElement) => ({ paused: el.paused, begun: el.currentTime > 0 }))
    const outOfSight = async () => {
      await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
      // By now the rows at the top are placeholders.
      await expect(page.getByText('Note 0', { exact: true })).toHaveCount(0)
    }

    await page.getByRole('button', { name: 'Play standup.wav' }).click()
    await expect.poll(state).toEqual({ paused: false, begun: true })
    await outOfSight()
    expect(await state()).toEqual({ paused: false, begun: true })

    await page.getByRole('button', { name: 'Pause standup.wav' }).click()
    await outOfSight()
    expect(await state()).toEqual({ paused: true, begun: true })
  })
})

test.describe('More’s Attach file… @attachments @editor @mobile', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 839 } })

  test('attaches the photos picked to the block being edited, in block and page mode', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    const pick = async (names: string[]) => {
      await page
        .getByTestId('formatting-toolbar')
        .getByRole('button', { name: 'More', exact: true })
        .tap()
      const opened = page.waitForEvent('filechooser')
      await page
        .getByTestId('toolbar-overflow-menu')
        .getByRole('button', { name: 'Attach file…', exact: true })
        .tap()
      const chooser = await opened
      expect(chooser.isMultiple()).toBe(true)
      // Once it has faded out the menu gives the focus back to the editor.
      await expect(page.getByTestId('toolbar-overflow-menu')).toHaveCount(0)
      const buffer = await drawnPng(page, 40, 30)
      await chooser.setFiles(names.map((name) => ({ name, mimeType: 'image/png', buffer })))
    }
    const names = async (id: string) =>
      (await listAttachmentRows(page, id)).map(({ filename }) => filename)

    await page.locator(`[data-testid="block-static"][data-block-id="${BLOCK_GS_1}"]`).tap()
    await pick(['lake.png', 'boat.png'])
    await expect.poll(() => names(BLOCK_GS_1)).toEqual(['lake.png', 'boat.png'])

    await blurEditors(page)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    await page.locator(`[data-page-block-id="${SEED_IDS.BLOCK_GS_3}"] .page-block-content`).tap()
    await pick(['shore.png', 'dusk.png'])
    await expect.poll(() => names(SEED_IDS.BLOCK_GS_3)).toEqual(['shore.png', 'dusk.png'])
  })
})

/**
 * The player draws its own controls; each is a 44 px target under a
 * coarse pointer, the seek bar across its whole track. jsdom has no layout, so
 * the check is here.
 */
test.describe('The audio player on a touch screen @attachments', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 915 } })

  test('has 44 px targets under a coarse pointer', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'standup.wav', 'audio/wav', silentWav(2))
    await openPageMobile(page, 'Getting Started')
    const player = page.getByTestId('attachment-audio')
    await expect(player.getByText('0:00 / 0:02')).toBeVisible()

    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    await expect44(player.getByRole('button', { name: 'Play standup.wav' }), 'play')
    await expect44(player.locator('[data-slot="slider"]'), 'seek bar')
    await expect44(player.getByRole('button', { name: 'Playback speed 1×' }), 'speed')
    await expect44(player.getByRole('button', { name: 'Download standup.wav' }), 'download')
  })
})
