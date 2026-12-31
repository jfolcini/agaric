/**
 * The language switch, end to end.
 *
 * The unit suites prove the pieces; this proves the one thing they cannot:
 * that each locale's catalog is really DELIVERABLE from a production build.
 * vitest resolves `@/lib/i18n/es` straight from source, so a chunk that a
 * real build emits but the runtime cannot fetch is green everywhere else
 * and red only here — verified by deleting `dist/assets/es-*.js` and
 * watching the Spanish tests below fail on the Spanish label never appearing.
 * (It does NOT pin the code-splitting itself: a static import would render
 * Spanish just as well. The chunk boundary is a bundle-size claim, and the
 * bundle-size gate is where it belongs.)
 *
 * Asserted through re-queried, durable effect: the strings on screen after
 * navigating away and back, plus `<html lang>` — never the call shape.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  ipc,
  navigateToDataSettings,
  navigateToView,
  test,
  waitForBoot,
} from './helpers'

/**
 * The labels this spec navigates by, per language: the option that picks it,
 * and the shell strings that prove its catalog rendered.
 */
const LABELS = {
  en: {
    option: 'English',
    settings: 'Settings',
    general: 'General',
    journal: 'Journal',
    language: 'Language',
    weekStart: 'Week starts on',
  },
  es: {
    option: 'Español',
    settings: 'Configuración',
    general: 'General',
    journal: 'Diario',
    language: 'Idioma',
    weekStart: 'La semana empieza el',
  },
  pt: {
    option: 'Português',
    settings: 'Configurações',
    general: 'Geral',
    journal: 'Diário',
    language: 'Idioma',
    weekStart: 'A semana começa em',
  },
  de: {
    option: 'Deutsch',
    settings: 'Einstellungen',
    general: 'Allgemein',
    journal: 'Journal',
    language: 'Sprache',
    weekStart: 'Woche beginnt am',
  },
  fr: {
    option: 'Français',
    settings: 'Paramètres',
    general: 'Général',
    journal: 'Journal',
    language: 'Langue',
    weekStart: 'Premier jour de la semaine',
  },
} as const

/** Open Settings → General, where the language control lives, from the shell. */
async function openGeneral(page: Page, labels: (typeof LABELS)[keyof typeof LABELS]) {
  await navigateToView(page, labels.settings)
  await page.getByRole('tab', { name: labels.general, exact: true }).click()
  await expect(page.locator('[data-testid="settings-panel-general"]')).toBeVisible()
}

