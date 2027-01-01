/**
 * Nothing is cut off or covered (#8042): what a row, a bar, a title or a sheet
 * shows is whole on a phone, a tablet and a computer. Each test measures where
 * things are drawn, so it runs in the browser.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { finishSyncSession } from './domain'
import {
  activeSheet,
  emitMockEvent,
  expect,
  focusBlock,
  expect44,
  ipc,
  keepSyncChannels,
  navigateToView,
  openMobileSidebar,
  openPage,
  openPageInNewTab,
  openPageMobile,
  pairOnePeer,
  pauseBetweenSyncs,
  seedBulkPages,
  settleBackend,
  syncChannelCount,
  test,
  waitForBoot,
} from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const { defaultBrowserType: _browser, ...pixel } = devices['Pixel 7']

const seedPage = (page: Page, title: string) =>
  ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })

const seedLine = async (page: Page, parentId: string, content: string) =>
  (
    await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
  ).id

async function boxOf(el: Locator) {
  const box = await el.boundingBox()
  if (!box) throw new Error(`${String(el)} is not on the screen`)
  return { ...box, right: box.x + box.width, bottom: box.y + box.height }
}

const QUAY =
  'The north quay needs new bollards before spring, and the tide tables have to be checked'

test.describe('Incoming links rows @pages', () => {
  /** *Fault lab*'s line refers to the line of *Harbour survey*; its row is what this returns. */
  async function openReferences(page: Page, open: typeof openPage, before: string) {
    const quay = await seedLine(page, await seedPage(page, 'Harbour survey'), QUAY)
    const ref = await seedLine(page, await seedPage(page, 'Fault lab'), `${before} ((${quay}))`)
    await settleBackend(page)
    await open(page, 'Harbour survey')
    await page.getByRole('button', { name: /Referenced by/ }).click()
    const panel = page.getByTestId('linked-references')
    const row = panel.locator(`[data-backlink-item="${ref}"]`)
    await row.scrollIntoViewIfNeeded()
    return { panel, row }
  }

  /** The box round the link the row is listed for, and what of it the row's text clips. */
  async function expectWholeBox(chip: Locator, rowText: Locator) {
    const outline = await chip.evaluate((el) => {
      const { outlineWidth, outlineOffset } = getComputedStyle(el)
      return Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset)
    })
    const text = await boxOf(rowText)
    const box = await boxOf(chip)
    expect(box.x - outline, 'left').toBeGreaterThanOrEqual(text.x)
    expect(box.y - outline, 'top').toBeGreaterThanOrEqual(text.y)
    expect(box.right + outline, 'right').toBeLessThanOrEqual(text.right)
    expect(box.bottom + outline, 'bottom').toBeLessThanOrEqual(text.bottom)
  }

  test('on a computer a row shows a link that stands far into its line', async ({ page }) => {
    await waitForBoot(page)
    const { row } = await openReferences(
      page,
      openPage,
      'The harbour master rang about the works that start in March and asked whether we had looked at',
    )
    await expectWholeBox(
      row.locator('.ref-chip-anchor'),
      row.locator('.linked-reference-item-text'),
    )
  })

  test('Outgoing links rows show theirs too', async ({ page }) => {
    await waitForBoot(page)
    const quay = await seedLine(page, await seedPage(page, 'Harbour survey'), QUAY)
    await seedLine(
      page,
      await seedPage(page, 'Fault lab'),
      `The harbour master rang about the works that start in March and asked us to look at ((${quay}))`,
    )
    await settleBackend(page)
    await openPage(page, 'Fault lab')
    const panel = page.getByTestId('outgoing-links')
    await panel.getByRole('button', { name: /Outgoing links/ }).click()
    const row = panel.getByRole('button', { name: /The harbour master rang/ })
    await expectWholeBox(row.locator('.ref-chip-anchor'), row.locator('> span'))
  })

  test.describe('on a small phone', () => {
    test.use({ ...pixel, viewport: { width: 360, height: 740 } })

    test('a row shows its link in a whole box, and a thumb hits it @mobile', async ({ page }) => {
      await waitForBoot(page)
      const { panel, row } = await openReferences(page, openPageMobile, 'Also look at')
      await expectWholeBox(
        row.locator('.ref-chip-anchor'),
        row.locator('.linked-reference-item-text'),
      )
      await expect44(panel.getByRole('link', { name: 'Fault lab' }), 'the page of the group')
      await expect44(panel.getByRole('button', { name: 'Collapse group' }), 'its arrow')
    })

    test('a row of one short line is as tall as every other row @mobile', async ({ page }) => {
      await waitForBoot(page)
      await seedLine(
        page,
        await seedPage(page, 'Fault lab'),
        `See [[${await seedPage(page, 'Harbour survey')}]]`,
      )
      await settleBackend(page)
      await openPageMobile(page, 'Fault lab')
      await page.getByRole('link', { name: 'Harbour survey' }).click()
      const row = page.getByTestId('linked-references').locator('[data-backlink-item]')
      await expect(row).toBeVisible()
      expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44)
    })
  })
})

