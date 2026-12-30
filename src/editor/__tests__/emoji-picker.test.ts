/**
 * Tests for the `:` inline emoji-picker extension (T2 / #1023).
 *
 * The 6th suggestion trigger. Its coexistence with `::` (property trigger) and
 * ordinary colons (`http://`, `3:30`, `key:value`) is handled by TWO gates, not
 * by the items callback:
 *   1. `allowedPrefixes` — space / NBSP / newline / start-of-block.
 *   2. `allow` — `:` + a letter and more, or `+1` / `-1` (the `EMOJI_QUERY_RE`), AND a LIVE read
 *      of `isEmojiPickerEnabled()` so the Settings toggle takes effect with no
 *      remount.
 *
 * On select, the command chain is `deleteRange(range) → insertContent(emoji)`.
 *
 * The extension delegates to `@tiptap/suggestion` via `createPickerPlugin`, so
 * we mock `@tiptap/suggestion` to capture the options object and exercise its
 * `allow` / `items` / `command` callbacks directly.
 */

import { Schema } from '@tiptap/pm/model'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EMOJI_PICKER_ENABLED_KEY } from '@/lib/editor-preferences'

const schema = new Schema({
  nodes: { doc: { content: 'paragraph' }, paragraph: { content: 'text*' }, text: {} },
})

type CapturedOptions = Record<string, unknown>

/** Load the extension with `@tiptap/suggestion` stubbed to capture options. */
async function loadWithCapturedOptions(): Promise<CapturedOptions> {
  const captured: { current: CapturedOptions | undefined } = { current: undefined }
  vi.resetModules()
  vi.doMock('@tiptap/suggestion', () => ({
    Suggestion: (opts: CapturedOptions) => {
      captured.current = opts
      return { spec: { key: opts['pluginKey'] } }
    },
  }))
  const mod = await import('@/editor/extensions/emoji-picker')
  const ext = mod.EmojiPicker
  ;(ext.config.addProseMirrorPlugins as (this: unknown) => unknown).call({
    editor: {} as unknown,
    options: ext.options,
  })
  if (!captured.current) throw new Error('Suggestion options were not captured')
  return captured.current
}

/** An editor `state` whose one paragraph holds `text` where `textBetween` reads it from 0. */
function stateReturning(text: string) {
  const paragraph = schema.node('paragraph', null, [schema.text(text)])
  const doc = schema.node('doc', null, [paragraph])
  return { doc: { resolve: (pos: number) => doc.resolve(pos), textBetween: () => text } }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.doUnmock('@tiptap/suggestion')
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
})

describe('EmojiPicker — identity', () => {
  it('is an Extension named "emojiPicker"', async () => {
    const mod = await import('@/editor/extensions/emoji-picker')
    expect(mod.EmojiPicker.type).toBe('extension')
    expect(mod.EmojiPicker.name).toBe('emojiPicker')
  })
})

describe('EmojiPicker — suggestion configuration', () => {
  it('triggers on ":" and restricts allowedPrefixes to whitespace/start-of-block', async () => {
    const opts = await loadWithCapturedOptions()
    expect(opts['char']).toBe(':')
    // Space, NBSP (ProseMirror trailing-space normalisation), newline. This is
    // what stops `http://`, `3:30`, `key:value` from ever opening the picker.
    expect(opts['allowedPrefixes']).toEqual([' ', ' ', '\n'])
  })
})

