/**
 * E2E for the ImageLightbox full-screen viewer — #2712.
 *
 * Prior coverage stopped at inline `<img>` rendering (`image-node.spec.ts`,
 * `inline-image-1434.spec.ts`), the resize/align toolbar
 * (`toolbar-controls.spec.ts`), and the external-image placeholder
 * (`external-image-policy.spec.ts`). Nothing ever clicked an image open —
 * this spec drives `src/components/rendering/ImageLightbox.tsx` end to end:
 * open, zoom in/out (buttons AND wheel), pan while zoomed, prev/next across
 * multiple images, and close via Escape / the backdrop.
 *
 * The PNG is attached with its bytes through the real command (`attachFile`).
 * `read_attachment` resolves them to a `blob:` URL (`AttachmentRenderer.tsx`'s
 * `AttachmentImage`), so it round-trips through a real `<img>` decode.
 *
 * A tiny 120×120 solid-color PNG (hand-encoded, deflate-compressed IDAT) is
 * used so the lightbox `<img>` has a real intrinsic size to zoom/pan against
 * — a 1×1 pixel (as used by the markdown-ref fixture in
 * `inline-image-1434.spec.ts`) would clamp pan to ~0px and make the drag
 * assertion meaningless.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  attachFile,
  centerOf,
  drawnPng,
  expect,
  expect44,
  ipc,
  openPage,
  openPageMobile,
  pinch,
  renderedFrame,
  reopenPage,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

// 120x120 solid-orange PNG (8-bit RGB, zlib-deflated raw scanlines).
// Generated once via Node's `zlib.deflateSync` + hand-built IHDR/IDAT/IEND
// chunks — see this file's history for the generator script if it ever
// needs to change size/color.
const PNG_120: number[] = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 120, 0, 0, 0, 120, 8, 2, 0,
  0, 0, 182, 6, 161, 133, 0, 0, 0, 235, 73, 68, 65, 84, 120, 156, 237, 208, 1, 9, 0, 32, 0, 192, 48,
  179, 24, 212, 184, 230, 176, 133, 194, 29, 60, 192, 217, 216, 107, 234, 66, 227, 249, 193, 39,
  129, 6, 221, 10, 52, 232, 86, 160, 65, 183, 2, 13, 186, 21, 104, 208, 173, 64, 131, 110, 5, 26,
  116, 43, 208, 160, 91, 129, 6, 221, 10, 52, 232, 86, 160, 65, 183, 2, 13, 186, 21, 104, 208, 173,
  64, 131, 110, 5, 26, 116, 43, 208, 160, 91, 129, 6, 221, 10, 52, 232, 86, 160, 65, 183, 2, 13,
  186, 21, 104, 208, 173, 64, 131, 110, 5, 26, 116, 43, 208, 160, 91, 129, 6, 221, 10, 52, 232, 86,
  160, 65, 183, 2, 13, 186, 21, 104, 208, 173, 64, 131, 110, 5, 26, 116, 43, 208, 160, 91, 129, 6,
  221, 10, 52, 232, 86, 160, 65, 183, 2, 13, 186, 21, 104, 208, 173, 64, 131, 110, 5, 26, 116, 43,
  208, 160, 91, 129, 6, 221, 10, 52, 232, 86, 160, 65, 183, 2, 13, 186, 21, 104, 208, 173, 64, 131,
  110, 5, 26, 116, 43, 208, 160, 91, 129, 6, 221, 10, 52, 232, 86, 160, 65, 183, 58, 212, 142, 182,
  124, 55, 150, 43, 181, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]

/** Parse `translate(Xpx, Ypx) scale(Z)` off the lightbox `<img>`'s inline style. */
function parseTransform(transform: string): { x: number; y: number; scale: number } {
  const translateMatch = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(transform)
  const scaleMatch = /scale\(([\d.]+)\)/.exec(transform)
  return {
    x: translateMatch ? Number(translateMatch[1]) : 0,
    y: translateMatch ? Number(translateMatch[2]) : 0,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  }
}