test('a refused save in Edit as Markdown says why above Save, wherever the page is @pages @markdown', async ({
  page,
}) => {
  await waitForBoot(page)
  const id = await seedPage(page, 'Long source')
  for (let i = 0; i < 40; i += 1) await seedLine(page, id, `row ${i}`)
  await openPage(page, 'Long source')
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
  await expect(page.getByTestId('page-source-editor')).toBeFocused()
  await page.keyboard.type('A first line')
  await page.keyboard.press('Enter')
  await page.keyboard.type('due_date:: soon')
  await page.keyboard.press('Enter')
  const save = page.getByRole('button', { name: /^Save/ })
  await save.click()

  const reason = page.getByRole('alert').filter({ hasText: 'cannot be saved' })
  await expect(reason).toBeInViewport({ ratio: 1 })
  await expect(save).toBeInViewport({ ratio: 1 })
  expect((await boxOf(reason)).bottom).toBeLessThanOrEqual((await boxOf(save)).y)
})

test.describe('Edit as Markdown on a phone @pages @markdown @mobile', () => {
  test.use(pixel)
  const toolbar = (page: Page) => page.getByTestId('page-source-toolbar')

  async function openMarkdown(page: Page, title: string) {
    await openPageMobile(page, title)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).tap()
    await expect(page.getByTestId('page-source-editor')).toBeVisible()
  }

  /** *Long source*, forty lines and the first of them `alpha one`, with `text` typed after it. */
  async function typeInLongSource(page: Page, text: string) {
    const id = await seedPage(page, 'Long source')
    for (const line of ['alpha one', ...Array.from({ length: 40 }, (_, i) => `row ${i}`)]) {
      await seedLine(page, id, line)
    }
    await openMarkdown(page, 'Long source')
    await page.getByTestId('page-source-editor').getByText('alpha one').tap()
    await page.keyboard.press('End')
    await page.keyboard.insertText(text)
  }

  test('a refused save says why where you are, above the bar', async ({ page }) => {
    await waitForBoot(page)
    await typeInLongSource(page, '')
    await toolbar(page).getByRole('button', { name: 'New line', exact: true }).tap()
    await page.keyboard.insertText('due_date:: soon')
    await toolbar(page).getByRole('button', { name: 'Save' }).tap()

    const reason = page.getByRole('alert').filter({ hasText: 'cannot be saved' })
    await expect(reason).toBeInViewport({ ratio: 1 })
    expect((await boxOf(reason)).bottom).toBeLessThanOrEqual((await boxOf(toolbar(page))).y + 1)
  })

  test('Save, Cancel and More are whole on the bar before and after a change', async ({ page }) => {
    await waitForBoot(page)
    await typeInLongSource(page, '')
    const names = [/^Save/, 'Cancel', 'New line', 'More']
    const whole = async () => {
      for (const name of names) {
        const button = toolbar(page).getByRole('button', { name, exact: true })
        await expect(button, String(name)).toBeInViewport({ ratio: 1 })
      }
    }
    await whole()
    await page.keyboard.insertText(' and more')
    await expect(toolbar(page).getByRole('button', { name: /^Save/ })).toBeEnabled()
    // Opening Changes counts the change at once, where the buffer waits for a typing pause.
    await page.getByRole('tab', { name: 'Changes' }).tap()
    await expect(page.getByText('alpha one and more').last()).toBeVisible()
    await page.getByRole('tab', { name: 'Edit' }).tap()
    await whole()
  })

  test('Preview gives a dated task its row, the chips below', async ({ page }) => {
    await waitForBoot(page)
    const text = 'Define the spacing and type scale tokens'
    const blockId = await seedLine(page, await seedPage(page, 'Dated task'), text)
    await ipc(page, 'set_todo_state', { blockId, state: 'TODO' })
    await ipc(page, 'set_priority', { blockId, level: '2' })
    await ipc(page, 'set_scheduled_date', { blockId, date: '2026-11-25' })
    await openMarkdown(page, 'Dated task')
    await page.getByRole('tab', { name: 'Preview' }).tap()
    const words = page.getByTestId('page-source-preview-block').getByText(text)
    expect((await boxOf(words)).width).toBeGreaterThan(200)
  })
})

