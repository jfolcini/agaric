import { readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeHistoryEntry } from '@/__tests__/fixtures'
import type { HistoryEntry } from '@/lib/bindings'
import {
  ALL_PAGES_HISTORY_ID,
  changedBlockId,
  getPayloadDisplayContent,
  getPayloadRawContent,
  getPropertyPayload,
  getRestorableText,
  groupEdits,
  OP_TYPE_LABEL_KEYS,
  opTypeLabel,
  parsePayloadObject,
  readFirstPage,
} from '@/lib/history-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

function makeEntry(payload: string, opType = 'edit_block'): HistoryEntry {
  return {
    device_id: 'dev-1',
    seq: 1,
    op_type: opType,
    payload,
    created_at: 1704067200000,
    is_replicated: false,
    is_undo: false,
    agent: null,
  }
}

describe('changedBlockId', () => {
  it.each([
    ['{"block_id":"B1"}', 'B1'],
    ['{"attachment_id":"A1"}', null],
    ['{"block_id":7}', null],
    ['not json', null],
  ])('of an op with payload %s is %j', (payload, expected) => {
    expect(changedBlockId(makeEntry(payload, 'delete_block'))).toBe(expected)
  })
})

describe('groupEdits', () => {
  const MINUTE = 60_000
  /** An op `minutes` after the first, its sequence number the same count. */
  const op = (
    minutes: number,
    changes: Partial<HistoryEntry> = {},
    block = 'B1',
  ): HistoryEntry => ({
    ...makeEntry(JSON.stringify({ block_id: block, to_text: 'x' }), 'edit_block'),
    seq: minutes,
    created_at: 1704067200000 + minutes * MINUTE,
    ...changes,
  })
  const seqs = (entries: HistoryEntry[]) =>
    groupEdits(entries).map((group) => group.map((entry) => entry.seq))

  it('puts edits of one block together up to five minutes before the newest', () => {
    expect(seqs([op(9), op(6), op(4), op(3), op(2)])).toEqual([
      [9, 6, 4],
      [3, 2],
    ])
  })

  it.each([
    ['another block', op(1, {}, 'B2')],
    ['another kind of change', op(1, { op_type: 'move_block' })],
    ['an agent', op(1, { agent: 'Helper' })],
    ['a revert', op(1, { is_undo: true })],
    ['another device', op(1, { device_id: 'OTHER', is_replicated: true })],
  ])('keeps the change of %s apart, and what it stands between', (_, other) => {
    expect(seqs([op(2), other, op(0)])).toEqual([[2], [1], [0]])
  })

  it('keeps edits apart whose payload does not say which block they changed', () => {
    const payload = 'not json'
    expect(seqs([op(1, { payload }), op(0, { payload })])).toEqual([[1], [0]])
  })

  it('starts a row at an edit that is told to, and counts its five minutes from there', () => {
    const rows = groupEdits([op(9), op(8), op(6), op(3)], (entry) => entry.seq === 8)
    expect(rows.map((group) => group.map((entry) => entry.seq))).toEqual([[9], [8, 6, 3]])
  })

  it('puts the edits of one revert together, and keeps the revert of it apart', () => {
    const second = 1 / 60
    const undo = (seq: number, minutes: number) =>
      op(seq, { is_undo: true, created_at: 1704067200000 + minutes * MINUTE })
    expect(seqs([undo(4, 2 * second), undo(3, second / 100), undo(2, 0)])).toEqual([[4], [3, 2]])
  })
})