describe('EmojiPicker — EMOJI_QUERY_RE gate (allow)', () => {
  // `:` followed by ≥2 word/+/- chars opens; everything else stays dormant.
  const OPENS = [':joy', ':smile', ':+1', ':wave', ':e_mail', ':a1', ':-1']
  const DORMANT = [
    ':', // bare colon
    ':x', // only 1 trailing char
    ':30', // a time
    ':-D', // a smiley
    ': ', // trailing colon + space
    '::', // the property trigger (second char is ':', not a word char)
    'key:value', // mid-word colon (textBetween would still be the whole token)
    ':!!', // punctuation only
  ]

  it.each(OPENS)('opens for %j', async (text) => {
    const opts = await loadWithCapturedOptions()
    const allow = opts['allow'] as (ctx: { state: unknown; range: unknown }) => boolean
    expect(allow({ state: stateReturning(text), range: { from: 0, to: text.length } })).toBe(true)
  })

  it.each([':x', ':1'])(
    'loads the names on %j, for `:x:` and `:100:`, which open no list',
    async (text) => {
      const opts = await loadWithCapturedOptions()
      const data = await import('@/editor/emoji-data')
      expect(data.peekEmojiDataset()).toBeNull()
      const allow = opts['allow'] as (ctx: { state: unknown; range: unknown }) => boolean
      allow({ state: stateReturning(text), range: { from: 0, to: text.length } })
      await vi.waitFor(() => expect(data.peekEmojiDataset()).not.toBeNull())
    },
  )

  it.each(DORMANT)('stays dormant for %j', async (text) => {
    const opts = await loadWithCapturedOptions()
    const allow = opts['allow'] as (ctx: { state: unknown; range: unknown }) => boolean
    expect(allow({ state: stateReturning(text), range: { from: 0, to: text.length } })).toBe(false)
  })
})

describe('EmojiPicker — live isEmojiPickerEnabled read', () => {
  it('allow returns false when the picker is disabled in Settings, regardless of query', async () => {
    localStorage.setItem(EMOJI_PICKER_ENABLED_KEY, JSON.stringify(false))
    const opts = await loadWithCapturedOptions()
    const allow = opts['allow'] as (ctx: { state: unknown; range: unknown }) => boolean
    // `:joy` would otherwise open — the live preference gate overrides it.
    expect(allow({ state: stateReturning(':joy'), range: { from: 0, to: 4 } })).toBe(false)
  })

  it('allow returns true again once re-enabled, with no plugin rebuild', async () => {
    const opts = await loadWithCapturedOptions()
    const allow = opts['allow'] as (ctx: { state: unknown; range: unknown }) => boolean
    // Default (absent key) is enabled.
    expect(allow({ state: stateReturning(':joy'), range: { from: 0, to: 4 } })).toBe(true)
    // Disable mid-session: the SAME captured callback reads the new value.
    localStorage.setItem(EMOJI_PICKER_ENABLED_KEY, JSON.stringify(false))
    expect(allow({ state: stateReturning(':joy'), range: { from: 0, to: 4 } })).toBe(false)
    // Re-enable.
    localStorage.setItem(EMOJI_PICKER_ENABLED_KEY, JSON.stringify(true))
    expect(allow({ state: stateReturning(':joy'), range: { from: 0, to: 4 } })).toBe(true)
  })
})

describe('EmojiPicker — items mapping', () => {
  // `createPickerPlugin` wraps the extension's `items` in an async
  // `({ query }) => …` (with a try/catch). Drive that wrapped form.
  it('maps searchEmoji results to {id, label, emoji}', async () => {
    const opts = await loadWithCapturedOptions()
    const items = opts['items'] as (ctx: {
      query: string
    }) => Promise<Array<{ id: string; label: string; emoji: string }>>
    const result = await items({ query: 'joy' })
    expect(result.length).toBeGreaterThan(0)
    const first = result[0]
    // `joy` resolves to 😂; id and label are the shortcode name, emoji the glyph.
    expect(first?.emoji).toBe('\u{1F602}')
    expect(first?.id).toBe('joy')
    expect(first?.label).toBe('joy')
  })

  it('returns an empty list for a no-match query', async () => {
    const opts = await loadWithCapturedOptions()
    const items = opts['items'] as (ctx: { query: string }) => Promise<unknown[]>
    expect(await items({ query: 'zzzznotanemoji' })).toEqual([])
  })
})

