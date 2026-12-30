/**
 * The look's picture of a journal day (#7594, #7791): where it stands at each width and
 * that nothing can be hidden or caught by it. The palest note text keeps 4.5:1 over a
 * spore print on every weekday, measured on the pixels, as the print's strength there
 * is a mask's; the cap and the mushrooms stand clear of text and controls.
 */

import { devices, type Page } from '@playwright/test'

import {
  expect,
  navigateToView,
  openMobileSidebar,
  openPage,
  openPageInNewTab,
  test,
  waitForBoot,
} from './helpers'

// A Monday.
const NOW = new Date('2026-11-23T10:00:00')

const picture = (page: Page) => page.locator('[data-day-picture]')
const canvas = (page: Page) => picture(page).locator('canvas')

async function boxOf(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox()
  if (box === null) throw new Error(`not laid out: ${selector}`)
  return box
}

async function openDay(page: Page, look = 'spore') {
  await page.clock.setFixedTime(NOW)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript((name) => localStorage.setItem('agaric:look', name), look)
  await waitForBoot(page)
  await expect(canvas(page)).toBeVisible()
  // The picture is there before the seed's notes and tasks of the day are.
  await expect(page.locator('.block-static')).toHaveCount(5)
  const tasks = page.getByTestId('day-tasks')
  await expect(tasks.getByRole('tab', { name: 'All 4' })).toBeVisible()
  // The page a task is on comes last.
  await expect(tasks.getByRole('link', { name: 'Projects' }).first()).toBeVisible()
}

/**
 * The least contrast of `--muted-foreground` with the ground inside `region`, each
 * ground a patch as wide as a letter's stroke and the space beside it (6 px).
 */
async function leastContrast(
  page: Page,
  region: { x: number; y: number; width: number; height: number },
  { hideText = true } = {},
): Promise<number> {
  const style = await page.addStyleTag({
    content: hideText
      ? `[data-slot='sidebar-inset'] * { visibility: hidden !important }
         [data-day-picture], [data-day-picture] * { visibility: visible !important }`
      : '/* as it is */',
  })
  const png = (await page.screenshot({ clip: region })).toString('base64')
  await style.evaluate((el) => (el as HTMLElement).remove())
  return page.evaluate(async (source) => {
    const image = new Image()
    image.src = `data:image/png;base64,${source}`
    await image.decode()
    const sheet = document.createElement('canvas')
    sheet.width = image.width
    sheet.height = image.height
    const context = sheet.getContext('2d') as CanvasRenderingContext2D
    const linear = (byte: number) =>
      byte <= 10 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4
    const luminance = (data: Uint8ClampedArray, at: number) =>
      0.2126 * linear(data[at] ?? 0) +
      0.7152 * linear(data[at + 1] ?? 0) +
      0.0722 * linear(data[at + 2] ?? 0)

    context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(
      '--muted-foreground',
    )
    context.fillRect(0, 0, 1, 1)
    const ink = luminance(context.getImageData(0, 0, 1, 1).data, 0)

    context.drawImage(image, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, image.width, image.height)
    const patch = 6 * devicePixelRatio
    let least = Number.POSITIVE_INFINITY
    for (let top = 0; top + patch <= height; top += patch / 2) {
      for (let left = 0; left + patch <= width; left += patch / 2) {
        let ground = 0
        for (let y = top; y < top + patch; y++) {
          for (let x = left; x < left + patch; x++) ground += luminance(data, (y * width + x) * 4)
        }
        ground /= patch * patch
        const [dim, bright] = ink < ground ? [ink, ground] : [ground, ink]
        least = Math.min(least, (bright + 0.05) / (dim + 0.05))
      }
    }
    return least
  }, png)
}

// The browser is the suite's; a describe may not set it.
const { defaultBrowserType: _browser, ...PIXEL_7 } = devices['Pixel 7']

/** Where text can stand over the picture, in each of its places. */
const PLACES = {
  notes: {
    use: { viewport: { width: 1240, height: 800 } },
    region: async (page: Page) => {
      const print = await boxOf(page, '[data-day-picture] canvas')
      const title = await boxOf(page, '.journal-page-header')
      return { ...print, width: title.x + title.width - print.x }
    },
  },
  tasks: {
    use: { viewport: { width: 1440, height: 900 } },
    region: async (page: Page) => {
      const print = await boxOf(page, '[data-day-picture] canvas')
      const head = await boxOf(page, '[data-testid="day-tasks"] button')
      return { ...print, y: head.y, height: print.y + print.height - head.y }
    },
  },
  phone: {
    use: PIXEL_7,
    region: async (page: Page) => {
      const print = await boxOf(page, '[data-day-picture] canvas')
      const notes = await boxOf(page, ':has(> [data-day-picture])')
      return { ...print, y: notes.y, height: print.y + print.height - notes.y }
    },
  },
}