test.describe('A sheet with a field on a phone @mobile @journal @pages', () => {
  /** The part of `field` on the screen once every scroller round it has clipped it. */
  const visibleHeight = (field: Locator) =>
    field.evaluate((el) => {
      let { top, bottom } = el.getBoundingClientRect()
      top = Math.max(top, 0)
      bottom = Math.min(bottom, window.innerHeight)
      for (let box = el.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).overflowY === 'visible') continue
        const r = box.getBoundingClientRect()
        top = Math.max(top, r.top)
        bottom = Math.min(bottom, r.bottom)
      }
      return Math.round(bottom - top)
    })

  test.describe('held sideways', () => {
    test.use({
      ...pixel,
      viewport: { width: 915, height: 412 },
      screen: { width: 915, height: 412 },
    })

    /** The keyboard comes up and leaves the window `height` px. */
    async function raiseKeyboard(page: Page, height: number) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 915,
        height,
        screenWidth: 915,
        screenHeight: 412,
        deviceScaleFactor: 1,
        mobile: true,
      })
      await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height)
    }

    for (const height of [190, 240]) {
      test(`Quick capture shows its field and Capture with ${height} px left`, async ({ page }) => {
        await waitForBoot(page)
        await page.getByTestId('phone-nav-capture').click()
        const field = page.getByTestId('quick-capture-textarea')
        await expect(field).toBeFocused()
        await raiseKeyboard(page, height)
        await expect.poll(() => visibleHeight(field)).toBeGreaterThanOrEqual(70)
        for (const id of ['quick-capture-save', 'quick-capture-cancel']) {
          await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
        }
      })
    }

    test('New page shows its field and Create with 190 px left', async ({ page }) => {
      await waitForBoot(page)
      const drawer = await openMobileSidebar(page)
      await drawer.getByRole('button', { name: 'New page', exact: true }).click()
      const sheet = activeSheet(page)
      const field = sheet.getByRole('textbox')
      await expect(field).toBeFocused()
      await raiseKeyboard(page, 190)
      await expect.poll(() => visibleHeight(field)).toBeGreaterThanOrEqual(36)
      await expect(sheet.getByRole('button', { name: 'Create' })).toBeInViewport({ ratio: 1 })
    })
  })

  test.describe('upright', () => {
    test.use(pixel)

    test('the capture field grows with the note and has no drag corner', async ({ page }) => {
      await waitForBoot(page)
      await page.getByTestId('phone-nav-capture').click()
      const field = page.getByTestId('quick-capture-textarea')
      const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
      await field.fill(lines(9))
      const cut = () => field.evaluate((el) => el.scrollHeight - el.clientHeight)
      expect(await cut(), 'nine lines are all in view').toBe(0)
      expect(await field.evaluate((el) => getComputedStyle(el).resize)).toBe('none')
      await field.fill(lines(60))
      expect(await cut(), 'sixty scroll in the field').toBeGreaterThan(0)
      await expect(page.getByTestId('quick-capture-save')).toBeInViewport({ ratio: 1 })
    })
  })
})

