/**
 * One height for the framed controls. On a coarse pointer a text
 * input, a button, a select trigger and a segmented toggle are all 36 px, as on
 * a fine one; the buttons take their 44 px target invisibly. A switch is a
 * compact 24 px with a 44 px hit area, its on track the brand coral and its off
 * track a neutral grey, and a segmented toggle fills its row's width without
 * stretching down a flex column.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { expect, expect44, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

const { defaultBrowserType: _browser, ...pixel7 } = devices['Pixel 7']

const PROFILES = [
  { name: 'phone', use: pixel7 },
  { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
] as const

async function height(el: Locator): Promise<number> {
  await el.scrollIntoViewIfNeeded()
  const box = await el.boundingBox()
  if (box === null) throw new Error('control has no box')
  return Math.round(box.height)
}

/** The colour a CSS colour value resolves to, as `getComputedStyle` writes a background. */
function resolvedColor(page: Page, value: string): Promise<string> {
  return page.evaluate((v) => {
    const probe = document.createElement('div')
    probe.style.backgroundColor = v
    document.body.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  }, value)
}

const THEME_CLASSES = [
  '',
  'dark',
  'theme-solarized-light',
  'dark theme-solarized-dark',
  'dark theme-dracula',
  'dark theme-one-dark-pro',
]

/** The contrast of an element's border, over its own fill, with each surface it could sit on. */
function borderContrast(el: Locator): Promise<Record<string, number>> {
  return el.evaluate((node) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('no 2d context')
    const luminance = (layers: string[]) => {
      for (const layer of layers) {
        ctx.fillStyle = layer
        ctx.fillRect(0, 0, 1, 1)
      }
      const [r = 0, g = 0, b = 0] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (v) => {
        const c = v / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const style = getComputedStyle(node)
    const probe = document.createElement('div')
    document.body.append(probe)
    const ratios = ['background', 'card', 'popover', 'muted', 'accent'].map((name) => {
      probe.style.backgroundColor = `var(--${name})`
      const surface = getComputedStyle(probe).backgroundColor
      const ground = luminance([surface])
      const edge = luminance([surface, style.backgroundColor, style.borderTopColor])
      return [name, (Math.max(ground, edge) + 0.05) / (Math.min(ground, edge) + 0.05)] as const
    })
    probe.remove()
    return Object.fromEntries(ratios)
  })
}

test('a switch that is off is outlined at 3:1 in every theme @settings', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await waitForBoot(page)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Tasks & reminders')
  const sw = page.getByRole('switch', { name: 'Remind me about due tasks' })
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  for (const classes of THEME_CLASSES) {
    await page.evaluate((value) => {
      document.documentElement.className = value
    }, classes)
    for (const [surface, ratio] of Object.entries(await borderContrast(sw))) {
      expect(ratio, `${classes || 'light'} on ${surface}`).toBeGreaterThanOrEqual(3)
    }
  }
})

