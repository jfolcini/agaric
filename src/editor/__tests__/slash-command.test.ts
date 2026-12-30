import { describe, expect, it, vi } from 'vitest'

import type { PickerItem } from '@/editor/SuggestionList'
import { i18n } from '@/lib/i18n'
import { searchSlashCommands } from '@/lib/slash-commands'

// --- Mocks ---

let capturedPickerConfig: Record<string, unknown> = {}

vi.mock('@tiptap/pm/state', () => ({
  PluginKey: vi.fn(),
}))

vi.mock('@tiptap/core', () => ({
  Extension: {
    create: (spec: Record<string, unknown>) => spec,
  },
}))

vi.mock('@/editor/suggestion-renderer', () => ({
  createSuggestionRenderer: () => ({
    onStart: vi.fn(),
    onUpdate: vi.fn(),
    onKeyDown: vi.fn(() => false),
    onExit: vi.fn(),
  }),
}))

// The picker plugin is exercised here only to capture the `command` config
// it is handed, so we can assert that an explicit selection delegates to
// onCommand. The plugin itself is unit-tested separately.
vi.mock('@/editor/extensions/picker-plugin', () => ({
  createPickerPlugin: (config: Record<string, unknown>) => {
    capturedPickerConfig = config
    return {}
  },
}))

// --- Import after mocks ---
import { SlashCommand } from '@/editor/extensions/slash-command'

interface Lifecycle {
  onStart: (props: Record<string, unknown>) => void
  onUpdate: (props: Record<string, unknown>) => void
  onKeyDown: (props: Record<string, unknown>) => boolean
  onExit: () => void
}

/**
 * Trigger addProseMirrorPlugins with a mock context and return both the
 * render lifecycle object and the picker `command` callback / onCommand spy.
 */
function setup(options?: { onCommand?: ReturnType<typeof vi.fn> }) {
  const onCommand = options?.onCommand ?? vi.fn()
  const ctx = {
    editor: { view: { isDestroyed: false } },
    options: { items: () => [], onCommand },
  }
  ;(SlashCommand as any).addProseMirrorPlugins.call(ctx)
  const render = capturedPickerConfig['render'] as () => Lifecycle
  const command = capturedPickerConfig['command'] as (args: {
    editor: unknown
    range: unknown
    props: PickerItem
  }) => void
  return { lifecycle: render(), command, onCommand }
}

