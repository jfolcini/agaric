// @real-backend
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  attachFile,
  clearConsoleErrors,
  expect,
  ipc,
  mirrorFile,
  mirrorText,
  navigateToView,
  openSettingsTab,
  startMirror,
  stubFolderPick,
  test,
  waitForBoot,
} from './helpers'

/**
 * Settings › Data › Markdown mirror: choosing a folder turns the
 * mirror on and the card shows it; Turn off clears it. The mock's folder
 * dialog answers a fixed path and keeps the choice as its `app_settings` row,
 * so persistence shows by leaving Settings and coming back.
 */

// `MOCK_MIRROR_FOLDER` in src/lib/tauri-mock/handlers/system.ts. On the real
// backend the folder comes from the OS dialog, which nothing headless can
// answer, so the tests that choose one are `@mock-only`.
const MOCK_FOLDER = '/home/mock/Agaric mirror'

async function openMirrorCard(page: import('@playwright/test').Page) {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Data')
  await expect(page.getByTestId('mirror-panel-title')).toBeVisible()
}

test.describe('Settings › Data: Markdown mirror @settings @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test(
    'choosing a folder turns the mirror on, and Turn off clears it',
    { tag: '@mock-only' },
    async ({ page }) => {
      await openMirrorCard(page)
      await expect(page.getByText('Off. No folder chosen.')).toBeVisible()

      await page.getByRole('button', { name: 'Choose folder…' }).click()
      await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)
      await expect(page.getByText('No file has changed outside Agaric.')).toBeVisible()

      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)

      await page.getByRole('button', { name: 'Turn off' }).click()
      await expect(page.getByText('Off. No folder chosen.')).toBeVisible()
      await expect(page.getByTestId('mirror-folder')).toHaveCount(0)

      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(page.getByText('Off. No folder chosen.')).toBeVisible()
    },
  )

  test(
    'reading changes back shows with a folder, and turned off stays off',
    { tag: '@mock-only' },
    async ({ page }) => {
      await openMirrorCard(page)
      const readBack = page.getByRole('switch', { name: 'Read changes back' })
      await expect(readBack).toHaveCount(0)

      await page.getByRole('button', { name: 'Choose folder…' }).click()
      await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)
      await expect(readBack).toBeChecked()
      await readBack.click()
      await expect(readBack).not.toBeChecked()

      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(readBack).not.toBeChecked()

      // Choosing a folder while mirroring keeps reading back as it is.
      await page.getByRole('button', { name: 'Choose folder…' }).click()
      await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)
      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(readBack).not.toBeChecked()

      await readBack.click()
      await expect(readBack).toBeChecked()
      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(readBack).toBeChecked()
    },
  )
})

test.describe('A refused mirror folder @settings @markdown', { tag: '@real-only' }, () => {
  test('says why in a sentence, until another folder is taken', async ({ page }) => {
    await waitForBoot(page)
    const parent = mkdtempSync(path.join(os.tmpdir(), 'agaric-mirror-refused-'))
    const [full, empty] = [path.join(parent, 'full'), path.join(parent, 'empty')]
    mkdirSync(full)
    mkdirSync(empty)
    writeFileSync(path.join(full, 'mine.md'), '- mine\n')
    try {
      await openMirrorCard(page)
      await stubFolderPick(page, full)
      await page.getByRole('button', { name: 'Choose folder…' }).click()
      const refused = page.getByText(
        'That folder holds files. Choose an empty folder, or one this device already mirrors to.',
      )
      await expect(refused).toBeVisible()
      clearConsoleErrors(page)
      expect(readFileSync(path.join(full, 'mine.md'), 'utf8')).toBe('- mine\n')

      await stubFolderPick(page, empty)
      await page.getByRole('button', { name: 'Choose folder…' }).click()
      await expect(page.getByTestId('mirror-folder')).toHaveText(empty)
      await expect(refused).toHaveCount(0)
    } finally {
      await ipc(page, 'set_mirror_folder', { path: null, readBack: false })
      rmSync(parent, { recursive: true })
    }
  })
})

