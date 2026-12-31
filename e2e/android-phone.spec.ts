import { devices, type Page } from '@playwright/test'

import { RELEASES_URL } from '../src/lib/config'
import {
  activeMenu,
  activeSuggestionPopup,
  emitMockEvent,
  expect,
  focusBlock,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  keepBackChannel,
  keepSyncChannels,
  navigateMobile,
  openMobileSidebar,
  openPageMobile,
  openSettingsTab,
  pageTitle,
  pairOnePeer,
  pauseClock,
  pressBack,
  selectEditorRange,
  syncButton,
  syncChannelCount,
  test,
  touchLongPress,
  typeSlashCommand,
  waitForBoot,
} from './helpers'
import { backendTexts, openPageByTitle, seedPage } from './page-mode'

/**
 * E2E — what the app does only on an Android phone, on the mock: the frontend
 * half of each flow. The Kotlin half (MediaStore, the share intent) has no
 * harness here and is checked on a device.
 *
 * The mock stands in for the Android backend: `save_to_downloads` records
 * each file in `__mockSavedFiles` and answers with its name.
 */

const pixel = devices['Pixel 7']

test.use({
  viewport: pixel.viewport,
  hasTouch: pixel.hasTouch,
  isMobile: pixel.isMobile,
  deviceScaleFactor: pixel.deviceScaleFactor,
  userAgent: pixel.userAgent,
})

interface SavedFile {
  fileName: string
  bytes: string
}

/** The files the mock's `save_to_downloads` was handed. */
function savedFiles(page: Page): Promise<SavedFile[]> {
  return page.evaluate(
    () => (globalThis as { __mockSavedFiles?: SavedFile[] }).__mockSavedFiles ?? [],
  )
}

interface Pending {
  text?: string
  action?: string
}

/**
 * Binds `AgaricShareBridge` as `MainActivity` does, holding what started the
 * app; taking a pending value clears it.
 */
async function bindShareBridge(page: Page, started: Pending = {}): Promise<void> {
  await page.addInitScript((pending: Pending) => {
    const take = (key: keyof Pending): string | null => {
      const value = pending[key] ?? null
      delete pending[key]
      return value
    }
    Object.assign(window, {
      __pending: pending,
      AgaricShareBridge: {
        takePendingText: () => take('text'),
        takePendingAction: () => take('action'),
        setShortcutLabels: () => {},
        showKeyboard: () => {
          const { testid } = (document.activeElement as HTMLElement | null)?.dataset ?? {}
          Object.assign(window, { __keyboardFor: testid })
        },
        shareText: (...given: [title: string, text: string]) => {
          Object.assign(window, { __shared: given })
        },
      },
    })
  }, started)
}

/** Android resumes a running app after handing it the intent. */
async function comeBackWith(page: Page, pending: Pending): Promise<void> {
  await page.evaluate((value) => {
    Object.assign((window as unknown as { __pending: Pending }).__pending, value)
    document.dispatchEvent(new Event('visibilitychange'))
  }, pending)
}

