import { writeFileSync } from 'node:fs'

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { openInPageMode, openPageByTitle, seedPage } from './page-mode'

/**
 * Dropping a file onto the block being edited attaches it to that block
 * (`processFileAttachments` in `src/components/editor/EditableBlock.tsx`): a
 * file of 1 MB or more shows an "Attaching" toast until the upload settles, and
 * a type outside the attachment allow-list is refused before it is read.
 *
 * In `e2e/` because the mock stores attachment rows, so a drop that attaches
 * nothing or to the wrong block fails here. Playwright cannot drag files from
 * the OS, so the drop is a `DragEvent` carrying a `DataTransfer` built in the
 * page.
 */

/** `SEED_IDS.BLOCK_GS_1` in `src/lib/tauri-mock/seed.ts`. */
const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

/** `ATTACH_PROGRESS_THRESHOLD_BYTES` in `EditableBlock.tsx`: the smallest file with a progress toast. */
const ONE_MB = 1_048_576

type InvokeWindow = Window & {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
  }
  __releaseUploads?: () => void
}

function toast(page: Page, text: string) {
  return page.locator('[data-sonner-toast]').getByText(text, { exact: true })
}

/** Drag a file of `size` zero bytes over `target`, the focused block's editor, and drop it there. */
async function dropFile(
  page: Page,
  file: { name: string; type: string; size: number },
  target = page.getByRole('textbox', { name: 'Block editor' }),
) {
  await target.evaluate((el, f) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(f.size)], f.name, { type: f.type }))
    const { left, top } = el.getBoundingClientRect()
    const at = { clientX: left + 2, clientY: top + 2 }
    const init = { ...at, bubbles: true, cancelable: true, dataTransfer: data }
    for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, init))
  }, file)
}

/** Drag `items` over the middle of `target` and drop them, as the webview itself gives a drop. */
async function drag(page: Page, target: Locator, items: Array<{ mimeType: string; data: string }>) {
  const box = await target.boundingBox()
  if (box === null) throw new Error('nothing to drop on')
  const cdp = await page.context().newCDPSession(page)
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await cdp.send('Input.dispatchDragEvent', {
      type,
      ...at,
      data: { items, dragOperationsMask: 1 },
    })
  }
}

test.describe('Dropping a file onto a block @attachments @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, BLOCK_GS_1)
  })

  test('uploads it behind a progress toast and keeps it listed on the block', async ({ page }) => {
    // The mock answers at once, so the progress toast would be gone before it
    // could be seen: hold the upload until the toast has been asserted.
    await page.evaluate(() => {
      const w = window as unknown as InvokeWindow
      const invoke = w.__TAURI_INTERNALS__.invoke
      const held = new Promise<void>((resolve) => {
        w.__releaseUploads = resolve
      })
      w.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        if (cmd === 'add_attachment_with_bytes') await held
        return invoke(cmd, args, opts)
      }
    })
    await dropFile(page, { name: 'big.txt', type: 'text/plain', size: ONE_MB })

    await expect(toast(page, 'Attaching "big.txt"…')).toBeVisible()
    await page.evaluate(() => (window as unknown as InvokeWindow).__releaseUploads?.())
    await expect(toast(page, 'Attached "big.txt"')).toBeVisible()
    await expect(toast(page, 'Attaching "big.txt"…')).toHaveCount(0)

    await reopenPage(page, 'Getting Started')
    await page.getByRole('button', { name: '1 attachment', exact: true }).click()
    const list = page.getByRole('list', { name: 'Attachments' })
    await expect(list.getByText('big.txt', { exact: true })).toBeVisible()
    await expect(list.getByText('1.0 MB', { exact: true })).toBeVisible()
  })

  // A drag the browser handles itself, so an untaken drop has its own effect:
  // the file opens, in a new tab here and in place of the app in a webview.
  test('a file or link dropped where nothing takes it is not opened', async ({
    page,
  }, testInfo) => {
    const path = testInfo.outputPath('stray.txt')
    writeFileSync(path, 'stray')
    const link = { mimeType: 'text/uri-list', data: 'http://localhost/stray' }
    const header = await page.locator('header').first().boundingBox()
    if (header === null) throw new Error('the header has no layout box')
    const cdp = await page.context().newCDPSession(page)
    const at = { x: header.x + header.width / 2, y: header.y + header.height / 2 }
    for (const dragged of [{ items: [], files: [path] }, { items: [link] }]) {
      const data = { ...dragged, dragOperationsMask: 1 }
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await cdp.send('Input.dispatchDragEvent', { type, ...at, data })
      }
    }

    // The tab of a dropped file is there before one asked for after it.
    const asked = await page.context().newPage()
    expect(page.context().pages()).toEqual([page, asked])
  })

  test('a link dropped on a text field is put in as text', async ({ page }) => {
    await page.keyboard.press('Control+t')
    const input = page.getByTestId('command-palette-input')
    const url = 'http://localhost/stray'
    await drag(page, input, [
      { mimeType: 'text/uri-list', data: url },
      { mimeType: 'text/plain', data: url },
    ])
    await expect(input).toHaveValue(url)
  })

  // Only the toast is asserted: the mock refuses this type as well, so the
  // block's rows stay empty with or without the editor's guard.
  test('refuses a type outside the allow-list with a toast naming the allowed types', async ({
    page,
  }) => {
    await dropFile(page, { name: 'setup.exe', type: 'application/x-msdownload', size: 2 })

    await expect(
      toast(
        page,
        'setup.exe cannot be attached. Images, audio, text, PDF, JSON, ZIP and tar files can.',
      ),
    ).toBeVisible()
  })

  test('lines of rich text dropped on the title become one line of it, where they are let go', async ({
    page,
  }) => {
    const title = page.getByRole('textbox', { name: 'Page title' })
    // As wide as its words, for the drop to be in the middle of them.
    await title.evaluate((el) => {
      el.style.width = 'fit-content'
    })
    await drag(page, title, [
      { mimeType: 'text/html', data: '<ul><li><b>Bread</b></li><li>Jam</li></ul>' },
      { mimeType: 'text/plain', data: 'Bread\nJam' },
    ])
    await expect(title).toHaveText(/^Getting.*Bread Jam.*Started$/)
    expect(await title.evaluate((el) => el.childElementCount)).toBe(0)
    await expect(title).toBeFocused()

    await page.keyboard.press('ControlOrMeta+z')
    await expect(title).toHaveText('Getting Started')
  })
})