describe('getPayloadRawContent', () => {
  it('returns to_text without truncation', () => {
    const longText = 'a'.repeat(500)
    const entry = makeEntry(JSON.stringify({ to_text: longText }))
    expect(getPayloadRawContent(entry)).toBe(longText)
  })

  it('returns content when to_text is absent', () => {
    const entry = makeEntry(JSON.stringify({ content: 'New block' }), 'create_block')
    expect(getPayloadRawContent(entry)).toBe('New block')
  })

  it('prefers to_text over content', () => {
    const entry = makeEntry(JSON.stringify({ to_text: 'edit', content: 'create' }))
    expect(getPayloadRawContent(entry)).toBe('edit')
  })

  it('returns null for invalid JSON', () => {
    const entry = makeEntry('not json')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null when no text fields exist', () => {
    const entry = makeEntry(JSON.stringify({ other: 'value' }))
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('names the tag of a tag op as a block does', () => {
    for (const op of ['add_tag', 'remove_tag']) {
      expect(getPayloadRawContent(makeEntry('{"block_id":"B1","tag_id":"TAG1"}', op))).toBe(
        '#[TAG1]',
      )
    }
  })

  it('preserves ULID tokens in raw content', () => {
    const text = 'See [[01ARZ3NDEKTSV4RRFFQ69G5FAV]] and #[01CRZ3NDEKTSV4RRFFQ69G5FAV]'
    const entry = makeEntry(JSON.stringify({ to_text: text }))
    expect(getPayloadRawContent(entry)).toBe(text)
  })

  // -- #4335 review: attachment payloads (neither carries to_text/content) --

  it('returns the filename for a delete_attachment payload', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', fs_path: 'attachments/x', filename: 'notes.pdf' }),
      'delete_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('notes.pdf')
  })

  it('returns null for a delete_attachment payload with no filename (pre-#4262 legacy row)', () => {
    const entry = makeEntry(JSON.stringify({ attachment_id: 'ATT1' }), 'delete_attachment')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null for a delete_attachment payload whose filename is an empty string', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', filename: '' }),
      'delete_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null when a delete_attachment filename is not a string', () => {
    // The `typeof` half of the guard is what keeps the return type
    // `string | null`: a non-string value with a truthy `.length` (an array
    // here) satisfies the `.length > 0` half on its own.
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', filename: ['notes.pdf'] }),
      'delete_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns the filename for an add_attachment payload', () => {
    const entry = makeEntry(
      JSON.stringify({
        attachment_id: 'ATT1',
        block_id: 'BLK1',
        mime_type: 'application/pdf',
        filename: 'notes.pdf',
        size_bytes: 100,
        fs_path: 'attachments/x',
      }),
      'add_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('notes.pdf')
  })

  it('returns null for an add_attachment payload whose filename is an empty string', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', block_id: 'BLK1', filename: '' }),
      'add_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null for an add_attachment payload with no filename', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', block_id: 'BLK1' }),
      'add_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null when an add_attachment filename is not a string', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', block_id: 'BLK1', filename: ['notes.pdf'] }),
      'add_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('renders a stray filename only for the attachment op types', () => {
    // The add_attachment arm is gated on op_type, not on the presence of a
    // `filename` field: a non-attachment op that happens to carry one must
    // not be rendered as if it were an attachment row.
    const entry = makeEntry(
      JSON.stringify({ block_id: 'BLK1', filename: 'notes.pdf' }),
      'move_block',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns the alias of an add_page_alias or remove_page_alias payload', () => {
    const payload = JSON.stringify({ page_id: 'PG1', alias: '#plans' })
    expect(getPayloadRawContent(makeEntry(payload, 'add_page_alias'))).toBe('#plans')
    expect(getPayloadRawContent(makeEntry(payload, 'remove_page_alias'))).toBe('#plans')
  })

  it('returns the key of a set_property_def payload', () => {
    const payload = JSON.stringify({ space_id: 'SP1', key: 'effort', def: null, prior: null })
    expect(getPayloadRawContent(makeEntry(payload, 'set_property_def'))).toBe('effort')
  })

  it('returns old → new for a rename_property_key payload', () => {
    const payload = JSON.stringify({ space_id: 'SP1', old_key: 'project', new_key: 'area' })
    expect(getPayloadRawContent(makeEntry(payload, 'rename_property_key'))).toBe('project → area')
  })

  it('returns key: old → new for a rename_property_option payload', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      key: 'stage',
      old_option: 'review',
      new_option: 'in_review',
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rename_property_option'))).toBe(
      'stage: review → in_review',
    )
  })

  it('returns the merged keys, from → into, for a rewrite_properties payload', () => {
    const def = { value_type: 'select', options: '["a"]' }
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'merge',
      defs: [
        { key: 'stage', def: null, prior: def },
        { key: 'phase', def, prior: def },
      ],
      values: [],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBe('stage → phase')
  })

  it('returns key: from → to for a type change', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'change_type',
      defs: [
        {
          key: 'effort',
          def: { value_type: 'number', options: null },
          prior: { value_type: 'text', options: null },
        },
      ],
      values: [],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBe(
      'effort: text → number',
    )
  })

  it('returns null for a type change without both types', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'change_type',
      defs: [{ key: 'effort', def: { value_type: 'number', options: null }, prior: null }],
      values: [],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBeNull()
  })

  it('returns the key for a removal of the values that do not fit it', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'remove_unfit',
      defs: [],
      values: [
        { block_id: 'B1', key: 'when', value: null, prior: { value_text: 'soon' } },
        { block_id: 'B2', key: 'when', value: null, prior: { value_num: 5 } },
      ],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBe('when')
  })

  it('returns the key for a conversion of the values that do not fit it', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'convert_unfit',
      defs: [],
      values: [
        {
          block_id: 'B1',
          key: 'when',
          value: { value_text: '2026-03-01' },
          prior: { value_text: 'soon' },
        },
      ],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBe('when')
  })

  it('returns both keys for a move of the values that do not fit one to the other', () => {
    const payload = JSON.stringify({
      space_id: 'SP1',
      reason: 'move_unfit',
      defs: [],
      values: [
        { block_id: 'B1', key: 'when', value: null, prior: { value_num: 5 } },
        { block_id: 'B1', key: 'notes', value: { value_text: '5' }, prior: null },
      ],
    })
    expect(getPayloadRawContent(makeEntry(payload, 'rewrite_properties'))).toBe('when → notes')
  })

  it('returns null for a set_property_def payload without a key', () => {
    const payload = JSON.stringify({ space_id: 'SP1', def: null, prior: null })
    expect(getPayloadRawContent(makeEntry(payload, 'set_property_def'))).toBeNull()
  })

  it('returns null for a set_property_def payload whose key is empty', () => {
    const payload = JSON.stringify({ space_id: 'SP1', key: '', def: null, prior: null })
    expect(getPayloadRawContent(makeEntry(payload, 'set_property_def'))).toBeNull()
  })

  it.each([
    ['rename_property_key without its old key', 'rename_property_key', { new_key: 'area' }],
    ['rename_property_key without its new key', 'rename_property_key', { old_key: 'project' }],
    [
      'rename_property_option without its key',
      'rename_property_option',
      { old_option: 'review', new_option: 'in_review' },
    ],
    [
      'rename_property_option without its old option',
      'rename_property_option',
      { key: 'stage', new_option: 'in_review' },
    ],
    [
      'rename_property_option without its new option',
      'rename_property_option',
      { key: 'stage', old_option: 'review' },
    ],
    ['rewrite_properties without defs', 'rewrite_properties', { reason: 'merge' }],
    ['a merge with a null def write', 'rewrite_properties', { defs: [null, { key: 'phase' }] }],
    [
      'a merge with a key that is not a string',
      'rewrite_properties',
      { defs: [{ key: 'stage' }, { key: 3 }] },
    ],
    [
      'a removal without a value write',
      'rewrite_properties',
      { reason: 'remove_unfit', defs: [], values: [] },
    ],
    [
      'a removal whose key is not a string',
      'rewrite_properties',
      { reason: 'remove_unfit', defs: [], values: [{ block_id: 'B1', key: 3 }] },
    ],
    ['a move without value writes', 'rewrite_properties', { reason: 'move_unfit', defs: [] }],
    [
      'a move with only its removal',
      'rewrite_properties',
      { reason: 'move_unfit', defs: [], values: [{ block_id: 'B1', key: 'when' }] },
    ],
    [
      'a move whose removal names no key',
      'rewrite_properties',
      {
        reason: 'move_unfit',
        defs: [],
        values: [{ block_id: 'B1' }, { block_id: 'B1', key: 'notes' }],
      },
    ],
    [
      'a type change without a def write',
      'rewrite_properties',
      { reason: 'change_type', defs: [] },
    ],
    [
      'a type change without its key',
      'rewrite_properties',
      {
        reason: 'change_type',
        defs: [{ def: { value_type: 'number' }, prior: { value_type: 'text' } }],
      },
    ],
    [
      'a type change without its new definition',
      'rewrite_properties',
      {
        reason: 'change_type',
        defs: [{ key: 'effort', def: null, prior: { value_type: 'text' } }],
      },
    ],
  ])('returns null for %s', (_label, opType, payload) => {
    expect(getPayloadRawContent(makeEntry(JSON.stringify(payload), opType))).toBeNull()
  })

  it('returns null for an alias payload whose alias is an empty string', () => {
    const entry = makeEntry(JSON.stringify({ page_id: 'PG1', alias: '' }), 'add_page_alias')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns null when an alias is not a string', () => {
    const entry = makeEntry(JSON.stringify({ page_id: 'PG1', alias: ['#plans'] }), 'add_page_alias')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('renders a stray alias only for the alias op types', () => {
    const entry = makeEntry(JSON.stringify({ block_id: 'BLK1', alias: '#plans' }), 'move_block')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  it('returns the old → new transition for a rename_attachment payload', () => {
    const entry = makeEntry(
      JSON.stringify({
        attachment_id: 'ATT1',
        old_filename: 'draft.txt',
        new_filename: 'final.txt',
      }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('draft.txt → final.txt')
  })

  it('falls back to the new filename when a rename_attachment payload is missing old_filename', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', new_filename: 'final.txt' }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('final.txt')
  })

  it('falls back to the old filename when a rename_attachment payload is missing new_filename', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', old_filename: 'draft.txt' }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('draft.txt')
  })

  it('returns null for a rename_attachment payload with neither filename', () => {
    const entry = makeEntry(JSON.stringify({ attachment_id: 'ATT1' }), 'rename_attachment')
    expect(getPayloadRawContent(entry)).toBeNull()
  })

  // -- #4335 review: `""` is a string, so `??` alone doesn't treat it as
  // absent (unlike `undefined`/`null`) — mirrors the `filename.length > 0`
  // guard the delete_attachment arm already has, just above.

  it('falls back to the new filename when a rename_attachment payload has an empty old_filename', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', old_filename: '', new_filename: 'final.txt' }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('final.txt')
  })

  it('falls back to the old filename when a rename_attachment payload has an empty new_filename', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', old_filename: 'draft.txt', new_filename: '' }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBe('draft.txt')
  })

  it('returns null for a rename_attachment payload where both filenames are empty strings', () => {
    const entry = makeEntry(
      JSON.stringify({ attachment_id: 'ATT1', old_filename: '', new_filename: '' }),
      'rename_attachment',
    )
    expect(getPayloadRawContent(entry)).toBeNull()
  })
})

