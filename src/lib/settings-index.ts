/**
 * What the search field of Settings finds: every section, and every
 * `SettingRow` in one. `SettingsView.search-index.test.tsx` renders each section
 * and compares its rows with this list.
 */

import { foldForSearch } from '@/lib/fold-for-search'
import { t } from '@/lib/i18n'
import type { SettingsTab } from '@/types/settings-tab'

export const SETTINGS_TAB_LABEL_KEYS: Record<SettingsTab, string> = {
  general: 'settings.tabGeneral',
  appearance: 'settings.tabAppearance',
  editor: 'settings.tabEditor',
  keyboard: 'settings.tabKeyboard',
  notifications: 'settings.tabNotifications',
  spaces: 'settings.tabSpaces',
  properties: 'settings.tabProperties',
  agent: 'settings.tabAgentAccess',
  integrations: 'settings.tabIntegrations',
  sync: 'settings.tabSync',
  data: 'settings.tabData',
  help: 'settings.tabHelp',
  status: 'settings.tabStatus',
}

export interface SettingEntry {
  readonly tab: SettingsTab
  /** The row's label, or the section's own name for the section itself. */
  readonly labelKey: string
  /** Everyday words that find it, separated by spaces. Never shown. */
  readonly keywordsKey?: string
  /** A phone or tablet has no such row. */
  readonly desktopOnly?: true
  /** A row that has another name where no keyboard has shown itself (`useKeyboardHints`). */
  readonly keyboardHints?: boolean
}

