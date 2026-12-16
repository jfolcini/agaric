/**
 * #2463 — mock error-SHAPE conformance.
 *
 * `check-tauri-mock-parity.mjs` (the `tauri-mock-parity` prek hook) only
 * enforces handler PRESENCE — every command in `bindings.ts` has a key in
 * `HANDLERS`. It says nothing about whether a handler's REJECTION matches
 * the `{ kind, message, code? }` `AppError` wire shape the real backend
 * sends (`src-tauri/agaric-core/src/error.rs`). A mock handler that throws a bare
 * `Error('not found')` instead of an `AppError`-shaped rejection passes the
 * presence check, but any component test that exercises the failure path
 * through the mock and asserts `isNotFound(err)` / `isValidation(err)` /
 * `validationCode(err)` pins a contract the real backend never honours —
 * exactly the `sql_only.rs` drift class documented in
 * `docs/architecture/sql-only-convergence.md`, in miniature.
 *
 * This suite drives representative mock handlers through their failure
 * modes and asserts the rejected value round-trips through the SAME
 * `isAppError` / `isNotFound` / `isValidation` / `validationCode` narrowing
 * helpers production code uses (`src/lib/app-error.ts`). See the
 * semantic-parity contract documented above `appErrorRejection` in
 * `../handlers.ts` for the rule new handlers must follow.
 *
 * Each case's expected `kind` was cross-checked against the corresponding
 * backend command in `src-tauri/src/commands/**` (see the `#2463` comments
 * at each fixed call site in `../handlers.ts`) — this is not a guess, it is
 * a pin of a verified backend contract.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import {
  isAppError,
  isInvalidOperation,
  isNotFound,
  isValidation,
  validationCode,
} from '@/lib/app-error'
import { dispatch } from '@/lib/tauri-mock/handlers'
import {
  blocks,
  blockTags,
  makeBlock,
  opLog,
  properties,
  propertyDefs,
  seedBlocks,
} from '@/lib/tauri-mock/seed'

const PAGE = '00000000000000000000PAGEZZ'
const CHILD = '00000000000000000000CHILDA'
const TAG = '0000000000000000000000TAGZ'
const SPACE = 'SPACE_PERSONAL'
const MISSING_ID = '00000000000000000000MISSING'
/** A well-formed ULID no row has: page-source reads parse the id before the lookup. */
const ABSENT_ULID = '00000000000000000000ABSENT'

/** Reset every mock store and seed one page + one child block in `SPACE`. */
function resetMockState(): void {
  seedBlocks()
  blocks.clear()
  properties.clear()
  blockTags.clear()
  propertyDefs.clear()
  opLog.length = 0

  blocks.set(PAGE, { ...makeBlock(PAGE, 'page', 'Test Page', null, 0), space_id: SPACE })
  blocks.set(CHILD, makeBlock(CHILD, 'content', 'hello', PAGE, 1))
  blocks.set(TAG, makeBlock(TAG, 'tag', 'urgent', null, 2))
}

/** Run `dispatch(cmd, args)` and return what it throws — fails the test if it resolves instead. */
function captureRejection(cmd: string, args: unknown): unknown {
  try {
    const result = dispatch(cmd, args)
    throw new Error(
      `expected dispatch('${cmd}', ${JSON.stringify(args)}) to throw, but it resolved with ${JSON.stringify(result)}`,
    )
  } catch (err) {
    return err
  }
}

interface Case {
  name: string
  cmd: string
  args: unknown
}