test.describe('A file dropped beside or below the lines @attachments @editor', () => {
  for (const mode of ['block', 'page'] as const) {
    test(`goes to the nearest line in ${mode} mode, which shows it, and nowhere from the title`, async ({
      page,
    }, testInfo) => {
      // Tall enough for empty view under the references.
      await page.setViewportSize({ width: 1280, height: 800 })
      await waitForBoot(page)
      const source = await seedPage(page, 'Shown elsewhere', [[0, 'the source']])
      const { pageId, ids } = await seedPage(page, 'Dropped beside', [
        [0, 'first line'],
        [1, 'second line'],
        [0, `{{embed ((${source.ids[0]}))}}`],
      ])
      if (mode === 'page') await openInPageMode(page, 'Dropped beside', 3)
      else await openPageByTitle(page, 'Dropped beside')
      const line = (id: string) =>
        page.locator(mode === 'page' ? `[data-page-block-id="${id}"]` : `li[data-block-id="${id}"]`)
      const boxOf = async (id: string) => (await line(id).boundingBox()) as DOMRect
      const files = () =>
        Promise.all(
          ids.map(async (id) =>
            (await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: id })).map(
              (row) => row.filename,
            ),
          ),
        )
      const ringed = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('.bg-ring\\/5')].map(
            (el) =>
              el.closest('li')?.dataset['blockId'] ?? (el as HTMLElement).dataset['pageBlockId'],
          ),
        )
      const cdp = await page.context().newCDPSession(page)
      const send = async (
        type: 'dragEnter' | 'dragOver' | 'drop',
        x: number,
        y: number,
        name: string,
      ) => {
        const path = testInfo.outputPath(name)
        writeFileSync(path, 'words')
        const data = { items: [], files: [path], dragOperationsMask: 1 }
        // Over something new the first one is only a `dragenter`; a real drag repeats it.
        for (const sent of type === 'dragOver' ? [type, type] : [type])
          await cdp.send('Input.dispatchDragEvent', { type: sent, x, y, data })
      }
      const [first, second, last] = ids as [string, string, string]
      const main = (await page.locator('#main-content').boundingBox()) as DOMRect
      const margin = main.x + main.width - 30
      const middle = async (id: string) => {
        const { y, height } = await boxOf(id)
        return y + height / 2
      }

      await send('dragEnter', margin, await middle(first), 'a.txt')
      await send('dragOver', margin, await middle(first), 'a.txt')
      await expect.poll(ringed).toEqual([first])
      await send('dragOver', margin, await middle(second), 'a.txt')
      await expect.poll(ringed).toEqual([second])
      const title = (await page
        .getByRole('textbox', { name: 'Page title' })
        .boundingBox()) as DOMRect
      await send('dragOver', title.x + 5, title.y + 5, 'a.txt')
      await expect.poll(ringed).toEqual([])
      await send('drop', title.x + 5, title.y + 5, 'a.txt')

      await send('dragEnter', margin, await middle(second), 'b.txt')
      await send('dragOver', margin, await middle(second), 'b.txt')
      await send('drop', margin, await middle(second), 'b.txt')
      await expect.poll(files).toEqual([[], ['b.txt'], []])
      expect(await ringed()).toEqual([])

      // Left of it, in its indent.
      const indent = (await boxOf(first)).x + 4
      await send('dragEnter', indent, await middle(second), 'i.txt')
      await send('dragOver', indent, await middle(second), 'i.txt')
      await expect.poll(ringed).toEqual([second])
      await send('drop', indent, await middle(second), 'i.txt')
      await expect.poll(files).toEqual([[], ['b.txt', 'i.txt'], []])

      // On the row to write in under the lines, and in the empty view under that.
      const { x, y, height } = await boxOf(last)
      for (const [name, at] of [
        ['c.txt', y + height + 14],
        ['d.txt', main.y + main.height - 20],
      ] as const) {
        await send('dragEnter', x + 60, at, name)
        await send('dragOver', x + 60, at, name)
        await expect.poll(ringed).toEqual([last])
        await send('drop', x + 60, at, name)
        await expect.poll(async () => (await files())[2]?.at(-1)).toBe(name)
      }
      expect(await files()).toEqual([[], ['b.txt', 'i.txt'], ['c.txt', 'd.txt']])

      // Escape, or out of the window.
      await send('dragEnter', margin, await middle(second), 'e.txt')
      await send('dragOver', margin, await middle(second), 'e.txt')
      await expect.poll(ringed).toEqual([second])
      await page
        .locator('#main-content')
        .evaluate((el) => el.dispatchEvent(new DragEvent('dragleave', { bubbles: true })))
      await expect.poll(ringed).toEqual([])

      if (mode === 'page') {
        // The footer shows while the page is edited.
        await line(first).click()
        const footer = page.getByText('Edit as Markdown').locator('..')
        const hint = (await footer.boundingBox()) as DOMRect
        await send('dragEnter', hint.x + 4, hint.y + hint.height / 2, 'f.txt')
        await send('dragOver', hint.x + 4, hint.y + hint.height / 2, 'f.txt')
        await expect.poll(ringed).toEqual([last])
        await send('dragOver', margin, await middle(first), 'f.txt')
        await page.keyboard.press('Escape')
      }

      // Nothing beside the references once the lines are scrolled away.
      await seedPage(page, 'Linking here', [[0, `see [[${pageId}]]`]])
      await openPageByTitle(page, 'Linking here')
      await openPageByTitle(page, 'Dropped beside')
      await expect(line(last)).toBeVisible()
      await page.setViewportSize({ width: 1280, height: 220 })
      const references = page.getByText('Incoming links')
      await references.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      const view = (await page.locator('#main-content').boundingBox()) as DOMRect
      const bottomOf = async (id: string) => {
        const { y: top, height: tall } = await boxOf(id)
        return top + tall
      }
      await expect.poll(() => bottomOf(last)).toBeLessThan(view.y)
      const { y: under } = (await references.boundingBox()) as DOMRect
      await send('dragEnter', margin, under, 'u.txt')
      await send('dragOver', margin, under, 'u.txt')
      await send('drop', margin, under, 'u.txt')
      expect(await ringed()).toEqual([])
      expect(await files()).toEqual([[], ['b.txt', 'i.txt'], ['c.txt', 'd.txt']])
    })
  }
})