test.describe('ImageLightbox (zoom/pan viewer) @attachments', () => {
  test('clicking an inline attachment image opens the lightbox with the same src', async ({
    page,
  }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')

    const wrapper = page.getByTestId('image-resize-wrapper').first()
    await expect(wrapper).toBeVisible({ timeout: 10_000 })
    const thumb = wrapper.locator('img')
    await expect(thumb).toHaveAttribute('src', /^blob:/)
    const thumbSrc = await thumb.getAttribute('src')

    const openButton = page.getByRole('button', { name: 'Open image photo.png in full screen' })
    await openButton.click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const lightboxImg = page.getByTestId('lightbox-image')
    await expect(lightboxImg).toBeVisible()
    await expect(lightboxImg).toHaveAttribute('src', thumbSrc ?? '')
    // A single image in the block → no prev/next chrome.
    await expect(page.getByTestId('lightbox-counter')).toHaveCount(0)
    await expect(page.getByTestId('lightbox-prev')).toHaveCount(0)
  })

  test('zoom-in/out buttons change the rendered scale, and reset clears it', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })
    await page.getByRole('button', { name: 'Open image photo.png in full screen' }).click()

    const lightboxImg = page.getByTestId('lightbox-image')
    await expect(lightboxImg).toBeVisible()
    const badge = page.getByTestId('lightbox-zoom-badge')
    // Not zoomed at open — the badge doesn't mount at all.
    await expect(badge).toHaveCount(0)

    const zoomIn = page.getByTestId('lightbox-zoom-in')
    const zoomOut = page.getByTestId('lightbox-zoom-out')
    const zoomReset = page.getByTestId('lightbox-zoom-reset')

    await zoomIn.click()
    await expect(badge).toContainText('125%')
    await expect
      .poll(async () => parseTransform((await lightboxImg.getAttribute('style')) ?? '').scale)
      .toBe(1.25)

    await zoomIn.click()
    await expect(badge).toContainText('150%')

    await zoomOut.click()
    await expect(badge).toContainText('125%')

    await zoomReset.click()
    // Back to fit — the badge unmounts again.
    await expect(badge).toHaveCount(0)
    await expect
      .poll(async () => parseTransform((await lightboxImg.getAttribute('style')) ?? '').scale)
      .toBe(1)
  })

  test('wheel-zoom in over the image changes the rendered scale', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })
    await page.getByRole('button', { name: 'Open image photo.png in full screen' }).click()

    const lightboxImg = page.getByTestId('lightbox-image')
    await expect(lightboxImg).toBeVisible()
    await lightboxImg.hover()
    // Negative deltaY == scroll up == zoom in (ImageLightbox's `handleWheel`).
    await page.mouse.wheel(0, -100)

    await expect(page.getByTestId('lightbox-zoom-badge')).toContainText('122%')
  })

  test('dragging while zoomed pans the image, clamped to the overflow', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })
    await page.getByRole('button', { name: 'Open image photo.png in full screen' }).click()

    const lightboxImg = page.getByTestId('lightbox-image')
    await expect(lightboxImg).toBeVisible()

    // Zoom in twice (1 -> 1.25 -> 1.5) so there's real overflow to pan within.
    await page.getByTestId('lightbox-zoom-in').click()
    await page.getByTestId('lightbox-zoom-in').click()
    await expect(page.getByTestId('lightbox-zoom-badge')).toContainText('150%')

    const before = parseTransform((await lightboxImg.getAttribute('style')) ?? '')
    expect(before.x).toBe(0)
    expect(before.y).toBe(0)

    const box = await lightboxImg.boundingBox()
    if (!box) throw new Error('lightbox image has no bounding box')
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2

    await page.mouse.move(cx, cy)
    await page.mouse.down()
    // Drag well past the clamped overflow (image is 120x120 @ scale 1.5, so
    // the max pan in each axis is 120*(1.5-1)/2 = 30px) to exercise clamping,
    // not just "some" pan.
    await page.mouse.move(cx - 80, cy - 80, { steps: 10 })
    await page.mouse.up()

    const after = parseTransform((await lightboxImg.getAttribute('style')) ?? '')
    // Dragged left+up -> negative pan on both axes, clamped to -30.
    expect(after.x).toBe(-30)
    expect(after.y).toBe(-30)
  })

  test('prev/next navigate between multiple images in the same block', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo-a.png', 'image/png', PNG_120)
    await attachFile(page, BLOCK_GS_1, 'photo-b.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })

    await page.getByRole('button', { name: 'Open image photo-a.png in full screen' }).click()

    const counter = page.getByTestId('lightbox-counter')
    await expect(counter).toHaveText('1 of 2')
    const prev = page.getByTestId('lightbox-prev')
    const next = page.getByTestId('lightbox-next')
    await expect(prev).toBeDisabled()
    await expect(next).toBeEnabled()

    await next.click()
    await expect(counter).toHaveText('2 of 2')
    await expect(next).toBeDisabled()
    await expect(prev).toBeEnabled()

    await prev.click()
    await expect(counter).toHaveText('1 of 2')
  })

  test('ArrowLeft/ArrowRight keys navigate between multiple images', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo-a.png', 'image/png', PNG_120)
    await attachFile(page, BLOCK_GS_1, 'photo-b.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })

    await page.getByRole('button', { name: 'Open image photo-a.png in full screen' }).click()

    const counter = page.getByTestId('lightbox-counter')
    await expect(counter).toHaveText('1 of 2')

    // Not zoomed, so ArrowRight/ArrowLeft navigate the image set rather than
    // panning (`ImageLightbox.tsx`'s `onKeyDown`: arrows pan only when
    // `zoomed`). The listener is attached to `window`, not the `<img>`, so no
    // extra focus step is needed before pressing the key.
    await page.keyboard.press('ArrowRight')
    await expect(counter).toHaveText('2 of 2')
    await expect(page.getByTestId('lightbox-next')).toBeDisabled()

    await page.keyboard.press('ArrowLeft')
    await expect(counter).toHaveText('1 of 2')
    await expect(page.getByTestId('lightbox-prev')).toBeDisabled()
  })

  test('Escape and a backdrop click both dismiss the lightbox', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper').first()).toBeVisible({
      timeout: 10_000,
    })

    const openButton = page.getByRole('button', { name: 'Open image photo.png in full screen' })
    const dialog = page.getByRole('dialog')

    await openButton.click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await openButton.click()
    await expect(dialog).toBeVisible()
    // The dark ground, well away from the picture at its middle.
    await dialog.click({ position: { x: 5, y: 5 } })
    await expect(dialog).toBeHidden()
  })
})