test.describe('Android phone @mobile @settings @markdown @journal', () => {
  test('Export this space saves the ZIP to Downloads and says so (#6546)', async ({ page }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'Data')

    await page.getByRole('button', { name: 'Export this space', exact: true }).click()

    await expect.poll(() => savedFiles(page)).toHaveLength(1)
    const [file] = await savedFiles(page)
    expect(file?.fileName).toMatch(/^agaric-export-.*\d{4}-\d{2}-\d{2}\.zip$/)
    // A ZIP's local file header, base64-encoded: the bytes are the archive.
    expect(file?.bytes.startsWith('UEsDB')).toBe(true)
    await expect(page.getByText(`Saved ${file?.fileName} to Downloads`)).toBeVisible()
    // The save's toast is the one that says it worked: no second one from the export.
    await expect(page.getByText('Exported as')).toHaveCount(0)
  })

  test('text shared from another app opens Quick Capture; only Capture saves it (#6555)', async ({
    page,
  }) => {
    await bindShareBridge(page, { text: 'Shared on launch' })
    const field = page.getByRole('textbox', { name: 'Quick capture content' })
    const dialog = page.getByTestId('quick-capture-dialog')
    const reopenJournal = async (): Promise<void> => {
      await navigateMobile(page, 'Pages')
      await navigateMobile(page, 'Journal')
    }

    // A share that started the app.
    await waitForBoot(page)
    await expect(field).toHaveValue('Shared on launch')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await reopenJournal()
    await expect(page.getByText('Shared on launch', { exact: true })).toHaveCount(0)

    // A share into the running app: Android resumes the activity after the intent.
    // It lands below the text that Escape left unsaved.
    await comeBackWith(page, { text: 'Shared while open' })
    await expect(field).toHaveValue('Shared on launch\nShared while open')
    await dialog.getByRole('button', { name: 'Capture', exact: true }).click()
    await expect(page.getByText("Captured to today's journal")).toBeVisible()
    await reopenJournal()
    await expect(
      page
        .getByTestId('sortable-block')
        .filter({ hasText: /Shared on launch\s*Shared while open/ }),
    ).toHaveCount(1)
  })

  test("a page's text and a block's go to another app through Share… (#8047)", async ({ page }) => {
    await bindShareBridge(page)
    await waitForBoot(page)
    await openPageMobile(page, 'Quick Notes')
    const shared = () =>
      page.evaluate(() => (window as unknown as { __shared?: [string, string] }).__shared)

    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Export', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Share…', exact: true }).click()

    await expect.poll(shared).toEqual(['Quick Notes', expect.stringMatching(/^Quick Notes\n\n/)])
    const [, text] = (await shared()) ?? []

    const block = page.getByTestId('sortable-block').first()
    const line = (await block.getByTestId('block-static').textContent())?.trim() ?? ''
    const id = await block.getAttribute('data-block-id')
    await touchLongPress(page, `[data-testid="block-static"][data-block-id="${id}"]`)
    await activeMenu(page).getByRole('menuitem', { name: 'Share…', exact: true }).tap()

    await expect.poll(shared).toEqual(['', line])
    expect(text).toContain(line)
  })

  test("the icon's shortcuts open over the page being edited, and its text is kept (#7613)", async ({
    page,
  }) => {
    await bindShareBridge(page)
    await waitForBoot(page)
    await openPageMobile(page, 'Quick Notes')
    await focusBlock(page)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed before the shortcut')
    const typed = page
      .getByTestId('sortable-block')
      .filter({ hasText: 'typed before the shortcut' })
    const capture = page.getByTestId('quick-capture-dialog')
    const search = page.getByTestId('search-sheet')

    await comeBackWith(page, { action: 'capture' })
    const field = page.getByRole('textbox', { name: 'Quick capture content' })
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(capture).toBeHidden()
    await expect(pageTitle(page)).toHaveText('Quick Notes')
    await expect(typed).toHaveCount(1)

    // Each of the rest finds the sheet the one before left open, and closes it.
    await comeBackWith(page, { action: 'capture' })
    await expect(field).toBeFocused()
    await comeBackWith(page, { action: 'search' })
    await expect(capture).toBeHidden()
    await expect(page.getByTestId('search-sheet-segment-all-pages')).toHaveAttribute(
      'data-state',
      'on',
    )
    const searchField = page.getByTestId('command-palette-input')
    await expect(searchField).toBeFocused()
    // The web view opens the keyboard by itself only on a page that has been touched.
    const keyboardFor = () =>
      page.evaluate(() => (window as unknown as { __keyboardFor?: string }).__keyboardFor)
    await expect.poll(keyboardFor).toBe('command-palette-input')

    await comeBackWith(page, { action: 'today' })
    await expect(search).toHaveCount(0)
    const menu = await openMobileSidebar(page)
    await comeBackWith(page, { action: 'today' })
    await expect(menu).toHaveCount(0)
    await expect(pageTitle(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add block', exact: true })).toBeVisible()

    await openPageMobile(page, 'Quick Notes')
    await expect(typed).toHaveCount(1)
  })

  test('Today opens the Day view when it starts an app left on Pages, in the Week view (#7613)', async ({
    page,
  }) => {
    const view = page.getByRole('button', { name: /^Journal view mode:/ })
    await waitForBoot(page)
    await view.click()
    await page
      .getByRole('dialog', { name: 'Journal view mode' })
      .getByRole('button', { name: 'Week' })
      .click()
    await expect(view).toHaveText('Week')
    await navigateMobile(page, 'Pages')

    await bindShareBridge(page, { action: 'today' })
    await waitForBoot(page)

    await expect(view).toHaveText('Day')
  })

  // No other app on the phone can reach the agent socket.
  test('Settings lists no Agent access and keeps GitHub & GitLab under Integrations', async ({
    page,
  }) => {
    await waitForBoot(page)
    await navigateMobile(page, 'Settings')

    const sections = page.getByRole('navigation', { name: 'Settings', exact: true })
    await expect(
      sections.getByRole('button', { name: 'Sync & devices', exact: true }),
    ).toBeVisible()
    await expect(sections.getByRole('button', { name: 'Agent access', exact: true })).toHaveCount(0)
    const integrations = sections.getByRole('list', { name: 'Integrations', exact: true })
    await expect(integrations.getByRole('button')).toHaveText(['GitHub & GitLab'])
  })

  test('a newer release is announced at launch and named in Settings › About (#6546)', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('__mockNewerRelease', '99.0.0'))
    await waitForBoot(page)

    const toast = page.locator('[data-sonner-toast]', { hasText: 'Agaric 99.0.0 is available' })
    await expect(toast).toBeVisible()
    await expect(toast.getByRole('button', { name: 'Open releases page' })).toBeVisible()
    // It stays until closed, over the foot of the phone's Settings list.
    await toast.getByRole('button', { name: 'Close toast' }).click()

    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'About')
    await expect(page.getByText('Update available: v99.0.0')).toBeVisible()
  })

  // Play forbids an app updating itself outside Play. The backend answers
  // `self_update_disabled` from the installer Android records (src-tauri/src/lib.rs),
  // which only a device shows; the mock answers as a Play copy would.
  test('a copy Google Play installed points at no releases page, at launch or in Settings', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('__mockNewerRelease', '99.0.0')
      localStorage.setItem('__mockSelfUpdateDisabled', 'true')
    })
    await waitForBoot(page)

    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'About')
    await expect(
      page.getByText('Updates come from the store or package manager you installed Agaric from.'),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open releases page' })).toHaveCount(0)
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Agaric 99.0.0 is available' }),
    ).toHaveCount(0)
  })

  // Opening the page is the OS opener's; what the app does is hand it the releases page.
  test('Open releases page on the launch notice hands the releases page to the opener', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('__mockNewerRelease', '99.0.0'))
    await waitForBoot(page)
    await installIpcRecorder(page)

    const toast = page.locator('[data-sonner-toast]', { hasText: 'Agaric 99.0.0 is available' })
    await toast.getByRole('button', { name: 'Open releases page', exact: true }).click()
    await expect
      .poll(() => getInvokeCalls(page, 'plugin:opener|open_url'))
      .toEqual([expect.objectContaining({ url: RELEASES_URL })])
  })

  test('a pressed Sync refused for this older version offers the releases page, which opens', async ({
    page,
  }) => {
    // Paused, so the sync the app starts on open cannot add a session of its own; sonner
    // renders on a timer, so the clock is run once the error is raised.
    await page.clock.install()
    await waitForBoot(page)
    await pairOnePeer(page)
    await pauseClock(page)
    const [peer] = await ipc<Array<{ peer_id: string }>>(page, 'list_peer_refs', undefined)
    await keepSyncChannels(page)
    await installIpcRecorder(page)

    await openMobileSidebar(page)
    await syncButton(page).click()
    await expect.poll(() => syncChannelCount(page)).toBe(1)
    await page.keyboard.press('Escape')
    await emitMockEvent(page, 'sync:error', {
      type: 'error',
      remote_device_id: peer?.peer_id,
      message: 'engine format mismatch',
      code: 'engine_format_mismatch',
      peer_is_older: false,
    })
    await page.clock.runFor(100)
    const toast = page.locator('[data-sonner-toast]', {
      hasText: 'runs a newer version of Agaric. Update Agaric on this device',
    })
    await toast.getByRole('button', { name: 'Open releases page', exact: true }).click()
    await expect
      .poll(() => getInvokeCalls(page, 'plugin:opener|open_url'))
      .toEqual([expect.objectContaining({ url: RELEASES_URL })])
  })
})