describe('getPropertyPayload', () => {
  /** A `set_property` payload as the backend writes it: every value slot, one filled. */
  const setPayload = (key: string, fields: Record<string, unknown>) =>
    JSON.stringify({
      block_id: 'B1',
      key,
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
      ...fields,
    })

  it('extracts key and value from set_property', () => {
    const entry = makeEntry(setPayload('due_date', { value_date: '2020-04-15' }), 'set_property')
    expect(getPropertyPayload(entry)).toEqual({ key: 'due_date', value: 'Apr 15, 2020' })
  })

  // The payload holds typed slots, never a `value`, so every set read as its key alone.
  it.each([
    ['text', { value_text: 'draft' }, 'draft'],
    ['number', { value_num: 3 }, '3'],
    ['zero', { value_num: 0 }, '0'],
    ['true', { value_bool: true }, 'true'],
    ['false', { value_bool: false }, 'false'],
  ])('reads a %s value from its typed slot', (_name, fields, value) => {
    const entry = makeEntry(setPayload('effort', fields), 'set_property')
    expect(getPropertyPayload(entry)).toEqual({ key: 'effort', value })
  })

  it('returns a ref value as the id it names, for the caller to resolve', () => {
    const entry = makeEntry(setPayload('space', { value_ref: 'SPACE_WORK' }), 'set_property')
    expect(getPropertyPayload(entry)).toEqual({ key: 'space', ref: 'SPACE_WORK' })
  })

  // A list op's value is its items joined.
  it('shows a list value as its items joined', () => {
    const entry = makeEntry(
      JSON.stringify({ key: 'stages', value_text: null, value_list: ['a', 'b, c', 3] }),
      'set_property',
    )
    expect(getPropertyPayload(entry)).toEqual({ key: 'stages', value: 'a, b, c, 3' })
  })

  it('extracts key without value from delete_property', () => {
    const entry = makeEntry(JSON.stringify({ key: 'due_date' }), 'delete_property')
    expect(getPropertyPayload(entry)).toEqual({ key: 'due_date' })
  })

  it('returns null for non-property op types', () => {
    const entry = makeEntry(JSON.stringify({ key: 'due_date' }), 'edit_block')
    expect(getPropertyPayload(entry)).toBeNull()
  })

  it('returns null for invalid JSON', () => {
    const entry = makeEntry('bad json', 'set_property')
    expect(getPropertyPayload(entry)).toBeNull()
  })

  it('returns null when key is missing', () => {
    const entry = makeEntry(JSON.stringify({ value_date: '2026-04-15' }), 'set_property')
    expect(getPropertyPayload(entry)).toBeNull()
  })

  it('returns the key alone when every value slot is empty', () => {
    const entry = makeEntry(setPayload('due_date', {}), 'set_property')
    expect(getPropertyPayload(entry)).toEqual({ key: 'due_date' })
  })
})