test.describe('An image attachment’s size and caption @attachments @pages', () => {
  test('its size bar opens and closes from the keyboard, and each size and a caption stay after leaving the page', async ({
    page,
  }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo.png', 'image/png', PNG_120)
    await openPage(page, 'Getting Started')
    const image = page.getByTestId('image-resize-wrapper')
    const sizes = page.getByRole('radiogroup', { name: 'Image size' })
    await expect(image).toHaveAccessibleName('photo.png', { timeout: 10_000 })

    await image.focus()
    await expect(sizes).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(sizes).toBeHidden()
    await page.keyboard.press('Enter')
    await expect(sizes).toBeVisible()

    for (const [size, width] of [
      ['Small (25%)', 25],
      ['Medium (50%)', 50],
      ['Large (75%)', 75],
      ['Full (100%)', 100],
    ] as const) {
      await image.focus()
      await sizes.getByRole('radio', { name: size }).click()
      await expect(image).toHaveCSS('max-width', `${width}%`)

      await reopenPage(page, 'Getting Started')
      await expect(image).toHaveCSS('max-width', `${width}%`)
      await image.focus()
      await expect(sizes.getByRole('radio', { name: size })).toBeChecked()
    }

    const caption = image.getByRole('textbox', { name: 'Image caption' })
    await caption.fill('An orange square')
    await caption.press('Enter')
    await expect(caption).not.toBeFocused()
    await expect(image.locator('img')).toHaveAttribute('alt', 'An orange square')

    await reopenPage(page, 'Getting Started')
    await expect(image).toHaveAccessibleName('An orange square')
    await expect(caption).toHaveValue('An orange square')
    await expect(image.locator('img')).toHaveAttribute('alt', 'An orange square')
  })
})

const PNG_512 = [
  ...readFileSync(join(import.meta.dirname, '..', 'src-tauri', 'icons', '512x512.png')),
]

test.describe('ImageLightbox on a touch screen @attachments @mobile', () => {
  // A tablet's width: the sidebar `openPage` goes through is there, and the pointer is coarse.
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test('prev, next and Download each keep a 44 px tap area', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'photo-a.png', 'image/png', PNG_512)
    await attachFile(page, BLOCK_GS_1, 'photo-b.png', 'image/png', PNG_512)
    await openPage(page, 'Getting Started')
    await expect(page.getByTestId('image-resize-wrapper')).toHaveCount(2, { timeout: 10_000 })
    await page.getByRole('button', { name: 'Open image photo-a.png in full screen' }).tap()
    await expect(page.getByTestId('lightbox-counter')).toHaveText('1 of 2')
    await page
      .getByRole('dialog')
      .evaluate((el) => Promise.all(el.getAnimations().map((zoom) => zoom.finished)))

    // A disabled arrow takes no taps, so each is probed while it is live.
    await expect44(page.getByTestId('lightbox-next'), 'next')
    await expect44(page.getByTestId('lightbox-download'), 'download')
    await page.getByTestId('lightbox-next').tap()
    await expect(page.getByTestId('lightbox-counter')).toHaveText('2 of 2')
    await expect44(page.getByTestId('lightbox-prev'), 'previous')
  })
})