/** The Sync row names a paired device's sync state in a word or two that fits beside its label. */
test.describe('The Sync row @sync @mobile', () => {
  const event = (over: object) => ({ type: 'error', remote_device_id: 'device-b', ...over })
  const words = {
    en: ['just now', 'Waiting', 'Failed'],
    de: ['gerade eben', 'Wartet', 'Fehlgeschlagen'],
    es: ['ahora mismo', 'En espera', 'Error'],
    fr: ['à l’instant', 'En attente', 'Échec'],
    pt: ['agora mesmo', 'Aguardando', 'Falhou'],
  }

  /** Walk the row in `scope` through the states and expect each word whole. */
  async function expectWholeWords(page: Page, scope: Locator, language: keyof typeof words) {
    const state = scope.getByTestId('sync-state')
    const row = scope.getByRole('button').filter({ has: page.getByTestId('sync-state') })
    const [now, waiting, failed] = words[language]
    const expectWhole = async (word: string | RegExp | undefined) => {
      await expect(state).toHaveText(word ?? '')
      const cut = await row
        .locator(':scope > span')
        .evaluateAll((spans) =>
          spans.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
        )
      expect(cut, `${language}: ${word}`).toEqual([])
      const box = await state.boundingBox()
      const rowBox = await row.boundingBox()
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
        (rowBox?.x ?? 0) + (rowBox?.width ?? 0),
      )
    }
    await pairOnePeer(page)
    // A press reads the paired devices, and starts no session while a scheduled one runs.
    await pauseBetweenSyncs(page)
    await keepSyncChannels(page)
    await row.click()
    await expect.poll(() => syncChannelCount(page)).toBeGreaterThan(0)
    await finishSyncSession(page)
    await expectWhole(now)
    await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + 58 * 60_000)
    await page.clock.runFor(60_000)
    await expectWhole(/59/)
    await emitMockEvent(page, 'sync:error', event({ code: 'peer_away', message: 'away' }))
    await expectWhole(waiting)
    await emitMockEvent(page, 'sync:error', event({ message: 'Connection refused' }))
    await expectWhole(failed)
  }

  for (const language of Object.keys(words) as (keyof typeof words)[]) {
    test.describe(language, () => {
      test.beforeEach(async ({ page }) => {
        await page.clock.install()
        await page.addInitScript((l) => localStorage.setItem('agaric-language', l), language)
      })

      test.describe('on a phone', () => {
        test.use({ ...pixel, viewport: { width: 320, height: 700 } })

        test('fits in the drawer', async ({ page }) => {
          await page.goto('/')
          await page.getByTestId('mobile-sidebar-trigger').click()
          await expectWholeWords(page, page.locator('[data-mobile="true"]'), language)
        })
      })

      test('fits in the narrowest sidebar', async ({ page }) => {
        await page.goto('/')
        await expect(page.getByTestId('sync-state')).toBeAttached()
        await expectWholeWords(page, page.locator('[data-slot="sidebar-container"]'), language)
      })
    })
  }
})

test.describe('The bottom bar at the largest text size of Android @mobile @journal', () => {
  test.use({ ...pixel, viewport: { width: 360, height: 700 } })

  for (const language of ['en', 'de', 'es', 'fr', 'pt']) {
    test(`names its views whole in ${language}`, async ({ page }) => {
      // Its web view multiplies every font size by 2, `html`'s too.
      await page.addInitScript((l) => {
        localStorage.setItem('agaric-language', l)
        const text = new CSSStyleSheet()
        text.replaceSync('html { font-size: 32px !important }')
        document.adoptedStyleSheets = [text]
      }, language)
      await page.goto('/')
      const bar = page.getByTestId('phone-nav-bar')
      await expect(bar).toBeVisible()
      const names = await bar
        .locator('button > span:last-child:not(:only-child)')
        .evaluateAll((spans) =>
          spans.map((el) => {
            // As the lit cell is.
            el.style.fontWeight = '500'
            return { name: el.textContent, cut: el.scrollWidth > el.clientWidth }
          }),
        )
      expect(names).toHaveLength(4)
      expect(names.filter(({ cut }) => cut)).toEqual([])
    })
  }
})

