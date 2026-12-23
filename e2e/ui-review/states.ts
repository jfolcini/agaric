import { expect, type Page } from '@playwright/test'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import {
  emitMockEvent,
  focusBlock,
  keepSyncChannels,
  navigateToView,
  openMobileSidebar,
  openSettingsTab,
  pairOnePeer,
  streamSyncProgress,
  syncChannelCount,
} from '../helpers'
import {
  dismiss,
  type Hooks,
  journalMode,
  type Scene,
  SETTINGS_TABS,
  switchSpace,
  typeNewPageTitle,
} from './app'
import { seedShowcase } from './seed'

/** What a view shows with nothing in it, while it loads and when it fails. */
export async function states({ page, layout, shot }: Scene): Promise<void> {
  await shot('empty-journal', () => switchSpace(page, layout, 'Work'))
  await shot('empty-pages', () => navigateToView(page, 'Pages'))
  await shot('empty-tags', () => navigateToView(page, 'Tags'))
  await shot('empty-trash', () => navigateToView(page, 'Trash'))
  await shot('empty-templates', () => navigateToView(page, 'Templates'))
  await shot('empty-query', () => navigateToView(page, 'Advanced query'))
  await shot('empty-graph', () => navigateToView(page, 'Graph'))
  await shot('empty-agenda', () => journalMode(page, layout, 'Agenda'))
  await shot('search-no-results', async () => {
    await navigateToView(page, 'Search')
    const search = page.getByRole('combobox', { name: 'Search blocks' })
    await search.fill('zzqqxx')
    await search.press('Enter')
  })
  await shot('new-empty-page', async () => {
    await typeNewPageTitle(page, layout, 'Blank page')
    await page.keyboard.press('Enter')
  })
  await dismiss(page, layout)
  await shot('loading-pages', async () => {
    await switchSpace(page, layout, 'Personal')
    await navigateToView(page, 'Journal')
    await page.evaluate(() => (window as unknown as Hooks).__setMockLatency(5000))
    await navigateToView(page, 'Pages')
  })
  await shot('error-tags', async () => {
    await page.evaluate(() => {
      const hooks = window as unknown as Hooks
      hooks.__setMockLatency(0)
      hooks.__injectMockError('list_all_tags_in_space', 'database is locked')
    })
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
    await navigateToView(page, 'Tags')
    await expect(page.getByText("Couldn't load your tags").first()).toBeVisible()
  })
}

/** Loading, failing, syncing: what the app shows when something happens to it. */
export async function events({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  // First: once Pages has loaded, its cache answers in place of the command.
  await shot('crash', async () => {
    await answerWith(page, 'list_pages_with_metadata', {
      items: [null],
      next_cursor: null,
      has_more: false,
      total_count: 1,
    })
    await navigateToView(page, 'Pages')
    await expect(page.getByText('encountered an error')).toBeVisible()
  })
  await shot('storage-banner', async () => {
    await navigateToView(page, 'Journal')
    await page.evaluate(() => {
      for (const detail of ['storage_full', 'storage_corrupt'])
        window.dispatchEvent(new CustomEvent('agaric:storageFailure', { detail }))
    })
  })
  await shot('sync-quarantine', async () => {
    for (const _ of ['full', 'corrupt'])
      await page.getByRole('button', { name: 'Dismiss', exact: true }).first().click()
    await page.evaluate((spaceId) => {
      const { __addMockQuarantinedSlot: add } = window as unknown as Hooks
      add({
        space_id: spaceId,
        byte_len: 2048,
        last_reason: 'replay failed: truncated blob',
        first_seen_at_ms: Date.now() - 2 * 60 * 60 * 1000,
      })
    }, SEED_IDS.SPACE_PERSONAL)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, SETTINGS_TABS.sync)
  })
  await shot('syncing', async () => {
    await pairOnePeer(page)
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, SETTINGS_TABS.sync)
    await keepSyncChannels(page)
    await page
      .locator('.device-peer-item')
      .getByRole('button', { name: /Sync now/ })
      .click()
    await expect.poll(() => syncChannelCount(page)).toBe(1)
    await streamSyncProgress(page, {
      kind: 'files',
      phase: 'receiving',
      remote_device_id: 'device-b',
      files_done: 1,
      files_total: 2,
      bytes_done: 1_048_576,
      bytes_total: 2_097_152,
    })
  })
  await shot('sync-failed', async () => {
    await emitMockEvent(page, 'sync:error', {
      type: 'error',
      message: 'Connection timed out',
      remote_device_id: 'device-b',
    })
    // The session's own channel ends after the event, as the backend ends it.
    await streamSyncProgress(page, {
      kind: 'sync',
      state: 'error',
      remote_device_id: 'device-b',
      ops_received: 0,
      ops_sent: 0,
    })
    await page.locator('.sync-panel-error').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  })
  if (layout === 'desktop') {
    await shot('agents-activity', async () => {
      await openSettingsTab(page, SETTINGS_TABS.agent)
      for (const [i, summary] of ['Appended a block to', 'Updated a block in'].entries()) {
        await emitMockEvent(page, 'mcp:activity', {
          toolName: i === 0 ? 'append_block' : 'update_block_content',
          summary: `${summary} "Projects"`,
          timestamp: new Date().toISOString(),
          actorKind: 'agent',
          agentName: 'Planner',
          result: { kind: 'ok' },
          sessionId: 'tour',
          opRef: { device_id: 'device-a', seq: i + 1 },
        })
      }
    })
  }
  await shot('loading-page', async () => {
    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-work').click()
    await page.evaluate(() => (window as unknown as Hooks).__setMockLatency(5000))
    await page.getByRole('main').getByRole('link').first().click()
  })
  await shot('offline', async () => {
    await page.evaluate(() => (window as unknown as Hooks).__setMockLatency(0))
    await navigateToView(page, 'Journal')
    await page.context().setOffline(true)
    if (layout === 'phone') await openMobileSidebar(page)
  })
}