/** Where in the picture, as fractions of its width and height, the window's point `at` lies. */
async function spotAt(picture: Locator, at: { x: number; y: number }) {
  const box = await picture.boundingBox()
  if (!box) throw new Error('picture: no bounding box')
  return { x: (at.x - box.x) / box.width, y: (at.y - box.y) / box.height, width: box.width }
}

/** Boxes of `locators` that lie over one another, by name. */
async function overlaps(locators: Record<string, Locator>): Promise<string[]> {
  const boxes = await Promise.all(
    Object.entries(locators).map(async ([name, it]) => {
      const box = await it.boundingBox()
      if (!box) throw new Error(`${name}: no bounding box`)
      return { name, box }
    }),
  )
  return boxes.flatMap(({ name, box: a }, i) =>
    boxes
      .slice(i + 1)
      .filter(
        ({ box: b }) =>
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height,
      )
      .map((other) => `${name} over ${other.name}`),
  )
}

const CAPTION = 'The lake from the north shore on the last evening, with the boats already taken in'

async function openCaptioned(
  page: Page,
  goTo: typeof openPage,
  sizes: ReadonlyArray<readonly [number, number]>,
) {
  await waitForBoot(page)
  for (const [i, [width, height]] of sizes.entries()) {
    const png = await drawnPng(page, width, height)
    await attachFile(page, BLOCK_GS_1, `photo-${i}.png`, 'image/png', png)
  }
  await ipc(page, 'set_property', {
    blockId: BLOCK_GS_1,
    key: 'image_caption',
    value: {
      value_text: CAPTION,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })
  await goTo(page, 'Getting Started')
  // A caption is the picture's name too, so the first is told by its place, once all are there.
  const open = page.getByRole('button', { name: /^Open image .* in full screen$/ })
  await expect(open).toHaveCount(sizes.length)
  await open.first().click()
  const picture = page.getByTestId('lightbox-image')
  await expect(picture).toBeVisible()
  await page
    .getByRole('dialog')
    .evaluate((el) => Promise.all(el.getAnimations().map((opening) => opening.finished)))
  return picture
}

test.describe('ImageLightbox fills the window @attachments', () => {
  test('the wheel zooms into what the pointer is on, as far as the wheel turned', async ({
    page,
  }) => {
    const picture = await openCaptioned(page, openPage, [[1200, 700]])
    const box = await picture.boundingBox()
    if (!box) throw new Error('picture: no bounding box')
    const at = { x: Math.round(box.x + box.width * 0.8), y: Math.round(box.y + box.height * 0.2) }
    const before = await spotAt(picture, at)
    await page.mouse.move(at.x, at.y)
    // A nudge on a trackpad.
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -4)
    await renderedFrame(page)
    await expect
      .poll(async () => (await spotAt(picture, at)).width / before.width)
      .toBeCloseTo(1.1, 1)
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100)
    await expect
      .poll(async () => (await spotAt(picture, at)).width / before.width)
      .toBeGreaterThan(2)
    const after = await spotAt(picture, at)
    expect(after.x).toBeCloseTo(before.x, 1)
    expect(after.y).toBeCloseTo(before.y, 1)
  })

  test('a tall picture fits, its controls lie clear, and a click beside it closes the viewer', async ({
    page,
  }) => {
    const window = page.viewportSize()
    if (!window) throw new Error('no viewport')
    const picture = await openCaptioned(page, openPage, [
      [600, 2400],
      [1200, 700],
    ])
    const box = await picture.boundingBox()
    if (!box) throw new Error('picture: no bounding box')
    expect(box.height).toBeCloseTo(window.height, 0)
    expect(box.width).toBeCloseTo(window.height / 4, 0)
    expect(await page.getByRole('dialog').boundingBox()).toEqual({ x: 0, y: 0, ...window })
    expect(
      await overlaps({
        zoom: page.getByTestId('lightbox-zoom-controls'),
        prev: page.getByTestId('lightbox-prev'),
        next: page.getByTestId('lightbox-next'),
        caption: page.getByTestId('lightbox-caption'),
        download: page.getByTestId('lightbox-download'),
        counter: page.getByTestId('lightbox-counter'),
      }),
    ).toEqual([])

    // Zoomed in, a drag that ends on the ground moves the picture and closes nothing.
    await page.keyboard.press('+')
    const from = await centerOf(picture, 'picture')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(box.x - 60, from.y, { steps: 5 })
    await page.mouse.up()
    await expect(picture).toBeVisible()
    // Nor does a click on the picture.
    await page.mouse.click(from.x, from.y)
    await expect(picture).toBeVisible()

    await page.mouse.click(box.x - 200, from.y + 120)
    await expect(picture).toBeHidden()
    await expect(page.getByTestId('block-editor')).toHaveCount(0)
  })
})

