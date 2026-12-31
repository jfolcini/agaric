// @real-backend
/**
 * E2E — the Pages view leads with search, and every new page is made in the
 * New page dialog, which lists pages with a similar name first.
 *
 * Each create is checked by re-querying: back on the Pages view, searching the
 * title finds exactly one row. Seed pages include `Meetings`, `Projects`
 * (alias `proj`) and `Meeting Notes Template`.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import {
  createPageFromPagesView,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  replaceEditorText,
  setMockLatency,
  test,
  waitForBoot,
} from './helpers'

const iPhone13 = devices['iPhone 13']

const searchInput = (page: Page): Locator =>
  page.locator('.page-browser-header').getByRole('textbox', { name: 'Search pages...' })

// A dialog on desktop and a bottom sheet on a phone; both carry the id.
const newPageDialog = (page: Page): Locator => page.getByTestId('new-page-dialog')

const titleInput = (page: Page): Locator =>
  newPageDialog(page).getByRole('textbox', { name: 'New page title' })

/** On the Pages view, how many rows the search for `title` finds with exactly that title. */
async function expectOnePageTitled(page: Page, title: string): Promise<void> {
  await navigateToView(page, 'Pages')
  await searchInput(page).fill(title)
  await expect(page.getByRole('grid').getByText(title, { exact: true })).toHaveCount(1)
}