describe('tauri-mock error-shape conformance (#2463)', () => {
  beforeEach(() => {
    resetMockState()
  })

  describe("missing-entity rejections pin kind: 'not_found'", () => {
    const cases: Case[] = [
      { name: 'edit_block', cmd: 'edit_block', args: { blockId: MISSING_ID, toText: 'x' } },
      { name: 'get_block', cmd: 'get_block', args: { blockId: MISSING_ID } },
      {
        name: 'move_block',
        cmd: 'move_block',
        args: { blockId: MISSING_ID, newParentId: null, newIndex: 0 },
      },
      {
        name: 'move_blocks_batch (one missing id)',
        cmd: 'move_blocks_batch',
        args: { blockIds: [MISSING_ID], newParentId: null, newIndex: 0 },
      },
      {
        name: 'set_todo_state',
        cmd: 'set_todo_state',
        args: { blockId: MISSING_ID, state: 'TODO' },
      },
      { name: 'set_priority', cmd: 'set_priority', args: { blockId: MISSING_ID, level: '1' } },
      {
        name: 'set_due_date',
        cmd: 'set_due_date',
        args: { blockId: MISSING_ID, date: '2026-01-01' },
      },
      {
        name: 'set_scheduled_date',
        cmd: 'set_scheduled_date',
        args: { blockId: MISSING_ID, date: '2026-01-01' },
      },
      {
        name: 'update_property_def_options (unknown key)',
        cmd: 'update_property_def_options',
        args: { key: 'no-such-def', options: '["a"]' },
      },
      { name: 'export_page_markdown', cmd: 'export_page_markdown', args: { pageId: ABSENT_ULID } },
      { name: 'get_page_buffer', cmd: 'get_page_buffer', args: { pageId: ABSENT_ULID } },
      {
        name: 'undo_op (unknown op ref)',
        cmd: 'undo_op',
        args: { opRef: { device_id: 'dev-1', seq: 999 } },
      },
      {
        name: 'redo_page_op (unknown undo ref)',
        cmd: 'redo_page_op',
        args: { undoDeviceId: 'dev-1', undoSeq: 999 },
      },
    ]

    for (const { name, cmd, args } of cases) {
      it(`${name} rejects with an AppError kind: 'not_found'`, () => {
        const err = captureRejection(cmd, args)
        expect(isAppError(err), `${cmd} rejection is not AppError-shaped: ${String(err)}`).toBe(
          true,
        )
        expect(
          isNotFound(err),
          `${cmd} rejected but not with kind: 'not_found': ${String(err)}`,
        ).toBe(true)
      })
    }
  })

  describe("empty-batch / cross-domain rejections pin kind: 'validation'", () => {
    const cases: Case[] = [
      {
        name: 'create_blocks_batch (empty specs)',
        cmd: 'create_blocks_batch',
        args: { specs: [] },
      },
      {
        name: 'delete_blocks_by_ids (empty)',
        cmd: 'delete_blocks_by_ids',
        args: { blockIds: [] },
      },
      {
        name: 'move_blocks_batch (empty)',
        cmd: 'move_blocks_batch',
        args: { blockIds: [], newParentId: null, newIndex: 0 },
      },
      {
        name: 'add_tags_by_ids (empty)',
        cmd: 'add_tags_by_ids',
        args: { blockIds: [], tagId: 'T' },
      },
      {
        name: 'move_blocks_to_space (empty)',
        cmd: 'move_blocks_to_space',
        args: { blockIds: [], spaceId: SPACE },
      },
      {
        name: 'set_todo_state_batch (empty)',
        cmd: 'set_todo_state_batch',
        args: { blockIds: [], state: 'TODO' },
      },
      // #5841 — the priority levels are fixed at 1/2/3: the block exists, so
      // the level alone is refused.
      {
        name: 'set_priority (a level outside 1/2/3)',
        cmd: 'set_priority',
        args: { blockId: CHILD, level: 'P0' },
      },
      // #5415 — a scope is never defaulted: the backend fails to deserialize
      // the call, the mock refuses it.
      {
        name: 'get_backlinks (no scope)',
        cmd: 'get_backlinks',
        args: { blockId: PAGE, cursor: null, limit: null },
      },
      {
        name: 'create_block (no scope)',
        cmd: 'create_block',
        args: { blockType: 'content', content: '', parentId: PAGE, index: null, blockId: null },
      },
      {
        name: 'search_blocks (no scope)',
        cmd: 'search_blocks',
        args: { query: 'x', cursor: null, limit: null, filter: {} },
      },
      {
        name: 'load_page_subtree (foreign space)',
        cmd: 'load_page_subtree',
        args: { rootBlockId: PAGE, scope: { kind: 'active', space_id: 'SOME_OTHER_SPACE' } },
      },
      {
        name: 'create_block (tag parent, #4725)',
        cmd: 'create_block',
        args: {
          blockType: 'content',
          content: '',
          parentId: TAG,
          index: null,
          scope: { kind: 'active', space_id: SPACE },
          blockId: null,
        },
      },
      {
        name: 'move_block (tag parent, #4725)',
        cmd: 'move_block',
        args: { blockId: CHILD, newParentId: TAG, newIndex: 0 },
      },
    ]

    for (const { name, cmd, args } of cases) {
      it(`${name} rejects with an AppError kind: 'validation'`, () => {
        const err = captureRejection(cmd, args)
        expect(isAppError(err), `${cmd} rejection is not AppError-shaped: ${String(err)}`).toBe(
          true,
        )
        expect(
          isValidation(err),
          `${cmd} rejected but not with kind: 'validation': ${String(err)}`,
        ).toBe(true)
      })
    }

    it('redo_page_op rejects a ref to a forward (non-undo) op with validation (#659)', () => {
      // A real forward op exists in the seed op_log (edit_block on CHILD from
      // resetMockState's implicit seeding does not append one, so create one).
      dispatch('edit_block', { blockId: CHILD, toText: 'edited' })
      const forwardOp = opLog.at(-1)
      if (!forwardOp) throw new Error('test setup: expected an op_log entry after edit_block')
      const err = captureRejection('redo_page_op', {
        undoDeviceId: forwardOp.device_id,
        undoSeq: forwardOp.seq,
      })
      expect(isAppError(err)).toBe(true)
      expect(isValidation(err)).toBe(true)
    })
  })

  // `validate_move_in_tx` (`move_ops.rs`) runs for `move_block` and for each
  // id of `move_blocks_batch`, in this order: self-parent, block liveness,
  // parent liveness, cycle, depth cap. A refusal moves nothing.
  describe('move refusals mirror validate_move_in_tx', () => {
    const MOVES = [
      ['move_block', (id: string, to: string) => ({ blockId: id, newParentId: to, newIndex: 0 })],
      [
        'move_blocks_batch',
        (id: string, to: string) => ({ blockIds: [id], newParentId: to, newIndex: 0 }),
      ],
    ] as const

    const parentOf = (id: string) =>
      (dispatch('get_block', { blockId: id }) as Record<string, unknown>)['parent_id']

    /** A chain of `n` content blocks under PAGE; returns their ids, outermost first. */
    function chain(n: number): string[] {
      const ids = Array.from(
        { length: n },
        (_, i) => `0000000000000000000CHAIN${String(i).padStart(2, '0')}`,
      )
      ids.forEach((id, i) => blocks.set(id, makeBlock(id, 'content', id, ids[i - 1] ?? PAGE, 1)))
      return ids
    }

    for (const [cmd, args] of MOVES) {
      it(`${cmd} refuses a self-parent with invalid_operation, before the liveness check`, () => {
        expect(isInvalidOperation(captureRejection(cmd, args(CHILD, CHILD)))).toBe(true)
        expect(isInvalidOperation(captureRejection(cmd, args(MISSING_ID, MISSING_ID)))).toBe(true)
        expect(parentOf(CHILD)).toBe(PAGE)
      })

      it(`${cmd} refuses a missing or deleted parent with not_found`, () => {
        expect(isNotFound(captureRejection(cmd, args(CHILD, MISSING_ID)))).toBe(true)
        const gone = '00000000000000000000GONEZZ'
        blocks.set(gone, {
          ...makeBlock(gone, 'content', 'gone', PAGE, 2),
          deleted_at: '2026-01-01T00:00:00Z',
        })
        expect(isNotFound(captureRejection(cmd, args(CHILD, gone)))).toBe(true)
        expect(parentOf(CHILD)).toBe(PAGE)
      })

      it(`${cmd} refuses a move under the block's own descendant`, () => {
        const [a = '', , c = ''] = chain(3)
        const err = captureRejection(cmd, args(a, c))
        expect(isValidation(err)).toBe(true)
        expect((err as { message: string }).message).toBe('cycle detected')
        expect(parentOf(a)).toBe(PAGE)
      })

      it(`${cmd} refuses a move whose subtree would pass the depth cap, and allows one to it`, () => {
        const ids = chain(20)
        const grandchild = '0000000000000000000GRANDZZ'
        blocks.set(grandchild, makeBlock(grandchild, 'content', 'g', CHILD, 1))
        // CHILD lands at depth 20 under ids[18], its child at 21.
        const err = captureRejection(cmd, args(CHILD, ids[18] ?? ''))
        expect((err as { message: string }).message).toBe('maximum nesting depth of 20 exceeded')
        expect(parentOf(CHILD)).toBe(PAGE)
        dispatch(cmd, args(CHILD, ids[17] ?? ''))
        expect(parentOf(CHILD)).toBe(ids[17])
      })
    }
  })

  // ---------------------------------------------------------------------------
  // Regression pins for the two pre-existing `appErrorRejection` call sites —
  // these already had the right shape; keep them pinned so a future edit
  // can't quietly regress them back to a bare throw.
  // ---------------------------------------------------------------------------

  it('list_pages_with_metadata rejects a cross-sort cursor with validation + RequiresRefresh (#2251)', () => {
    // Position `2` is the `recently-modified` discriminator (see
    // `sortDiscriminator` in `../handlers.ts`); the default sort used below
    // (`alphabetical`) discriminates as `5`, so this cursor is stale.
    const staleCursor = btoa(JSON.stringify({ position: 2, id: CHILD }))
    const err = captureRejection('list_pages_with_metadata', {
      filter: { spaceId: SPACE, filters: [] },
      cursor: staleCursor,
      limit: 50,
    })
    expect(isAppError(err)).toBe(true)
    expect(isValidation(err)).toBe(true)
    expect(validationCode(err)).toBe('RequiresRefresh')
  })

  it('load_page_subtree rejects a foreign-space page with validation + PageNotInSpace (#2810)', () => {
    const err = captureRejection('load_page_subtree', {
      rootBlockId: PAGE,
      scope: { kind: 'active', space_id: 'SOME_OTHER_SPACE' },
    })
    expect(isAppError(err)).toBe(true)
    expect(isValidation(err)).toBe(true)
    expect(validationCode(err)).toBe('PageNotInSpace')
  })

  it('load_page_subtree rejects a trashed page with not_found, after the space check (#5243)', () => {
    const activeScope = { kind: 'active', space_id: SPACE }
    expect(dispatch('load_page_subtree', { rootBlockId: PAGE, scope: activeScope })).toMatchObject({
      blocks: [{ id: CHILD }],
    })
    dispatch('delete_block', { blockId: PAGE })

    const trashed = captureRejection('load_page_subtree', { rootBlockId: PAGE, scope: activeScope })
    expect(isNotFound(trashed)).toBe(true)
    const foreign = captureRejection('load_page_subtree', {
      rootBlockId: PAGE,
      scope: { kind: 'active', space_id: 'SOME_OTHER_SPACE' },
    })
    expect(validationCode(foreign)).toBe('PageNotInSpace')
  })

  it('notify_task rejects a blank title with validation (#2251)', () => {
    const err = captureRejection('notify_task', { notification: { title: '   ' } })
    expect(isAppError(err)).toBe(true)
    expect(isValidation(err)).toBe(true)
  })

  // ---------------------------------------------------------------------------
  // Happy-path smoke checks — prove the #2463 error-path fixes above didn't
  // regress the success path for the same handlers.
  // ---------------------------------------------------------------------------

  it('edit_block on a real block resolves (does not throw)', () => {
    const result = dispatch('edit_block', { blockId: CHILD, toText: 'updated' }) as Record<
      string,
      unknown
    >
    expect(result['content']).toBe('updated')
  })

  it('delete_blocks_by_ids with a non-empty list resolves (does not throw)', () => {
    const result = dispatch('delete_blocks_by_ids', { blockIds: [CHILD] })
    expect(result).not.toBeNull()
  })
})