describe('EmojiPicker — command chain (deleteRange → insertContent)', () => {
  function chainRecorder() {
    const calls: string[] = []
    const chainProxy: Record<string, unknown> = {
      focus: () => {
        calls.push('focus')
        return chainProxy
      },
      deleteRange: (r: { from: number; to: number }) => {
        calls.push(`deleteRange:${r.from}-${r.to}`)
        return chainProxy
      },
      insertContent: (c: unknown) => {
        calls.push(`insertContent:${String(c)}`)
        return chainProxy
      },
      run: () => {
        calls.push('run')
        return true
      },
    }
    return {
      calls,
      editor: {
        chain: () => chainProxy,
        state: { tr: { setMeta: () => {} } },
        view: { dispatch: () => {} },
      },
    }
  }

  it('replaces :query with the native emoji glyph from item.emoji', async () => {
    const opts = await loadWithCapturedOptions()
    const command = opts['command'] as (ctx: {
      editor: unknown
      range: { from: number; to: number }
      props: unknown
    }) => void
    const { calls, editor } = chainRecorder()

    command({
      editor,
      range: { from: 3, to: 8 },
      props: { id: 'joy', label: 'joy', emoji: '\u{1F602}' },
    })

    expect(calls).toEqual(['focus', 'deleteRange:3-8', 'insertContent:\u{1F602}', 'run'])
  })

  it('falls back to item.label when emoji is absent', async () => {
    const opts = await loadWithCapturedOptions()
    const command = opts['command'] as (ctx: {
      editor: unknown
      range: { from: number; to: number }
      props: unknown
    }) => void
    const { calls, editor } = chainRecorder()

    command({ editor, range: { from: 1, to: 4 }, props: { id: 'x', label: 'FALLBACK' } })

    expect(calls).toEqual(['focus', 'deleteRange:1-4', 'insertContent:FALLBACK', 'run'])
  })
})