async function createInOpenDialog(page: Page, title: string): Promise<void> {
  await expect(titleInput(page)).toBeFocused()
  await titleInput(page).fill(title)
  await titleInput(page).press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

/**
 * It closes with its scrim: opened again between the two, it would have a new one above it and
 * take no press.
 */
async function expectToLeaveWithItsScrim(page: Page, kind: 'dialog' | 'sheet'): Promise<void> {
  await expect(titleInput(page)).toBeFocused()
  await page.evaluate((slot) => {
    const shown = (part: string) => document.querySelector(`[data-slot="${slot}-${part}"]`) !== null
    new MutationObserver((_changes, watch) => {
      if (shown('overlay')) return
      watch.disconnect()
      requestAnimationFrame(() => {
        document.body.dataset['outlived'] = String(shown('content'))
      })
    }).observe(document.body, { childList: true })
  }, kind)
  await page.keyboard.press('Escape')
  await expect(page.locator('body')).toHaveAttribute('data-outlived', 'false')
}

test.describe('New page dialog (desktop) @pages @editor @mobile @search @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('it closes with its scrim', async ({ page }) => {
    await navigateToView(page, 'Pages')
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .click()
    await expectToLeaveWithItsScrim(page, 'dialog')
  })

  test('Enter right after a folder’s + makes a page with a name in it', async ({ page }) => {
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, 'Garden/Beds')
    await navigateToView(page, 'Pages')
    await page.getByRole('button', { name: /^Create page under Garden/ }).click()
    await expect(titleInput(page)).toHaveValue('Garden/')
    await titleInput(page).press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Garden/Untitled')
  })

  test('the Pages view leads with search, focused, and New page creates through the dialog', async ({
    page,
  }) => {
    // A first visit right after boot can mount the lazy view after App's
    // one-frame focus pass, so focus is checked on an entry with it loaded.
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Pages')
    await expect(searchInput(page)).toBeFocused()

    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .click()
    await createInOpenDialog(page, 'Quarterly plan')

    await expectOnePageTitled(page, 'Quarterly plan')
  })

  test('Create under in a page’s Pages inside makes a page below that row', async ({ page }) => {
    for (const title of ['Garden', 'Garden/Beds/North']) {
      await navigateToView(page, 'Pages')
      await createPageFromPagesView(page, title)
    }
    const tree = page.getByTestId('pages-tree-section')
    const openGardenTree = async (): Promise<void> => {
      await navigateToView(page, 'Pages')
      await page.getByRole('grid').getByText('Garden', { exact: true }).click()
      await tree.getByRole('button', { name: /pages inside/i }).click()
    }
    await openGardenTree()

    await tree.getByRole('button', { name: 'Create page under Garden/Beds' }).click()
    await expect(titleInput(page)).toHaveValue('Garden/Beds/')
    await createInOpenDialog(page, 'Garden/Beds/South')

    await openGardenTree()
    await expect(tree.getByRole('button', { name: 'South', exact: true })).toBeVisible()
  })

  const openers: ReadonlyArray<[string, (page: Page) => Promise<void>]> = [
    ['the Ctrl+N chord', (page) => page.keyboard.press('Control+n')],
    [
      'the sidebar New page button',
      (page) =>
        page
          .locator('[data-slot="sidebar"]')
          .getByRole('button', { name: 'New page', exact: true })
          .click(),
    ],
    [
      'the palette command',
      async (page) => {
        await page.keyboard.press('Control+k')
        await expect(page.getByTestId('command-palette-input')).toBeFocused()
        await page.getByTestId('palette-mode-chip').click()
        await page.getByTestId('palette-cmd-create-new-page').click()
      },
    ],
  ]
  for (const [name, open] of openers) {
    test(`${name} opens the dialog, which creates exactly one page`, async ({ page }) => {
      const title = `From ${name}`
      await open(page)
      await createInOpenDialog(page, title)
      await expectOnePageTitled(page, title)
    })
  }

  test('Ctrl+N from inside a block and typing at once leaves the block as it was', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page, 0)
    await replaceEditorText(page, 'Existing note')
    await page.keyboard.press('Control+n')
    await page.keyboard.type('Weekly review', { delay: 40 })
    await expect(titleInput(page)).toHaveValue('Weekly review')
    await titleInput(page).press('Escape')
    await expect(page.getByText('Existing note', { exact: true })).toBeVisible()
  })

  test('an exact duplicate, ignoring case, offers the existing page instead of creating', async ({
    page,
  }) => {
    await page.keyboard.press('Control+n')
    await expect(titleInput(page)).toBeFocused()
    const dialog = newPageDialog(page)

    // Near matches are listed with Open buttons, and Create stays available.
    await titleInput(page).fill('meeting')
    await expect(dialog.getByRole('button', { name: 'Open Meetings', exact: true })).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Open Meeting Notes Template', exact: true }),
    ).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled()

    await titleInput(page).press('End')
    await titleInput(page).pressSequentially('s')
    await expect(dialog.getByRole('status')).toHaveText('A page named “Meetings” already exists.')
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Open it', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Meetings')
    await expectOnePageTitled(page, 'Meetings')
    await expect(page.getByRole('grid').getByText('meetings', { exact: true })).toHaveCount(0)
  })

  test('a search that names no page offers to create it, pre-filled', async ({ page }) => {
    await navigateToView(page, 'Pages')
    await searchInput(page).fill('Roadmap 2027')

    await page.getByRole('button', { name: 'Create page “Roadmap 2027”', exact: true }).click()
    await expect(titleInput(page)).toHaveValue('Roadmap 2027')
    await titleInput(page).press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Roadmap 2027')

    await expectOnePageTitled(page, 'Roadmap 2027')
  })

  for (const mode of ['blocks', 'one text'] as const) {
    test(`what is typed straight after Enter is the first line, a page being ${mode} @mock-only`, async ({
      page,
    }) => {
      const asText = mode === 'one text'
      if (asText) await page.evaluate(() => localStorage.setItem('agaric-edit-mode', 'page'))
      await setMockLatency(page, 60)
      await page.keyboard.press('Control+n')
      await expect(titleInput(page)).toBeFocused()
      await page.keyboard.type('Weekend trip')
      await page.keyboard.press('Enter')
      await page.keyboard.type('Pack')
      await page.keyboard.press('Enter')
      await page.keyboard.type('the bag', { delay: 40 })
      await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekend trip')
      const main = page.locator('#main-content')
      await expect(main.getByText('Pack', { exact: true })).toBeVisible()
      await expect(main.getByText('the bag', { exact: true })).toBeVisible()
      await expect(page.getByTestId('page-mode-editor')).toHaveCount(asText ? 1 : 0)

      await setMockLatency(page, 0)
      await navigateToView(page, 'Pages')
      await openPage(page, 'Weekend trip')
      await expect(main.getByText('Pack', { exact: true })).toBeVisible()
      await expect(main.getByText('the bag', { exact: true })).toBeVisible()
    })
  }

  test('what an on-screen keyboard types straight after Enter is the first line too @mock-only', async ({
    page,
  }) => {
    await setMockLatency(page, 150)
    await page.keyboard.press('Control+n')
    await expect(titleInput(page)).toBeFocused()
    await page.keyboard.type('Weekend trip')
    await page.keyboard.press('Enter')
    // It names no key: the letters come as a composition.
    const keyboard = await page.context().newCDPSession(page)
    for (const text of ['P', 'Pa', 'Pack']) {
      await keyboard.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    }
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekend trip')
    const main = page.locator('#main-content')
    await expect(main.getByText('Pack', { exact: true })).toBeVisible()

    await setMockLatency(page, 0)
    await navigateToView(page, 'Pages')
    await openPage(page, 'Weekend trip')
    await expect(main.getByText('Pack', { exact: true })).toBeVisible()
  })

  test('what is typed in the palette opened over the new page goes there @mock-only', async ({
    page,
  }) => {
    // Once the page's first line is being edited, Ctrl+K is its link instead.
    await setMockLatency(page, 600)
    await page.keyboard.press('Control+n')
    await expect(titleInput(page)).toBeFocused()
    await page.keyboard.type('Weekend trip')
    await page.keyboard.press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Weekend trip')
    // Not Ctrl+K: once the new block has the caret, that is the link key.
    await page.keyboard.press('Control+o')
    const search = page.getByRole('dialog').getByRole('combobox')
    await expect(search).toBeFocused()
    await page.keyboard.type('Quick')
    await expect(search).toHaveValue('Quick')
  })

  test('Escape closes the dialog and returns focus to the button that opened it', async ({
    page,
  }) => {
    await navigateToView(page, 'Pages')
    const newPage = page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
    await newPage.click()
    await expect(titleInput(page)).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(newPageDialog(page)).toHaveCount(0)
    await expect(newPage).toBeFocused()
  })
})

