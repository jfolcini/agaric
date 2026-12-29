// @real-backend
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Page } from '@playwright/test'

import {
  expect,
  ipc,
  navigateToView,
  openSettingsTab,
  stubFolderPick,
  test,
  waitForBoot,
} from './helpers'

/**
 * *Open a folder of notes*: a folder of Markdown notes, picked once in Settings › Data, is
 * imported into a new space through the folder import (the backend serving each file from disk),
 * previewed, and adopted in place as that space's mirror folder. Bytes on disk are the point, so
 * the test is `@real-only`: adopting rewrites, moves and adds no file, and a block edited in
 * Agaric then rewrites only its own line of its file. Many of its notes removed at once hold
 * reading back in a notice that names the space.
 *
 * The folder dialog is the OS's, so the one command that opens it, `pick_mirror_folder`, answers
 * with this spec's folder from an in-page stub (`stubFolderPick`); every other command reaches
 * the real backend.
 */

interface MirrorStatus {
  folder: string | null
  adopted_space: string | null
  last_pass_ms: number | null
  held: string[]
}

/** A note as another editor writes it: front matter in its own order, `*` bullets. */
const PLAN = '---\ntags: [work]\naliases: [Roadmap]\n---\n* First step\n* Second step\n'

const NOTES: Record<string, string> = {
  'Inbox.md': 'A loose thought\n',
  'Projects/Plan.md': PLAN,
  'diagram.png': 'not really a png',
}

/** Every file below `folder` but the hidden ones, with its text. */
function filesOnDisk(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return [path.relative(folder, file).split(path.sep).join('/'), readFileSync(file, 'utf8')]
      }),
  )
}

const status = (page: Page) => ipc<MirrorStatus>(page, 'get_mirror_status', {})

/** Pick `folder` in Settings › Data's *Open a folder of notes*, which starts importing it. */
async function openFolderOfNotes(page: Page, folder: string): Promise<void> {
  await stubFolderPick(page, folder)
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Data')
  await page.getByRole('button', { name: 'Open a folder of notes…', exact: true }).click()
}

/** The titles of the pages in the space opening `folder` made, sorted. */
async function titlesInFolderSpace(page: Page, folder: string): Promise<Array<string | null>> {
  const spaces = await ipc<Array<{ id: string; name: string }>>(page, 'list_spaces', {})
  const space = spaces.find((row) => row.name === path.basename(folder))
  expect(space).toBeDefined()
  const pages = await ipc<Array<{ content: string | null }>>(page, 'list_all_pages_in_space', {
    scope: { kind: 'active', space_id: space?.id },
    tagIds: null,
  })
  return pages.map((row) => row.content ?? '').toSorted()
}

/** Open `folder` from Settings › Data, adopt it, and wait for the mirror's first pass there. */
async function adopt(page: Page, folder: string): Promise<void> {
  await openFolderOfNotes(page, folder)

  const dialog = page.getByTestId('mirror-adopt-dialog')
  await expect(dialog.getByTestId('mirror-adopt-left-alone')).toContainText('diagram.png')
  await dialog.getByTestId('mirror-adopt-confirm').click()

  await expect
    .poll(async () => {
      const now = await status(page)
      return now.adopted_space !== null && now.last_pass_ms !== null
    })
    .toBe(true)
}

/** Hold every note's import until {@link releaseImports}, so a test can act mid-run. */
async function holdImports(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: Invoke }
      __releaseImport?: () => void
    }
    const real = w.__TAURI_INTERNALS__.invoke
    const held = new Promise<void>((resolve) => {
      w.__releaseImport = resolve
    })
    w.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === 'import_markdown') await held
      return real(cmd, args, options)
    }
  })
}

const releaseImports = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseImport: () => void }).__releaseImport())