test('Back closes the template picker, and only then leaves the page @mobile @editor', async ({
  page,
}) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await openPageMobile(page, 'Quick Notes')
  await focusBlock(page)
  await typeSlashCommand(page, 'template')
  await page.keyboard.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Select template' })
  await expect(picker).toBeVisible()

  await pressBack(page)
  await expect(picker).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText('Quick Notes')

  await pressBack(page)
  await expect(pageTitle(page)).toHaveCount(0)
})

test('Back closes the slash menu and stays on the page @mobile @editor', async ({ page }) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await openPageMobile(page, 'Quick Notes')
  const editor = await focusBlock(page)
  await page.keyboard.press('End')
  await page.keyboard.type(' /')
  await expect(activeSuggestionPopup(page)).toBeVisible()

  await pressBack(page)
  await expect(activeSuggestionPopup(page)).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText('Quick Notes')
  await expect(editor).toBeFocused()
})

// Android's Chrome reports no usable keydown for Enter (`shift-enter-input.ts`).
test("a connected keyboard's Shift+Enter at a line's end adds one line break, also in Markdown @mobile @editor @markdown", async ({
  page,
}) => {
  await waitForBoot(page)
  const { pageId } = await seedPage(page, 'Typed', [
    [0, 'First'],
    [0, 'Last'],
  ])
  await openPageByTitle(page, 'Typed')
  await focusBlock(page, 0)
  await selectEditorRange(page, 5, 5)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('more')
  await page.getByTestId('block-static').filter({ hasText: 'Last' }).tap()
  await expect.poll(() => backendTexts(page, pageId)).toEqual(['First\nmore', 'Last'])

  await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
  await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).tap()
  const source = page.getByRole('textbox', { name: 'Markdown source', exact: true })
  await expect(source).toBeFocused()
  const lines = source.locator('[data-source-line]')
  const [first, ...rest] = await lines.allTextContents()
  // At the end of the first line, by ProseMirror's own state, as `selectEditorRange` does.
  await source.evaluate((el) => {
    const { editor } = el as unknown as {
      editor: { commands: { setTextSelection: (at: number) => boolean } }
    }
    editor.commands.setTextSelection('First'.length + 1)
  })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('end')
  await expect(lines).toHaveText([first as string, 'end', ...rest])
})