// `:shortcode:` closing-colon auto-replace, now backed by the
// lazily-loaded dataset. `InputRule.handler` must run synchronously, so it
// reads `peekEmojiDataset()` (whatever is already cached) rather than
// awaiting `loadEmojiDataset()`.
describe('EmojiPicker — addInputRules (`:shortcode:` closing-colon, #2671)', () => {
  type InputRuleHandler = (ctx: {
    state: { tr: { insertText: (text: string, from: number, to: number) => void } }
    range: { from: number; to: number }
    match: RegExpMatchArray
  }) => unknown

  /** Load a fresh copy of the extension and return its single input rule. */
  async function loadInputRule(): Promise<{ handler: InputRuleHandler }> {
    const mod = await import('@/editor/extensions/emoji-picker')
    const rules = (
      mod.EmojiPicker.config.addInputRules as unknown as (this: unknown) => Array<{
        handler: InputRuleHandler
      }>
    ).call({})
    expect(rules).toHaveLength(1)
    const rule = rules[0]
    if (!rule) throw new Error('input rule was not registered')
    // The rule reads the text before the match for code still being typed.
    const handler: InputRuleHandler = (ctx) =>
      rule.handler({ ...ctx, state: { ...ctx.state, ...stateReturning(' ') } })
    return { handler }
  }

  it('replaces :shortcode: with the emoji once the dataset is already cached', async () => {
    // Prime the (fresh, per-test) module cache before loading the extension,
    // so its own `peekEmojiDataset()` read sees an already-resolved dataset —
    // mirrors the common case where the suggestion popup (`allow`/`items`)
    // already triggered the load on an earlier keystroke.
    const { loadEmojiDataset } = await import('@/editor/emoji-data')
    await loadEmojiDataset()

    const rule = await loadInputRule()
    const insertTextCalls: Array<{ text: string; from: number; to: number }> = []
    const state = {
      tr: {
        insertText: (text: string, from: number, to: number) => {
          insertTextCalls.push({ text, from, to })
        },
      },
    }
    // ' :joy:' — the leading space is the whitespace-boundary alternation;
    // range spans the whole match, `from` must skip past it.
    const match = [' :joy:', 'joy'] as unknown as RegExpMatchArray
    const result = rule.handler({ state, range: { from: 0, to: 6 }, match })

    expect(result).toBeUndefined()
    expect(insertTextCalls).toEqual([{ text: '\u{1F602}', from: 1, to: 6 }])
  })

  // #3419 removed the `emojiByShortcode` dead export along with its
  // test, which was the only coverage of case-insensitive lookup. The
  // `EMOJI_QUERY_RE`/`find` regex accepts `A-Za-z`, so an uppercase shortcode
  // like `:JOY:` is a live path, and the `.toLowerCase()` in the handler
  // (emoji-picker.ts) is what makes it resolve. Pin it explicitly so removing
  // that call fails a test instead of shipping silently.
  it('resolves an uppercase shortcode case-insensitively', async () => {
    const { loadEmojiDataset } = await import('@/editor/emoji-data')
    await loadEmojiDataset()

    const rule = await loadInputRule()
    const insertTextCalls: Array<{ text: string; from: number; to: number }> = []
    const state = {
      tr: {
        insertText: (text: string, from: number, to: number) => {
          insertTextCalls.push({ text, from, to })
        },
      },
    }
    const match = [' :JOY:', 'JOY'] as unknown as RegExpMatchArray
    const result = rule.handler({ state, range: { from: 0, to: 6 }, match })

    expect(result).toBeUndefined()
    expect(insertTextCalls).toEqual([{ text: '\u{1F602}', from: 1, to: 6 }])
  })

  it('returns null (leaves text untouched) for an unknown shortcode once the dataset is cached', async () => {
    const { loadEmojiDataset } = await import('@/editor/emoji-data')
    await loadEmojiDataset()

    const rule = await loadInputRule()
    const match = [' :zzznotanemojixyz:', 'zzznotanemojixyz'] as unknown as RegExpMatchArray
    const result = rule.handler({
      state: { tr: { insertText: vi.fn() } },
      range: { from: 0, to: 19 },
      match,
    })

    expect(result).toBeNull()
  })

  it('returns null when the picker is disabled, without ever reading the dataset', async () => {
    localStorage.setItem(EMOJI_PICKER_ENABLED_KEY, JSON.stringify(false))
    const rule = await loadInputRule()
    const match = [' :joy:', 'joy'] as unknown as RegExpMatchArray
    const insertText = vi.fn()
    const result = rule.handler({ state: { tr: { insertText } }, range: { from: 0, to: 6 }, match })

    expect(result).toBeNull()
    expect(insertText).not.toHaveBeenCalled()
  })

  it('leaves the text untouched and kicks off the load when the dataset is not yet cached', async () => {
    const dataMod = await import('@/editor/emoji-data')
    // A genuinely cold module in this test's fresh registry epoch — nothing
    // has called `loadEmojiDataset()` yet.
    expect(dataMod.peekEmojiDataset()).toBeNull()

    const rule = await loadInputRule()
    const insertText = vi.fn()
    const match = [' :joy:', 'joy'] as unknown as RegExpMatchArray
    const result = rule.handler({ state: { tr: { insertText } }, range: { from: 0, to: 6 }, match })

    // No replacement THIS time — the pathological "never triggered the
    // popup" path — but the handler kicked off the load for next time.
    expect(result).toBeNull()
    expect(insertText).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(dataMod.peekEmojiDataset()).not.toBeNull(), { timeout: 3000 })
  })

  // The loader no longer memoizes a rejection, so this fire-and-forget
  // load must handle its own failure or every later `:name:` match raises a
  // fresh unhandled rejection.
  it('logs, rather than leaks, a rejected load kicked off by the input rule', async () => {
    vi.doMock('@/editor/emoji-data.generated', () => {
      throw new Error('chunk load failed')
    })
    const { logger } = await import('@/lib/logger')
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const onUnhandled = vi.fn()
    process.on('unhandledRejection', onUnhandled)

    const rule = await loadInputRule()
    const match = [' :joy:', 'joy'] as unknown as RegExpMatchArray
    rule.handler({ state: { tr: { insertText: vi.fn() } }, range: { from: 0, to: 6 }, match })

    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1))
    expect(warnSpy).toHaveBeenCalledWith(
      'EmojiPicker',
      'Failed to load emoji dataset',
      undefined,
      expect.any(Error),
    )
    // Give a leaked rejection a macrotask to surface before asserting none did.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onUnhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', onUnhandled)
    vi.doUnmock('@/editor/emoji-data.generated')
  })
})
