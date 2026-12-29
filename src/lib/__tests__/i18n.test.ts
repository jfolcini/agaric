/**
 * Tests for src/lib/i18n.ts — translation configuration and string definitions.
 *
 * Covers: key existence, interpolation, fallback behaviour,
 *         key uniqueness, and value type safety.
 */

import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '@/lib/i18n'
// Import every namespace individually so we can detect cross-namespace
// key collisions that object spread silently overwrites.
import { agenda } from '@/lib/i18n/agenda'
import { announce } from '@/lib/i18n/announce'
import { block } from '@/lib/i18n/block'
import { boot } from '@/lib/i18n/boot'
import { canvas } from '@/lib/i18n/canvas'
import { common } from '@/lib/i18n/common'
import { contextMenu } from '@/lib/i18n/context-menu'
import { data } from '@/lib/i18n/data'
import { editor } from '@/lib/i18n/editor'
import { embed } from '@/lib/i18n/embed'
import { errors } from '@/lib/i18n/errors'
import { graph } from '@/lib/i18n/graph'
import { history } from '@/lib/i18n/history'
import { integrity } from '@/lib/i18n/integrity'
import { journal } from '@/lib/i18n/journal'
import { resolveLocale } from '@/lib/i18n/locales'
import { pageBrowser } from '@/lib/i18n/page-browser'
import { pageHeader } from '@/lib/i18n/page-header'
import { pageProperty } from '@/lib/i18n/page-property'
import { pageSource } from '@/lib/i18n/page-source'
import { pages } from '@/lib/i18n/pages'
import { palette } from '@/lib/i18n/palette'
import { properties } from '@/lib/i18n/properties'
import { references } from '@/lib/i18n/references'
import { search } from '@/lib/i18n/search'
import { settings } from '@/lib/i18n/settings'
import { shortcuts } from '@/lib/i18n/shortcuts'
import { sidebar } from '@/lib/i18n/sidebar'
import { space } from '@/lib/i18n/space'
import { sync } from '@/lib/i18n/sync'
import { tabs } from '@/lib/i18n/tabs'
import { tags } from '@/lib/i18n/tags'
import { templates } from '@/lib/i18n/templates'
import { toolbar } from '@/lib/i18n/toolbar'
import { PREFERENCES, readPreference } from '@/lib/preferences'
import { TURN_INTO_OPTIONS, turnIntoTypeKey } from '@/lib/slash-commands'

// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * Catalog key convention: `namespace.name`, optionally suffixed with one
 * CLDR plural category. Every other locale may carry only keys English has
 * (`src/lib/i18n/__tests__/locale-catalogs.test.ts`), so this binds them too.
 */
const KEY_CONVENTION_RE = /^[a-zA-Z]+(\.[a-zA-Z0-9]+)+(_zero|_one|_two|_few|_many|_other)?$/

/** Return the flat translation object for the English locale. */
function getTranslations(): Record<string, string> {
  return i18n.getResourceBundle('en', 'translation') as Record<string, string>
}

// ── Initialisation ───────────────────────────────────────────────────────

describe('i18n initialisation', () => {
  it('is initialised and ready', () => {
    expect(i18n.isInitialized).toBe(true)
  })

  // This used to read `expect(i18n.language).toBe('en')`, which
  // pinned the app to one locale rather than pinning anything worth
  // pinning. What must stay true now that a language preference exists is
  // narrower and stronger: `en` is ALWAYS loaded (it is `fallbackLng`, and
  // a fallback that has to be fetched is one that can fail), and the boot
  // language is whatever the stored preference resolves to. Under vitest no
  // preference is stored and `src/main.tsx` never runs, so that resolves to
  // `en` here.
  it('always has the English bundle loaded, and boots at the resolved locale', () => {
    expect(i18n.hasResourceBundle('en', 'translation')).toBe(true)
    expect(i18n.language).toBe(resolveLocale(readPreference(PREFERENCES.language)))
  })

  it('has a non-empty translation bundle', () => {
    const translations = getTranslations()
    expect(Object.keys(translations).length).toBeGreaterThan(0)
  })
})