test.describe('A paused mirror @settings @markdown', { tag: '@real-only' }, () => {
  test('a folder that goes missing is said outside Settings until it is back', async ({ page }) => {
    await waitForBoot(page)
    const parent = mkdtempSync(path.join(os.tmpdir(), 'agaric-mirror-paused-'))
    const folder = path.join(parent, 'mirror')
    mkdirSync(folder)
    try {
      await startMirror(page, folder)
      await navigateToView(page, 'Pages')
      const notice = page
        .locator('[data-sonner-toast]')
        .filter({ hasText: 'The Markdown mirror is paused: its folder is missing' })
      renameSync(folder, `${folder}-away`)
      await expect(notice).toBeVisible({ timeout: 15_000 })

      await notice.getByRole('button', { name: 'Review' }).click()
      await expect(page.getByText(`Paused: the folder ${folder} is missing`)).toBeVisible()

      renameSync(`${folder}-away`, folder)
      // The card reads its status again as the mirror goes on.
      await expect(page.getByText(/^Paused:/)).toHaveCount(0, { timeout: 15_000 })
      renameSync(folder, `${folder}-away`)
      await expect(notice).toBeVisible({ timeout: 15_000 })
      renameSync(`${folder}-away`, folder)
      await expect(notice).toHaveCount(0, { timeout: 15_000 })
    } finally {
      await ipc(page, 'set_mirror_folder', { path: null, readBack: false })
      rmSync(parent, { recursive: true })
    }
  })
})

test.describe('Settings › Data: asking before many changes @settings @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('is on by default, and turned off stays off', { tag: '@mock-only' }, async ({ page }) => {
    await openMirrorCard(page)
    await page.getByRole('button', { name: 'Choose folder…' }).click()
    await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)
    const ask = page.getByRole('switch', { name: 'Ask before reading in many changes' })
    await expect(ask).toBeChecked()

    await ask.click()
    await expect(ask).not.toBeChecked()
    await navigateToView(page, 'Journal')
    await openMirrorCard(page)
    await expect(ask).not.toBeChecked()

    await ask.click()
    await navigateToView(page, 'Journal')
    await openMirrorCard(page)
    await expect(ask).toBeChecked()
  })

  test('Show the setting, clicked, shows the ask switch focused', async ({ page }) => {
    // The mock reads no folder, so the hold a real one reports is answered here.
    await page.evaluate((folder) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = async (c, a) => {
        const answer = await invoke(c, a)
        if (c !== 'get_mirror_status') return answer
        return {
          ...(answer as object),
          folder,
          read_back: false,
          held: ['Personal'],
          failed: [{ page_id: '', path: 'Personal', message: '6 of its files changed' }],
          pending: [{ path: 'Personal/A.md', kind: 'edited' }],
        }
      }
    }, MOCK_FOLDER)
    await openMirrorCard(page)
    const ask = page.getByRole('switch', { name: 'Ask before reading in many changes' })
    const focusShown = () => ask.evaluate((el) => el.matches(':focus-visible'))

    await page.getByRole('button', { name: 'Review…' }).click()
    const question = page.getByRole('alertdialog')
    await question.getByRole('button', { name: 'Show the setting' }).click()
    await expect(question).toHaveCount(0)
    await expect(ask).toBeFocused()
    expect(await focusShown()).toBe(true)
  })
})