describe('getRestorableText', () => {
  it.each([
    ['edit_block', '{"block_id":"B1","to_text":"new words"}', 'new words'],
    ['edit_block', '{"block_id":"B1","to_text":""}', ''],
    ['create_block', '{"block_id":"B1","content":"first words"}', 'first words'],
    // Every block starts out empty: there is nothing in that to go back to.
    ['create_block', '{"block_id":"B1","content":""}', null],
    ['set_property', '{"block_id":"B1","key":"effort","value_text":"2h"}', null],
    ['edit_block', 'not json', null],
  ])('gives back from %s %s: %j', (opType, payload, text) => {
    expect(getRestorableText(makeEntry(payload, opType))).toBe(text)
  })
})

describe('parsePayloadObject', () => {
  it('returns the parsed object for an object payload', () => {
    expect(parsePayloadObject('{"block_id":"B1"}')).toEqual({ block_id: 'B1' })
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['an array', '[1,2]'],
    ['null', 'null'],
    ['a string', '"text"'],
    ['a number', '3'],
  ])('returns null for %s', (_label, payload) => {
    expect(parsePayloadObject(payload)).toBeNull()
  })
})

describe('OP_TYPE_LABEL_KEYS', () => {
  // The Rust `OpType::as_str` arms are the op types the backend can write; a
  // variant added there without a label here would show its raw name.
  it('labels every op type the backend writes, and nothing else', () => {
    const opRs = readFileSync(
      path.resolve(import.meta.dirname, '../../../src-tauri/agaric-store/src/op.rs'),
      'utf8',
    )
    const asStr = opRs.match(/pub fn as_str\(&self\) -> &'static str \{([\s\S]*?)\n {4}\}/)
    if (!asStr?.[1]) throw new Error('Could not locate `OpType::as_str` in op.rs')
    const backendOpTypes = [...asStr[1].matchAll(/OpType::\w+ => "([a-z_]+)"/g)].map((m) => m[1])
    expect(new Set(Object.keys(OP_TYPE_LABEL_KEYS))).toEqual(new Set(backendOpTypes))
  })

  it('points every op type at a key the catalog has', () => {
    for (const key of Object.values(OP_TYPE_LABEL_KEYS)) expect(t(key)).not.toBe(key)
  })
})

describe('opTypeLabel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('labels a known op type from the catalog', () => {
    expect(opTypeLabel('edit_block', t)).toBe(t('history.opTypeEdit'))
  })

  it('shows an unknown op type as itself and logs it', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    expect(opTypeLabel('future_op', t)).toBe('future_op')
    expect(warn).toHaveBeenCalledWith('history-utils', 'no label for op type', {
      opType: 'future_op',
    })
  })
})