test('A file dropped on the row under a day of the week goes to its last line @attachments @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const last = page.locator('#main-content li[data-block-id]').last()
  const add = last.locator('xpath=following::button[normalize-space()="Add block"][1]')
  const id = (await last.getAttribute('data-block-id')) as string
  await dropFile(page, { name: 'w.txt', type: 'text/plain', size: 2 }, add)
  await expect
    .poll(async () =>
      (await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: id })).map(
        (row) => row.filename,
      ),
    )
    .toEqual(['w.txt'])
})

test('A file beside two days of the week goes to the line in sight, not to the one just below @attachments @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  // The day after today's, or before it on the last of the week.
  const days = page.locator('section[id^="journal-2"]')
  const lines = (day: Locator) => day.locator('li[data-block-id]')
  await expect(lines(days).first()).toBeAttached()
  const today = await days.evaluateAll((all) =>
    all.findIndex((day) => day.querySelector('li[data-block-id]')),
  )
  const next = today === 6 ? 5 : today + 1
  const other = days.nth(next)
  await other.getByRole('button', { name: 'Add block' }).click()
  await expect(other.locator('[contenteditable="true"]')).toBeFocused()
  await page.keyboard.type('Neighbour day note')
  await blurEditors(page)
  await expect(lines(other)).toHaveCount(1)
  await settleBackend(page)

  const main = page.locator('#main-content')
  await main.evaluate((el) => el.scrollTo({ top: 0 }))
  const upper = lines(days.nth(Math.min(today, next))).last()
  const lower = lines(days.nth(Math.max(today, next))).first()
  const topOf = async (at: Locator) => ((await at.boundingBox()) as DOMRect).y
  const bottomOf = async (at: Locator) =>
    (await topOf(at)) + ((await at.boundingBox())?.height ?? 0)
  const { height } = page.viewportSize() as { height: number }
  const under = height - (await bottomOf(main))
  await page.setViewportSize({ width: 1280, height: Math.floor((await topOf(lower)) + under - 4) })
  expect(await topOf(lower)).toBeGreaterThan(await bottomOf(main))
  expect(await bottomOf(upper)).toBeLessThan((await bottomOf(main)) - 40)

  await page.evaluate(
    ([x, y]) => {
      const data = new DataTransfer()
      data.items.add(new File(['words'], 'n.txt', { type: 'text/plain' }))
      const init = { clientX: x, clientY: y, bubbles: true, cancelable: true, dataTransfer: data }
      for (const type of ['dragover', 'drop'])
        document.elementFromPoint(x, y)?.dispatchEvent(new DragEvent(type, init))
    },
    [1250, (await bottomOf(main)) - 10] as const,
  )
  const names = async (at: Locator) =>
    (
      await ipc<Array<{ filename: string }>>(page, 'list_attachments', {
        blockId: await at.getAttribute('data-block-id'),
      })
    ).map((row) => row.filename)
  await expect.poll(() => names(upper)).toEqual(['n.txt'])
  expect(await names(lower)).toEqual([])
})

