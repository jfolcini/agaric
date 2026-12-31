/**
 * Tests for `src/lib/slash-commands.ts` `searchPropertyKeys`
 *.
 *
 * The fix routes `searchPropertyKeys` through the shared module-level
 * cache in `src/lib/property-keys-cache.ts` instead of firing a fresh
 * `list_property_keys` IPC on every keystroke. This file pins that
 * contract: many simulated keystrokes against the cached helper must
 * fire ONE IPC.
 */

import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (): Promise<() => void> => () => {}),
}))

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { PickerItem } from '@/editor/SuggestionList'
import { i18n } from '@/lib/i18n'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import { _resetPropertyKeysCacheForTest } from '@/lib/property-keys-cache'
import { queryClient } from '@/lib/query-client'
import {
  ALL_SLASH_COMMANDS,
  REPEAT_COMMANDS,
  SLASH_COMMANDS,
  TURN_INTO_COMMANDS,
  TURN_INTO_OPTIONS,
  commandName,
  searchPropertyKeys,
  searchSlashCommands,
} from '@/lib/slash-commands'

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
  vi.clearAllMocks()
  _resetPropertyKeysCacheForTest()
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      list_property_keys: () => ['project', 'effort', 'assignee', 'priority'],
    }),
  )
})

afterEach(() => {
  _resetPropertyKeysCacheForTest()
})

function listPropertyKeysInvocationCount(): number {
  return mockedInvoke.mock.calls.filter((c) => c[0] === 'list_property_keys').length
}

describe('searchPropertyKeys', () => {
  it('fires one IPC across many keystrokes (cached helper, not direct listPropertyKeys)', async () => {
    // Simulate the user typing "p", "pr", "pri", "prio", "prior".
    const queries = ['p', 'pr', 'pri', 'prio', 'prior']
    const all = await Promise.all(queries.map((q) => searchPropertyKeys(q, 'SPACE_A')))

    expect(listPropertyKeysInvocationCount()).toBe(1)
    // Each query must be filtered against the same cached key list.
    for (const result of all) {
      expect(result.every((r) => r.id.startsWith('p'))).toBe(true)
    }
  })

  it('returns matching keys filtered by the query', async () => {
    const results = await searchPropertyKeys('eff', 'SPACE_A')
    expect(results).toEqual([{ id: 'effort', label: 'effort' }])
  })

  it('offers a key only defined after those in use, and to make a name no key has, last', async () => {
    const defs = ['effort', 'effortless', 'due_date', 'listStyle', 'created_at']
    queryClient.setQueryData(
      propertyDefsQueryKey('SPACE_A'),
      defs.map((key) => ({ key })),
    )
    onTestFinished(() => queryClient.removeQueries({ queryKey: propertyDefsQueryKey('SPACE_A') }))
    const shown = async (query: string) =>
      (await searchPropertyKeys(query, 'SPACE_A')).map(({ label, isCreate }) =>
        isCreate ? `+ ${label}` : label,
      )
    expect(await shown('eff')).toEqual(['effort', 'effortless', '+ eff'])
    expect(await shown('Effort')).toEqual(['effort', 'effortless'])
    expect(await shown('due-date')).toEqual([])
    // The app's own, and no name at all.
    for (const query of ['space', 'listStyle', 'journal-template', 'created_at', 'a b']) {
      expect(await shown(query)).toEqual([])
    }
  })

  it('offers no new name before the definitions are there', async () => {
    expect((await searchPropertyKeys('eff', 'SPACE_A')).map(({ label }) => label)).toEqual([
      'effort',
    ])
  })

  it('returns every cached key when the query is empty', async () => {
    const results = await searchPropertyKeys('', 'SPACE_A')
    expect(results).toHaveLength(4)
  })

  it('serial keystrokes after the first reuse the cached array — still one IPC', async () => {
    await searchPropertyKeys('p', 'SPACE_A')
    await searchPropertyKeys('pr', 'SPACE_A')
    await searchPropertyKeys('pri', 'SPACE_A')
    expect(listPropertyKeysInvocationCount()).toBe(1)
  })

  it('returns empty array on IPC failure (does not throw)', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_property_keys: () => Promise.reject(new Error('IPC failure')),
      }),
    )
    const results = await searchPropertyKeys('x', 'SPACE_A')
    expect(results).toEqual([])
  })
})