describe('ALL_PAGES_HISTORY_ID', () => {
  it('is the sentinel the backend reads as every page', () => {
    expect(ALL_PAGES_HISTORY_ID).toBe('__all__')
  })
})

describe('getPayloadDisplayContent (#6544)', () => {
  it('shows a created journal page in the journal date format', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const entry = makeEntry(
      JSON.stringify({ block_type: 'page', content: '2026-11-11' }),
      'create_block',
    )
    expect(getPayloadDisplayContent(entry)).toBe('11/11/2026')
  })

  it.each([
    ['a created content block', 'create_block', { block_type: 'content', content: '2026-11-11' }],
    ['an edit', 'edit_block', { to_text: '2026-11-11' }],
    ['a created page with another title', 'create_block', { block_type: 'page', content: 'Plan' }],
  ])('leaves %s as stored', (_label, opType, payload) => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const entry = makeEntry(JSON.stringify(payload), opType)
    expect(getPayloadDisplayContent(entry)).toBe(getPayloadRawContent(entry))
  })

  it('returns null for a payload that is not JSON', () => {
    expect(getPayloadDisplayContent(makeEntry('{not json', 'create_block'))).toBeNull()
  })
})

describe('readFirstPage', () => {
  const entry = (seq: number): HistoryEntry =>
    makeHistoryEntry(seq, 'edit_block', { block_id: 'B' }, seq)
  const ALL = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(entry)
  /** `entries`, newest first, `size` a page, and the cursors asked for. */
  const log = (entries = ALL, size = 2) => {
    const asked: (string | null)[] = []
    const read = async (cursor: string | null) => {
      asked.push(cursor)
      const from = entries.findIndex((e) => `C${e.seq}` === cursor) + 1
      const items = entries.slice(from, from + size)
      const has_more = from + size < entries.length
      return { items, next_cursor: `C${items.at(-1)?.seq}`, has_more, total_count: null }
    }
    return { asked, read }
  }
  const before = {
    items: [entry(7), entry(6), entry(5)],
    next_cursor: 'C5',
    has_more: true,
    total_count: null,
  }
  const seqs = (page: { items: HistoryEntry[] }) => page.items.map((e) => e.seq)

  it('reads on down to where the page before ended, and goes on from there', async () => {
    const { asked, read } = log()
    const page = await readFirstPage(read, before)
    expect(seqs(page)).toEqual([9, 8, 7, 6, 5])
    expect(page).toMatchObject({ next_cursor: 'C5', has_more: true })
    expect(asked).toEqual([null, 'C8', 'C6'])
  })

  it.each([1, 2])('reads no further than the entry it ended with, %i a page', async (size) => {
    const { asked, read } = log(ALL, size)
    const page = await readFirstPage(read, { ...before, items: [entry(9)], next_cursor: 'C9' })
    expect(seqs(page)).toEqual([9])
    expect(page).toMatchObject({ next_cursor: 'C9', has_more: true })
    expect(asked).toEqual([null])
  })

  it('reads on past an entry of another device with the same number', async () => {
    const theirs = { ...entry(5), device_id: 'OTHER', created_at: 8.5 }
    const { read } = log([entry(9), theirs, ...ALL.slice(1)])
    expect(seqs(await readFirstPage(read, before))).toEqual([9, 5, 8, 7, 6, 5])
  })

  it('reads on through entries written at the same moment as the one it ended with', async () => {
    const { read } = log(ALL.map((e) => (e.seq === 6 ? { ...e, created_at: 5 } : e)))
    expect(seqs(await readFirstPage(read, before))).toEqual([9, 8, 7, 6, 5])
  })

  it('shows what came in below the end of a history read whole', async () => {
    const { read } = log()
    const page = await readFirstPage(read, { ...before, next_cursor: null, has_more: false })
    expect(seqs(page)).toEqual([9, 8, 7, 6, 5, 4])
    expect(page).toMatchObject({ next_cursor: 'C4', has_more: true })
  })

  it('reads no more than ten pages down', async () => {
    const read = vi.fn(async (cursor: string | null) => {
      const seq = Number(cursor ?? 100)
      return {
        items: [entry(seq)],
        next_cursor: String(seq - 1),
        has_more: true,
        total_count: null,
      }
    })
    const page = await readFirstPage(read, before)
    expect(page).toMatchObject({ next_cursor: '90', has_more: true })
    expect(page.items).toHaveLength(10)
    expect(read).toHaveBeenCalledTimes(10)
  })

  it('reads one page when none was read before', async () => {
    const { asked, read } = log()
    expect(seqs(await readFirstPage(read, undefined))).toEqual([9, 8])
    expect(asked).toEqual([null])
  })

  it('reads one page when the history was empty before', async () => {
    const { asked, read } = log()
    const empty = { items: [], next_cursor: null, has_more: false, total_count: null }
    expect(seqs(await readFirstPage(read, empty))).toEqual([9, 8])
    expect(asked).toEqual([null])
  })

  it('stops past the entry it ended with once that is gone', async () => {
    const { asked, read } = log(ALL.filter((e) => e.seq !== 5))
    const page = await readFirstPage(read, before)
    expect(seqs(page)).toEqual([9, 8, 7, 6, 4, 3])
    expect(page).toMatchObject({ next_cursor: 'C3', has_more: true })
    expect(asked).toEqual([null, 'C8', 'C6'])
  })
})
