/**
 * Settings › Appearance: theme, look, note and code typeface, animations and tooltip delay take effect on
 * the live app and survive leaving Settings. Also the command
 * palette's "Toggle theme" entry.
 *
 * Every one of these is a localStorage preference applied in the browser
 * (classes and attributes on `<html>`, the app-level `TooltipProvider`), so
 * the mock-backed build shows the whole effect.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  attachFile,
  chooseSelectOption,
  expect,
  navigateToView,
  openPage,
  openSettingsTab,
  pauseClock,
  runPaletteCommand,
  seedSearchBlocks,
  switchToSpace,
  test,
  tokenColor,
  waitForBoot,
} from './helpers'

// The whole class token: the palette themes add `theme-*-dark` alongside it.
const DARK_CLASS = /(^|\s)dark(\s|$)/

async function openAppearance(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Appearance')
  await expect(page.getByTestId('settings-panel-appearance')).toBeVisible()
}

function themeCard(page: Page, name: string): Locator {
  return page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name, exact: true })
}

async function pickTheme(page: Page, name: string): Promise<void> {
  await themeCard(page, name).click()
  await expect(themeCard(page, name)).toBeChecked()
}

function typefaceCard(page: Page, name: string): Locator {
  return page
    .getByRole('radiogroup', { name: 'Note typeface' })
    .getByRole('radio', { name, exact: true })
}

function codeCard(page: Page, name: string): Locator {
  return page
    .getByRole('radiogroup', { name: 'Code typeface' })
    .getByRole('radio', { name, exact: true })
}

/** The styles of JetBrains Mono the page has read a file for. */
function jetBrainsMonoLoaded(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...new Set(
      [...document.fonts]
        .filter((f) => f.family.includes('JetBrains') && f.status === 'loaded')
        .map((f) => f.style)
        .toSorted(),
    ),
  ])
}

function lookCard(page: Page, name: string): Locator {
  return page.getByRole('radiogroup', { name: 'Look' }).getByRole('radio', { name, exact: true })
}

/** A colour's sRGB bytes: the bundler hands the browser `lab()` for a token written in `oklch()`. */
function painted(page: Page, color: string): Promise<number[]> {
  return page.evaluate((value) => {
    const context = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    return [...context.getImageData(0, 0, 1, 1).data]
  }, color)
}

function accentChoice(page: Page, name: string): Locator {
  return page.getByRole('radiogroup', { name: 'Accent' }).getByRole('radio', { name, exact: true })
}

function bodyBackground(page: Page): Promise<string> {
  // A locator waits for the body, which stands only once `theme.js` in the head has run.
  return page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)
}

/** The theme classes on `<html>`, sorted: `useTheme` owns exactly these. */
function themeClasses(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.documentElement.classList]
      .filter((c) => c === 'dark' || c.startsWith('theme-'))
      .toSorted()
      .join(' '),
  )
}

function inlineMotionScale(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.style.getPropertyValue('--motion-scale'))
}

function transitionDuration(page: Page): Promise<string> {
  return page
    .getByTestId('header-search-button')
    .evaluate((el) => getComputedStyle(el).transitionDuration)
}

/** Park the pointer off any trigger and outlast Radix's skip-delay window under a paused clock. */
async function parkPointer(page: Page): Promise<void> {
  await page.getByRole('heading', { level: 1 }).hover()
  await pauseClock(page)
}

const THEMES = [
  { option: 'Solarized Light', classes: 'theme-solarized-light' },
  { option: 'Solarized Dark', classes: 'dark theme-solarized-dark' },
  { option: 'Dracula', classes: 'dark theme-dracula' },
  { option: 'One Dark Pro', classes: 'dark theme-one-dark-pro' },
  { option: 'Light', classes: '' },
] as const