test.describe('A task at the largest text size of Android @mobile @editor', () => {
  test.use(pixel)

  test('its chips and the field of its date are as high as their letters (#8301)', async ({
    page,
  }) => {
    await waitForBoot(page)
    const id = await seedLine(page, await seedPage(page, 'Harbour survey'), 'Paint the buoys')
    await ipc(page, 'set_due_date', { blockId: id, date: new Date().toLocaleDateString('sv') })
    await ipc(page, 'set_priority', { blockId: id, level: '1' })
    await ipc(page, 'set_property', { blockId: id, key: 'effort', value: { value_text: '2h' } })
    await settleBackend(page)
    await openPageMobile(page, 'Harbour survey')
    const row = page.locator(`[data-block-id="${id}"]`).getByTestId('block-metadata-row')
    const chips = [
      row.locator('.due-date-chip'),
      row.locator('.priority-badge > span'),
      row.locator('.property-chip'),
    ]
    const field = page.getByTestId('date-editor').getByRole('textbox')
    const openDate = async () => {
      await chips[0]?.click()
      await expect(field).toBeVisible()
    }
    for (const chip of chips) expect((await boxOf(chip)).height).toBe(20)
    await openDate()
    expect((await boxOf(field)).height).toBe(36)
    await page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)

    // The web view multiplies the font sizes alone, by 2: `rem` lengths stay.
    await page.addStyleTag({
      content: `:root { --text-xs: 1.5rem; --text-sm: 1.75rem; --text-base: 2rem }
        .text-block-chip { font-size: 1.5rem }`,
    })
    const room = (el: Locator) =>
      el.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).fontSize))
    // A letter with its tail is up to 1.2 times its font size high.
    for (const chip of chips) expect(await room(chip)).toBeGreaterThan(1.2)
    await openDate()
    expect(await room(field)).toBeGreaterThan(1.2)
  })

  test('its checkbox and fold arrow stand on the middle of its first line', async ({ page }) => {
    // The web view multiplies the font sizes alone, by 2, in the line that measures it too.
    await page.addInitScript(() => {
      const text = new CSSStyleSheet()
      text.replaceSync(`[data-text-zoom] { font-size: 200px !important }
        .block-static { font-size: 32px !important }
        .block-static h1 { font-size: calc(2 * var(--heading-1-size)) !important }`)
      document.adoptedStyleSheets = [text]
    })
    await waitForBoot(page)
    const pageId = await seedPage(page, 'Harbour survey')
    const ids: string[] = []
    for (const line of ['Paint the buoys in the two outer channels', '# Tides']) {
      const id = await seedLine(page, pageId, line)
      await ipc(page, 'set_todo_state', { blockId: id, state: 'TODO' })
      await seedLine(page, id, 'Ask the pilots')
      ids.push(id)
    }
    await settleBackend(page)
    await openPageMobile(page, 'Harbour survey')
    for (const id of ids) {
      const row = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
      const line = await row.getByTestId('block-static').evaluate((el) => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text
        const letter = document.createRange()
        letter.setStart(text, 0)
        letter.setEnd(text, 1)
        const { top, bottom } = letter.getBoundingClientRect()
        return (top + bottom) / 2
      })
      for (const mark of ['.task-checkbox', '[data-testid="collapse-toggle"] svg']) {
        const { y, height } = await boxOf(row.locator(mark))
        expect(Math.abs(y + height / 2 - line), `${mark} beside the line`).toBeLessThan(3)
      }
    }
  })
})

/** A message with two buttons has them below its words, which no language leaves room beside. */
test.describe('A message with two buttons @journal @mobile', () => {
  const phone = (width: number) => ({ ...pixel, viewport: { width, height: 700 } })
  const english = { said: "Captured to today's journal", open: 'Open', undo: 'Undo' }
  const german = { said: 'Im heutigen Journal erfasst', open: 'Öffnen', undo: 'Rückgängig' }

  for (const [where, use, language, names] of [
    ['320 px phone', phone(320), 'en', english],
    ['412 px phone, in German', phone(412), 'de', german],
    ['computer, in German', {}, 'de', german],
  ] as const) {
    test.describe(where, () => {
      test.use(use)

      test('keeps its words on a line of their own, above its buttons', async ({ page }) => {
        await page.addInitScript((l) => localStorage.setItem('agaric-language', l), language)
        await waitForBoot(page)
        await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Call the dentist' })
        await expect(page.getByTestId('quick-capture-dialog').getByRole('textbox')).toHaveValue(
          'Call the dentist',
        )
        await page.keyboard.press('Control+Enter')
        const message = page.locator('[data-sonner-toast]').filter({ hasText: names.said })
        const words = message.getByText(names.said)
        const open = message.getByRole('button', { name: names.open, exact: true })
        const undo = message.getByRole('button', { name: names.undo, exact: true })
        const close = message.locator('[data-close-button]')
        for (const part of [message, words, open, undo, close]) await expect(part).toBeInViewport()
        // It slides in while it is measured.
        await expect(async () => {
          const [said, first, second, shut] = [
            await boxOf(words),
            await boxOf(open),
            await boxOf(undo),
            await boxOf(close),
          ]
          expect(said.height, 'the words stand on one line').toBeLessThan(30)
          expect(first.y, 'the buttons stand under them').toBeGreaterThanOrEqual(said.bottom)
          expect(second.y, 'on one line').toBeCloseTo(first.y, 0)
          expect(second.x - first.right, 'side by side').toBeGreaterThanOrEqual(0)
          expect(second.x - first.right).toBeLessThan(20)
          expect(shut.x, 'the X ends the line of the words').toBeGreaterThanOrEqual(said.right)
          expect(shut.y).toBeLessThan(first.y)
        }).toPass({ timeout: 3000 })
      })
    })
  }
})