test('Back closes Edit as Markdown, asking first about unsaved text, before it leaves the page @mobile @editor @markdown', async ({
  page,
}) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await openPageMobile(page, 'Quick Notes')
  const source = page.getByRole('textbox', { name: 'Markdown source', exact: true })
  const editAsMarkdown = async () => {
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).tap()
    await expect(source).toBeFocused()
  }
  await editAsMarkdown()
  await pressBack(page)
  await expect(source).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText('Quick Notes')

  await editAsMarkdown()
  await page.keyboard.type('Unsaved ')
  // The keyboard's own Back comes first on a phone, and leaves the text without the focus.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await pressBack(page)
  const question = page.getByRole('dialog')
  await expect(question).toBeVisible()
  await pressBack(page)
  await expect(question).toHaveCount(0)
  await expect(source).toContainText('Unsaved ')
  await pressBack(page)
  await question.getByRole('button', { name: 'Discard', exact: true }).tap()
  await expect(source).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText('Quick Notes')

  await pressBack(page)
  await expect(pageTitle(page)).toHaveCount(0)
})

test('Back ends a selection of blocks before it leaves the page @mobile @editor', async ({
  page,
}) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await openPageMobile(page, 'Getting Started')
  const blocks = page.getByTestId('block-static')
  await blocks.first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Select', exact: true }).click()
  await blocks.nth(1).click()
  await expect(page.getByText('2 selected')).toBeVisible()

  await pressBack(page)
  await expect(page.getByText('2 selected')).toHaveCount(0)
  await expect(pageTitle(page)).toHaveText('Getting Started')
  await pressBack(page)
  await expect(pageTitle(page)).toHaveCount(0)
})

