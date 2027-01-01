// @real-backend
/**
 * E2E for #1434 — inline image stored as an attachment + attachment-ref render.
 *
 * The image paste/drop path stores the bytes as an attachment and inserts an
 * inline image node whose `src` is an internal `attachment:<id>` ref. On render
 * the static `RichContentRenderer` (via `GatedImage`) must resolve that ref back
 * to the attachment's bytes — reading them over IPC and mounting a `blob:` URL
 * `<img>`. Driving a real OS clipboard image paste in Playwright is brittle, so
 * this exercises the equivalent observable path:
 *
 *   1. Seed an attachment WITH bytes via the same IPC the paste handler calls
 *      (`add_attachment_with_bytes`) and capture its backend-minted id.
 *   2. Author a block whose markdown is `![alt](attachment:<id>)` (exactly what
 *      the paste handler inserts) and blur to drive parse → serialize → render.
 *   3. Assert the at-rest view drew an `<img alt>` whose `src` is a resolved
 *      `blob:` object URL — i.e. the ref round-tripped through markdown AND
 *      resolved to the stored bytes.
 *
 * A tiny 1x1 transparent GIF is used as the bytes so `<img>` actually decodes
 * and stays mounted (no broken-image fallback swap).
 *
 * Then an Edit-as-Markdown save that edits only another line must leave the
 * image block's ref as it was, and the image still resolving: the buffer's
 * render and parse (`get_page_buffer` / `apply_page_source`) are the backend's,
 * so this runs on the bridge.
 *
 * Focusing and blurring the block swaps the static render for the editor's node
 * view and back, remounting the image: it may not read the bytes again or show
 * its placeholder meanwhile. The text draws the picture, so the attachments
 * draw no second one.
 *
 * A caption keeps the attached copy, so emptying it must take the caption off
 * the block, which only the real backend's refusal of an empty value shows.
 */
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  attachFile,
  expect,
  focusBlock,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

declare global {
  interface Window {
    __imagePlaceholderShown__?: boolean
  }
}

// 1x1 transparent GIF.
const GIF_1X1 = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
)