test.describe('Markdown mirror, opening a folder of notes in place (#6540) @markdown @settings', () => {
  let folder = ''

  test.beforeEach(async ({ page }) => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'agaric-mirror-adopt-'))
    for (const [file, text] of Object.entries(NOTES)) {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
      writeFileSync(path.join(folder, file), text)
    }
    await waitForBoot(page)
  })

  test.afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  test(
    'imports the folder, adopts it without touching a file, and writes only an edited block',
    { tag: '@real-only' },
    async ({ page }) => {
      await adopt(page, folder)
      // Adopting rewrote, moved and added nothing: no space folder, no file for a page with none.
      expect(filesOnDisk(folder)).toEqual(NOTES)

      // The card, opened afresh, reads the folder back as the mirror's.
      await navigateToView(page, 'Journal')
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Data')
      await expect(page.getByTestId('mirror-folder')).toHaveText(folder)

      // The first block of the plan, edited through the real backend: its own line takes
      // Agaric's form, and every other line stays as written.
      const spaceId = (await status(page)).adopted_space
      const scope = { kind: 'active', space_id: spaceId }
      const pages = await ipc<Array<{ id: string; content: string | null }>>(
        page,
        'list_all_pages_in_space',
        { scope, tagIds: null },
      )
      const plan = pages.find((row) => row.content === 'Projects/Plan')
      expect(plan).toBeDefined()
      const { items } = await ipc<{ items: Array<{ id: string; content: string | null }> }>(
        page,
        'list_blocks',
        {
          request: {
            parentId: plan?.id,
            blockType: null,
            tagId: null,
            date: null,
            dateRange: null,
            source: null,
            excludeTodoStates: null,
            cursor: null,
            limit: 10,
            spaceId,
          },
          scope,
        },
      )
      const first = items.find((block) => block.content === 'First step')
      expect(first).toBeDefined()
      await ipc(page, 'edit_block', {
        blockId: first?.id,
        toText: 'First step, done',
        baseText: null,
      })

      const planFile = path.join(folder, 'Projects/Plan.md')
      await expect
        .poll(() => readFileSync(planFile, 'utf8'), { timeout: 30_000 })
        .toContain('First step, done')
      expect(readFileSync(planFile, 'utf8')).toBe(
        PLAN.replace('* First step\n', '- First step, done\n'),
      )
    },
  )

  test(
    'names the space, not its folder as ".", when many of its notes vanish at once (#6964)',
    { tag: '@real-only' },
    async ({ page }) => {
      // One more note than `read_back::MASS_CHANGE`, each a page of its own.
      const notes = [1, 2, 3, 4, 5, 6].map((n) => `Note ${n}.md`)
      for (const note of notes) writeFileSync(path.join(folder, note), `${note}\n`)
      await adopt(page, folder)

      for (const note of notes) rmSync(path.join(folder, note))

      // The adopted space takes the folder's name.
      const space = path.basename(folder)
      const toast = page
        .locator('[data-sonner-toast]')
        .filter({ hasText: 'changed or vanished outside Agaric at once' })
      await expect(toast).toContainText(`Many files in ${space} changed`, { timeout: 30_000 })
      expect((await status(page)).held).toEqual([space])
    },
  )

  test(
    'Not now leaves the folder unadopted and unwritten, its notes in their new space',
    { tag: '@real-only' },
    async ({ page }) => {
      await openFolderOfNotes(page, folder)
      const dialog = page.getByTestId('mirror-adopt-dialog')
      await expect(dialog.getByTestId('mirror-adopt-left-alone')).toContainText('diagram.png')
      await dialog.getByRole('button', { name: 'Not now', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      expect(await status(page)).toMatchObject({ folder: null, adopted_space: null })
      // Not even the mirror's hidden marker file.
      expect(filesOnDisk(folder)).toEqual(NOTES)
      expect(readdirSync(folder).filter((name) => name.startsWith('.'))).toEqual([])
      expect(await titlesInFolderSpace(page, folder)).toEqual(['Inbox', 'Projects/Plan'])

      await navigateToView(page, 'Journal')
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Data')
      await expect(page.getByText('Off. No folder chosen.')).toBeVisible()
    },
  )

  test(
    'Cancel while importing stops after the note in flight',
    { tag: '@real-only' },
    async ({ page }) => {
      await holdImports(page)
      await openFolderOfNotes(page, folder)
      await expect(page.getByText('Importing 1 of 2…')).toBeVisible()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await releaseImports(page)

      await expect(
        page.getByRole('button', { name: 'Open a folder of notes…', exact: true }),
      ).toBeEnabled()
      expect(await titlesInFolderSpace(page, folder)).toHaveLength(1)
    },
  )

  test(
    'asks once, wherever the user is, when the import ends after they left Settings',
    { tag: '@real-only' },
    async ({ page }) => {
      await holdImports(page)
      await openFolderOfNotes(page, folder)
      await expect(page.getByText('Importing 1 of 2…')).toBeVisible()
      await navigateToView(page, 'Pages')
      await releaseImports(page)

      const dialog = page.getByTestId('mirror-adopt-dialog')
      await expect(dialog).toHaveCount(1)
      // It can open while the user types, and the keys must not answer it.
      await expect(dialog).toBeFocused()
      await page.keyboard.type(' x')
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveCount(1)
      await expect(
        page.locator('[data-sonner-toast]').filter({ hasText: 'blocks from 2 files' }),
      ).toBeVisible()
      await dialog.getByTestId('mirror-adopt-confirm').click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(async () => (await status(page)).folder).toBe(folder)
      expect(await titlesInFolderSpace(page, folder)).toEqual(['Inbox', 'Projects/Plan'])

      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Data')
      await expect(page.getByTestId('mirror-folder')).toHaveText(folder)
      await expect(dialog).toHaveCount(0)
    },
  )
})