describe('slash-command — explicit selection only (no auto-execute)', () => {
  it('exposes no AUTO_EXEC_DELAY_MS constant', async () => {
    const mod = (await import('@/editor/extensions/slash-command')) as Record<string, unknown>
    expect(mod['AUTO_EXEC_DELAY_MS']).toBeUndefined()
  })

  it('does NOT run a command on update, even for a single ≥4-char match', () => {
    vi.useFakeTimers()
    try {
      const { lifecycle, onCommand } = setup()
      const command = vi.fn()
      const item: PickerItem = { id: 'todo', label: 'TODO' }

      // Single match, long query — the old code would have armed a 200ms timer.
      lifecycle.onUpdate({ items: [item], query: 'todo', command })

      // Advance well past the former auto-execute delay.
      vi.advanceTimersByTime(5000)

      expect(command).not.toHaveBeenCalled()
      expect(onCommand).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does NOT run a command when the user pauses on a single match', () => {
    vi.useFakeTimers()
    try {
      const { lifecycle } = setup()
      const command = vi.fn()
      const item: PickerItem = { id: 'heading-1', label: 'Heading 1' }

      lifecycle.onStart({ items: [item], query: '', command })
      lifecycle.onUpdate({ items: [item], query: 'heading', command })
      vi.advanceTimersByTime(5000) // a long idle pause
      expect(command).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs onCommand on an explicit selection via the picker command path', () => {
    const onCommand = vi.fn()
    const { command } = setup({ onCommand })
    const item: PickerItem = { id: 'todo', label: 'TODO' }

    const editor = {
      chain: () => ({
        focus: () => ({
          deleteRange: () => ({ run: vi.fn() }),
        }),
      }),
    }

    command({ editor, range: { from: 0, to: 5 }, props: item })

    // onCommand receives only the item; the editor is obtained
    // independently by production handlers (no `editor` arg).
    expect(onCommand).toHaveBeenCalledWith(item)
  })

  // The slash menu must not trigger mid-word (URLs, `6/15`,
  // "and/or"). The picker-plugin's `allowedPrefixes` gates the trigger to
  // a block start or after whitespace; the trigger logic itself lives in
  // picker-plugin (unit-tested there), so here we assert the config value
  // the slash extension hands to `createPickerPlugin` matches the AtTagPicker
  // whitelist exactly (regular space, NBSP, newline) — i.e. NOT `null`.
  it('gates the trigger to whitespace prefixes, matching AtTagPicker (#1344)', () => {
    setup()
    expect(capturedPickerConfig['char']).toBe('/')
    expect(capturedPickerConfig['allowedPrefixes']).toEqual([' ', ' ', '\n'])
    // Guard against a regression back to the unrestricted (mid-word) config.
    expect(capturedPickerConfig['allowedPrefixes']).not.toBeNull()
  })

  // `displayName` used to be the hardcoded literal 'Slash commands'.
  // The English catalog value is byte-equal to that literal, so overriding
  // the catalog and asserting the override is what `createPickerPlugin`
  // received proves this is resolved through `t()` at
  // `addProseMirrorPlugins()` call time, not a hardcoded string — fails if
  // the call site reverts to a bare literal.
  it('#4555: displayName resolves through the i18n catalog, not a hardcoded literal', () => {
    const KEY = 'editor.suggestion.slashCommands'
    i18n.addResource('en', 'translation', KEY, '__OVERRIDDEN_SLASH_LABEL__')
    try {
      setup()
      expect(capturedPickerConfig['displayName']).toBe('__OVERRIDDEN_SLASH_LABEL__')
    } finally {
      i18n.addResource('en', 'translation', KEY, 'Slash commands')
    }
  })

  it('lifecycle has no timer side effects — onKeyDown/onExit are inert pass-throughs', () => {
    vi.useFakeTimers()
    try {
      const { lifecycle } = setup()
      const command = vi.fn()
      const item: PickerItem = { id: 'todo', label: 'TODO' }

      lifecycle.onUpdate({ items: [item], query: 'todo', command })
      lifecycle.onKeyDown({ event: new KeyboardEvent('keydown', { key: 'ArrowDown' }) })
      lifecycle.onExit()
      vi.advanceTimersByTime(5000)

      expect(command).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('slash-command — a space in what is typed', () => {
  /** Whether the menu is open on `typed`, the text from the `/` to the caret. */
  const isOpen = (typed: string) => {
    const ctx = {
      editor: { view: { isDestroyed: false } },
      options: { items: (query: string) => searchSlashCommands(query, []), onCommand: vi.fn() },
    }
    ;(SlashCommand as any).addProseMirrorPlugins.call(ctx)
    const allow = capturedPickerConfig['allow'] as (props: Record<string, unknown>) => boolean
    return allow({
      state: { doc: { textBetween: (from: number, to: number) => typed.slice(from - 1, to - 1) } },
      range: { from: 1, to: 1 + typed.length },
    })
  }

  it('is asked for', () => {
    setup()
    expect(capturedPickerConfig['allowSpaces']).toBe(true)
  })

  it.each([
    '/',
    '/heading2',
    '/zzz',
    '/heading ',
    '/heading 2',
    '/Heading\u00A02',
    '/bullet l',
    '/priority 1',
    '/repeat weekly',
    '/turn into quote',
    '/turn ',
    '/turn quo',
  ])('keeps the menu open on "%s", which starts a name or holds none', (typed) => {
    expect(isOpen(typed)).toBe(true)
  })

  it.each(['/ or', '/todo ', '/to do', '/date night', '/code review', '/repeat the', '/usr/bin'])(
    'closes the menu on "%s", which starts no name',
    (typed) => {
      expect(isOpen(typed)).toBe(false)
    },
  )

  it('searches a no-break space as the space it was typed as', () => {
    const items = vi.fn(() => [])
    const ctx = { editor: {}, options: { items, onCommand: vi.fn() } }
    ;(SlashCommand as any).addProseMirrorPlugins.call(ctx)
    ;(capturedPickerConfig['items'] as (query: string) => unknown)('heading\u00A02')
    expect(items).toHaveBeenCalledExactlyOnceWith('heading 2')
  })
})