for (const [place, { use, region }] of Object.entries(PLACES)) {
  test.describe(`the day's picture, ${place} @journal @settings`, () => {
    test.use({ ...use, deviceScaleFactor: 2 })

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`text over it is readable on every weekday, ${colorScheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme })
        await openDay(page)
        await expect(picture(page)).toHaveAttribute('data-day-picture', place)
        for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
          await expect(canvas(page)).toBeVisible()
          const least = await leastContrast(page, await region(page))
          expect(least, day).toBeGreaterThanOrEqual(4.5)
          // The print is there: the bare page is over 5.9.
          expect(least, day).toBeLessThan(colorScheme === 'light' ? 6 : 7.4)
          await page.getByRole('button', { name: 'Next day' }).click()
        }
      })
    }
  })
}

test.describe('the day’s picture on a phone @journal @settings', () => {
  const { defaultBrowserType: _landscape, ...PIXEL_7_ON_ITS_SIDE } = devices['Pixel 7 landscape']

  for (const [held, phone] of Object.entries({
    upright: PIXEL_7,
    'on its side': PIXEL_7_ON_ITS_SIDE,
  })) {
    test.describe(held, () => {
      test.use(phone)

      test('it runs off the edge of the screen', async ({ page }) => {
        await openDay(page)
        await expect(picture(page)).toHaveAttribute('data-day-picture', 'phone')
        const print = await boxOf(page, '[data-day-picture] canvas')
        expect(print.x + print.width).toBeCloseTo(phone.viewport.width, 0)
      })
    })
  }
})

/** The text and controls of the view that stand on more than a trace of the picture. */
function onThePicture(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const drawing = document.querySelector<HTMLCanvasElement>('[data-day-picture] canvas')
    const view = document.querySelector('[data-slot="sidebar-inset"]')
    if (!drawing || !view) throw new Error('no picture')
    const box = drawing.getBoundingClientRect()
    const scale = drawing.width / box.width
    const context = drawing.getContext('2d') as CanvasRenderingContext2D
    const met = (rect: DOMRect) => {
      const left = Math.max(rect.left, box.left)
      const top = Math.max(rect.top, box.top)
      const width = Math.min(rect.right, box.right, innerWidth) - left
      const height = Math.min(rect.bottom, box.bottom) - top
      if (width <= 0 || height <= 0) return false
      const { data } = context.getImageData(
        (left - box.left) * scale,
        (top - box.top) * scale,
        Math.ceil(width * scale),
        Math.ceil(height * scale),
      )
      let seen = 0
      for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 64) seen++
      return seen / (data.length / 4) > 0.01
    }
    const found: string[] = []
    const texts = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
    let looked = 0
    while (texts.nextNode()) {
      const text = texts.currentNode
      if (!text.nodeValue?.trim() || !text.parentElement?.checkVisibility()) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      looked++
      if ([...range.getClientRects()].some(met)) found.push(text.nodeValue)
    }
    // A note's whole box: its next words fill it.
    const boxes = '[data-testid="block-static"], button, input, [role="checkbox"]'
    for (const el of view.querySelectorAll(boxes)) {
      if (el.checkVisibility() && met(el.getBoundingClientRect())) {
        found.push(el.getAttribute('aria-label') ?? el.textContent)
      }
    }
    if (looked < 10) throw new Error('the day is not there')
    return found
  })
}

const { defaultBrowserType: _side, ...ON_ITS_SIDE } = devices['Pixel 7 landscape']

for (const look of ['fly-agaric', 'foxfire']) {
  for (const [where, { place, use }] of Object.entries({
    'the notes': { place: 'notes', use: { viewport: { width: 1240, height: 800 } } },
    'the tasks': { place: 'tasks', use: { viewport: { width: 1440, height: 900 } } },
    'a phone': { place: 'phone', use: PIXEL_7 },
    'a phone on its side': { place: 'phone', use: ON_ITS_SIDE },
  })) {
    test.describe(`the ${look} picture beside ${where} @journal @settings`, () => {
      test.use(use)

      test('no text or control stands on it', async ({ page }) => {
        await openDay(page, look)
        await expect(picture(page)).toHaveAttribute('data-day-picture', place)
        expect(await onThePicture(page)).toEqual([])
      })

      if (use === ON_ITS_SIDE) {
        test('it takes no height from the day', async ({ page }) => {
          await openDay(page, look)
          const heading = page.getByRole('main').getByRole('heading').first()
          const top = await heading.evaluate((el) => el.getBoundingClientRect().top)
          const middle = await picture(page).evaluate((el) => {
            const box = el.getBoundingClientRect()
            return box.top + box.height / 2
          })
          expect(top).toBeLessThan(middle)
        })
      }
    })
  }
}

test.describe('the phone’s drawer @journal @settings', () => {
  test.use(PIXEL_7)

  test('is the red of the cap in Fly agaric', async ({ page }) => {
    await openDay(page, 'fly-agaric')
    const drawer = await openMobileSidebar(page)
    const [ground, red] = await drawer.evaluate((el) =>
      [getComputedStyle(el).backgroundColor, 'oklch(0.33 0.115 27.5)'].map((color) => {
        const context = document.createElement('canvas').getContext('2d')
        if (!context) throw new Error('no canvas')
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        return context.getImageData(0, 0, 1, 1).data.join()
      }),
    )
    expect(ground).toBe(red)
  })
})

test.describe('the day’s picture @journal @settings', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('it is the day’s alone, takes no click and is not printed', async ({ page }) => {
    await openDay(page)
    const print = await boxOf(page, '[data-day-picture] canvas')
    expect(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest('[data-day-picture]') ?? null,
        [print.x + print.width / 2, print.y + 20] as const,
      ),
    ).toBeNull()

    // At full strength, too strong for text, from the day's heading down.
    const top = { ...print, height: 60 }
    expect(await leastContrast(page, top, { hideText: false })).toBeLessThan(4.5)

    // The strip of the formatting toolbar does not cut it: the bare page is over 6.
    await page.locator('.block-static').first().click()
    const strip = await boxOf(page, '[data-view-toolbar] > div')
    const across = { ...strip, x: print.x + print.width - 100, width: 100 }
    await expect.poll(() => leastContrast(page, across, { hideText: false })).toBeLessThan(5.5)
    await page.keyboard.press('Escape')

    const image = () => canvas(page).evaluate((el) => (el as HTMLCanvasElement).toDataURL())
    const monday = await image()
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect.poll(image).not.toBe(monday)
    await page.getByRole('button', { name: 'Previous day' }).click()
    await expect.poll(image).toBe(monday)

    await page.emulateMedia({ media: 'print' })
    await expect(picture(page)).toBeHidden()
    await page.emulateMedia({ media: 'screen' })
    for (const mode of ['Weekly view', 'Monthly view', 'Continuous stream view', 'Agenda view']) {
      await page.getByRole('tab', { name: mode }).click()
      await expect(picture(page), mode).toHaveCount(0)
    }
  })

  test('the fade follows the head of the tasks', async ({ page }) => {
    await openDay(page)
    const offset = async () => {
      const head = await boxOf(page, '[data-testid="day-tasks"]')
      const print = await boxOf(page, '[data-day-picture]')
      const at = await picture(page).evaluate((el) => el.style.getPropertyValue('--tasks-head'))
      return Math.round(head.y - print.y - Number.parseFloat(at))
    }
    const top = (await boxOf(page, '[data-testid="day-tasks"]')).y
    expect(await offset()).toBe(0)
    // A taller heading moves the column down.
    await page.evaluate(() => {
      const more = document.createElement('div')
      more.style.height = '40px'
      document.querySelector('[data-testid="view-header-outlet"]')?.append(more)
    })
    await expect.poll(async () => (await boxOf(page, '[data-testid="day-tasks"]')).y).toBe(top + 40)
    await expect.poll(offset).toBe(0)
  })

  test('it starts under the recent pages and the tabs, whose labels stay clear of it', async ({
    page,
  }) => {
    await openDay(page)
    const startsUnder = async (selector: string) => {
      await expect(canvas(page)).toBeVisible()
      const bar = await boxOf(page, selector)
      expect((await boxOf(page, '[data-day-picture] canvas')).y).toBe(bar.y + bar.height)
    }
    // The page still open is not among the recent ones.
    await openPage(page, 'Getting Started')
    await openPage(page, 'Projects')
    await navigateToView(page, 'Journal')
    await startsUnder('[data-testid="quick-access-bar"]')
    await openPageInNewTab(page, 'Quick Notes')
    await navigateToView(page, 'Journal')
    await startsUnder('[role="tablist"][aria-label="Editor tabs"]')
  })
})