// `document.documentElement.lang` used to be a static `lang="en"`
// baked into `index.html`; nothing in `src/` ever wrote it. This pins the
// TRACKING behaviour: the attribute follows whatever `i18n.language`
// resolves to across a `changeLanguage` round trip, for ANY tag, whether or
// not a catalog for it happens to be loaded. That is deliberately stronger
// than asserting the two shipped locales — assistive tech cares about the
// tag, not about whether the UI strings arrived.
describe('document.documentElement.lang tracking (#4555)', () => {
  afterEach(async () => {
    // i18next is a shared singleton across this whole test file — restore
    // English so no later test observes a changed language.
    await i18n.changeLanguage('en')
  })

  it('matches the initial language on load', () => {
    expect(document.documentElement.lang).toBe(i18n.language)
  })

  it('updates document.documentElement.lang after changeLanguage, tracking i18n.language exactly', async () => {
    await i18n.changeLanguage('es')
    expect(i18n.language).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    expect(document.documentElement.lang).toBe(i18n.language)

    await i18n.changeLanguage('en')
    expect(document.documentElement.lang).toBe('en')
    expect(document.documentElement.lang).toBe(i18n.language)
  })
})

// ── Key existence — critical namespaces ──────────────────────────────────

describe('key existence', () => {
  const criticalKeys = [
    // Sidebar
    'sidebar.pages',
    'sidebar.journal',
    'sidebar.newPage',
    'sidebar.sync',
    'sidebar.search',
    'sidebar.toggleSidebar',

    // Empty states
    'empty.noBlocks',
    'empty.noPages',

    // Actions
    'action.addBlock',
    'action.save',
    'action.cancel',
    'action.delete',
    'action.undo',
    'action.redo',

    // Journal
    'journal.today',
    'journal.noBlocks',
    'journal.addFirstBlock',

    // Toolbar
    'toolbar.bold',
    'toolbar.italic',
    'toolbar.code',
    'toolbar.link',

    // Context menu
    'contextMenu.delete',
    'contextMenu.indent',
    'contextMenu.moveUp',
    'contextMenu.moveDown',

    // Block
    'block.reorder',
    'block.delete',
    'block.taskState.todo',
    'block.dueDate',
    'block.scheduledDate',

    // Errors
    'error.generic',
    'error.loadFailed',
    'error.saveFailed',

    // Slash commands
    'slash.repeatSet',
    'slash.noTemplates',

    // References
    'references.incomingLinks',
    'references.loadMore',

    // Incoming mentions
    'unlinkedRefs.panelLabel',
    'unlinkedRefs.linkIt',

    // Done Panel
    'donePanel.title',
    'donePanel.completedItems',

    // Agenda
    'agenda.loadingTasks',
    'agenda.noTasks',
    'agenda.overdue',
    'agenda.today',

    // Agenda Filter
    'agendaFilter.status',

    // History
    'history.title',

    // Undo
    'undo.batchUnavailable',

    // Page Header
    'pageHeader.pageTitle',
    'nav.back',
    'nav.forward',
    'pageHeader.deletePage',

    // Page Browser
    'pageBrowser.newPage',
    'pageBrowser.noPages',
    'pageBrowser.searchPlaceholder',

    // Editor
    'editor.emptyBlockPlaceholder',

    // Property
    'property.drawerTitle',
    'property.addProperty',
    'property.booleanToggle',

    // Page property
    'pageProperty.booleanType',

    // Properties view
    'propertiesView.create',

    // Tags
    'tags.loadFailed',

    // Shortcuts
    'shortcuts.title',

    // Status / peer address
    'status.peerAddress',
    'status.importTitle',
  ]

  it.each(criticalKeys)('t("%s") returns a non-empty string', (key) => {
    const value = i18n.t(key)
    expect(value).not.toBe(key) // not the raw key (i.e. it was found)
    expect(typeof value).toBe('string')
    expect(value.length).toBeGreaterThan(0)
  })

  // The "Turn into" submenu rendered raw key strings
  // (contextMenu.turnInto / contextMenu.turnIntoType.*) because the keys were
  // never defined. Drive the assertion off TURN_INTO_OPTIONS so any new
  // turn-into target must ship its label key too.
  it('contextMenu.turnInto resolves (not the raw key)', () => {
    expect(i18n.t('contextMenu.turnInto')).not.toBe('contextMenu.turnInto')
  })

  it.each(TURN_INTO_OPTIONS.map((o) => o.blockType))(
    'turn-into label key for "%s" resolves to a real label',
    (blockType) => {
      const key = turnIntoTypeKey(blockType)
      const value = i18n.t(key)
      expect(value).not.toBe(key)
      expect(value.length).toBeGreaterThan(0)
    },
  )

  it('covers every top-level namespace in the translation bundle', () => {
    const translations = getTranslations()
    const namespaces = new Set(Object.keys(translations).map((k) => k.split('.')[0]))

    const expectedNamespaces = [
      'sidebar',
      'empty',
      'action',
      'journal',
      'toolbar',
      'contextMenu',
      'block',
      'error',
      'slash',
      'references',
      'unlinkedRefs',
      'donePanel',
      'agenda',
      'agendaFilter',
      'history',
      'pageHeader',
      'pageBrowser',
      'duePanel',
      'search',
      'editor',
      'property',
      'propertiesView',
      'tags',
      'shortcuts',
      'status',
    ]

    for (const ns of expectedNamespaces) {
      expect(namespaces).toContain(ns)
    }
  })
})