test('Back ends a selection of pages before it leaves Pages @mobile @pages', async ({ page }) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await navigateMobile(page, 'Pages')
  await page.locator('[data-page-title]').first().click({ button: 'right' })
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const bar = page.getByRole('toolbar', { name: '1 selected', exact: true })
  await expect(bar).toBeVisible()

  await pressBack(page)
  await expect(bar).toHaveCount(0)
  await expect(page.getByRole('grid')).toBeVisible()
})

test('Back while a menu slides away leaves the view under it @mobile @journal', async ({
  page,
}) => {
  await keepBackChannel(page)
  await waitForBoot(page)
  await navigateMobile(page, 'Pages')
  await navigateMobile(page, 'Journal')
  // Long enough for the second press to land in it.
  await page.addStyleTag({
    content: '[role="dialog"][data-state="closed"] { animation-duration: 5s !important }',
  })
  await page.getByRole('button', { name: 'Page actions' }).click()
  const menu = page.getByRole('menu', { name: 'Page actions' })
  await expect(menu).toBeVisible()

  await pressBack(page)
  const closing = page.locator('[role="dialog"][data-state="closed"]').filter({ has: menu })
  await expect(closing).toHaveCount(1)
  await pressBack(page)
  await expect(page.getByTestId('header-label')).toContainText('Pages')
})

test.describe('before the welcome is answered @mobile @boot', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("the icon's New note closes the welcome for that start only; Start writing closes it for good (#7665)", async ({
    page,
  }) => {
    const welcomeOn = (start: Page) => start.getByRole('dialog', { name: 'Welcome to Agaric' })
    await bindShareBridge(page)
    await waitForBoot(page)
    await expect(welcomeOn(page)).toBeVisible()

    await comeBackWith(page, { action: 'capture' })
    await expect(page.getByRole('textbox', { name: 'Quick capture content' })).toBeFocused()
    await expect(welcomeOn(page)).toHaveCount(0)

    // A start is a new page on this browser's storage.
    const second = await page.context().newPage()
    await waitForBoot(second)
    await welcomeOn(second).getByRole('button', { name: 'Start writing' }).click()
    await expect(welcomeOn(second)).toHaveCount(0)

    const third = await page.context().newPage()
    await waitForBoot(third)
    await third.waitForLoadState('networkidle')
    await expect(welcomeOn(third)).toHaveCount(0)
  })

  for (const [action, name, answer] of [
    ['capture', 'New note', 'Start writing'],
    ['search', 'Search', 'Start writing'],
    // This one changes the view, which moves the focus too.
    ['search', 'Search', 'Bring in my notes'],
  ] as const) {
    test(`the icon's ${name} that starts the app opens once ${answer} closes the welcome (#7665)`, async ({
      page,
    }) => {
      const opened = page.getByTestId(
        action === 'capture' ? 'quick-capture-dialog' : 'search-sheet',
      )
      const field =
        action === 'capture'
          ? page.getByRole('textbox', { name: 'Quick capture content' })
          : page.getByTestId('command-palette-input')
      await bindShareBridge(page, { action })
      await waitForBoot(page)
      const welcome = page.getByRole('dialog', { name: 'Welcome to Agaric' })
      await expect(welcome.getByRole('button', { name: 'Start writing' })).toBeFocused()
      await expect(opened).toHaveCount(0)

      // Leaving the app and coming back does not answer the welcome.
      await comeBackWith(page, {})
      await expect(opened).toHaveCount(0)

      await welcome.getByRole('button', { name: answer }).click()
      await expect(page.getByTestId('welcome-modal')).toHaveCount(0)
      await expect(field).toBeFocused()
      await page.keyboard.type('typed after the welcome')
      await expect(field).toHaveValue('typed after the welcome')
    })
  }
})