test.describe('New page dialog opened while the app still starts @pages', () => {
  // On a day with nothing written yet the journal makes the first block and edits it.
  test("the title keeps the focus and its text when today's editor opens behind it", async ({
    page,
  }) => {
    await page.clock.setFixedTime(Date.now() + 24 * 60 * 60 * 1000)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(/\/assets\/RovingEditorHost-.*\.js$/, async (route) => {
      await held
      await route.continue()
    })
    await waitForBoot(page)
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'New page', exact: true })
      .click()
    await expect(titleInput(page)).toBeFocused()
    await page.keyboard.type('Weekly ')
    // The line whose editor is still to come. It gets it only if it was made after the dialog
    // opened; else its edit ends, the user being in the dialog.
    const waiting = page.locator('.block-active:not(:has(.ProseMirror))')
    await expect(waiting).toHaveCount(1)

    release()
    await expect(waiting).toHaveCount(0)
    await expect(titleInput(page)).toBeFocused()
    await page.keyboard.type('review')
    await expect(titleInput(page)).toHaveValue('Weekly review')
  })
})

test.describe('New page dialog (phone) @pages @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
  })

  test('entering Pages does not focus search, so no keyboard covers the list', async ({ page }) => {
    // Re-enter with the view loaded, as the desktop test does, so this cannot
    // pass only because focus came too late.
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Pages')
    await expect(searchInput(page)).toBeVisible()
    await expect(searchInput(page)).not.toBeFocused()
    await expect(page.locator('input:focus, textarea:focus')).toHaveCount(0)
  })

  test('New page creates a page through the dialog', async ({ page }) => {
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await createInOpenDialog(page, 'Phone page')
    await expectOnePageTitled(page, 'Phone page')
  })

  test('it closes with its scrim', async ({ page }) => {
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expectToLeaveWithItsScrim(page, 'sheet')
  })

  test('an exact duplicate is reported and Create stays disabled', async ({ page }) => {
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expect(titleInput(page)).toBeFocused()
    await titleInput(page).fill('PROJECTS')

    const dialog = newPageDialog(page)
    await expect(dialog.getByRole('status')).toHaveText('A page named “Projects” already exists.')
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled()
    await titleInput(page).press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Projects')
  })
})
