// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeSuggestionList,
  attachFile,
  closePageProperties,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openPageProperties,
  reopenPage,
  runPaletteCommand,
  showJournalPages,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * `/meeting`: the dialog makes the meeting page from a template, with
 * `#meeting` and the `meeting_date` built-in, puts the files on its recording
 * block and links the page from the block the command ran in. Checked by
 * following the link, then again after leaving the page and coming back.
 */

/** BLOCK_GS_1, the first child of "Getting Started" in the mock seed. */
const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

/** Today by the browser's clock, or `ahead` days after it. */
async function today(page: Page, ahead = 0): Promise<string> {
  return page.evaluate((days) => {
    const d = new Date()
    d.setDate(d.getDate() + days)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }, ahead)
}

/** Today as a date field shows it. */
const shownToday = (day: string): string =>
  new Date(`${day}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

async function openMeetingDialog(page: Page) {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlockById(page, BLOCK_GS_1)
  await typeSlashCommand(page, 'meeting')
  await activeSuggestionList(page)
    .locator('[data-testid="suggestion-item"]', { hasText: 'MEETING' })
    .click()
  const dialog = activeDialog(page)
  await expect(dialog.getByRole('heading', { name: 'New meeting' })).toBeVisible()
  return dialog
}

/** What the meeting page holds, read back from the backend. */
async function meetingPage(page: Page, title: string) {
  const pages = await ipc<{ items: Array<{ id: string; content: string }> }>(page, 'list_blocks', {
    request: {
      blockType: 'page',
      parentId: null,
      tagId: null,
      date: null,
      dateRange: null,
      source: null,
      excludeTodoStates: null,
      cursor: null,
      limit: 100,
    },
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  const row = pages.items.find((p) => p.content === title)
  if (row === undefined) return null
  const props = await ipc<Array<{ key: string; value_date: string | null }>>(
    page,
    'get_properties',
    { blockId: row.id },
  )
  return { id: row.id, meetingDate: props.find((p) => p.key === 'meeting_date')?.value_date }
}

test.describe('/meeting makes a meeting page linked from the block @attachments @pages @editor', () => {
  test('from a template, with its files, reached through the link and again after leaving', async ({
    page,
  }) => {
    const day = await today(page)
    const title = `Sync ${day}`
    const dialog = await openMeetingDialog(page)

    await dialog.getByLabel('Title').fill('Sync')
    await expect(dialog.getByLabel('Date')).toHaveText(shownToday(day))
    await dialog.getByRole('combobox', { name: 'Template' }).click()
    await page.getByRole('option', { name: 'Meeting Notes Template', exact: true }).click()
    await dialog.getByRole('button', { name: 'Add a recording' }).click()
    await dialog.getByLabel('Audio').setInputFiles({
      name: 'call.ogg',
      mimeType: 'audio/ogg',
      buffer: Buffer.from('OggS'),
    })
    await dialog.getByLabel('Transcript').setInputFiles({
      name: 'call.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('[00:00:04] **Alice:** Hi.'),
    })
    await dialog.getByLabel('Summary text').fill('Shipped it.')
    await dialog.getByRole('button', { name: 'Create meeting' }).click()
    await expect(dialog).toBeHidden()

    const meeting = await meetingPage(page, title)
    expect(meeting?.meetingDate).toBe(day)

    const link = page.locator(`[data-block-id="${BLOCK_GS_1}"]`).getByText(title, { exact: true })
    await expect(link).toBeVisible()
    await link.click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
    await expect(page.getByText(`Action items for ${title}`)).toBeVisible()
    await expect(page.getByText('Shipped it.')).toBeVisible()
    await expect(page.getByText('call.ogg')).toBeVisible()
    const properties = await openPageProperties(page)
    await expect(properties.getByText('Meeting Date', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Meeting Date value' })).toHaveText(
      shownToday(day),
    )
    await closePageProperties(page)
    await expect(page.getByRole('button', { name: 'Remove tag meeting' })).toBeVisible()

    await reopenPage(page, title)
    await expect(page.getByText(`Action items for ${title}`)).toBeVisible()
    await expect(page.getByText('call.ogg')).toBeVisible()
    await expect(page.getByText('Shipped it.')).toBeVisible()
  })
})

test.describe('The new meeting toast’s Undo takes the meeting back @attachments @pages @editor', () => {
  test('the meeting page and its link are gone, after leaving the page too', async ({ page }) => {
    const day = await today(page, 1)
    const title = `Standup ${day}`
    const dialog = await openMeetingDialog(page)
    await dialog.getByLabel('Title').fill('Standup')
    await dialog.getByLabel('Date').click()
    await page.getByRole('textbox', { name: 'Type a date' }).fill('tom')
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: 'Create meeting' }).click()
    await expect(dialog).toBeHidden()
    const block = page.locator(`li[data-block-id="${BLOCK_GS_1}"]`)
    await expect(block.getByText(title, { exact: true })).toBeVisible()
    expect(await meetingPage(page, title)).not.toBeNull()

    const toast = page.locator('[data-sonner-toast][data-front="true"]')
    await expect(toast).toContainText(`Created "${title}"`)
    await toast.getByRole('button', { name: 'Undo' }).click()

    await expect.poll(() => meetingPage(page, title)).toBeNull()
    await expect(block.getByText(title, { exact: true })).toHaveCount(0)
    await reopenPage(page, 'Getting Started')
    await expect(block).toBeVisible()
    await expect(block.getByText(title, { exact: true })).toHaveCount(0)
  })
})

test.describe('New meeting from the palette links the meeting from today’s journal @attachments @pages @search @editor @journal', () => {
  test('the open journal shows the link, and the dialog remembers the template', async ({
    page,
  }) => {
    await waitForBoot(page)
    const day = await today(page)
    const title = `Retro ${day}`

    await page.getByTestId('header-search-button').click()
    await page.getByTestId('command-palette-input').fill('>New meeting')
    await page.getByRole('option', { name: 'New meeting' }).click()
    const dialog = activeDialog(page)
    await expect(dialog.getByRole('heading', { name: 'New meeting' })).toBeVisible()
    await expect(dialog.getByLabel('Date')).toHaveText(shownToday(day))
    await dialog.getByLabel('Title').fill('Retro')
    await dialog.getByRole('combobox', { name: 'Template' }).click()
    await page.getByRole('option', { name: 'Meeting Notes Template', exact: true }).click()
    await dialog.getByRole('button', { name: 'Create meeting' }).click()
    await expect(dialog).toBeHidden()

    const meeting = await meetingPage(page, title)
    expect(meeting?.meetingDate).toBe(day)
    // The meeting opens in place of the journal, with the template's lines alone.
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
    await expect(page.getByTestId('sortable-block')).toHaveText([
      /Attendees/,
      /Notes/,
      /Action items/,
    ])
    await page
      .locator('[data-slot="app-header"]')
      .getByRole('button', { name: 'Back', exact: true })
      .click()
    const link = page.locator('[data-block-id]').getByText(title, { exact: true })
    await expect(link).toBeVisible()
    await link.click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
    await expect(page.getByText(`Action items for ${title}`)).toBeVisible()

    await reopenPage(page, title)
    await expect(page.getByText(`Action items for ${title}`)).toBeVisible()

    await page.getByTestId('header-search-button').click()
    await page.getByTestId('command-palette-input').fill('>New meeting')
    await page.getByRole('option', { name: 'New meeting' }).click()
    await expect(activeDialog(page).getByRole('combobox', { name: 'Template' })).toHaveText(
      'Meeting Notes Template',
    )
    // The same meeting again is refused at its title, with the way to it.
    await activeDialog(page).getByLabel('Title').fill('Retro')
    await page.keyboard.press('Enter')
    await expect(activeDialog(page).getByRole('alert')).toBeVisible()
    await activeDialog(page).getByRole('button', { name: 'Open it' }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  })
})

test.describe('/meeting on a journal day dates the meeting that day and lays out its recording @attachments @pages @editor', () => {
  test('the day’s date, then one card of the audio, the summary open and the transcript closed, after leaving too', async ({
    page,
  }) => {
    await waitForBoot(page)
    const day = '2031-03-14'
    const dayId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: day,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const { id: blockId } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'Standup notes',
      parentId: dayId,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    await showJournalPages(page)
    await page.getByText(day, { exact: true }).click()
    await focusBlockById(page, blockId)
    await typeSlashCommand(page, 'meeting')
    await activeSuggestionList(page)
      .locator('[data-testid="suggestion-item"]', { hasText: 'MEETING' })
      .click()
    const dialog = activeDialog(page)
    await expect(dialog.getByLabel('Date')).toHaveText('Mar 14, 2031')
    await dialog.getByLabel('Title').fill('Standup')
    await dialog.getByRole('button', { name: 'Add a recording' }).click()
    await dialog.getByLabel('Audio').setInputFiles({
      name: 'call.ogg',
      mimeType: 'audio/ogg',
      buffer: Buffer.from('OggS'),
    })
    await dialog.getByLabel('Transcript').setInputFiles({
      name: 'call.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '[00:00] **Alice:** Hi.\n\n[00:02] **Alice:** Again.\n\n[00:04] **Bob:** Bye.',
      ),
    })
    await dialog.getByRole('radio', { name: 'Attach a file' }).click()
    await dialog.getByLabel('Summary file').setInputFiles({
      name: 'recap.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Shipped it.\n\nNext week:\n\n- [ ] Write notes'),
    })
    await dialog.getByRole('button', { name: 'Create meeting' }).click()
    await expect(dialog).toBeHidden()

    const title = `Standup ${day}`
    expect((await meetingPage(page, title))?.meetingDate).toBe(day)
    const link = page.locator(`[data-block-id="${blockId}"]`).getByText(title, { exact: true })
    await expect(link).toBeVisible()
    await link.click()

    const layout = async () => {
      const section = page.getByTestId('attachment-section')
      const card = section.locator(':scope > *')
      await expect(card).toHaveCount(1)
      await expect(card).toHaveAttribute('data-testid', 'recording-card')
      const parts = card.locator(':scope > *')
      await expect(parts.nth(0)).toContainText('call.ogg')
      await expect(parts.nth(1)).toHaveAttribute('data-testid', 'recording-summary')
      // A paragraph each, the task led by its checkbox.
      await expect(parts.nth(1).getByTestId('recording-summary-body').locator('p')).toHaveText([
        'Shipped it.',
        'Next week:',
        'To doWrite notes',
      ])
      await expect(parts.nth(2)).toHaveAttribute('data-testid', 'transcript-attachment')
      const toggle = parts.nth(2).getByRole('button', { name: 'Transcript', exact: true })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await toggle.click()
      // A speaker is named where the speaker changes, not on every line.
      await expect(parts.nth(2).getByTestId('transcript-speaker')).toHaveText(['Alice', 'Bob'])
      await expect(parts.nth(2).getByRole('button', { name: 'Seek to 0:04' })).toBeVisible()
    }
    await layout()
    await reopenPage(page, title)
    await layout()
  })
})

test.describe('A meeting summary’s same-page links jump to its headings @attachments @editor', () => {
  test('the agenda link scrolls the page to the heading block it names, after leaving too', async ({
    page,
  }) => {
    await waitForBoot(page)
    const title = 'Weekly sync notes'
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    const add = (content: string) =>
      ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        scope,
      })
    await add('[Action items](#action-items)')
    for (let i = 0; i < 40; i += 1) await add(`Discussion point ${i + 1}`)
    const { id: headingId } = await add('## Action items')
    await add('- [ ] Write the notes')

    const heading = page.locator(`li[data-block-id="${headingId}"]`)
    // Named without "(opens in new tab)": a jump in the app, not a link out of it.
    const link = page.getByRole('link', { name: 'Action items', exact: true })
    const jump = async () => {
      await expect(link).toBeVisible()
      await expect(heading).not.toBeInViewport()
      await link.click()
      await expect(heading).toBeInViewport()
      await expect(heading).toContainText('Action items')
    }
    await openPage(page, title)
    await jump()
    // A page comes back scrolled where it was left, so leave it at the top.
    await page
      .locator('[data-slot="main-content"] [data-slot="scroll-area-viewport"]')
      .evaluate((viewport) => {
        viewport.scrollTop = 0
      })
    await expect(link).toBeVisible()
    await reopenPage(page, title)
    await jump()
  })
})

test.describe('A recording at the end of a long page opens its transcript in place @attachments @pages', () => {
  test('opening the transcript keeps the page where it was and shows its lines', async ({
    page,
  }) => {
    await waitForBoot(page)
    const title = 'Retro notes'
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    // A meeting app writes the summary as blocks above the recording.
    for (let i = 0; i < 40; i += 1) {
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: `Summary point ${i + 1}`,
        parentId: pageId,
        scope,
      })
    }
    const { id: recordingId } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'Recording',
      parentId: pageId,
      scope,
    })
    await attachFile(page, recordingId, 'retro.ogg', 'audio/ogg', 'OggS')
    const lines = Array.from(
      { length: 60 },
      (_, i) => `[00:${String(i).padStart(2, '0')}] **Alice:** Line ${i + 1}.`,
    )
    await attachFile(page, recordingId, 'retro.transcript.md', 'text/markdown', lines.join('\n\n'))

    await openPage(page, title)
    // Off-screen rows are placeholders, so scroll down until the recording renders.
    const viewport = page.locator('[data-slot="main-content"] [data-slot="scroll-area-viewport"]')
    const card = page.getByTestId('recording-card')
    await expect(async () => {
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expect(card).toBeInViewport({ timeout: 1000 })
    }).toPass()
    const toggle = card.getByRole('button', { name: 'Transcript', exact: true })

    await toggle.click()

    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    // Its lines render below the toggle, which stays on screen: the page did not jump.
    await expect(card.getByRole('button', { name: 'Seek to 0:00' })).toBeVisible()
    await expect(toggle).toBeInViewport()
  })
})

test('New meeting from the palette opens the meeting to write in, and Undo leaves it @attachments @pages @editor @journal', async ({
  page,
}) => {
  const day = await today(page)
  await waitForBoot(page)
  await navigateToView(page, 'Agenda')
  await runPaletteCommand(page, 'New meeting')
  const dialog = activeDialog(page)
  await dialog.getByLabel('Title').fill('Planning')
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(`Planning ${day}`)
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
  await page.keyboard.type('Ship it on Friday')
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toHaveText('Ship it on Friday')

  const toast = page.locator('[data-sonner-toast]').filter({ hasText: `Planning ${day}` })
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)
  expect(await meetingPage(page, `Planning ${day}`)).toBeNull()
})
