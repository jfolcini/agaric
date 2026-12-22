import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeMenu,
  activeSuggestionList,
  clearConsoleErrors,
  expect,
  failNext,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * Turn into has three handler paths: the slash menu's `/turn` family, the toolbar's Turn into
 * menu and the block context menu's Turn into submenu. Each conversion is read back as
 * the backend stores it: the block's markdown, and its `listStyle` for the two list kinds.
 */

const PAGE = 'Getting Started'
const GS_1 = SEED_IDS.BLOCK_GS_1
const TEXT = 'Welcome to Agaric! This is your personal knowledge base.'

interface Stored {
  content: string
  listStyle: string | null
}

async function stored(page: Page, blockId: string): Promise<Stored> {
  const block = await ipc<{ content: string | null }>(page, 'get_block', { blockId })
  const style = await ipc<{ value_text: string | null } | null>(page, 'get_property', {
    blockId,
    key: 'listStyle',
  })
  // The slash command leaves the space typed before its `/`.
  return { content: (block.content ?? '').trimEnd(), listStyle: style?.value_text ?? null }
}

const AS = {
  paragraph: { content: TEXT, listStyle: null },
  h2: { content: `## ${TEXT}`, listStyle: null },
  h3: { content: `### ${TEXT}`, listStyle: null },
  quote: { content: `> ${TEXT}`, listStyle: null },
  code: { content: `\`\`\`\n${TEXT}\n\`\`\``, listStyle: null },
  ordered: { content: TEXT, listStyle: 'ordered' },
  bullet: { content: TEXT, listStyle: 'bullet' },
  info: { content: `> [!INFO] ${TEXT}`, listStyle: null },
  tip: { content: `> [!TIP] ${TEXT}`, listStyle: null },
  error: { content: `> [!ERROR] ${TEXT}`, listStyle: null },
  note: { content: `> [!NOTE] ${TEXT}`, listStyle: null },
} satisfies Record<string, Stored>

test.describe('Turn into from the slash menu @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('the /turn rows convert the block, each stored', async ({ page }) => {
    await focusBlockById(page, GS_1)
    // The parent row, picked from the whole catalog, opens its family.
    const catalog = await typeSlashCommand(page, '')
    await catalog.getByRole('option', { name: /^TURN INTO — / }).click()
    const family = activeSuggestionList(page)
    await family.getByRole('option', { name: 'TURN INTO Heading 2', exact: true }).click()
    await expect.poll(() => stored(page, GS_1)).toEqual(AS.h2)

    for (const [name, as] of [
      ['Heading 3', AS.h3],
      ['Ordered list', AS.ordered],
      ['Bullet list', AS.bullet],
      ['Callout', AS.info],
    ] as const) {
      const list = await typeSlashCommand(page, 'turn')
      await list.getByRole('option', { name: `TURN INTO ${name}`, exact: true }).click()
      await expect.poll(() => stored(page, GS_1)).toEqual(as)
    }

    await saveBlock(page)
    await reopenPage(page, PAGE)
    await expect(blockRow(page, GS_1).getByTestId('callout-block')).toHaveAttribute(
      'data-callout-type',
      'info',
    )
  })
})

test.describe('the /callout rows @editor', () => {
  test('each variant row stores its callout', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
    await focusBlockById(page, GS_1)
    for (const [name, as] of [
      ['CALLOUT INFO', AS.info],
      ['CALLOUT TIP', AS.tip],
      ['CALLOUT ERROR', AS.error],
      ['CALLOUT NOTE', AS.note],
    ] as const) {
      const list = await typeSlashCommand(page, 'callout')
      await list.getByRole('option', { name: new RegExp(`^${name} — `) }).click()
      await expect.poll(() => stored(page, GS_1)).toEqual(as)
    }
  })
})

test.describe('Turn into from the toolbar @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  async function openTurnInto(page: Page): Promise<void> {
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Turn into', exact: true })
      .click()
  }

  test('Heading 3, then Text, are stored', async ({ page }) => {
    await focusBlockById(page, GS_1)
    for (const [name, as] of [
      ['Heading 3', AS.h3],
      ['Text', AS.paragraph],
    ] as const) {
      await openTurnInto(page)
      await page.getByRole('menuitemradio', { name, exact: true }).click()
      await expect.poll(() => stored(page, GS_1)).toEqual(as)
      await saveBlock(page, 'Escape')
      await focusBlockById(page, GS_1)
    }
  })

  test('each callout variant is stored', async ({ page }) => {
    await focusBlockById(page, GS_1)
    for (const [name, as] of [
      ['Tip', AS.tip],
      ['Error', AS.error],
      ['Note', AS.note],
    ] as const) {
      await openTurnInto(page)
      // A callout block opens its variants at once; any other opens them from the Callout row.
      const panel = page.getByRole('dialog', { name: 'Callout' })
      if (!(await panel.isVisible())) {
        await page.getByRole('menuitem', { name: 'Callout', exact: true }).click()
      }
      await panel.getByRole('button', { name, exact: true }).click()
      await expect.poll(() => stored(page, GS_1)).toEqual(as)
      await saveBlock(page, 'Escape')
      await focusBlockById(page, GS_1)
    }
    await saveBlock(page, 'Escape')
    await reopenPage(page, PAGE)
    await expect(blockRow(page, GS_1).getByTestId('callout-block')).toHaveAttribute(
      'data-callout-type',
      'note',
    )
  })
})

test.describe('Turn into from the block context menu @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('each Turn into row converts the block, each stored', async ({ page }) => {
    for (const [path, as] of [
      [['Heading 2'], AS.h2],
      [['Heading 3'], AS.h3],
      [['Quote'], AS.quote],
      [['Text'], AS.paragraph],
      [['Ordered list'], AS.ordered],
      [['Code block'], AS.code],
      [['Callout', 'Info'], AS.info],
    ] as const) {
      await page
        .locator(`[data-testid="block-static"][data-block-id="${GS_1}"]`)
        .click({ button: 'right' })
      const menu = activeMenu(page)
      await menu.getByRole('menuitem', { name: /Turn into/ }).click()
      for (const name of path) {
        // A row's name ends with its shortcut, where it has one.
        await menu.getByRole('menuitem', { name: new RegExp(`^${name}( |$)`) }).click()
      }
      await expect.poll(() => stored(page, GS_1)).toEqual(as)
    }
    await reopenPage(page, PAGE)
    await expect(blockRow(page, GS_1).getByTestId('callout-block')).toHaveAttribute(
      'data-callout-type',
      'info',
    )
  })

  test('a failed conversion keeps the block editable', async ({ page }) => {
    const editor = await focusBlockById(page, GS_1)
    await editor.click({ button: 'right' })
    const menu = activeMenu(page)
    await menu.getByRole('menuitem', { name: /Turn into/ }).click()
    await failNext(page, 'edit_block', 'disk full')
    await menu.getByRole('menuitem', { name: /^Heading 2( |$)/ }).click()
    await expect(page.getByText('Failed to save', { exact: false }).first()).toBeVisible()
    clearConsoleErrors(page)

    await expect(editor).toHaveText(TEXT)
    await editor.press('End')
    await page.keyboard.type(' typed after')
    await saveBlock(page)
    await expect
      .poll(() => stored(page, GS_1))
      .toEqual({ content: `${TEXT} typed after`, listStyle: null })
  })
})