test.describe('ImageLightbox on a phone @attachments @mobile', () => {
  test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true })

  test('the picture is as wide as the screen, and nothing lies over anything', async ({ page }) => {
    const picture = await openCaptioned(page, openPageMobile, [
      [1200, 700],
      [1200, 700],
    ])
    expect((await picture.boundingBox())?.width).toBeCloseTo(412, 0)
    await expect(page.getByTestId('lightbox-zoom-controls')).toHaveCount(0)
    const caption = page.getByTestId('lightbox-caption')
    await expect(caption).toHaveText(CAPTION)
    // All of it, on as many lines as it takes.
    expect(await caption.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(await caption.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    expect(
      await overlaps({
        prev: page.getByTestId('lightbox-prev'),
        next: page.getByTestId('lightbox-next'),
        caption,
        download: page.getByTestId('lightbox-download'),
        counter: page.getByTestId('lightbox-counter'),
        close: page.getByRole('dialog').getByRole('button', { name: 'Close' }),
      }),
    ).toEqual([])
  })

  test('two fingers zoom into what they are on', async ({ page }) => {
    const picture = await openCaptioned(page, openPageMobile, [[1200, 700]])
    const box = await picture.boundingBox()
    if (!box) throw new Error('picture: no bounding box')
    const at = { x: Math.round(box.x + box.width * 0.75), y: Math.round(box.y + box.height * 0.6) }
    const before = await spotAt(picture, at)
    await pinch(page, at, 40, 100)
    const after = await spotAt(picture, at)
    expect(after.width / before.width).toBeCloseTo(2.5, 1)
    expect(after.x).toBeCloseTo(before.x, 2)
    expect(after.y).toBeCloseTo(before.y, 2)
    await expect(page.getByTestId('lightbox-zoom-badge')).toHaveCount(0)
  })

  test('two taps zoom in where they land and back out, and a stroke turns to the next picture', async ({
    page,
  }) => {
    const picture = await openCaptioned(page, openPageMobile, [
      [1200, 700],
      [1200, 700],
    ])
    const counter = page.getByTestId('lightbox-counter')
    await expect(counter).toHaveText('1 of 2')
    const box = await picture.boundingBox()
    if (!box) throw new Error('picture: no bounding box')
    const at = { x: Math.round(box.x + box.width * 0.75), y: Math.round(box.y + box.height * 0.6) }
    const width = async () => (await picture.boundingBox())?.width ?? 0
    const doubleTap = () =>
      withTouch(page, async (touch) => {
        for (let tap = 0; tap < 2; tap++) {
          await touch.start(at.x, at.y)
          await touch.end()
        }
      })
    const stroke = (from: number, to: number) =>
      withTouch(page, async (touch) => {
        await touch.start(from, at.y)
        for (let i = 1; i <= 5; i++) await touch.move(from + ((to - from) * i) / 5, at.y)
        await touch.end()
      })

    const before = await spotAt(picture, at)
    await doubleTap()
    await expect.poll(width).toBeCloseTo(before.width * 2.5, 0)
    const after = await spotAt(picture, at)
    expect(after.x).toBeCloseTo(before.x, 2)
    expect(after.y).toBeCloseTo(before.y, 2)
    // Zoomed in, a stroke moves the picture and turns none.
    await stroke(320, 120)
    await expect.poll(async () => (await spotAt(picture, at)).x).toBeGreaterThan(before.x + 0.1)
    await expect(counter).toHaveText('1 of 2')
    await doubleTap()
    await expect.poll(width).toBeCloseTo(before.width, 0)

    await stroke(320, 120)
    await expect(counter).toHaveText('2 of 2')
    await stroke(120, 320)
    await expect(counter).toHaveText('1 of 2')
  })
})