test.describe('inline image attachment-ref (#1434) @attachments @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('`![alt](attachment:<id>)` resolves the stored bytes to a blob <img>', async ({ page }) => {
    // Seed the attachment through the IPC the paste handler uses, before the page shows the
    // block, and build the ref from the backend-minted id.
    const { id: attachmentId } = await attachFile(
      page,
      SEED_IDS.BLOCK_GS_1,
      'pasted.gif',
      'image/gif',
      GIF_1X1,
    )
    expect(attachmentId).toMatch(/^[0-9A-Za-z]+$/)
    await openPage(page, 'Getting Started')
    // The badge comes with its own read; the click into the block aims at its finished layout.
    await expect(
      page.locator('[data-testid="sortable-block"]').first().getByTestId('attachment-badge'),
    ).toBeVisible()

    // Author the inline image markdown the paste handler would have inserted.
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await editor.pressSequentially(`pic ![a cat](attachment:${attachmentId}) done`)

    await saveBlock(page)

    const block = page.locator('[data-testid="sortable-block"]').first()
    const img = block.locator('img[alt="a cat"]')
    await expect(img).toBeAttached({ timeout: 10_000 })
    // The ref resolved to the stored bytes → a blob: object URL, not the literal
    // `attachment:` ref.
    await expect(img).toHaveAttribute('src', /^blob:/, { timeout: 10_000 })
    // Surrounding text survived the markdown round-trip.
    await expect(block).toContainText('pic')
    await expect(block).toContainText('done')
  })

  test('an Edit-as-Markdown save of another line keeps the image ref and its render', async ({
    page,
  }) => {
    const { id: attachmentId } = await attachFile(
      page,
      SEED_IDS.BLOCK_GS_1,
      'pasted.gif',
      'image/gif',
      GIF_1X1,
    )
    // The setup is not under test: the ref is written as the paste handler writes it.
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_GS_1,
      toText: `pic ![a cat](attachment:${attachmentId}) done`,
    })
    const imageBlock = page.locator(
      `[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_1}"]`,
    )
    const img = imageBlock.locator('img[alt="a cat"]')
    const imageLine = async () =>
      page.locator(`[data-source-line][data-block-id="${SEED_IDS.BLOCK_GS_1}"]`).textContent()
    const openSource = async () => {
      await page.getByRole('button', { name: 'Page actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
      const editor = page.getByRole('textbox', { name: 'Markdown source', exact: true })
      // The buffer focuses itself once its text shows; a click before then is undone.
      await expect(editor).toBeFocused()
      return editor
    }

    await openPage(page, 'Getting Started')
    await expect(img).toHaveAttribute('src', /^blob:/, { timeout: 10_000 })

    const editor = await openSource()
    const before = await imageLine()
    expect(before).toContain(`](attachment:${attachmentId})`)
    await editor
      .locator(`[data-source-line][data-block-id="${SEED_IDS.BLOCK_GS_3}"]`)
      .click({ clickCount: 3 })
    await page.keyboard.type('Edited below the image')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editor).toHaveCount(0)

    await reopenPage(page, 'Getting Started')
    await expect(
      page.locator(`[data-testid="block-static"][data-block-id="${SEED_IDS.BLOCK_GS_3}"]`),
    ).toHaveText('Edited below the image')
    await expect(img).toHaveAttribute('src', /^blob:/, { timeout: 10_000 })
    await openSource()
    expect(await imageLine()).toBe(before)
  })

  test('focus and blur keep the shown image without reading it again', async ({ page }) => {
    const { id: attachmentId } = await attachFile(
      page,
      SEED_IDS.BLOCK_GS_1,
      'pasted.gif',
      'image/gif',
      GIF_1X1,
    )
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_GS_1,
      toText: `pic ![a cat](attachment:${attachmentId}) done`,
    })
    await openPage(page, 'Getting Started')
    const imageBlock = page.locator(
      `[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_1}"]`,
    )
    const inlineImg = imageBlock.locator('img[alt="a cat"]')
    const listed = imageBlock.getByTestId('attachment-section')
    await expect(inlineImg).toHaveAttribute('src', /^blob:/, { timeout: 10_000 })
    await expect(imageBlock.getByTestId('attachment-badge')).toBeVisible()
    await expect(listed).toHaveCount(0)

    await installIpcRecorder(page)
    await page.evaluate(() => {
      const placeholder = '[data-testid="image-broken"], [data-testid="attachment-image-loading"]'
      window.__imagePlaceholderShown__ = false
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue
            if (node.matches(placeholder) || node.querySelector(placeholder) !== null) {
              window.__imagePlaceholderShown__ = true
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true })
    })

    await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
    await expect(
      imageBlock.locator('[data-testid="image-node-view"] img[alt="a cat"]'),
    ).toHaveAttribute('src', /^blob:/)
    await saveBlock(page, 'Escape')
    await expect(
      imageBlock.getByTestId('block-static').locator('img[alt="a cat"]'),
    ).toHaveAttribute('src', /^blob:/)
    await expect(listed).toHaveCount(0)

    const reads = (await getInvokeCalls(page, 'read_attachment')).filter(
      (args) => args['attachmentId'] === attachmentId,
    )
    const placeholderShown = await page.evaluate(() => window.__imagePlaceholderShown__)
    expect({ reads: reads.length, placeholderShown }).toEqual({ reads: 0, placeholderShown: false })
  })

  test('the keys of the app work in a caption, and one that leaves the page saves it', async ({
    page,
  }) => {
    const blockId = SEED_IDS.BLOCK_GS_1
    await attachFile(page, blockId, 'pasted.gif', 'image/gif', GIF_1X1)
    await openPage(page, 'Getting Started')
    const caption = page
      .locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
      .getByTestId('image-caption-input')
    await caption.click()
    await page.keyboard.type('Our cat')
    await page.keyboard.press('Control+,')
    await expect(page.getByTestId('image-caption-input')).toHaveCount(0)

    await openPage(page, 'Getting Started')
    await expect(caption).toHaveValue('Our cat')
  })

  test('emptying the caption stores none, and the picture is drawn once again', async ({
    page,
  }) => {
    const blockId = SEED_IDS.BLOCK_GS_1
    const { id } = await attachFile(page, blockId, 'pasted.gif', 'image/gif', GIF_1X1)
    await ipc(page, 'edit_block', { blockId, toText: `pic ![a cat](attachment:${id}) done` })
    await ipc(page, 'set_property', {
      blockId,
      key: 'image_caption',
      value: {
        value_text: 'Our cat',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await openPage(page, 'Getting Started')
    const imageBlock = page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
    const listed = imageBlock.getByTestId('attachment-section')
    const caption = imageBlock.getByTestId('image-caption-input')
    await expect(caption).toHaveValue('Our cat')

    await caption.fill('')
    await caption.press('Tab')
    await expect(listed).toHaveCount(0)

    await reopenPage(page, 'Getting Started')
    await expect(imageBlock.locator('img[alt="a cat"]')).toBeVisible()
    await expect(listed).toHaveCount(0)
  })
})