// ── Interpolation ────────────────────────────────────────────────────────

describe('interpolation', () => {
  it('interpolates {{date}} in journal.noBlocks', () => {
    const result = i18n.t('journal.noBlocks', { date: '2025-06-15' })
    expect(result).toBe('Nothing written on 2025-06-15.')
    expect(result).not.toContain('{{')
  })

  it('interpolates {{count}} in agenda.resultCount', () => {
    const result = i18n.t('agenda.resultCount', { count: 10 })
    expect(result).toBe('10 results')
  })

  it('interpolates {{value}} in slash.repeatSet', () => {
    const result = i18n.t('slash.repeatSet', { value: '+1w' })
    expect(result).toBe('Set repeat to +1w')
  })

  it('interpolates {{value}} in slash.effortSet', () => {
    const result = i18n.t('slash.effortSet', { value: '2h' })
    expect(result).toBe('Set effort to 2h')
  })

  it('interpolates {{state}} in the task checkbox tooltip', () => {
    expect(i18n.t('block.taskReopenTip', { state: 'DONE' })).toBe('DONE. Click to open again')
  })

  it('interpolates {{level}} in block.priorityCycle', () => {
    const result = i18n.t('block.priorityCycle', { level: 1 })
    expect(result).toBe('Priority 1. Click to cycle.')
  })

  it('interpolates {{date}} in block.dueDate', () => {
    const result = i18n.t('block.dueDate', { date: 'tomorrow' })
    expect(result).toBe('Due tomorrow')
  })

  it('interpolates {{title}} in references.backlinksFrom', () => {
    const result = i18n.t('references.backlinksFrom', { title: 'My Page' })
    expect(result).toBe('Links from My Page')
  })

  it('interpolates {{error}} in pageBrowser.createFailed', () => {
    const result = i18n.t('pageBrowser.createFailed', { error: 'duplicate name' })
    expect(result).toBe("Couldn't create the page: duplicate name")
  })

  it('interpolates {{alias}} in pageHeader.removeAlias', () => {
    const result = i18n.t('pageHeader.removeAlias', { alias: 'my-alias' })
    expect(result).toBe('Remove alias my-alias')
  })

  it('interpolates {{name}} in pageHeader.createTag', () => {
    const result = i18n.t('pageHeader.createTag', { name: 'urgent' })
    expect(result).toBe('Create "urgent"')
  })

  it('interpolates {{label}} in agendaFilter.optionsLabel', () => {
    const result = i18n.t('agendaFilter.optionsLabel', { label: 'Priority' })
    expect(result).toBe('Priority options')
  })

  it('interpolates {{count}} in agendaFilter.filtersApplied', () => {
    const result = i18n.t('agendaFilter.filtersApplied', { count: 3 })
    expect(result).toBe('3 filters applied')
  })

  it('interpolates {{title}} in search.parentPage', () => {
    const result = i18n.t('search.parentPage', { title: 'Projects' })
    expect(result).toBe('in: Projects')
  })
})

