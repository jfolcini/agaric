import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { searchSettings, SETTINGS_INDEX, SETTINGS_TAB_LABEL_KEYS } from '@/lib/settings-index'

const found = (query: string) => searchSettings(query).map((entry) => entry.labelKey)

describe('searchSettings', () => {
  afterEach(() => setLocale('en'))

  it.each([
    ['en', 'dark', 'font', 'backup'],
    ['de', 'dunkel', 'Schrift', 'Sicherung'],
    ['es', 'oscuro', 'fuente', 'copia de seguridad'],
    ['fr', 'sombre', 'police', 'sauvegarde'],
    ['pt', 'escuro', 'fonte', 'backup'],
  ] as const)(
    'everyday words find only their settings in %s',
    async (locale, dark, font, backup) => {
      await setLocale(locale)
      expect(found(dark)).toEqual(['settings.themeLabel'])
      expect(new Set(found(font))).toEqual(
        new Set(['settings.fontSizeLabel', 'settings.noteFontLabel', 'settings.codeFontLabel']),
      )
      expect(found(backup)).toEqual(['data.snapshotLabel'])
    },
  )

  it.each([
    ['en', 'restore', 'data.snapshotLabel'],
    ['en', 'startup', 'settings.autostart.label'],
    ['de', 'Dunkelmodus', 'settings.themeLabel'],
    ['de', 'dunkles Design', 'settings.themeLabel'],
    ['de', 'Schriftart', 'settings.fontSizeLabel'],
    ['en', 'serif', 'settings.noteFontLabel'],
    ['en', 'monospace', 'settings.codeFontLabel'],
    ['de', 'Update', 'help.updateTitle'],
    ['de', 'Wochenbeginn', 'settings.weekStartLabel'],
  ] as const)('in %s, "%s" finds %s', async (locale, query, labelKey) => {
    await setLocale(locale)
    expect(found(query)).toContain(labelKey)
  })

  it('needs every typed word, from the name or the everyday words, whatever its case', () => {
    expect(found('FONT size')).toEqual(['settings.fontSizeLabel'])
    expect(found('font daily')).toEqual([])
  })

  it('lists the settings named so before those only an everyday word finds', () => {
    expect(found('mode')).toEqual([
      'settings.debugMode.label',
      'settings.themeLabel',
      'settings.editor.editModeLabel',
    ])
    expect(found('zoom')).toEqual(['settings.zoomLabel', 'settings.fontSizeLabel'])
  })

  it.each([
    ['background', 'settings.themeLabel'],
    ['property', 'settings.tabProperties'],
    ['password', 'settings.tabIntegrations'],
    ['reset', 'settings.tabKeyboard'],
    ['defaults', 'settings.tabKeyboard'],
    ['cloud', 'settings.tabSync'],
    ['offline', 'settings.tabSync'],
    ['storage', 'data.snapshotLabel'],
    ['tray', 'settings.keepRunning.label'],
    ['quit', 'settings.keepRunning.label'],
    ['reduce motion', 'settings.motionLabel'],
    ['accessibility', 'settings.motionLabel'],
    ['accessibility', 'settings.fontSizeLabel'],
  ])('finds by the everyday word “%s” the setting %s', (word, labelKey) => {
    expect(found(word)).toContain(labelKey)
  })

  it('finds each section by its name', () => {
    for (const [tab, labelKey] of Object.entries(SETTINGS_TAB_LABEL_KEYS)) {
      expect(searchSettings(i18n.t(labelKey))).toContainEqual(
        expect.objectContaining({ tab, labelKey }),
      )
    }
  })

  it('matches the beginning of a word only', async () => {
    await setLocale('de')
    // Not "Schnellerfassung".
    expect(found('hell')).toEqual(['settings.themeLabel'])
    expect(found('erfassung')).toEqual([])
  })

  it('finds nothing for text without a letter or digit', () => {
    expect(found('&')).toEqual([])
  })

  it('has a text for every key', () => {
    const keys = SETTINGS_INDEX.flatMap(({ labelKey, keywordsKey }) => [labelKey, keywordsKey])
    expect(keys.filter((key) => key !== undefined && !i18n.exists(key))).toEqual([])
  })
  it.each(['en', 'de', 'es', 'fr', 'pt'] as const)(
    'gives no two settings of a section the same name in %s',
    async (locale) => {
      await setLocale(locale)
      const names = SETTINGS_INDEX.map(({ tab, labelKey }) => `${tab}: ${i18n.t(labelKey)}`)
      expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([])
    },
  )
})
