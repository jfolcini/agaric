// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow } from './domain'
import {
  activeAlertDialog,
  activePopover,
  expect,
  ipc,
  navigateToView,
  openPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The Templates view lists every template page with its first block as a
 * preview and a scope badge: "Journal template" for the journal template,
 * "Page template" otherwise. The page is marked through its kebab menu, and
 * the view re-reads both properties from the backend when it opens, so the
 * mock can show either one going missing.
 *
 * Seed data (tauri-mock): "Getting Started" opens with `BLOCK_GS_1` (below);
 * "Meeting Notes Template" is a page template whose first block is
 * "## Attendees", which the preview shows rendered, without its Markdown.
 */

const GS_FIRST_BLOCK = 'Welcome to Agaric! This is your personal knowledge base.'

function templateRow(page: Page, name: string): Locator {
  return page
    .locator('[data-slot="list-item"]')
    .filter({ has: page.getByRole('button', { name: `Open template ${name}`, exact: true }) })
}

async function pickPageAction(page: Page, action: string) {
  await page.getByRole('button', { name: 'Page actions' }).click()
  await activePopover(page).getByText(action, { exact: true }).click()
  await expect(activePopover(page)).toHaveCount(0)
}

test('lists a journal template with its first block and the journal badge @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await pickPageAction(page, 'Use as template')
  await expect(page.getByText('Now a template')).toBeVisible()
  await pickPageAction(page, 'Set as journal template')

  await navigateToView(page, 'Templates')

  const journal = templateRow(page, 'Getting Started')
  await expect(journal.getByText(GS_FIRST_BLOCK, { exact: true })).toBeVisible()
  await expect(journal.getByText('Journal template', { exact: true })).toBeVisible()

  const meeting = templateRow(page, 'Meeting Notes Template')
  await expect(meeting.getByText('Attendees', { exact: true })).toBeVisible()
  await expect(meeting).not.toContainText('##')
  await expect(meeting.getByText('Page template', { exact: true })).toBeVisible()
})

test('lists a template made elsewhere while it is open @editor @pages', async ({ page }) => {
  await waitForBoot(page)
  await navigateToView(page, 'Templates')
  await expect(templateRow(page, 'Meeting Notes Template')).toBeVisible()
  await expect(templateRow(page, 'Meetings')).toHaveCount(0)

  // No peer runs here: a write past the view, and the event it sends, stand in for a sync's.
  await ipc(page, 'set_property', {
    blockId: SEED_IDS.PAGE_MEETINGS,
    key: 'template',
    value: {
      value_text: 'true',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })

  await expect(templateRow(page, 'Meetings')).toBeVisible()
})

async function createTemplate(page: Page, name: string) {
  await page.getByRole('textbox', { name: 'New template name' }).fill(name)
  await page.getByRole('button', { name: 'Create template', exact: true }).click()
}

/** Leave Templates for Pages and come back, so the list is read from the backend again. */
async function reopenTemplates(page: Page) {
  await navigateToView(page, 'Pages')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pages')
  await navigateToView(page, 'Templates')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates')
}

test('creates a page template and opens it, and refuses a title already taken under the field @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Templates')

  await createTemplate(page, 'Weekly Retro')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekly Retro')
  // Its header says what it is, and leads back.
  await page.getByRole('button', { name: 'Page template', exact: true }).click()
  await expect(templateRow(page, 'Weekly Retro').getByText('Page template')).toBeVisible()

  await createTemplate(page, 'Weekly Retro')
  await expect(
    page.getByRole('textbox', { name: 'New template name' }),
  ).toHaveAccessibleDescription('A page titled "Weekly Retro" already exists in this space')
  await expect(templateRow(page, 'Weekly Retro')).toHaveCount(1)

  // The ⓘ in the row is its own button. All else of the row opens the template, its very edge too.
  await page.getByRole('button', { name: 'About the template type of Weekly Retro' }).click()
  await expect(activePopover(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await templateRow(page, 'Weekly Retro').click({ position: { x: 3, y: 3 } })
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekly Retro')
})

test('search narrows the templates to the matching titles, and clearing it lists them all @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Templates')
  await createTemplate(page, 'Weekly Retro')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekly Retro')
  await navigateToView(page, 'Templates')
  const rows = page.getByRole('button', { name: /^Open template / })
  await expect(rows).toHaveCount(2)

  const search = page.getByRole('textbox', { name: 'Search templates…' })
  await search.fill('retro')
  await expect(rows).toHaveText(['Weekly Retro'])

  await search.fill('standup')
  await expect(rows).toHaveCount(0)
  await expect(page.getByText('No templates match your search (2 templates total).')).toBeVisible()

  await page
    .getByRole('region', { name: 'Templates' })
    .getByRole('button', { name: 'Clear', exact: true })
    .click()
  await expect(search).toHaveValue('')
  await expect(rows).toHaveCount(2)
})