test.describe('A file dropped where a block shows more than text @attachments @editor', () => {
  for (const mode of ['block', 'page'] as const) {
    test(`is attached to a query, an embed and the files under a line in ${mode} mode`, async ({
      page,
    }) => {
      await waitForBoot(page)
      const { ids: source } = await seedPage(page, 'Embedded', [[0, 'the source']])
      const { ids } = await seedPage(page, 'Dropped on', [
        [0, `{{embed ((${source[0]}))}}`],
        [0, '{{query type:tag expr:"none"}}'],
        [0, 'has a file'],
      ])
      const [embed, query, line] = ids as [string, string, string]
      await ipc(page, 'add_attachment_with_bytes', {
        blockId: line,
        filename: 'first.txt',
        mimeType: 'text/plain',
        bytes: btoa('first'),
      })
      if (mode === 'page') await openInPageMode(page, 'Dropped on', 3)
      else await openPageByTitle(page, 'Dropped on')
      const block = (id: string) =>
        page.locator(mode === 'page' ? `[data-page-block-id="${id}"]` : `[data-block-id="${id}"]`)
      const files = async (id: string) =>
        (await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: id })).map(
          (row) => row.filename,
        )
      const file = { type: 'text/plain', size: 2 }

      await dropFile(
        page,
        { ...file, name: 'e.txt' },
        block(embed).getByText('the source').filter({ visible: true }),
      )
      await expect.poll(() => files(embed)).toEqual(['e.txt'])
      expect(await files(source[0] as string)).toEqual([])

      await dropFile(
        page,
        { ...file, name: 'q.txt' },
        block(query).getByTestId('query-result').first(),
      )
      await expect.poll(() => files(query)).toEqual(['q.txt'])

      const badge = block(line).getByTestId('attachment-badge').first()
      await dropFile(page, { ...file, name: 'b.txt' }, badge)
      await expect.poll(() => files(line)).toEqual(['first.txt', 'b.txt'])
      if ((await badge.getAttribute('aria-expanded')) === 'false') await badge.click()
      const list = block(line).getByRole('list', { name: 'Attachments' })
      await dropFile(page, { ...file, name: 'l.txt' }, list.getByText('b.txt'))
      await expect.poll(() => files(line)).toEqual(['first.txt', 'b.txt', 'l.txt'])
    })
  }
})