test.describe('Settings › Data: the read-in question @settings @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('lists the files changed by what reading them in does', async ({ page }) => {
    // The mock reads no folder, so the files a real one lists are answered here.
    await page.evaluate((folder) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = async (c, a) => {
        const answer = await invoke(c, a)
        if (c !== 'get_mirror_status') return answer
        return {
          ...(answer as object),
          folder,
          read_back: false,
          pending: [
            { path: 'Personal/Edited.md', kind: 'edited' },
            { path: 'Personal/Gone.md', kind: 'gone' },
            { path: 'Personal/New.md', kind: 'new' },
          ],
        }
      }
    }, MOCK_FOLDER)
    await openMirrorCard(page)

    await page.getByRole('switch', { name: 'Read changes back' }).click()
    const question = page.getByRole('alertdialog')
    await expect(question.getByRole('list', { name: 'Edited: read into their pages' })).toHaveText(
      'Personal/Edited.md',
    )
    await expect(question.getByRole('list', { name: /^New: each becomes a page/ })).toHaveText(
      'Personal/New.md',
    )
    await expect(
      question.getByRole('list', { name: /^Gone: their pages move to the Trash/ }),
    ).toHaveText('Personal/Gone.md')
  })
})

test.describe('Settings › Data: which spaces are mirrored @settings @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test(
    'a space turned off stays off, and the others stay mirrored',
    { tag: '@mock-only' },
    async ({ page }) => {
      await openMirrorCard(page)
      await page.getByRole('button', { name: 'Choose folder…' }).click()
      await expect(page.getByTestId('mirror-folder')).toHaveText(MOCK_FOLDER)
      const work = page.getByRole('switch', { name: 'Work', exact: true })
      const personal = page.getByRole('switch', { name: 'Personal', exact: true })
      await expect(work).toBeChecked()
      await expect(personal).toBeChecked()

      await work.click()
      await expect(work).not.toBeChecked()
      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(work).not.toBeChecked()
      await expect(personal).toBeChecked()

      await work.click()
      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(work).toBeChecked()
    },
  )
})

test.describe('Settings › Data: copying attachments into the folder @settings @markdown', () => {
  let folder = ''

  test.beforeEach(async ({ page }) => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'agaric-mirror-copies-'))
    await waitForBoot(page)
  })

  test.afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  test(
    'copies an attachment beside its page only while the switch is on',
    { tag: '@real-only' },
    async ({ page }) => {
      const title = 'Attachment copy page'
      await startMirror(page, folder)
      const pageId = await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content: title,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
      const { id: blockId } = await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content: 'read the paper',
        parentId: pageId,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        blockId: null,
      })
      const { id } = await attachFile(page, blockId, 'paper.txt', 'text/plain', 'attached bytes')
      await ipc(page, 'edit_block', {
        blockId,
        toText: `read [paper](attachment:${id})`,
        baseText: null,
      })
      const linkedTo = `[paper](attachment:${id})`
      await expect.poll(() => mirrorText(folder, title), { timeout: 30_000 }).toContain(linkedTo)
      const copy = path.join(
        path.dirname(mirrorFile(folder, title) ?? ''),
        'assets',
        id,
        'paper.txt',
      )
      expect(existsSync(copy)).toBe(false)

      await openMirrorCard(page)
      const copyFiles = page.getByRole('switch', { name: 'Copy attachments into the folder' })
      await expect(copyFiles).not.toBeChecked()
      await copyFiles.click()
      await expect(copyFiles).toBeChecked()
      await expect
        .poll(() => (existsSync(copy) ? readFileSync(copy, 'utf8') : null), { timeout: 30_000 })
        .toBe('attached bytes')
      await expect
        .poll(() => mirrorText(folder, title), { timeout: 30_000 })
        .toContain(`[paper](assets/${id}/paper.txt)`)

      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(copyFiles).toBeChecked()

      await copyFiles.click()
      await expect(copyFiles).not.toBeChecked()
      await expect.poll(() => existsSync(copy), { timeout: 30_000 }).toBe(false)
      await expect.poll(() => mirrorText(folder, title), { timeout: 30_000 }).toContain(linkedTo)

      await navigateToView(page, 'Journal')
      await openMirrorCard(page)
      await expect(copyFiles).not.toBeChecked()
    },
  )
})