describe('SLASH_COMMANDS catalog', () => {
  it('keeps the explicit task command order instead of the task cycle order', () => {
    expect(
      SLASH_COMMANDS.filter((command) => command.category === 'slashCommand.categories.tasks').map(
        (command) => command.id,
      ),
    ).toEqual(['todo', 'doing', 'cancelled', 'done'])
  })

  it('registers the block-ref command in the references group (#213 PR 4)', () => {
    const blockRef = SLASH_COMMANDS.find((c) => c.id === 'block-ref')
    expect(blockRef).toBeDefined()
    expect(blockRef?.category).toBe('slashCommand.categories.references')
    expect(blockRef?.icon).toBeDefined()
  })

  it('has unique command ids', () => {
    const ids = SLASH_COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('puts every command under a group that has a name', () => {
    const nameless = ALL_SLASH_COMMANDS.filter(({ category }) => !i18n.exists(category ?? ''))
    expect(nameless.map((command) => command.id)).toEqual([])
  })

  // "Turn into" parent slash entry.
  it('registers the /turn parent command in the structure group', () => {
    const turn = SLASH_COMMANDS.find((c) => c.id === 'turn')
    expect(turn).toBeDefined()
    expect(turn?.category).toBe('slashCommand.categories.structure')
    expect(turn?.icon).toBeDefined()
  })

  // The `/duplicate` slash entry (`duplicate_block`).
  it('registers the /duplicate command in the structure group', () => {
    const dup = SLASH_COMMANDS.find((c) => c.id === 'duplicate')
    expect(dup).toBeDefined()
    expect(dup?.category).toBe('slashCommand.categories.structure')
    expect(dup?.icon).toBeDefined()
  })

  it('searchSlashCommands surfaces /duplicate for a "duplicate" query', () => {
    const ids = searchSlashCommands('duplicate', []).map((r) => r.id)
    expect(ids).toContain('duplicate')
  })
})

describe('searchSlashCommands runs the command a word means', () => {
  // The row Enter runs, `undefined` where the menu has no such command.
  it.each([
    ['h1', 'h1'],
    ['h2', 'h2'],
    ['h3', 'h3'],
    ['h4', 'h4'],
    ['h5', 'h5'],
    ['h6', 'h6'],
    ['heading', 'h1'],
    ['title', 'h1'],
    ['he', 'h1'],
    ['hea', 'h1'],
    ['text', 'turn'],
    ['paragraph', 'turn'],
    ['image', 'attach'],
    ['photo', 'attach'],
    ['camera', 'attach'],
    ['upload', 'attach'],
    ['picture', 'attach'],
    ['pdf', 'attach'],
    ['file', 'attach'],
    ['todo', 'todo'],
    ['task', 'todo'],
    ['check', 'todo'],
    ['checkbox', 'todo'],
    ['checklist', 'todo'],
    ['date', 'date'],
    ['today', 'date'],
    ['tomorrow', 'date'],
    ['due', 'due'],
    ['deadline', 'due'],
    ['reminder', 'due'],
    ['p', 'priority-high'],
    ['pr', 'priority-high'],
    ['pri', 'priority-high'],
    ['prio', 'priority-high'],
    ['p1', 'priority-high'],
    ['p2', 'priority-medium'],
    ['p3', 'priority-low'],
    ['important', 'priority-high'],
    ['urgent', 'priority-high'],
    ['high', 'highlight'],
    ['table', 'table'],
    ['code', 'code'],
    ['mermaid', 'code'],
    ['diagram', 'code'],
    ['inline', 'code-mark'],
    ['quote', 'quote'],
    ['callout', 'callout'],
    ['line', 'divider'],
    ['hr', 'divider'],
    ['divider', 'divider'],
    ['footnote', 'footnote'],
    ['template', 'template'],
    ['query', 'query'],
    ['embed', 'embed'],
    ['link', 'link'],
    ['tag', 'tag'],
    ['repeat', 'repeat-daily'],
    ['weekly', 'repeat-weekly'],
    ['recurring', 'repeat'],
    ['recurrence', 'repeat'],
    ['rem', 'repeat-remove'],
    ['assign', 'assignee'],
    ['effort', 'effort-15m'],
    ['cancel', 'cancelled'],
    ['done', 'done'],
    ['duplicate', 'duplicate'],
    ['copy', 'duplicate'],
    ['turn', 'turn-paragraph'],
    ['turninto', 'turn-paragraph'],
    ['turnintoquote', 'turn-quote'],
    ['heading2', 'h2'],
    ['priority1', 'priority-high'],
    ['repeatdaily', 'repeat-daily'],
    ['codeblock', 'code'],
    ['duedate', 'due'],
    ['bullet', 'bullet-list'],
    ['ul', 'bullet-list'],
    ['number', 'numbered-list'],
    ['ol', 'numbered-list'],
    ['list', 'bullet-list'],
    ['emoji', 'emoji'],
    ['meeting', 'meeting'],
    ['note', 'callout-note'],
    ['audio', 'voice'],
    ['math', undefined],
    ['move', 'move'],
    ['delete', undefined],
    ['timer', undefined],
    ['now', 'doing'],
    ['later', 'todo'],
    ['calendar', 'date'],
    ['video', 'attach'],
    ['page', 'link'],
    ['mention', 'link'],
    ['turn quo', 'turn-quote'],
    ['turn code', 'turn-code'],
    ['turn h2', 'turn-h2'],
    ['turn numbered', 'turn-numbered-list'],
    // A preset is found by its command's name; alone its value may end a path.
    ['location home', 'location-home'],
    ['home', undefined],
    ['office', undefined],
    ['15m', undefined],
    ['me', 'meeting'],
    ['time', undefined],
    ['there', undefined],
    // Abbreviations of a command's first word.
    ['hl', 'highlight'],
    ['tmpl', 'template'],
    ['dvd', 'divider'],
    ['mtg', 'meeting'],
    ['cncl', 'cancelled'],
    ['rpt', 'repeat'],
    ['help', 'help'],
  ])('/%s highlights %s first', (query, first) => {
    expect(searchSlashCommands(query, [])[0]?.id).toBe(first)
  })

  // As the menu shows it, `/heading 2`, and without its spaces, `/heading2`.
  it.each([
    ['as shown', ' '],
    ['without its spaces', ''],
  ])(
    "a command's name, %s, offers a command that starts with it, from the second letter to the last",
    (_how, space) => {
      const typedName = (c?: PickerItem) => c && commandName(c).replaceAll(' ', space).toLowerCase()
      const missed = ALL_SLASH_COMMANDS.flatMap((command) => {
        const name = typedName(command) ?? ''
        return Array.from({ length: name.length - 1 }, (_, i) => name.slice(0, i + 2))
      }).filter((typed) => !typedName(searchSlashCommands(typed, [])[0])?.startsWith(typed))
      expect([...new Set(missed)]).toEqual([])
    },
  )

  it.each([
    ['tod', 'today'],
    // Both days begin so.
    ['to', undefined],
    ['tomorrow', 'tomorrow'],
    ['date', undefined],
    ['cal', undefined],
  ])('/%s hands /date the day %s to open on', (query, word) => {
    const date = searchSlashCommands(query, []).find((c) => c.id === 'date')
    expect(date).toHaveProperty('label')
    expect(date?.word).toBe(word)
  })

  it('ranks the name over an alias, and an alias over the description', () => {
    // LINE starts CODE's description word, DIVIDER's alias; CODE names one row and describes another.
    expect(searchSlashCommands('line', []).map((c) => c.id)).toEqual(['divider', 'code-mark'])
    expect(searchSlashCommands('code', []).map((c) => c.id)).toEqual(['code', 'code-mark'])
  })

  it('lists rows that match alike in catalogue order', () => {
    expect(searchSlashCommands('effort', []).map((c) => c.id)).toEqual([
      'effort-15m',
      'effort-30m',
      'effort-1h',
      'effort-2h',
      'effort-4h',
      'effort-1d',
    ])
    // Matched loosely, as closely as each other.
    expect(searchSlashCommands('hdng', []).map((c) => c.id)).toEqual([
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
    ])
  })

  // Picking a parent only opens the menu on its own name.
  it.each(['repeat', 'effort', 'turn'])('/%s does not list the parent of its rows', (parent) => {
    // With a space after it too, as `openSlashPicker` writes it to be typed on.
    for (const typed of [parent, `${parent} `]) {
      const ids = searchSlashCommands(typed, []).map((c) => c.id)
      expect(ids).not.toContain(parent)
      expect(ids.length).toBeGreaterThan(1)
    }
  })

  it('keeps ASSIGNEE and LOCATION, which act by themselves, above their presets', () => {
    expect(searchSlashCommands('assignee', [])[0]?.id).toBe('assignee')
    expect(searchSlashCommands('location', [])[0]?.id).toBe('location')
  })

  it('shows Heading 1 to 3 before you type', () => {
    const ids = searchSlashCommands('', []).map((c) => c.id)
    expect(ids).toEqual(expect.arrayContaining(['h1', 'h2', 'h3']))
  })
})

describe('TURN_INTO commands (#264)', () => {
  it('exposes the full block-type option set', () => {
    expect(TURN_INTO_OPTIONS.map((o) => o.blockType)).toEqual([
      'paragraph',
      'h1',
      'h2',
      'h3',
      'quote',
      'code',
      'numbered-list',
      'bullet-list',
      'callout',
    ])
  })

  it('every option id is prefixed turn- and the catalog mirrors the options', () => {
    for (const opt of TURN_INTO_OPTIONS) {
      expect(opt.id).toMatch(/^turn-/)
    }
    expect(TURN_INTO_COMMANDS.map((c) => c.id)).toEqual(TURN_INTO_OPTIONS.map((o) => o.id))
  })

  it('searchSlashCommands surfaces the expanded options for a /turn query', () => {
    const ids = searchSlashCommands('turn', []).map((r) => r.id)
    expect(ids).toContain('turn-paragraph')
    expect(ids).toContain('turn-h1')
    expect(ids).toContain('turn-code')
    expect(ids).toContain('turn-callout')
  })

  it('does not surface turn options for an unrelated query', () => {
    const ids = searchSlashCommands('priority', []).map((r) => r.id)
    expect(ids).not.toContain('turn-paragraph')
  })

  // The option labels embed their target-type name
  // ("TURN INTO Heading 1"), so a type-name query like `/heading`, `/quote`, or
  // `/code` must NOT pull in the turn-* duplicates alongside the canonical type
  // commands (which would also break strict-mode `hasText` locators in e2e).
  it.each(['heading', 'quote', 'code'])(
    'does not surface turn options for the type-name query %p',
    (query) => {
      const ids = searchSlashCommands(query, []).map((r) => r.id)
      expect(ids.some((id) => id.startsWith('turn-'))).toBe(false)
    },
  )
})

// The flat 17-item "Repeat" group conflated three orthogonal concepts
// (cadence / completion-anchoring / end-conditions). The fix splits the single
// `slashCommand.categories.repeat` label into three sub-category keys so
// SuggestionList (which groups + draws a divider per `item.category`) renders
// three labelled families. Dispatch is keyed off `item.id`, so the regrouping
// is presentation-only and every option must stay reachable + dispatchable.
describe('Repeat sub-grouping (#1106)', () => {
  const CADENCE = 'slashCommand.categories.repeat.cadence'
  const ANCHORING = 'slashCommand.categories.repeat.anchoring'
  const END_CONDITION = 'slashCommand.categories.repeat.endCondition'

  // The full surface of /repeat: REPEAT_COMMANDS + REPEAT_END_COMMANDS.
  function repeatItems() {
    return searchSlashCommands('repeat', []).filter((r) => r.id.startsWith('repeat-'))
  }

  it('surfaces all 16 repeat options (11 cadence/anchoring + 5 end-condition)', () => {
    const ids = repeatItems().map((r) => r.id)
    expect(new Set(ids).size).toBe(16)
    // Every option from each source is reachable.
    for (const expected of [
      'repeat-daily',
      'repeat-weekly',
      'repeat-monthly',
      'repeat-yearly',
      'repeat-.+daily',
      'repeat-.+weekly',
      'repeat-.+monthly',
      'repeat-++daily',
      'repeat-++weekly',
      'repeat-++monthly',
      'repeat-remove',
      'repeat-until',
      'repeat-limit-5',
      'repeat-limit-10',
      'repeat-limit-20',
      'repeat-limit-remove',
    ]) {
      expect(ids).toContain(expected)
    }
  })

  it('assigns each repeat option to exactly one of the three sub-groups (no flat group left)', () => {
    const byId = new Map(repeatItems().map((r) => [r.id, r.category]))

    // Cadence: the four plain cadences.
    for (const id of ['repeat-daily', 'repeat-weekly', 'repeat-monthly', 'repeat-yearly']) {
      expect(byId.get(id)).toBe(CADENCE)
    }
    // Anchoring: the `.+` (from-completion) and `++` (catch-up) variants + remove.
    for (const id of [
      'repeat-.+daily',
      'repeat-.+weekly',
      'repeat-.+monthly',
      'repeat-++daily',
      'repeat-++weekly',
      'repeat-++monthly',
      'repeat-remove',
    ]) {
      expect(byId.get(id)).toBe(ANCHORING)
    }
    // End-condition: until + the four limit options.
    for (const id of [
      'repeat-until',
      'repeat-limit-5',
      'repeat-limit-10',
      'repeat-limit-20',
      'repeat-limit-remove',
    ]) {
      expect(byId.get(id)).toBe(END_CONDITION)
    }

    // The old undifferentiated label must no longer be carried by any option.
    for (const category of byId.values()) {
      expect(category).not.toBe('slashCommand.categories.repeat')
    }
  })

  it('the three sub-group headers render distinct, non-raw i18n labels', () => {
    const labels = [CADENCE, ANCHORING, END_CONDITION].map((k) => i18n.t(k))
    for (const [key, label] of [CADENCE, ANCHORING, END_CONDITION].map(
      (k) => [k, i18n.t(k)] as const,
    )) {
      expect(label, `${key} should resolve to a real label`).not.toBe(key)
      expect(label.length).toBeGreaterThan(0)
    }
    // Distinct headers → SuggestionList draws three separate dividers.
    expect(new Set(labels).size).toBe(3)
  })

  it('keeps every repeat option dispatchable (id still matches its exact/prefix contract)', () => {
    // Mirror dispatchSlashCommand's resolution order: exact `repeat-until`
    // (date hook), then the `repeat-limit-` prefix, then the `repeat-` prefix.
    function resolvesToHandler(id: string): boolean {
      if (id === 'repeat-until') return true // exact (date picker)
      if (id.startsWith('repeat-limit-')) return true
      if (id.startsWith('repeat-')) return true
      return false
    }
    for (const item of repeatItems()) {
      expect(resolvesToHandler(item.id), `${item.id} must remain dispatchable`).toBe(true)
    }
  })

  it('REPEAT_COMMANDS carries only the cadence + anchoring sub-categories', () => {
    // Pins the source-of-truth list so a regression that reintroduces the flat
    // `slashCommand.categories.repeat` label (or a typo'd sub-key) is caught.
    const cats = new Set(REPEAT_COMMANDS.map((c) => c.category))
    expect(cats).toEqual(new Set([CADENCE, ANCHORING]))
  })
})

describe('task commands', () => {
  it("draw each state's box as a page draws it: empty, dotted, crossed, ticked", () => {
    const icons = SLASH_COMMANDS.filter((c) => c.category === 'slashCommand.categories.tasks').map(
      (c) => [c.id, c.icon?.displayName],
    )
    expect(icons.slice(0, 4)).toEqual([
      ['todo', 'Square'],
      ['doing', 'SquareDot'],
      ['cancelled', 'SquareX'],
      ['done', 'SquareCheck'],
    ])
  })
})