for (const profile of PROFILES) {
  test.describe(`control heights on ${profile.name} @settings @search @mobile @pages`, () => {
    test.use(profile.use)

    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await waitForBoot(page)
    })

    test('an input is as tall as the buttons in its row', async ({ page }) => {
      await navigateToView(page, 'Tags')
      const tagName = page.getByPlaceholder('New tag name...')
      const addTag = page.getByRole('button', { name: 'Add tag' })
      expect(await height(tagName), 'Tags input').toBe(36)
      expect(await height(addTag), 'Add tag').toBe(36)

      await navigateToView(page, 'Pages')
      const header = page.locator('.page-browser-header')
      expect(await height(header.getByPlaceholder('Search pages...')), 'Pages search').toBe(36)
      const newPage = header.getByRole('button', { name: 'New page', exact: true })
      expect(await height(newPage), 'New page').toBe(36)
      if (profile.name === 'phone') {
        // On a phone, New page and the sort button are 36 px squares.
        for (const [name, el] of [
          ['New page', newPage],
          ['Sort order', header.getByRole('combobox', { name: 'Sort order' })],
        ] as const) {
          expect((await el.boundingBox())?.width, `${name} width`).toBe(36)
          await expect44(el, name)
        }
      }
    })

    // The preview swatch is not a control: it takes the field's height, not a touch target.
    test('the custom colour swatch is as tall as its hex field', async ({ page }) => {
      await navigateToView(page, 'Tags')
      const row = page.getByRole('listitem').filter({ has: page.getByTestId('tag-item-work') })
      await row.hover()
      await row.getByRole('button', { name: 'Set tag color', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Set tag color' })
      await picker.getByRole('button', { name: 'Custom color', exact: true }).click()
      const hex = picker.getByRole('textbox', { name: 'Hex color', exact: true })
      expect(await height(picker.getByTestId('custom-color-preview')), 'swatch').toBe(
        await height(hex),
      )
    })

    test('a select and a segmented toggle are as tall as the buttons', async ({ page }) => {
      await navigateToView(page, 'Advanced query')
      const input = page.getByPlaceholder('Search block text…')
      const addSort = page.getByRole('button', { name: 'Add sort', exact: true })
      const select = page.getByRole('combobox', { name: 'Group by' })
      const view = page.getByRole('radiogroup', { name: 'View' })
      const not = page.getByRole('button', { name: 'NOT', exact: true })
      const match = page.getByRole('radiogroup', { name: 'Match' })
      await expect(input).toBeVisible()

      if (profile.name === 'phone') {
        for (const [name, el] of [
          ['input', input],
          ['Add sort', addSort],
          ['select', select],
          ['View toggle', view],
          ['Match toggle', match],
        ] as const) {
          expect(await height(el), name).toBe(36)
        }
        await expect44(addSort, 'Add sort')
      } else {
        // A fine pointer keeps the compact sizes: each matches its row.
        expect(await height(select), 'select').toBe(await height(addSort))
        expect(await height(match), 'Match toggle').toBe(await height(not))
      }
    })

    // `--radius` is offered to users (docs/features/appearance.md), and half a
    // 16 px box is a circle.
    test('a rounder --radius leaves checkboxes square', async ({ page }) => {
      await page.evaluate(() => document.documentElement.style.setProperty('--radius', '1rem'))
      const corner = (box: Locator) => box.evaluate((el) => getComputedStyle(el).borderRadius)
      await navigateToView(page, 'Pages')
      expect(await corner(page.locator('[data-slot="checkbox"]').first())).toBe('4px')
      await navigateToView(page, 'Agenda')
      expect(await corner(page.locator('.task-checkbox').first())).toBe('4px')
    })

    test('a switch is compact, centred on its row, and coral when on', async ({ page }) => {
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Tasks & reminders')
      const sw = page.getByRole('switch', { name: 'Remind me about due tasks' })
      await expect(sw).toHaveAttribute('aria-checked', 'false')

      const box = await sw.boundingBox()
      if (box === null) throw new Error('switch has no box')
      expect(box.height).toBeLessThanOrEqual(24)
      if (profile.name === 'phone') await expect44(sw, 'switch')

      const row = page.locator('[data-slot="setting-row"]').filter({ has: sw })
      const rowBox = await row.boundingBox()
      if (rowBox === null) throw new Error('row has no box')
      expect(Math.abs(box.y + box.height / 2 - (rowBox.y + rowBox.height / 2))).toBeLessThan(1)

      const track = () => sw.evaluate((el) => getComputedStyle(el).backgroundColor)
      // The muted grey at 40 % in light, 12 % in the dark themes, where 40 % of
      // their lighter grey left the coral under 3:1 against it.
      const thumb = () =>
        sw
          .locator('[data-slot="switch-thumb"]')
          .evaluate((el) => getComputedStyle(el).backgroundColor)
      const white = 'rgb(255, 255, 255)'
      for (const dark of [false, true]) {
        await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark)
        const theme = dark ? 'dark' : 'light'
        await expect(sw).toHaveAttribute('aria-checked', 'false')
        const offGrey = `color-mix(in oklab, var(--muted-foreground) ${dark ? 10 : 40}%, transparent)`
        expect(await track(), `${theme} off track`).toBe(await resolvedColor(page, offGrey))
        expect(await thumb(), `${theme} thumb on the off track`).toBe(white)
        await sw.click()
        await expect(sw).toHaveAttribute('aria-checked', 'true')
        expect(await track(), `${theme} on track`).toBe(await resolvedColor(page, 'var(--brand)'))
        expect(await thumb(), `${theme} thumb on the on track`).toBe(white)
        await sw.click()
      }
    })
  })
}

test.describe('a segmented toggle in a flex column @search @mobile', () => {
  test.use(pixel7)

  test('does not stretch down the column', async ({ page }) => {
    await waitForBoot(page)
    await page.getByTestId('search-sheet-trigger').click()
    const sheet = page.getByTestId('search-sheet')
    await expect(sheet).toBeVisible()
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    // All pages gives the sheet a fixed height, room a `grow` would take.
    const allPages = page.getByTestId('search-sheet-segment-all-pages')
    await allPages.click()
    await expect(allPages).toHaveAttribute('aria-checked', 'true')
    expect(await height(sheet.getByRole('radiogroup').first())).toBe(36)
  })
})
