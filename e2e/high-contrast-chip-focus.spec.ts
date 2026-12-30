/**
 * Under `prefers-contrast: more`, a keyboard-focused reference chip
 * read LIGHTER than an unfocused one.
 *
 * `.block-link-chip:focus-visible` (0,2,0) out-specifies the accessibility
 * block's `:focus-visible { outline: 3px solid currentColor }` (0,1,0) — a
 * media query adds no specificity — so `outline-hidden` won and focus was left
 * with nothing but a half-alpha ring, while the `.ref-chip-anchor` sitting in
 * the linked-references panel beside it wore a permanent opaque 2px outline.
 * The ring is an outline now (`focus-ring-visible`), so it is the one cue in
 * both modes.
 *
 * Seed (`src/lib/tauri-mock/seed.ts`): "Getting Started" carries a
 * `[[Quick Notes]]` chip in its body, and its linked-references panel renders
 * the `[[Getting Started]]` anchor chip — both on one screen, which is exactly
 * the comparison the bug is about.
 */

import { expect, openPage, test, waitForBoot } from './helpers'

const REFERENCES = '[data-testid="linked-references"]'

/**
 * The `[[Quick Notes]]` chip in the page BODY. Scoped to the block tree: the
 * references panel names its source row "Quick Notes" too.
 */
function bodyChip(page: import('@playwright/test').Page): import('@playwright/test').Locator {
  return page.getByTestId('block-tree').getByRole('link', { name: 'Quick Notes' })
}

interface Paint {
  focusVisible: boolean
  outlineStyle: string
  outlineWidth: string
  outlineColor: string
}

async function paintOf(target: import('@playwright/test').Locator): Promise<Paint> {
  return target.evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      outlineColor: s.outlineColor,
    }
  })
}

/**
 * `var(--ring)` at full opacity, serialized the way `getComputedStyle` will
 * serialize it — resolved live, so the assertion pins the ring's ALPHA rather
 * than whatever colour the token happens to hold under this media query.
 */
async function opaqueRing(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--ring)'
    document.body.append(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  })
}

/** Genuine keyboard focus: `:focus-visible` is a modality, not a state. */
async function tabTo(
  page: import('@playwright/test').Page,
  target: import('@playwright/test').Locator,
): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((el) => el === document.activeElement)) return
  }
  throw new Error('Tab never reached the chip')
}

test.describe('High-contrast focus on reference chips @editor @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a focused chip outweighs the unfocused anchor chip beside it', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const anchor = page.locator(REFERENCES).getByTestId('block-link-chip')
    await expect(anchor).toBeVisible()
    const chip = bodyChip(page)
    await expect(chip).toBeVisible()

    await page.locator('body').click({ position: { x: 2, y: 2 } })
    await tabTo(page, chip)

    await page.emulateMedia({ contrast: 'more' })
    const focused = await paintOf(chip)
    const permanent = await paintOf(anchor)

    expect(focused.focusVisible).toBe(true)
    expect(focused.outlineStyle).toBe('solid')
    // Strictly heavier than the anchor chip's permanent outline, not lighter.
    expect(focused.outlineWidth).toBe('3px')
    expect(permanent.outlineWidth).toBe('2px')
    // …and in the ring's own colour at full strength, so focus on the ANCHOR chip
    // is more than 1px of its own `currentColor` away from no focus at all. Polled:
    // `transition-colors` fades the outline colour in.
    const ring = await opaqueRing(page)
    await expect.poll(async () => (await paintOf(chip)).outlineColor).toBe(ring)
  })

  /**
   * The anchor chip is the one element wearing BOTH cues, so it is the only
   * place the two outline rules meet: `.ref-chip-anchor`'s permanent 2px is
   * (0,1,0) and so is the accessibility block's bare `:focus-visible`. The
   * chip rule re-states the focused width at (0,2,0) so specificity, not the
   * order these rules happen to sit in `index.css`, decides which wins.
   */
  test('focus outweighs the anchor outline on the anchor chip itself', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const anchor = page.locator(REFERENCES).getByTestId('block-link-chip')
    await expect(anchor).toBeVisible()
    await page.emulateMedia({ contrast: 'more' })

    const unfocused = await paintOf(anchor)
    expect(unfocused.focusVisible).toBe(false)
    expect(unfocused.outlineWidth).toBe('2px')

    await page.locator('body').click({ position: { x: 2, y: 2 } })
    await tabTo(page, anchor)
    const focused = await paintOf(anchor)
    expect(focused.focusVisible).toBe(true)
    expect(focused.outlineStyle).toBe('solid')
    expect(focused.outlineWidth).toBe('3px')
  })

  test('the default-mode focus is the opaque ring', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const chip = bodyChip(page)
    await expect(chip).toBeVisible()
    await page.locator('body').click({ position: { x: 2, y: 2 } })
    await tabTo(page, chip)

    const focused = await paintOf(chip)
    expect(focused.focusVisible).toBe(true)
    expect(focused.outlineStyle).toBe('solid')
    // Opaque: at half alpha the ring was 2.6:1 against the page, under the
    // 3:1 non-text minimum.
    const ring = await opaqueRing(page)
    await expect.poll(async () => (await paintOf(chip)).outlineColor).toBe(ring)
  })
})

test('under more contrast the open view has a line round its row in the sidebar @settings @pages', async ({
  page,
}) => {
  const row = page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Journal', exact: true })
  await waitForBoot(page)
  await expect(row).toHaveAttribute('data-active', 'true')
  expect((await paintOf(row)).outlineStyle).toBe('none')
  await page.emulateMedia({ contrast: 'more' })
  await expect.poll(async () => (await paintOf(row)).outlineWidth).toBe('1px')
  const ink = await row.evaluate((el) => getComputedStyle(el).color)
  expect(await paintOf(row)).toMatchObject({ outlineStyle: 'solid', outlineColor: ink })
})