test.describe('Settings › Appearance @settings @search', () => {
  test.beforeEach(async ({ page }) => {
    // `auto` resolves to light, so picking Dark is a visible change.
    await page.emulateMedia({ colorScheme: 'light' })
    await waitForBoot(page)
  })

  test('Dark applies to the app and is kept after leaving Settings', async ({ page }) => {
    const html = page.locator('html')
    await expect(html).not.toHaveClass(DARK_CLASS)
    const lightBackground = await bodyBackground(page)

    await openAppearance(page)
    await pickTheme(page, 'Dark')
    await expect(html).toHaveClass(DARK_CLASS)
    await expect.poll(() => bodyBackground(page)).not.toBe(lightBackground)

    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(themeCard(page, 'Dark')).toBeChecked()
    await expect(html).toHaveClass(DARK_CLASS)
  })

  test('the palette Toggle theme entry flips Dark to Light', async ({ page }) => {
    const html = page.locator('html')
    const lightBackground = await bodyBackground(page)
    await openAppearance(page)
    await pickTheme(page, 'Dark')
    await expect(html).toHaveClass(DARK_CLASS)

    await page.getByTestId('header-search-button').click()
    await page.getByTestId('command-palette-input').fill('>Toggle theme')
    await page.getByRole('option', { name: 'Toggle theme' }).click()

    await expect(html).not.toHaveClass(DARK_CLASS)
    await expect.poll(() => bodyBackground(page)).toBe(lightBackground)
    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(themeCard(page, 'Light')).toBeChecked()
  })

  test('Toggle theme goes between the light and the dark theme that were picked', async ({
    page,
  }) => {
    const html = page.locator('html')
    await openAppearance(page)
    await pickTheme(page, 'Dracula')
    await pickTheme(page, 'System')
    await navigateToView(page, 'Journal')

    await runPaletteCommand(page, 'Toggle theme')
    await expect(html).toHaveClass(/theme-dracula/)
    await runPaletteCommand(page, 'Toggle theme')
    await expect(html).not.toHaveClass(DARK_CLASS)
    await runPaletteCommand(page, 'Toggle theme')
    await expect(html).toHaveClass(/theme-dracula/)
  })

  test('a change of theme draws no colour between the two, and keeps a diagram on the page', async ({
    page,
  }) => {
    await seedSearchBlocks(page, [{ content: '```mermaid\ngraph TD; A-->B\n```' }])
    await openPage(page, 'Projects')
    const diagram = page.getByTestId('mermaid-diagram')
    await expect(diagram.locator('svg')).toBeVisible()
    const before = await diagram.innerHTML()

    // What each frame draws, from now until the diagram has the new colours.
    await page.evaluate(() => {
      const watched = { colours: [] as string[], heights: [] as number[] }
      ;(window as unknown as { watched: typeof watched }).watched = watched
      const button = document.querySelector('[data-testid="header-search-button"]') as Element
      const look = () => {
        watched.colours.push(getComputedStyle(button).color)
        const drawing = document.querySelector('[data-testid="mermaid-diagram"] svg')
        watched.heights.push(Math.round(drawing?.getBoundingClientRect().height ?? 0))
        requestAnimationFrame(look)
      }
      look()
    })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveClass(DARK_CLASS)
    await expect.poll(() => diagram.innerHTML()).not.toBe(before)

    const drawn = await page.evaluate(() => {
      const { colours, heights } = (
        window as unknown as { watched: { colours: string[]; heights: number[] } }
      ).watched
      return { colours: new Set(colours).size, heights: [...new Set(heights)] }
    })
    expect(drawn.colours).toBe(2)
    expect(drawn.heights).toHaveLength(1)
    expect(drawn.heights[0]).toBeGreaterThan(0)
  })

  test('the cards lay four to a row in the window the app opens with', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await openAppearance(page)
    for (const name of ['Theme', 'Note typeface']) {
      const tops = await page
        .getByRole('radiogroup', { name })
        .getByRole('radio')
        .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)))
      expect(new Set(tops.slice(0, 4)).size, name).toBe(1)
      expect(new Set(tops).size, name).toBe(Math.ceil(tops.length / 4))
    }
  })

  test('the arrow keys move between the theme cards, and each applies as it is reached', async ({
    page,
  }) => {
    await openAppearance(page)
    await pickTheme(page, 'Light')
    await page.keyboard.press('ArrowRight')
    await expect(themeCard(page, 'Dark')).toBeFocused()
    await expect(themeCard(page, 'Dark')).toBeChecked()
    await expect.poll(() => themeClasses(page)).toBe('dark')
    await page.keyboard.press('ArrowLeft')
    await expect(themeCard(page, 'Light')).toBeChecked()
    await expect.poll(() => themeClasses(page)).toBe('')
  })

  test('each theme card keeps its own colours, whichever theme the app wears', async ({ page }) => {
    await openAppearance(page)
    const cardGround = (name: string) =>
      themeCard(page, name)
        .locator('[data-slot="theme-preview"]')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor)
    for (const name of ['Light', 'Dark', 'Solarized Light', 'Solarized Dark', 'Dracula']) {
      await pickTheme(page, name)
      const own = await bodyBackground(page)
      await pickTheme(page, name === 'Dracula' ? 'Light' : 'Dracula')
      await expect.poll(() => bodyBackground(page)).not.toBe(own)
      expect(await cardGround(name), name).toBe(own)
    }
  })

  test('with more contrast, the Light card in a dark app has the text of the Light theme', async ({
    page,
  }) => {
    await page.emulateMedia({ contrast: 'more' })
    await openAppearance(page)
    const inks = (el: Element) =>
      ['--foreground', '--muted-foreground'].map((token) =>
        getComputedStyle(el).getPropertyValue(token),
      )
    await pickTheme(page, 'Light')
    const own = await page.locator('html').evaluate(inks)
    await pickTheme(page, 'Dark')
    await expect.poll(() => page.locator('html').evaluate(inks)).not.toEqual(own)
    const preview = themeCard(page, 'Light').locator('[data-slot="theme-preview"]').first()
    expect(await preview.evaluate(inks)).toEqual(own)
  })

  test('a theme and a note typeface reach the notes, and are kept after leaving Settings', async ({
    page,
  }) => {
    const note = page
      .locator('[data-testid="sortable-block"]', { hasText: 'Fix login bug' })
      .getByTestId('block-static')
    const style = (target: Locator, property: 'color' | 'fontFamily') =>
      target.evaluate((el, key) => getComputedStyle(el)[key], property)
    await openAppearance(page)
    await lookCard(page, 'Plain').click()
    await openPage(page, 'Projects')
    const lightInk = await style(note, 'color')
    expect(await style(note, 'fontFamily')).toMatch(/^"Inter Variable"/)

    await openAppearance(page)
    await pickTheme(page, 'Dracula')
    await typefaceCard(page, 'Literata').click()
    await openPage(page, 'Projects')
    await expect.poll(() => style(note, 'fontFamily')).toMatch(/^"Literata Variable"/)
    const ink = await style(note, 'color')
    expect(ink).not.toBe(lightInk)
    expect(ink).toBe(await style(page.locator('body'), 'color'))
    expect(await style(page.getByRole('textbox', { name: 'Page title' }), 'fontFamily')).toMatch(
      /^"Literata Variable"/,
    )
    await navigateToView(page, 'Journal')
    expect(await style(page.getByRole('heading', { level: 1 }), 'fontFamily')).toMatch(
      /^"Literata Variable"/,
    )
    // The app's own words keep the interface font.
    expect(await style(page.getByTestId('header-search-button'), 'fontFamily')).toMatch(
      /^"Inter Variable"/,
    )

    await openAppearance(page)
    await expect(themeCard(page, 'Dracula')).toBeChecked()
    await expect(typefaceCard(page, 'Literata')).toBeChecked()
    await typefaceCard(page, 'Inter').click()
    await openPage(page, 'Projects')
    await expect.poll(() => style(note, 'fontFamily')).toMatch(/^"Inter Variable"/)
  })

  test('a look reaches the page and the notes, is kept, and steps aside for another theme', async ({
    page,
  }) => {
    const note = page
      .locator('[data-testid="sortable-block"]', { hasText: 'Fix login bug' })
      .getByTestId('block-static')
    const atFirst = await bodyBackground(page)
    await openAppearance(page)
    await expect(lookCard(page, 'Spore print')).toBeChecked()
    await lookCard(page, 'Plain').click()
    await expect.poll(() => bodyBackground(page)).not.toBe(atFirst)
    const plain = await bodyBackground(page)
    const star = () =>
      page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--star'))
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    const darkStar = await star()
    await page.emulateMedia({ colorScheme: 'light' })
    const cream = await painted(page, 'oklch(0.972 0.014 88)')
    const brown = await painted(page, 'oklch(0.205 0.012 60)')
    const ground = async () => painted(page, await bodyBackground(page))
    const ink = async () => painted(page, await note.evaluate((el) => getComputedStyle(el).color))
    await lookCard(page, 'Spore print').click()
    await expect.poll(ground).toEqual(cream)
    await expect(typefaceCard(page, 'Literata')).toBeChecked()

    await openPage(page, 'Projects')
    await expect(note).toHaveCSS('font-family', /^"Literata Variable"/)
    await expect.poll(ink).toEqual(await painted(page, 'oklch(0.25 0.024 50)'))
    // The block being edited keeps its outline, though nothing at rest has a shadow.
    await note.click()
    await expect(page.locator('.block-editing')).toHaveCSS('box-shadow', /inset/)
    await page.keyboard.press('Escape')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(ground).toEqual(brown)
    await expect.poll(ink).toEqual(await painted(page, 'oklch(0.915 0.022 85)'))
    // What the look leaves alone in dark is Dark's, not the look's light value.
    expect(await star()).toBe(darkStar)
    await page.emulateMedia({ colorScheme: 'light' })

    // Its cards for Light and Dark are drawn in the look, whichever of them is on.
    await openAppearance(page)
    await expect(lookCard(page, 'Spore print')).toBeChecked()
    const cardGround = async (name: string) =>
      painted(
        page,
        await themeCard(page, name)
          .locator('[data-slot="theme-preview"]')
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      )
    for (const name of ['Light', 'Dark']) {
      await pickTheme(page, name)
      await expect.poll(() => cardGround('Light'), name).toEqual(cream)
      await expect.poll(() => cardGround('Dark'), name).toEqual(brown)
    }

    await pickTheme(page, 'Dracula')
    await expect(lookCard(page, 'Spore print')).toBeDisabled()
    await expect(lookCard(page, 'Plain')).toBeDisabled()
    await expect(page.getByText('Looks work with Light, Dark and System.')).toBeVisible()
    await openPage(page, 'Projects')
    await expect(note).toHaveCSS('font-family', /^"Inter Variable"/)

    await openAppearance(page)
    await pickTheme(page, 'Light')
    await typefaceCard(page, 'Inter').click()
    await expect.poll(ground).toEqual(cream)
    await openPage(page, 'Projects')
    await expect(note).toHaveCSS('font-family', /^"Inter Variable"/)

    await openAppearance(page)
    await accentChoice(page, 'Rose').click()
    await expect
      .poll(() => tokenColor(page, '--primary'))
      .toBe(await tokenColor(page, '--accent-ink'))
    await accentChoice(page, 'Theme default').click()
    await lookCard(page, 'Plain').click()
    await expect.poll(() => bodyBackground(page)).toBe(plain)
  })

  for (const [name, theme, look, ground, typeface] of [
    ['a new install', null, null, 'oklch(0.205 0.012 60)', 'Literata Variable'],
    ['Fly agaric', null, 'fly-agaric', 'oklch(0.18 0.014 30)', 'Bricolage Grotesque Variable'],
    ['Dracula', 'dracula', null, 'oklch(0.28 0.03 275)', 'Inter Variable'],
  ] as const) {
    test(`the theme, look and typeface are on the page when its first content is drawn, ${name}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.addInitScript(
        ([stored, storedLook]) => {
          if (storedLook === null) localStorage.removeItem('agaric:look')
          else localStorage.setItem('agaric:look', storedLook)
          if (stored === null) localStorage.removeItem('theme-preference')
          else localStorage.setItem('theme-preference', stored)
          // The root's first child is React's first content.
          new MutationObserver((_, observer) => {
            const root = document.getElementById('root')
            if (!root?.hasChildNodes()) return
            observer.disconnect()
            const style = getComputedStyle(document.documentElement)
            const face = style.getPropertyValue('--font-title')
            Object.assign(window, {
              __atFirstContent: {
                background: getComputedStyle(document.body).backgroundColor,
                face,
                loaded: document.fonts.check(`1rem ${face}`),
              },
            })
          }).observe(document, { childList: true, subtree: true })
        },
        [theme, look] as const,
      )
      await page.reload()
      await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
      const first = await page.evaluate(
        () =>
          (
            window as unknown as {
              __atFirstContent: { background: string; face: string; loaded: boolean }
            }
          ).__atFirstContent,
      )
      expect(first.face).toContain(typeface)
      expect(first.loaded).toBe(true)
      expect(await painted(page, first.background)).toEqual(await painted(page, ground))
    })
  }

  for (const [colorScheme, ground] of [
    ['light', 'oklch(0.972 0.014 88)'],
    ['dark', 'oklch(0.205 0.012 60)'],
  ] as const) {
    test(`a new install is in Spore print from its first frame, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      // Not the whole storage: on a first run the welcome dialog hides the heading.
      await page.evaluate(() => {
        localStorage.removeItem('agaric:look')
        localStorage.removeItem('theme-preference')
      })
      // The page is painted before its script runs: hold the script to see it.
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(/\/assets\/index-.*\.js$/, async (route) => {
        await held
        await route.continue()
      })
      await page.reload({ waitUntil: 'commit' })
      const shown = async () => painted(page, await bodyBackground(page))
      const expected = await painted(page, ground)
      await expect.poll(shown).toEqual(expected)
      expect(await page.locator('#root > *').count()).toBe(0)

      release()
      await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
        'font-family',
        /^"Literata Variable"/,
      )
      expect(await shown()).toEqual(expected)
      await expect(page.locator('html')).toHaveAttribute('data-look', 'spore')
    })
  }

  test('a stored Dark starts in Plain with the storage full of folded images', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.removeItem('agaric:look')
      localStorage.setItem('theme-preference', 'dark')
      // One folded image as an earlier version kept it, grown until nothing more fits.
      let size = 0
      for (let step = 2 ** 22; step >= 1; step /= 2) {
        try {
          const image = `data:image/png;base64,${'A'.repeat(size + step)}`
          localStorage.setItem('image_collapsed', JSON.stringify([image]))
          size += step
        } catch {
          // Too long: the length before it stays, and a smaller step is tried.
        }
      }
    })
    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-look', 'plain')
  })

  test('each look’s card has that look’s corners, whichever look the app wears', async ({
    page,
  }) => {
    await openAppearance(page)
    const corners = () =>
      Promise.all(
        ['Plain', 'Spore print', 'Fly agaric', 'Foxfire'].map((name) =>
          lookCard(page, name)
            .locator('[data-look]')
            .evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
        ),
      )
    for (const theme of ['Light', 'Dark']) {
      await pickTheme(page, theme)
      for (const look of ['Plain', 'Spore print', 'Fly agaric', 'Foxfire']) {
        await lookCard(page, look).click()
        await expect(lookCard(page, look)).toBeChecked()
        expect.soft(await corners(), `${theme}, ${look}`).toEqual(['6px', '4px', '10px', '8px'])
      }
    }
  })

  test('Android is told the look’s ground in light and in dark, for its next start (#8268)', async ({
    page,
  }) => {
    await page.evaluate(() => {
      const keepGrounds = (...grounds: number[]): void => {
        document.documentElement.dataset['grounds'] = grounds.join()
      }
      Object.assign(window, { AgaricThemeBridge: { applyBackground: () => {}, keepGrounds } })
    })
    const kept = () =>
      page.evaluate(() =>
        document.documentElement.dataset['grounds']
          ?.split(',')
          .map((color) =>
            [Number(color) >> 16, Number(color) >> 8, Number(color)].map((c) => c & 255),
          ),
      )
    const ground = async (color: string) => (await painted(page, color)).slice(0, 3)
    const light = await ground('oklch(0.975 0.009 160)')
    const dark = await ground('oklch(0.185 0.017 175)')
    await openAppearance(page)
    await lookCard(page, 'Foxfire').click()
    await expect.poll(kept).toEqual([light, dark])
    await pickTheme(page, 'Light')
    await expect.poll(kept).toEqual([light, light])
    await pickTheme(page, 'Dark')
    await expect.poll(kept).toEqual([dark, dark])
    // A ground of one's own, as Custom CSS sets it.
    await page.addStyleTag({ content: ':root { --background: rgb(200, 220, 255) }' })
    await pickTheme(page, 'System')
    await expect.poll(kept).toEqual([[200, 220, 255], dark])
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(kept).toEqual([light, [200, 220, 255]])
  })

  for (const { look, ground, dark, title } of [
    {
      look: 'Fly agaric',
      ground: 'oklch(0.985 0.009 86)',
      dark: 'oklch(0.18 0.014 30)',
      title: /^"Bricolage Grotesque Variable"/,
    },
    {
      look: 'Foxfire',
      ground: 'oklch(0.975 0.009 160)',
      dark: 'oklch(0.185 0.017 175)',
      title: /^"Inter Variable"/,
    },
  ]) {
    test(`${look} dresses the page and its titles, and is kept after leaving Settings`, async ({
      page,
    }) => {
      const shown = async () => painted(page, await bodyBackground(page))
      await openAppearance(page)
      await lookCard(page, look).click()
      await expect.poll(shown).toEqual(await painted(page, ground))

      await openPage(page, 'Projects')
      const heading = page.getByRole('textbox', { name: 'Page title' })
      await expect(heading).toHaveCSS('font-family', title)
      const note = page.getByTestId('block-static').first()
      await expect(note).toHaveCSS('font-family', /^"Inter Variable"/)
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(shown).toEqual(await painted(page, dark))
      await navigateToView(page, 'Journal')
      await expect(page.locator('[data-day-picture] canvas')).toBeVisible()
      await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-family', title)

      // A typeface the reader picks wins over the look's, in titles too.
      await openAppearance(page)
      await expect(lookCard(page, look)).toBeChecked()
      await typefaceCard(page, 'Literata').click()
      await openPage(page, 'Projects')
      await expect(heading).toHaveCSS('font-family', /^"Literata Variable"/)
      await expect(note).toHaveCSS('font-family', /^"Literata Variable"/)
    })
  }

  test('a look leaves the last letter of a day’s name whole', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric:look', 'spore'))
    await page.reload()
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toHaveCSS('font-family', /^"Literata Variable"/)
    // The title cuts off what does not fit, and every weekday ends in a "y".
    expect(await heading.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  })

  test('an accent colours links, buttons and rows, and is kept after leaving Settings', async ({
    page,
  }) => {
    // Dracula sets a ring, an icon colour and links of its own.
    await openAppearance(page)
    await pickTheme(page, 'Dracula')
    await seedSearchBlocks(page, [{ content: 'Accent probe https://example.com' }])
    await openPage(page, 'Projects')
    const link = page.locator('[data-testid="sortable-block"] .external-link').first()
    const linkColor = () => link.evaluate((el) => getComputedStyle(el).color)
    const own = await linkColor()
    const brand = await tokenColor(page, '--brand')

    await openAppearance(page)
    await expect(accentChoice(page, 'Theme default')).toBeChecked()
    await accentChoice(page, 'Rose').click()
    await expect(accentChoice(page, 'Theme default')).not.toBeChecked()
    await openPage(page, 'Projects')
    const rose = await linkColor()
    expect(rose).not.toBe(own)
    for (const token of ['--primary', '--ring', '--icon', '--tab-indicator']) {
      expect(await tokenColor(page, token), token).toBe(rose)
    }
    expect(await tokenColor(page, '--brand')).toBe(brand)

    // More contrast and a contrast theme go back to the theme's own colours.
    const accentInk = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--accent-ink'),
      )
    expect(await accentInk()).not.toBe('')
    await page.emulateMedia({ contrast: 'more' })
    expect(await accentInk()).toBe('')
    await page.emulateMedia({ contrast: null, forcedColors: 'active' })
    expect(await accentInk()).toBe('')
    await page.emulateMedia({ forcedColors: null })

    await openAppearance(page)
    await expect(accentChoice(page, 'Rose')).toBeChecked()
    await accentChoice(page, 'Theme default').click()
    await openPage(page, 'Projects')
    expect(await linkColor()).toBe(own)
  })

  test('with each space’s own, switching space changes the accent', async ({ page }) => {
    await openAppearance(page)
    await accentChoice(page, 'Each space’s own').click()
    const personal = await tokenColor(page, '--primary')
    await switchToSpace(page, 'Work')
    await expect.poll(() => tokenColor(page, '--primary')).not.toBe(personal)
    await switchToSpace(page, 'Personal')
    await expect.poll(() => tokenColor(page, '--primary')).toBe(personal)
  })

  test('a picked code typeface reaches code, and is kept', async ({ page }) => {
    await seedSearchBlocks(page, [
      { content: 'Code probe `inline` and *`slanted`*' },
      { content: '```js\nconst probe = 1\n```' },
    ])
    const codeBlock = page.locator('[data-testid="sortable-block"] code.language-js')
    const inline = page
      .locator('[data-testid="sortable-block"]', { hasText: 'Code probe' })
      .getByText('inline', { exact: true })
    await openPage(page, 'Projects')
    await expect(codeBlock).toHaveCSS('font-family', /^ui-monospace, .*, monospace$/)
    expect(await jetBrainsMonoLoaded(page)).toEqual([])

    await openAppearance(page)
    await expect(codeCard(page, 'System')).toBeChecked()
    await codeCard(page, 'JetBrains Mono').click()
    await openPage(page, 'Projects')
    const picked = /^"JetBrains Mono Variable", ui-monospace, .*, monospace$/
    await expect(codeBlock).toHaveCSS('font-family', picked)
    await expect(inline).toHaveCSS('font-family', picked)
    await expect.poll(() => jetBrainsMonoLoaded(page)).toEqual(['italic', 'normal'])
    // Page mode too.
    await page.getByRole('radio', { name: 'Page', exact: true }).click()
    await expect(page.locator('.ProseMirror pre code').first()).toHaveCSS('font-family', picked)

    await openAppearance(page)
    await expect(codeCard(page, 'JetBrains Mono')).toBeChecked()
    await expect(page.getByRole('textbox', { name: 'Custom CSS stylesheet' })).toHaveCSS(
      'font-family',
      picked,
    )
    await codeCard(page, 'System').click()
    await openPage(page, 'Projects')
    await expect(page.locator('.ProseMirror pre code').first()).toHaveCSS(
      'font-family',
      /^ui-monospace/,
    )
  })

  test('a typed font name reaches code whatever is in it, and is kept', async ({ page }) => {
    await seedSearchBlocks(page, [{ content: '```js\nconst probe = 1\n```' }])
    const code = page.locator('[data-testid="sortable-block"] code.language-js')
    // The families as the browser reads them, each unquoted.
    const families = (locator: Locator) =>
      locator.evaluate((el) => {
        const all = getComputedStyle(el).fontFamily
        const [, quoted, rest] = /^"((?:[^"\\]|\\.)*)", (.*)$/.exec(all) ?? [all, '', all]
        return [quoted?.replaceAll(/\\(.)/g, '$1'), rest?.split(', ')[0], rest?.split(', ').at(-1)]
      })
    const field = page.getByRole('textbox', { name: 'Font name' })
    await openAppearance(page)
    await codeCard(page, 'Other…').click()
    const sample = codeCard(page, 'Other…').getByText('Aa')
    for (const name of ['Fira Code', '3270 "Semi"; } \\', 'monospace, x), url(y)']) {
      await field.fill(name)
      await expect.poll(() => families(sample), name).toEqual([name, 'ui-monospace', 'monospace'])
      await openPage(page, 'Projects')
      expect(await families(code), name).toEqual([name, 'ui-monospace', 'monospace'])
      await openAppearance(page)
      await expect(codeCard(page, 'Other…')).toBeChecked()
      await expect(field).toHaveValue(name)
    }

    await field.fill('')
    await openPage(page, 'Projects')
    await expect(code).toHaveCSS('font-family', /^ui-monospace/)
  })

  test('code, chips and the Markdown source keep their own font under a note typeface', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('agaric:note-font', 'literata'))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await seedSearchBlocks(page, [
      { content: 'Typeface probe `inline code` #[000000000000000000000TAG01]' },
      { content: '```js\nconst probe = 1\n```' },
      { content: '```mermaid\ngraph TD; A-->B\n```' },
      { content: `{{embed ((${SEED_IDS.BLOCK_PROJ_1}))}}` },
    ])
    await attachFile(page, SEED_IDS.BLOCK_PROJ_1, 'notes.md', 'text/markdown', '# Notes')
    await openPage(page, 'Projects')
    const blocks = page.locator('[data-testid="sortable-block"]')
    const probe = blocks.filter({ hasText: 'Typeface probe' }).getByTestId('block-static')
    await expect(probe).toHaveCSS('font-family', /^"Literata Variable"/)
    await expect(probe.locator('code')).toHaveCSS('font-family', /^ui-monospace/)
    await expect(blocks.locator('code.language-js')).toHaveCSS('font-family', /^ui-monospace/)
    await expect(probe.locator('.tag-ref-chip')).toHaveCSS('font-family', /^"Inter Variable"/)

    const embeddedTask = page.getByTestId('embed-container').locator('.block-metadata-row').first()
    await expect(embeddedTask).toHaveCSS('font-family', /^"Inter Variable"/)

    // Page mode draws the code and the chips under a block inside the note's own element.
    await page.getByRole('radio', { name: 'Page', exact: true }).click()
    const pageEditor = page.locator('.ProseMirror')
    await expect(pageEditor.getByText('Typeface probe')).toHaveCSS(
      'font-family',
      /^"Literata Variable"/,
    )
    await expect(pageEditor.locator('pre code').first()).toHaveCSS('font-family', /^ui-monospace/)
    await expect(pageEditor.locator('.block-metadata-row').first()).toHaveCSS(
      'font-family',
      /^"Inter Variable"/,
    )
    await expect(pageEditor.getByTestId('markdown-attachment').first()).toHaveCSS(
      'font-family',
      /^"Inter Variable"/,
    )
    await expect(pageEditor.getByTestId('mermaid-toggle-source')).toHaveCSS(
      'font-family',
      /^"Inter Variable"/,
    )

    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Markdown source', exact: true })).toHaveCSS(
      'font-family',
      /^ui-monospace/,
    )
  })

  test('Animations Off marks the root and stops transitions, and is kept', async ({ page }) => {
    const html = page.locator('html')
    const searchButton = page.getByTestId('header-search-button')
    await expect(html).not.toHaveAttribute('data-motion', 'off')
    await expect(searchButton).not.toHaveCSS('transition-property', 'none')

    await openAppearance(page)
    await chooseSelectOption(page, 'Animations', 'Off')
    await expect(html).toHaveAttribute('data-motion', 'off')

    await navigateToView(page, 'Journal')
    await expect(html).toHaveAttribute('data-motion', 'off')
    await expect(searchButton).toHaveCSS('transition-property', 'none')

    // The Settings control applies the choice itself, so only a launch that
    // reopens on the journal shows the app shell applying the stored choice.
    const relaunched = await page.context().newPage()
    await waitForBoot(relaunched)
    await expect(relaunched.locator('html')).toHaveAttribute('data-motion', 'off')

    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Animations' })).toHaveText('Off')
  })

  test('Tooltip delay Fast opens a tooltip after 150 ms, not before', async ({ page }) => {
    await page.clock.install()
    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Fast')
    await navigateToView(page, 'Journal')

    // Park the pointer off any tooltip trigger, then freeze time past Radix's
    // skip-delay window, so the next hover waits for the full delay.
    await page.getByRole('heading', { level: 1 }).hover()
    await pauseClock(page)

    await page.getByTestId('header-search-button').hover()
    const tooltip = page.getByRole('tooltip')
    await page.clock.runFor(100)
    await expect(tooltip).toHaveCount(0)
    // Past 150 ms, still short of the 300 ms default.
    await page.clock.runFor(100)
    await expect(tooltip).toContainText('Find in page')
  })

  test('every theme option applies its classes, System follows the OS, and the pick is kept', async ({
    page,
  }) => {
    await openAppearance(page)
    await pickTheme(page, 'Dark')
    await expect.poll(() => themeClasses(page)).toBe('dark')
    let previous = await bodyBackground(page)

    for (const { option, classes } of THEMES) {
      await pickTheme(page, option)
      await expect.poll(() => themeClasses(page)).toBe(classes)
      await expect.poll(() => bodyBackground(page)).not.toBe(previous)
      previous = await bodyBackground(page)
    }

    await page.emulateMedia({ colorScheme: 'dark' })
    await pickTheme(page, 'System')
    await expect.poll(() => themeClasses(page)).toBe('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => themeClasses(page)).toBe('')

    await navigateToView(page, 'Journal')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => themeClasses(page)).toBe('dark')
    await openAppearance(page)
    await expect(themeCard(page, 'System')).toBeChecked()
  })

  test('Note text size resizes block text and is kept after leaving Settings', async ({ page }) => {
    const blockText = page
      .locator('[data-testid="sortable-block"]', { hasText: 'Fix login bug' })
      .getByTestId('block-static')
    const textSize = () => blockText.evaluate((el) => getComputedStyle(el).fontSize)

    for (const { option, px } of [
      { option: 'Large', px: '18px' },
      { option: 'Small', px: '14px' },
      { option: 'Medium', px: '16px' },
    ]) {
      await openAppearance(page)
      await chooseSelectOption(page, 'Note text size', option)
      await openPage(page, 'Projects')
      await expect.poll(textSize).toBe(px)
    }

    await openAppearance(page)
    await chooseSelectOption(page, 'Note text size', 'Small')
    await navigateToView(page, 'Journal')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Note text size' })).toHaveText('Small')
  })

  test('Animations Fast and Full retime transitions; System follows reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const html = page.locator('html')
    await openAppearance(page)

    await chooseSelectOption(page, 'Animations', 'Full')
    await expect(html).toHaveAttribute('data-motion', 'full')
    await expect.poll(() => transitionDuration(page)).toBe('0.15s')

    await chooseSelectOption(page, 'Animations', 'Fast')
    await expect(html).not.toHaveAttribute('data-motion')
    await expect.poll(() => inlineMotionScale(page)).toBe('0.5')

    await chooseSelectOption(page, 'Animations', 'System')
    await expect.poll(() => inlineMotionScale(page)).toBe('')
    await expect(html).not.toHaveAttribute('data-motion')

    await navigateToView(page, 'Journal')
    await expect.poll(() => transitionDuration(page)).toBe('0s')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(() => transitionDuration(page)).toBe('0.15s')
    await openAppearance(page)
    await expect(page.getByRole('combobox', { name: 'Animations' })).toHaveText('System')

    await chooseSelectOption(page, 'Animations', 'Fast')
    await navigateToView(page, 'Journal')
    await expect.poll(() => transitionDuration(page)).toBe('0.075s')
  })

  test('Tooltip delay Instant opens a tooltip at once; Default waits 300 ms', async ({ page }) => {
    await page.clock.install()
    const tooltip = page.getByRole('tooltip')
    const search = page.getByTestId('header-search-button')

    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Instant')
    await navigateToView(page, 'Journal')
    await parkPointer(page)
    await search.hover()
    // A zero-delay timer still needs one tick of the paused clock to fire.
    await page.clock.runFor(1)
    await expect(tooltip).toContainText('Find in page')

    await openAppearance(page)
    await chooseSelectOption(page, 'Tooltip delay', 'Default')
    await navigateToView(page, 'Journal')
    await parkPointer(page)
    await search.hover()
    await page.clock.runFor(250)
    await expect(tooltip).toHaveCount(0)
    await page.clock.runFor(100)
    await expect(tooltip).toContainText('Find in page')
  })
})