export const SETTINGS_INDEX: readonly SettingEntry[] = [
  { tab: 'general', labelKey: 'settings.tabGeneral' },
  {
    tab: 'general',
    labelKey: 'settings.languageLabel',
    keywordsKey: 'settings.search.language',
  },
  {
    tab: 'general',
    labelKey: 'settings.startupViewLabel',
    keywordsKey: 'settings.search.startup',
  },
  {
    tab: 'general',
    labelKey: 'settings.weekStartLabel',
    keywordsKey: 'settings.search.weekStart',
  },
  { tab: 'general', labelKey: 'settings.journalDateFormatLabel' },
  { tab: 'general', labelKey: 'settings.streamHideEmptyDaysLabel' },
  { tab: 'general', labelKey: 'settings.streamDayHeadersLabel' },
  { tab: 'general', labelKey: 'settings.journalTemplateLabel' },
  { tab: 'general', labelKey: 'settings.templatesLabel' },
  {
    tab: 'general',
    labelKey: 'settings.autostart.label',
    keywordsKey: 'settings.search.startup',
    desktopOnly: true,
  },
  { tab: 'general', labelKey: 'settings.keepRunning.label', desktopOnly: true },

  { tab: 'appearance', labelKey: 'settings.tabAppearance' },
  { tab: 'appearance', labelKey: 'settings.themeLabel', keywordsKey: 'settings.search.theme' },
  {
    tab: 'appearance',
    labelKey: 'settings.fontSizeLabel',
    keywordsKey: 'settings.search.fontSize',
  },
  {
    tab: 'appearance',
    labelKey: 'settings.noteFontLabel',
    keywordsKey: 'settings.search.noteFont',
  },
  {
    tab: 'appearance',
    labelKey: 'settings.zoomLabel',
    keywordsKey: 'settings.search.zoom',
    desktopOnly: true,
  },
  { tab: 'appearance', labelKey: 'settings.motionLabel', keywordsKey: 'settings.search.motion' },
  {
    tab: 'appearance',
    labelKey: 'settings.tooltipDelayLabel',
    keywordsKey: 'settings.search.tooltipDelay',
  },
  {
    tab: 'appearance',
    labelKey: 'settings.customCssLabel',
    keywordsKey: 'settings.search.customCss',
  },

  { tab: 'editor', labelKey: 'settings.tabEditor' },
  {
    tab: 'editor',
    labelKey: 'settings.editor.editModeLabel',
    keywordsKey: 'settings.search.editMode',
  },
  {
    tab: 'editor',
    labelKey: 'settings.editor.emojiPickerLabel',
  },
  {
    tab: 'editor',
    labelKey: 'settings.editor.tabIndentLabel',
  },
  {
    tab: 'editor',
    labelKey: 'settings.editor.revealMarkdownLabel',
    keywordsKey: 'settings.search.revealMarkdown',
  },
  {
    tab: 'editor',
    labelKey: 'settings.editor.externalImageLabel',
    keywordsKey: 'settings.search.externalImage',
  },
  {
    tab: 'editor',
    labelKey: 'settings.editor.linkPreviewLabel',
  },

  { tab: 'keyboard', labelKey: 'settings.tabKeyboard', keywordsKey: 'settings.search.keyboard' },
  {
    tab: 'keyboard',
    labelKey: 'settings.quickCapture.label',
    keywordsKey: 'settings.search.keyboard',
    desktopOnly: true,
  },

  {
    tab: 'notifications',
    labelKey: 'settings.tabNotifications',
    keywordsKey: 'settings.search.notifications',
  },
  {
    tab: 'notifications',
    labelKey: 'notifications.enableLabel',
    keywordsKey: 'settings.search.notifications',
  },
  {
    tab: 'notifications',
    labelKey: 'notifications.reminderTimeLabel',
    keywordsKey: 'settings.search.notifications',
  },

  { tab: 'spaces', labelKey: 'settings.tabSpaces', keywordsKey: 'settings.search.spaces' },
  {
    tab: 'spaces',
    labelKey: 'settings.spaces.openOnLaunchLabel',
    keywordsKey: 'settings.search.startup',
  },

  {
    tab: 'properties',
    labelKey: 'settings.tabProperties',
    keywordsKey: 'settings.search.properties',
  },

  { tab: 'agent', labelKey: 'settings.tabAgentAccess', keywordsKey: 'settings.search.agent' },

  {
    tab: 'integrations',
    labelKey: 'settings.tabIntegrations',
    keywordsKey: 'settings.search.integrations',
  },

  { tab: 'sync', labelKey: 'settings.tabSync', keywordsKey: 'settings.search.sync' },
  {
    tab: 'sync',
    labelKey: 'device.internetRelayLabel',
    keywordsKey: 'settings.search.internetRelay',
  },
  {
    tab: 'sync',
    labelKey: 'device.localAddressLabel',
    keywordsKey: 'settings.search.localAddress',
  },
  { tab: 'sync', labelKey: 'device.localDeviceIdLabel' },

  { tab: 'data', labelKey: 'settings.tabData' },
  { tab: 'data', labelKey: 'data.importFilesLabel', keywordsKey: 'settings.search.import' },
  { tab: 'data', labelKey: 'data.importFolderLabel', keywordsKey: 'settings.search.import' },
  { tab: 'data', labelKey: 'data.importObsidianLabel', keywordsKey: 'settings.search.import' },
  { tab: 'data', labelKey: 'data.importEnexLabel', keywordsKey: 'settings.search.import' },
  { tab: 'data', labelKey: 'data.importJexLabel', keywordsKey: 'settings.search.import' },
  { tab: 'data', labelKey: 'data.importBibliographyLabel', keywordsKey: 'settings.search.import' },
  {
    tab: 'data',
    labelKey: 'data.exportCurrentSpaceLabel',
    keywordsKey: 'settings.search.export',
  },
  { tab: 'data', labelKey: 'data.exportAllSpacesLabel', keywordsKey: 'settings.search.export' },
  {
    tab: 'data',
    labelKey: 'data.mirrorFolderLabel',
    keywordsKey: 'settings.search.mirror',
    desktopOnly: true,
  },
  {
    tab: 'data',
    labelKey: 'data.mirrorAdoptLabel',
    keywordsKey: 'settings.search.mirror',
    desktopOnly: true,
  },
  {
    tab: 'data',
    labelKey: 'data.mirrorReadBackLabel',
    keywordsKey: 'settings.search.mirror',
    desktopOnly: true,
  },
  {
    tab: 'data',
    labelKey: 'data.mirrorAskMassChangeLabel',
    keywordsKey: 'settings.search.mirror',
    desktopOnly: true,
  },
  {
    tab: 'data',
    labelKey: 'data.mirrorCopyFilesLabel',
    keywordsKey: 'settings.search.mirror',
    desktopOnly: true,
  },
  { tab: 'data', labelKey: 'data.snapshotLabel', keywordsKey: 'settings.search.snapshot' },
  { tab: 'data', labelKey: 'settings.history.label', keywordsKey: 'settings.search.history' },

  { tab: 'help', labelKey: 'settings.tabHelp' },
  {
    tab: 'help',
    labelKey: 'help.referenceTitle',
    keywordsKey: 'settings.search.reference',
    keyboardHints: true,
  },
  {
    tab: 'help',
    labelKey: 'help.guideTitle',
    keywordsKey: 'settings.search.reference',
    keyboardHints: false,
  },
  { tab: 'help', labelKey: 'help.reportBugTitle', keywordsKey: 'settings.search.reportBug' },
  { tab: 'help', labelKey: 'settings.debugMode.label' },
  {
    tab: 'help',
    labelKey: 'settings.showWelcomeTour.title',
    keywordsKey: 'settings.search.welcomeTour',
  },
  { tab: 'help', labelKey: 'help.updateTitle', keywordsKey: 'settings.search.updates' },

  { tab: 'status', labelKey: 'settings.tabStatus', keywordsKey: 'settings.search.status' },
]

function wordsOf(text: string): string[] {
  return foldForSearch(text)
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((word) => word !== '')
}

/**
 * The entries in which every typed word begins a word, those found by their name
 * alone first. Beginnings only, or German "hell" would find "Schnellerfassung".
 */
export function searchSettings(query: string): SettingEntry[] {
  const typed = wordsOf(query)
  if (typed.length === 0) return []
  const holdsTyped = (text: string) => {
    const words = wordsOf(text)
    return typed.every((part) => words.some((word) => word.startsWith(part)))
  }
  const named = SETTINGS_INDEX.filter(({ labelKey }) => holdsTyped(t(labelKey)))
  const others = SETTINGS_INDEX.filter(
    (entry) =>
      entry.keywordsKey !== undefined &&
      !named.includes(entry) &&
      holdsTyped(`${t(entry.labelKey)} ${t(entry.keywordsKey)}`),
  )
  return [...named, ...others]
}