async function pickLanguage(page: Page, current: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: current }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.describe('Language preference @settings @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('switching to Español translates the whole shell and survives a round trip', async ({
    page,
  }) => {
    await openGeneral(page, LABELS.en)

    // A browser set to English follows it, with `<html lang>` following
    // i18next rather than the build-time literal `index.html` hardcodes.
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await pickLanguage(page, LABELS.en.language, LABELS.es.option)

    // The lazily-imported catalog arrived and the tab re-rendered in Spanish —
    // no reload, no remount.
    await expect(page.getByRole('combobox', { name: LABELS.es.weekStart })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')

    // A translated option, shown in its trigger once picked.
    await pickLanguage(page, LABELS.es.weekStart, 'Domingo')
    await expect(page.getByRole('combobox', { name: LABELS.es.weekStart })).toHaveText('Domingo')

    // The sidebar (navigating by its Spanish label), the journal header and
    // the formatting toolbar of a focused block.
    await navigateToView(page, LABELS.es.journal)
    await expect(page.locator('[data-testid="settings-panel-general"]')).not.toBeVisible()
    await expect(page.getByRole('button', { name: 'Ir a hoy' })).toBeVisible()
    await focusBlock(page, 0)
    await expect(
      page.getByTestId('formatting-toolbar').getByRole('button', {
        name: 'Convertir en',
        exact: true,
      }),
    ).toBeVisible()

    // A dialog: the shortcuts sheet `?` opens.
    await page.keyboard.press('Escape')
    await page.locator('header').first().click()
    await page.keyboard.type('?')
    await expect(page.getByRole('heading', { name: 'Referencia rápida' })).toBeVisible()
    await page.keyboard.press('Escape')

    // Back to Settings: the preference is device-scoped localStorage, so it is
    // still Spanish on return.
    await openGeneral(page, LABELS.es)

    await expect(page.getByRole('combobox', { name: LABELS.es.language })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  })

  // Spanish has the full walk above; every other language gets the shell check.
  const others = (Object.keys(LABELS) as (keyof typeof LABELS)[]).filter(
    (tag) => tag !== 'en' && tag !== 'es',
  )
  for (const tag of others) {
    const labels = LABELS[tag]
    test(`switching to ${labels.option} renders the shell in it`, async ({ page }) => {
      await openGeneral(page, LABELS.en)
      await pickLanguage(page, LABELS.en.language, labels.option)

      await expect(page.getByRole('combobox', { name: labels.weekStart })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('lang', tag)

      await navigateToView(page, labels.journal)
      await expect(page.locator('[data-testid="settings-panel-general"]')).not.toBeVisible()
      await openGeneral(page, labels)
      await expect(page.getByRole('combobox', { name: labels.language })).toBeVisible()
    })
  }

  test('switching back to English restores the English labels', async ({ page }) => {
    await openGeneral(page, LABELS.en)
    await pickLanguage(page, LABELS.en.language, LABELS.es.option)
    await expect(page.getByRole('combobox', { name: LABELS.es.language })).toBeVisible()

    await pickLanguage(page, LABELS.es.language, LABELS.en.option)

    await expect(page.getByRole('combobox', { name: LABELS.en.language })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('System after Español follows the English browser, and is kept', async ({ page }) => {
    await openGeneral(page, LABELS.en)
    await pickLanguage(page, LABELS.en.language, LABELS.es.option)
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')

    await pickLanguage(page, LABELS.es.language, 'Sistema')

    const language = page.getByRole('combobox', { name: LABELS.en.language })
    await expect(language).toHaveText('System')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await navigateToView(page, LABELS.en.journal)
    await expect(page.getByRole('button', { name: 'Go to today' })).toBeVisible()
    await openGeneral(page, LABELS.en)
    await expect(language).toHaveText('System')
  })
})

test('in German, the lists, menus and dates of every day hold no English @settings @journal @pages @editor', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('agaric-language', 'de'))
  await page.goto('/')
  const sidebar = page.locator('[data-slot="sidebar"]:visible')
  await expect(sidebar.getByRole('button', { name: 'Seiten', exact: true })).toBeVisible()
  const { id: blockId } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'Reisepass verlängern',
    parentId: SEED_IDS.PAGE_GETTING_STARTED,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  await ipc(page, 'set_todo_state', { blockId, state: 'TODO' })

  // Agenda: the group of the tasks without a priority.
  await navigateToView(page, 'Agenda')
  await page.getByRole('button', { name: /^Ansicht/ }).click()
  await page.getByText('Priorität', { exact: true }).first().click()
  await page.keyboard.press('Escape')
  await expect(
    page.getByTestId('agenda-group-header').filter({ hasText: 'Keine Priorität' }),
  ).toBeVisible()

  // Pages, eleven months on: how long ago each one changed, the longest German age whole.
  await page.clock.setFixedTime(Date.now() + 340 * 24 * 60 * 60_000)
  await navigateToView(page, 'Seiten')
  const ages = page.locator('[data-metadata-relative]')
  await expect(ages.filter({ hasText: 'vor 11 Monaten' }).first()).toBeVisible()
  const cut = await ages.evaluateAll(
    (els) => els.filter((el) => el.scrollWidth > el.clientWidth || el.clientHeight > 20).length,
  )
  expect(cut).toBe(0)

  // A block's menu: the names of its keys, and the slash menu's name.
  await page
    .getByRole('row')
    .filter({ hasText: 'Getting Started' })
    .getByRole('button')
    .first()
    .click()
  const block = page.locator(`[data-block-id="${blockId}"]`)
  // Only a selected block's *Delete* names its keys.
  await block.getByTestId('block-static').click({ modifiers: ['ControlOrMeta'] })
  await block.getByTestId('block-static').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /^Löschen/ })).toHaveText('LöschenEntf/Rücktaste')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await focusBlock(page, 0)
  await page.keyboard.press('End')
  await page.keyboard.type(' /')
  await expect(page.getByTestId('suggestion-popup')).toHaveAccessibleName('Slash-Befehle')
  await page.keyboard.press('Escape')

  // History: a property by its name.
  await navigateToView(page, 'Papierkorb')
  await page.getByRole('button', { name: 'Bearbeitungsverlauf', exact: true }).click()
  await expect(page.getByText('Status → TODO')).toBeVisible()
})

for (const language of ['de', 'fr'])
  test(`the import buttons stay in their card on a tablet in ${language} @settings`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 780, height: 900 })
    await waitForBoot(page)
    await navigateToDataSettings(page)
    await page.evaluate((l) => localStorage.setItem('agaric-language', l), language)
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await expect(page.getByTestId('import-bib-button')).toBeVisible()

    const outside = await page
      .locator('[data-slot="setting-row"]')
      .evaluateAll((rows) =>
        rows.flatMap((row) =>
          [...row.querySelectorAll('button')]
            .filter(
              (el) => el.getBoundingClientRect().right > row.getBoundingClientRect().right + 0.5,
            )
            .map((el) => el.textContent),
        ),
      )
    expect(outside).toEqual([])
  })