test('removing a template asks first; Cancel keeps it, Confirm drops it from Templates but not from Pages @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Templates')
  const name = 'Meeting Notes Template'
  const remove = page.getByRole('button', {
    name: `Stop using ${name} as a template`,
    exact: true,
  })

  await remove.click()
  await activeAlertDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(activeAlertDialog(page)).toHaveCount(0)
  await reopenTemplates(page)
  await expect(templateRow(page, name)).toBeVisible()

  await remove.click()
  const dialog = activeAlertDialog(page)
  await expect(dialog).toContainText(`Stop using “${name}” as a template?`)
  await dialog.getByRole('button', { name: 'Stop using', exact: true }).click()
  await expect(page.getByText(`${name} is no longer a template`)).toBeVisible()
  await expect(templateRow(page, name)).toHaveCount(0)

  await reopenTemplates(page)
  await expect(page.getByText('No templates yet. Name one above to make it.')).toBeVisible()
  await navigateToView(page, 'Pages')
  await expect(pageRow(page, name)).toBeVisible()
})

test('a page that is only the journal template is listed, and Stop using empties new days @journal @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await pickPageAction(page, 'Set as journal template')
  await navigateToView(page, 'Templates')
  await expect(templateRow(page, 'Getting Started').getByText('Journal template')).toBeVisible()

  await page.getByRole('button', { name: 'Stop using Getting Started as a template' }).click()
  await expect(activeAlertDialog(page)).toContainText('The page stays. New days start empty.')
  await activeAlertDialog(page).getByRole('button', { name: 'Stop using', exact: true }).click()
  await expect(templateRow(page, 'Getting Started')).toHaveCount(0)

  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Add your first block' }).click()
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toHaveText('')
  await expect(page.getByTestId('sortable-block')).toHaveCount(1)
})

// The Create button sat under the input at full width on a phone.
test.describe('Templates view on a phone @pages @mobile', () => {
  const pixel = devices['Pixel 7']
  test.use({
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
    userAgent: pixel.userAgent,
  })

  test('the Create template button sits on the name input row', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Templates')
    const input = page.getByPlaceholder('New template name...')
    const create = page.getByRole('button', { name: 'Create template' })
    await expect(create).toBeDisabled()
    await input.fill('Standup')
    await expect(create).toBeEnabled()
    const [inputBox, createBox] = await Promise.all([input.boundingBox(), create.boundingBox()])
    if (!inputBox || !createBox) throw new Error('the create form is not laid out')
    expect(
      Math.abs(createBox.y + createBox.height / 2 - (inputBox.y + inputBox.height / 2)),
    ).toBeLessThanOrEqual(1)
    expect(createBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width)
    // The row's room is the name's.
    const row = templateRow(page, 'Meeting Notes Template')
    await expect(row).toBeVisible()
    await expect(row.getByText('Page template', { exact: true })).toBeHidden()
  })
})