// ── Fallback behaviour ───────────────────────────────────────────────────

describe('fallback behaviour', () => {
  it('returns the key itself for a completely missing key', () => {
    const missing = 'this.key.does.not.exist'
    expect(i18n.t(missing)).toBe(missing)
  })

  it('returns the key for a missing namespace prefix', () => {
    const missing = 'nonexistent.foo'
    expect(i18n.t(missing)).toBe(missing)
  })

  it('returns the key for a partial key that does not match', () => {
    const missing = 'sidebar.thisDoesNotExist'
    expect(i18n.t(missing)).toBe(missing)
  })

  it('does not crash on an empty key', () => {
    expect(() => i18n.t('')).not.toThrow()
  })
})

// ── No duplicate keys ────────────────────────────────────────────────────

describe('no duplicate keys', () => {
  it('has unique keys (no overwrites in the flat translation object)', () => {
    const translations = getTranslations()
    const keys = Object.keys(translations)
    const uniqueKeys = new Set(keys)
    // If a key appeared twice in the source literal the second would overwrite
    // the first and the Set size would still match — so the real check is that
    // the number of keys is what we expect (at least as many as the known namespaces).
    expect(keys.length).toBe(uniqueKeys.size)
    // Sanity: we have a substantial number of keys
    expect(keys.length).toBeGreaterThan(200)
  })

  it('has no cross-namespace key collisions (spread-merge integrity)', () => {
    const namespaces = [
      common,
      announce,
      boot,
      contextMenu,
      data,
      integrity,
      search,
      sidebar,
      space,
      tabs,
      errors,
      toolbar,
      block,
      agenda,
      editor,
      pages,
      canvas,
      journal,
      pageBrowser,
      pageHeader,
      pageProperty,
      pageSource,
      templates,
      properties,
      references,
      embed,
      graph,
      palette,
      tags,
      history,
      sync,
      shortcuts,
      settings,
    ]
    const individualKeyCount = namespaces.reduce((sum, ns) => sum + Object.keys(ns).length, 0)
    const mergedKeyCount = Object.keys(getTranslations()).length
    // If any two namespaces share a key, the spread-merge silently overwrites
    // and the merged count will be smaller than the sum of individual counts.
    expect(mergedKeyCount).toBe(individualKeyCount)
  })

  // The suffix group used to be `(_one|_other)?`, the two CLDR
  // plural categories English can produce. Spanish resolves through
  // `Intl.PluralRules` too and its categories are ['many','one','other'],
  // so a legal `es` key would have failed a rule that was really "English
  // has two plural forms" wearing a naming convention's clothes. Widened to
  // the full CLDR category set, which is the actual convention.
  it('every key follows the namespace.name convention', () => {
    const translations = getTranslations()
    for (const key of Object.keys(translations)) {
      expect(key).toMatch(KEY_CONVENTION_RE)
    }
  })
})

// ── All values are strings (no undefined / null) ─────────────────────────

describe('all values are strings', () => {
  it('every translation value is a non-empty string', () => {
    const translations = getTranslations()
    for (const [key, value] of Object.entries(translations)) {
      expect(value, `key "${key}" should be a string`).not.toBeNull()
      expect(value, `key "${key}" should be a string`).not.toBeUndefined()
      expect(typeof value, `key "${key}" should be a string`).toBe('string')
      expect((value as string).length, `key "${key}" should be non-empty`).toBeGreaterThan(0)
    }
  })

  it('no value contains only whitespace', () => {
    const translations = getTranslations()
    for (const [key, value] of Object.entries(translations)) {
      expect((value as string).trim().length, `key "${key}" should not be blank`).toBeGreaterThan(0)
    }
  })
})