/** A page's title reads in the full width of its page, and its buttons stand together. */
test.describe('A longer page title @pages', () => {
  const LONG = 'Quarterly planning review for the garden project with every neighbour in it'

  for (const width of [780, 1440]) {
    test(`takes the row, and the buttons stand under it, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await waitForBoot(page)
      const id = await seedPage(page, 'Garden')
      // An empty page is given a first line, which takes the cursor while the title is typed.
      await seedLine(page, id, 'Compost')
      await ipc(page, 'set_property', {
        blockId: id,
        key: 'icon',
        value: { value_text: '🌿', value_num: null, value_date: null, value_ref: null },
        scope: SCOPE,
      })
      await settleBackend(page)
      // The app may be reading the icons of its start now, and hears of no icon set past it.
      await emitMockEvent(page, 'blocks:changed', { changed_page_ids: [id] })
      await openPage(page, 'Garden')
      const title = page.locator('[aria-label="Page title"]')
      const icon = page.getByRole('button', { name: 'Change icon', exact: true })
      await expect(icon).toBeVisible()
      const buttons = page.locator('[data-slot="title-actions"]').getByRole('button')
      const box = async (locator: Locator) => {
        const at = await locator.boundingBox()
        if (at === null) throw new Error('not drawn')
        return { ...at, right: at.x + at.width, bottom: at.y + at.height }
      }

      // A name with room beside the buttons shares their line.
      const [short, menu] = [await box(title), await box(buttons.last())]
      expect(Math.abs(short.y + short.height / 2 - (menu.y + menu.height / 2))).toBeLessThan(2)

      await title.fill(LONG)
      const [long, mark, first, last] = [
        await box(title),
        await box(icon),
        await box(buttons.first()),
        await box(buttons.last()),
      ]
      expect(long.right, 'the title ends where the row ends').toBeGreaterThanOrEqual(last.right - 1)
      expect(long.x, 'the icon stays before the title').toBeGreaterThanOrEqual(mark.right)
      expect(mark.y, 'on its first line').toBeCloseTo(long.y, 0)
      expect(first.y, 'the buttons stand under it').toBeGreaterThanOrEqual(long.bottom)
      expect(last.right).toBeCloseTo(menu.right, 0)
    })
  }
})

/** A view with a long list fits its window: the list scrolls, and the page around it does not. */
test.describe('A long list in its view @pages @mobile', () => {
  const ROWS = 120

  /** `ROWS` pages, tags and deleted pages, which are the history too. */
  const seedRows = (page: Page) =>
    page.evaluate(
      async ({ count, scope }) => {
        const { invoke } = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<string> }
          }
        ).__TAURI_INTERNALS__
        const root = { parentId: null, spaceId: scope.space_id }
        for (let i = 0; i < count; i++) {
          await invoke('create_page_in_space', { ...root, content: `Row page ${i}` })
          await invoke('create_block', {
            blockType: 'tag',
            content: `row-tag-${i}`,
            parentId: null,
            index: null,
            scope,
            blockId: null,
          })
          const gone = await invoke('create_page_in_space', { ...root, content: `Row gone ${i}` })
          await invoke('delete_block', { blockId: gone, scope })
        }
      },
      { count: ROWS, scope: SCOPE },
    )

  /** The most rows any frame has held since the page loaded. */
  const watchMounted = (page: Page) =>
    page.addInitScript(() => {
      const w = window as unknown as { mostRows: number }
      w.mostRows = 0
      new MutationObserver(() => {
        const rows = document.querySelectorAll('#main-content [data-index]').length
        w.mostRows = Math.max(w.mostRows, rows)
      }).observe(document, { childList: true, subtree: true })
    })

  const listIn = (page: Page) =>
    page
      .locator('#main-content [data-slot="scroll-area-viewport"]')
      .filter({ has: page.locator('[data-index]') })

  const overflow = (locator: Locator) => locator.evaluate((el) => el.scrollHeight - el.clientHeight)

  for (const [device, options] of [
    ['a computer', { viewport: { width: 1280, height: 800 } }],
    ['a phone', pixel],
  ] as const) {
    test.describe(`on ${device}`, () => {
      test.use(options)

      test('scrolls alone, ends in the window and mounts only the rows near it', async ({
        page,
      }) => {
        await watchMounted(page)
        await waitForBoot(page)
        await seedRows(page)
        for (const view of ['Pages', 'Tags', 'Trash', 'History']) {
          await navigateToView(page, view)
          const list = listIn(page)
          await expect(list, view).toBeInViewport({ ratio: 1 })
          expect(await overflow(page.locator('#main-content')), `${view}: the page`).toBe(0)
          expect(await overflow(list), `${view}: the list`).toBeGreaterThan(500)
        }
        const most = await page.evaluate(() => (window as unknown as { mostRows: number }).mostRows)
        expect(most).toBeGreaterThan(5)
        expect(most).toBeLessThan(40)
      })
    })
  }

  test('keeps 16rem in a low window, where the page scrolls to it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 })
    await waitForBoot(page)
    await seedBulkPages(page, 40)
    await navigateToView(page, 'Pages')
    const list = listIn(page)
    await expect(list).toBeVisible()
    expect((await list.boundingBox())?.height).toBeGreaterThanOrEqual(250)
    await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    const box = await list.boundingBox()
    expect((box?.y ?? 0) + (box?.height ?? 0), 'its last row is in the window').toBeLessThan(420)
  })
})

/** A tablet's bars: what you aim at is as large as a finger, and nothing touches the bar's edges. */
test.describe('The bars of a tablet @pages @journal @mobile', () => {
  test.use({ ...pixel, viewport: { width: 820, height: 1180 } })

  test('a tab and its × are finger sized, and the tab stands on the line of the strip', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await openPageInNewTab(page, 'Meetings')
    const strip = page.locator('[data-slot="tab-bar"]')
    const tab = strip.getByRole('tab').last()
    const [tabBox, stripBox] = [await tab.boundingBox(), await strip.boundingBox()]
    expect(tabBox?.height).toBeGreaterThanOrEqual(44)
    const foot = (box: typeof tabBox) => (box?.y ?? 0) + (box?.height ?? 0)
    expect(Math.abs(foot(tabBox) - foot(stripBox))).toBeLessThanOrEqual(1)

    const close = tab.locator('[data-tab-close]')
    const closeBox = await close.boundingBox()
    expect(Math.min(closeBox?.width ?? 0, closeBox?.height ?? 0)).toBeGreaterThanOrEqual(32)
    await close.click({ position: { x: 3, y: 3 } })
    await expect(strip).toHaveCount(0)
  })

  for (const width of [600, 820]) {
    test(`the More button of a block's toolbar is whole at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1180 })
      await waitForBoot(page)
      await focusBlock(page, 0)
      const bar = await page.getByTestId('formatting-toolbar').boundingBox()
      const more = page.getByTestId('formatting-toolbar').getByRole('button', { name: 'More' })
      await expect
        .poll(async () => {
          const box = await more.boundingBox()
          return (bar?.x ?? 0) + (bar?.width ?? 0) - (box?.x ?? 0) - (box?.width ?? 0)
        })
        .toBeGreaterThanOrEqual(0)
    })
  }

  test('Today keeps clear of the edges of the bar', async ({ page }) => {
    await waitForBoot(page)
    const today = page.getByRole('button', { name: 'Go to today', exact: true })
    const [box, bar] = [
      await today.boundingBox(),
      await page.locator('[data-slot="app-header"]').boundingBox(),
    ]
    const above = (box?.y ?? 0) - (bar?.y ?? 0)
    const below = (bar?.y ?? 0) + (bar?.height ?? 0) - (box?.y ?? 0) - (box?.height ?? 0)
    expect(Math.min(above, below)).toBeGreaterThanOrEqual(4)
    await expect44(today, 'Today')
  })
})