/** Have the backend answer the next `cmd` with `value`, for what the mock cannot say. */
export async function answerWith(page: Page, cmd: string, value: unknown): Promise<void> {
  await page.evaluate(
    ([name, answer]) => {
      type Invoke = (c: string, ...rest: unknown[]) => Promise<unknown>
      const { __TAURI_INTERNALS__: internals } = window as unknown as {
        __TAURI_INTERNALS__: { invoke: Invoke }
      }
      const { invoke } = internals
      internals.invoke = (c, ...rest) => {
        if (c !== name) return invoke(c, ...rest)
        internals.invoke = invoke
        return Promise.resolve(answer)
      }
    },
    [cmd, value] as const,
  )
}

/** Makes reading the spaces hang or fail; the app starts with it. */
function breakSpaces(how: 'hang' | 'fail'): void {
  type Invoke = (cmd: string, ...rest: unknown[]) => Promise<unknown>
  let internals: Record<string, unknown> | undefined
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    // Before the mock installs `invoke`, so the first call is caught too.
    set(value: Record<string, unknown>) {
      internals = value
      let wrapped: Invoke | undefined
      Object.defineProperty(value, 'invoke', {
        configurable: true,
        get: () => wrapped,
        set: (invoke: Invoke) => {
          wrapped = (cmd, ...rest) => {
            if (cmd !== 'list_spaces') return invoke(cmd, ...rest)
            return how === 'hang'
              ? new Promise(() => undefined)
              : Promise.reject({ kind: 'database', message: 'database is locked' })
          }
        },
      })
    },
  })
}

/** The app before it is up, and when it does not come up. */
export async function boot({ page, shot }: Scene): Promise<void> {
  await shot('boot-loading', async () => {
    await page.addInitScript(breakSpaces, 'hang' as const)
    await page.goto('/')
    await expect(page.locator('#root > *').first()).toBeVisible()
  })
  await shot('boot-error', async () => {
    await page.addInitScript(breakSpaces, 'fail' as const)
    await page.goto('/')
    await expect(
      page.getByRole('alert').filter({ hasText: "Agaric couldn't open your notes" }),
    ).toBeVisible()
  })
}

export async function firstRun({ page, layout, shot }: Scene): Promise<void> {
  await shot('welcome', () =>
    expect(page.getByRole('button', { name: 'Start writing' })).toBeVisible(),
  )
  await shot('example-page', async () => {
    await page.getByRole('button', { name: /^Look around an example page/ }).click()
    await expect(page.getByTestId('block-static')).toHaveCount(10)
  })
  if (layout === 'desktop') return
  await shot('coach-mark', async () => {
    // Leaving the first line written explains the gestures. No key is pressed: a phone has none.
    await page.reload()
    const line = await focusBlock(page, 0)
    await page.keyboard.insertText('Buy milk')
    await line.blur()
    await expect(page.getByRole('dialog', { name: 'Two gestures worth knowing' })).toBeVisible()
  })
}
