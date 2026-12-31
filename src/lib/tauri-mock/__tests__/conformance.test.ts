/**
 * Mock-vs-backend conformance harness (TS / tauri-mock side).
 *
 * The Rust backend authors the source-of-truth `expected` snapshot for each
 * shared fixture in `conformance/fixtures/*.json` (see the Rust runner at
 * `src-tauri/tests/command_integration/conformance.rs`, UPDATE mode). This
 * test replays the SAME seed + op sequence through the 3.5k-line tauri-mock,
 * builds the SAME normalized snapshot (`./conformance-snapshot`), and asserts
 * it equals the backend-authored `expected`.
 *
 * Behavioral drift between the mock and the real backend then fails CI. Per the
 * #763 drift policy: an obvious mock bug with a safe fix is fixed in
 * `handlers.ts`; a subtle divergence the mock cannot cheaply mirror is left as
 * a `.skip`'d fixture with a `// DRIFT: …` comment for issue triage. The
 * backend is NEVER changed to match the mock.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import {
  checkDeclaration,
  COMMANDS_BACKEND_ONLY,
} from '@/lib/tauri-mock/__tests__/conformance-command'
import {
  assertUniqueStepNames,
  QUERY_COMMANDS_BACKEND_ONLY,
  type QueryStep,
  runQuerySteps,
} from '@/lib/tauri-mock/__tests__/conformance-query'
import {
  canonicalOrder,
  clearMock,
  type Fixture,
  loadSeed,
  replayFixture,
  replayFixtureInSpace,
} from '@/lib/tauri-mock/__tests__/conformance-replay'
import {
  buildSnapshot,
  canonicalLabelMap,
  type NormalizedSnapshot,
} from '@/lib/tauri-mock/__tests__/conformance-snapshot'
import { blocks, blockTags, opLog, properties, unresolvedLinks } from '@/lib/tauri-mock/seed'

// ---------------------------------------------------------------------------
// Fixture loading
// ---------------------------------------------------------------------------

const FIXTURES_DIR = join(process.cwd(), 'conformance', 'fixtures')

/** Each `$LOCAL YYYY-MM-DDTHH:MM` of a fixture's text as the stored instant of
 *  that time in the host's zone. Twin of `local_times` in `conformance.rs`. */
function expandLocalTimes(text: string): string {
  return text.replaceAll(
    /\$LOCAL (\d{4}-\d\d-\d\dT\d\d:\d\d)/g,
    (_, local: string) => `${new Date(local).toISOString().slice(0, 16)}Z`,
  )
}

function loadFixtures(): Array<{ path: string; fixture: Fixture }> {
  return readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.json'))
    .toSorted()
    .map((f) => {
      const path = join(FIXTURES_DIR, f)
      return { path, fixture: JSON.parse(expandLocalTimes(readFileSync(path, 'utf8'))) as Fixture }
    })
}

// ---------------------------------------------------------------------------
// Tests — one per fixture
// ---------------------------------------------------------------------------

const fixtures = loadFixtures()

// Fixtures whose mock snapshot is a KNOWN, documented divergence from the
// backend-authored expected. The backend is the source of truth; these are
// fixtures where mirroring its behaviour in the mock is not a cheap/safe change
// — file an issue instead — or where a decision says the mock is not meant to
// mirror it. Each entry must have a `// DRIFT: …` note.
const DRIFT_SKIP = new Set<string>([
  // #891 fixed the Rust runner to author `expected` from the production ENGINE
  // path (dense-reproject positions) instead of the SQL-only fallback (gapped
  // provisional positions). `position_reproject_drift` now MATCHES the mock's
  // dense renumber, so it is no longer skipped.
  // #1775 RESOLVED: the mock's single-op `delete_block` / `restore_block`
  // handlers now mirror the backend's cascade — `delete_block` tombstones the
  // whole ACTIVE descendant subtree (`descendants_cte_active`) and
  // `restore_block` restores the SAME-COHORT contiguous chain
  // (`descendants_cte_cohort`, `deleted_at_ref`-keyed), preserving an
  // independently-deleted descendant. The `cascade_delete_subtree` and
  // `restore_after_cascade_independent_child` fixtures are therefore no longer
  // skipped and now assert mock == backend.
  //
  // DRIFT, decided in #5071: the markdown and bibliography grammar has
  // one implementation, in Rust, and the mock's markdown importer is a
  // deliberate approximation of it (`handlers/pages.ts`) while its bibliography
  // import is a stub, so this fixture pins the backend alone. So does the end
  // of a folder import, which links the references only the real import leaves.
  'markdown_imports',
  'link_import_anchors',
])

/**
 * Fixtures whose QUERY leg is a known divergence but whose SNAPSHOT leg agrees.
 *
 * Kept separate from {@link DRIFT_SKIP} deliberately. A read divergence says
 * nothing about the op replay behind it, and skipping a whole fixture for one
 * would darken assertions that PASS — the same "a skip that reads like
 * coverage" failure the `QUERY_STEPS_BACKEND_ONLY` guard in
 * `conformance-coverage.test.ts` exists to prevent. Every name here therefore
 * still asserts `mock == backend` on its snapshot; only its query steps are
 * unasserted. Each entry needs a `// DRIFT: …` note naming the issue or
 * the decision that keeps the mock out of it.
 *
 * ## Why the granularity is the FIXTURE and not the step
 *
 * A per-STEP skip set lived here briefly, to keep a diverging command from
 * darkening its passing siblings. It was removed because per-step skipping is
 * UNSOUND for the step shape this harness leans on hardest: a PAIR, where a
 * non-empty step and an `expect_empty` step are only meaningful TOGETHER.
 * `query_inherited_tags` is the case in point — its empty step pins that the
 * direct-tag reader does NOT answer the inherited tag, which proves something
 * only while the inherited reader is asserted to return that tag. Skip the
 * non-empty half and the survivor asserts `[] == []`: a mock whose
 * `list_tags_for_block` is a constant `() => []` passes it. The `expect_empty`
 * vacuity guard in `conformance-coverage.test.ts` cannot catch that, because
 * the step legitimately declared itself empty; the skip is what hollowed it.
 *
 * So: skipping any step of a pair must skip BOTH, and since a pair is the
 * normal shape here, the honest unit is the fixture. If per-step skipping is
 * ever reintroduced, it must name every step of the pair — and the guard that
 * decides which commands are differentially covered must count a step's
 * recorded ROWS, not merely its presence (see `QUERY_STEPS_BACKEND_ONLY`).
 */
const QUERY_DRIFT_SKIP = new Set<string>([
  // #3826 found four READ divergences and filed them rather than accommodating
  // them; #3870 / #3871 / #3872 / #3873 fixed all four in the MOCK:
  //   - #3870 `list_blocks` honours `limit` + the `(position, id)` keyset
  //     cursor (`query_list_blocks_pagination`),
  //   - #3871 the mock derives `block_tag_inherited` (`query_inherited_tags`),
  //   - #3872 `get_batch_properties` omits a property-less block
  //     (`query_batch_properties_empty_entry`),
  //   - #3873 `list_tags_for_block` sorts by tag id, so
  //     `query_point_reads_tags`'s `tags_two_surviving_in_id_order` step pins
  //     the sequence (every step does, since #4670).
  //
  // DRIFT, decided in #5071, and not a divergence to fix: the markdown
  // grammar has one implementation, in Rust, and the mock's renders are
  // deliberate approximations of it (`handlers/pages.ts`), so each step is
  // compared against a backend-authored sibling document on the Rust side
  // alone (`document_result` in conformance_query.rs).
  'markdown_documents',
])

/**
 * Fixtures with a {@link COMMANDS_BACKEND_ONLY} op that WRITES on the backend.
 * The mock leg skips that op, so their end state is the backend's
 * alone: the snapshot and query legs skip them. The command leg still compares
 * every other op's record, each of which comes before such a write. A fixture
 * whose other ops the mock models keeps such a write in a fixture of its own
 * (`tag_page_revert`, `revert_ops_by_ref`), so its end state stays compared.
 */
const BACKEND_ONLY_WRITE = new Set<string>([
  'edit_blocks_batch',
  'meeting_add',
  'restore_page_to_op',
  'revert_ops_by_ref',
  'tag_page_revert',
  'undo_todo_state_batch',
])

const MATCHES_FIXTURES = new Set([
  'query_related_blocks',
  'query_linked_page_blocks',
  'query_below_blocks',
  'query_page_globs_letter_case',
])

describe('tauri-mock ⇄ backend conformance (#763)', () => {
  beforeEach(() => {
    clearMock()
  })

  for (const { fixture } of fixtures) {
    const run = DRIFT_SKIP.has(fixture.name) || BACKEND_ONLY_WRITE.has(fixture.name) ? it.skip : it
    run(`fixture '${fixture.name}' — mock reproduces the backend-authored snapshot`, () => {
      expect(
        fixture.expected,
        `fixture '${fixture.name}' has no \`expected\` — author it with CONFORMANCE_UPDATE=1 on the Rust side`,
      ).not.toBeNull()

      expect(replayFixture(fixture)).toEqual(fixture.expected)
    })
  }

  // The READ leg. The op replay is identical; what differs is that the
  // fixture then calls query commands and diffs their projected responses
  // against the SAME backend-authored recording. Kept as its own `it` per
  // fixture so a query divergence names the query, not the snapshot.
  for (const { fixture } of fixtures) {
    const steps = (fixture.queries ?? []).filter((s) => !(s.command in QUERY_COMMANDS_BACKEND_ONLY))
    if (steps.length === 0) continue
    // A snapshot divergence invalidates the state the reads run over, so the
    // query leg skips for any of the sets.
    const run =
      DRIFT_SKIP.has(fixture.name) ||
      QUERY_DRIFT_SKIP.has(fixture.name) ||
      BACKEND_ONLY_WRITE.has(fixture.name)
        ? it.skip
        : it
    run(
      `fixture '${fixture.name}' — mock reproduces the backend-authored query results`,
      async () => {
        expect(
          fixture.expected_queries,
          `fixture '${fixture.name}' declares \`queries\` but has no \`expected_queries\` — ` +
            `author it with CONFORMANCE_UPDATE=1 on the Rust side`,
        ).toBeDefined()

        replayFixtureInSpace(fixture)

        const labels = canonicalLabelMap(canonicalOrder(fixture))
        const actual = await runQuerySteps(steps, labels)

        const names = new Set(steps.map((s) => s.name))
        expect(actual).toEqual(fixture.expected_queries?.filter((r) => names.has(r.name)))
      },
    )
  }

  // `run_advanced_query` is backend-only for its order, columns and pages. What
  // its filters on another block or on a page's name match is compared here, as a set.
  for (const { fixture } of fixtures) {
    if (!MATCHES_FIXTURES.has(fixture.name)) continue
    it(`fixture '${fixture.name}' — mock matches the blocks the backend matches`, async () => {
      replayFixtureInSpace(fixture)
      const labels = canonicalLabelMap(canonicalOrder(fixture))
      const matched = (results: readonly { name: string; rows: readonly string[] }[]) =>
        results.map(({ name, rows }) => ({ name, rows: rows.toSorted() }))
      const actual = await runQuerySteps(fixture.queries ?? [], labels)
      expect(matched(actual)).toEqual(matched(fixture.expected_queries ?? []))
    })
  }

  // The MUTATING-command leg: the return value or refusal of every
  // `via: "command"` op, projected like a query row and diffed against the
  // backend-authored `expected_ops`. Rides the SAME stamped replay as the
  // query leg, so a space-scoped refusal in the mock can fire.
  for (const { fixture } of fixtures) {
    const backendOnly = new Set(
      fixture.ops.filter((op) => op.command in COMMANDS_BACKEND_ONLY).map((op) => op.name),
    )
    const compared = fixture.ops.filter((op) => op.via === 'command' && !backendOnly.has(op.name))
    if (compared.length === 0) continue
    const run = DRIFT_SKIP.has(fixture.name) ? it.skip : it
    run(`fixture '${fixture.name}' — mock reproduces the backend-authored command results`, () => {
      expect(
        fixture.expected_ops,
        `fixture '${fixture.name}' has \`via: "command"\` ops but no \`expected_ops\` — ` +
          `author it with CONFORMANCE_UPDATE=1 on the Rust side`,
      ).toBeDefined()

      expect(replayFixtureInSpace(fixture)).toEqual(
        fixture.expected_ops?.filter((record) => !backendOnly.has(record.name)),
      )
    })
  }
})

// The command leg's declaration discipline, mirror of the Rust
// `check_declaration` tests. A committed fixture only ever takes the matching
// `expect_code` arm, so without these the mismatch arms never execute.
describe('#4670 a command op declares its refusal, kind and code alike', () => {
  it('accepts matching declarations', () => {
    expect(() => checkDeclaration('at', null, null, null, null)).not.toThrow()
    expect(() =>
      checkDeclaration('at', 'invalid_operation', null, 'invalid_operation', null),
    ).not.toThrow()
    expect(() =>
      checkDeclaration(
        'at',
        'validation',
        'DuplicatePageTitle',
        'validation',
        'DuplicatePageTitle',
      ),
    ).not.toThrow()
  })

  it('rejects an undeclared, stale or mismatched kind', () => {
    expect(() => checkDeclaration('at', null, null, 'not_found', null)).toThrow(
      /REFUSED with `not_found`, and the op did not declare it/,
    )
    expect(() => checkDeclaration('at', 'not_found', null, null, null)).toThrow(
      /but the command SUCCEEDED/,
    )
    expect(() => checkDeclaration('at', 'not_found', null, 'validation', null)).toThrow(
      /declares "expect_error": "not_found" but the command refused with `validation`/,
    )
  })

  it('rejects a code on a non-validation kind, and an undeclared, stale or mismatched code', () => {
    expect(() => checkDeclaration('at', 'not_found', 'InvalidGlob', 'not_found', null)).toThrow(
      /accompanies "expect_error": "validation" only/,
    )
    expect(() =>
      checkDeclaration('at', 'validation', null, 'validation', 'DuplicatePageTitle'),
    ).toThrow(/carries ValidationCode `DuplicatePageTitle`, and the op did not declare it/)
    expect(() => checkDeclaration('at', 'validation', 'InvalidGlob', 'validation', null)).toThrow(
      /declares "expect_code": "InvalidGlob" but the refusal carries no code/,
    )
    expect(() =>
      checkDeclaration('at', 'validation', 'InvalidGlob', 'validation', 'DuplicatePageTitle'),
    ).toThrow(/declares "expect_code": "InvalidGlob" but the refusal carries `DuplicatePageTitle`/)
  })
})

// ---------------------------------------------------------------------------
// The SNAPSHOT leg's vacuity guard
// ---------------------------------------------------------------------------

/**
 * The QUERY leg has had a vacuity guard since #3347: a step that records zero
 * rows must SAY so (`"expect_empty": true`), because `[] == []` passes having
 * compared nothing. The SNAPSHOT leg — every fixture, and the only assertion
 * the op-only fixtures carry — had no analogue. Nothing required a fixture's
 * `expected` to DIFFER from the state its seed alone produces, so a fixture
 * whose ops coincidentally leave the projection unchanged could be recorded by
 * `CONFORMANCE_UPDATE=1` and replayed forever, comparing two copies of the
 * seed and reading as coverage.
 *
 * The guard replays the seed ALONE and requires the recorded `expected` to
 * differ from it.
 *
 * ## Why `op_log_digest` is excluded, and why that is the whole point
 *
 * A naive "the snapshot changed" check compares the WHOLE snapshot, and every
 * fixture with at least one op passes it trivially: the op log grew, so
 * `op_log_digest.count` went from 0 to N. That check cannot fail for any
 * fixture the guard is meant to catch — it would be a second decorative unit
 * shipped by the batch that exists to delete decorative units. What must move
 * is the PROJECTED DOMAIN STATE (`blocks` / `properties` / `block_tags` /
 * `page_links`), which is what the mock and the backend are being differenced
 * on. So the comparison drops `op_log_digest` deliberately.
 *
 * ## Scope
 *
 * Applies to every fixture, not only the op-only ones. A fixture that carries
 * query steps is not exempt: its snapshot leg is a separate `it` asserting the
 * same thing, and an inert op list makes THAT assertion vacuous regardless of
 * how much its read leg proves.
 */
const SNAPSHOT_OPS_INERT: ReadonlyMap<string, string> = new Map<string, string>([
  // Fixtures whose ops legitimately leave the projected domain state
  // untouched, each with the reason.
  //
  // A waiver is the last resort, not the first: the sweep found two
  // inert fixtures (`restore_block`, `delete_property_reserved_key_clears_column`
  // — pure round trips whose `expected` equalled their seed-only snapshot) and
  // both were REPAIRED, each gaining a second block the ops treat differently.
  // Waiving them would have been cheaper and would have left two fixtures that
  // pass without testing anything. Only add an entry when no op sequence can
  // move the snapshot at all.
  [
    'property_def_writes',
    'the two writers touch `property_definitions` only, a table outside the ' +
      'projected snapshot (#3830), so no op sequence can move it; the returns ' +
      'and query steps carry the claim',
  ],
  [
    'property_def_undo',
    'the writers and their undo touch `property_definitions` only, outside the ' +
      'projected snapshot; the op digest, returns and query steps carry the claim',
  ],
  [
    'property_def_description',
    'the description writes touch `property_definitions` only, outside the ' +
      'projected snapshot; the op digest, returns and query steps carry the claim',
  ],
  [
    'attachment_removed_pictures',
    'delete_removed_pictures writes only the attachments table, which the snapshot does not project; ' +
      'its queries read the rows that are left.',
  ],
  [
    'attachment_removed_picture_undone',
    'delete_removed_pictures and its undo write only the attachments table, which the snapshot does ' +
      'not project; the query step reads the row back.',
  ],
  [
    'attachment_added_rows',
    'the adds touch `attachments` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      'attachment query steps carry the claim',
  ],
  [
    'peer_ref_writes',
    'the three writers touch `peer_refs` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      '`list_peer_refs` step carries the claim',
  ],
  [
    'reminder_settings_writes',
    'the writer touches `app_settings` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      '`get_reminder_settings` step carries the claim',
  ],
  [
    'reminder_text_writes',
    'the writer touches `app_settings` only, which is not one of the ' +
      "snapshot's five arrays, and no command reads it back (the Rust reminder " +
      'job does), so the returns, accepted or refused, carry the claim',
  ],
  [
    'sync_relay_settings_writes',
    'the writer touches `app_settings` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      '`get_sync_relay_settings` step carries the claim',
  ],
  [
    'keep_running_writes',
    'the writer touches `app_settings` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      '`get_keep_running` step carries the claim',
  ],
  [
    'page_alias_writes',
    'the writer touches `page_aliases` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move it; the " +
      '`get_page_aliases` / `resolve_page_by_alias` steps carry the claim',
  ],
  [
    'page_alias_undo',
    'the same table again (#5387): the alias ops and their reverses move ' +
      '`op_log_digest`, which this guard excludes, and the `get_page_aliases` ' +
      'steps carry the rest',
  ],
  [
    'attachment_writes',
    'the two writers touch `attachments` only, which is not one of the ' +
      "snapshot's five arrays, so no op sequence can move the DOMAIN half; " +
      'the ops they append still move `op_log_digest`, which this guard ' +
      'deliberately excludes, and the `list_attachments` step carries the rest',
  ],
  [
    'pairing_confirm',
    'the writer touches `peer_refs` and `app_settings` only, neither of them ' +
      "one of the snapshot's five arrays, and it appends no op either, so " +
      'nothing it does is expressible there; the `list_peer_refs` step carries ' +
      'the claim',
  ],
  [
    'pairing_start',
    'the host half writes the same two tables as `pairing_confirm` and appends ' +
      'no op either, so nothing it does is expressible in the five arrays; the ' +
      '`list_peer_refs` step carries the claim',
  ],
])

/**
 * Deep-compare two snapshot sections independently of key order. The mock
 * builds row objects in insertion order; the fixture JSON carries whatever
 * order `serde_json` wrote, so a plain `JSON.stringify` comparison would
 * report a difference that is not one.
 */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) =>
    val !== null && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).toSorted(([a], [b]) => a.localeCompare(b)),
        )
      : val,
  )
}

/** Every snapshot section EXCEPT `op_log_digest` — see the note above. */
function snapshotDomainOnly(
  snapshot: NormalizedSnapshot | Record<string, unknown>,
): Record<string, unknown> {
  const { op_log_digest: _opLogDigest, ...domain } = snapshot as Record<string, unknown>
  return domain
}

describe("#3966 every fixture's ops move the projected domain state", () => {
  beforeEach(() => {
    clearMock()
  })

  it('no fixture records an `expected` its seed alone already produces', () => {
    const inert: string[] = []
    const noOps: string[] = []
    for (const { fixture } of fixtures) {
      if (fixture.expected == null) continue // the per-fixture `it` above fails first
      if (SNAPSHOT_OPS_INERT.has(fixture.name)) continue
      if (fixture.ops.length === 0) {
        // A zero-op fixture is NOT inert, and saying so precisely matters more
        // than reddening on it. Its snapshot leg still differences the two SEED
        // LOADERS — `page_id` root resolution, position defaults, the reserved
        // columns — which is a real (if narrow) claim, and #1775 was exactly a
        // seed-loader divergence. What it cannot do is carry evidence about an
        // OP, so its evidence has to live in its query steps. A fixture with
        // neither ops nor queries asserts only that two seed loaders agree
        // about a state nothing then reads, which no `conformance/fixtures`
        // entry should be.
        if ((fixture.queries?.length ?? 0) === 0) noOps.push(fixture.name)
        continue
      }
      clearMock()
      loadSeed(fixture)
      // `canonicalOrder` reads created ids out of the op log, which is empty
      // here — so this is exactly the seed's own label vocabulary, and any
      // block the ops CREATE is missing from this snapshot, which is itself a
      // difference (correctly: a fixture that creates a block is not inert).
      const seedOnly = buildSnapshot(
        { blocks, properties, blockTags, opLog, unresolvedLinks },
        canonicalOrder(fixture),
      )
      if (
        canonicalJson(snapshotDomainOnly(seedOnly)) ===
        canonicalJson(snapshotDomainOnly(fixture.expected))
      ) {
        inert.push(fixture.name)
      }
    }

    expect(
      inert,
      `These fixtures record an \`expected\` identical to the snapshot their SEED ` +
        `alone produces ${JSON.stringify(inert)} — every op in them left ` +
        `blocks/properties/block_tags/page_links exactly as seeded, so the ` +
        `mock-vs-backend assertion compares two copies of the seed and passes ` +
        `having exercised nothing. \`CONFORMANCE_UPDATE=1\` will happily record ` +
        `such a snapshot and the replay will confirm it forever. FIX by giving ` +
        `the fixture ops that actually change state, or — if the no-op IS the ` +
        `behaviour under test — declare it in SNAPSHOT_OPS_INERT with the ` +
        `reason.`,
    ).toEqual([])

    expect(
      noOps,
      `These fixtures declare neither ops nor query steps ${JSON.stringify(noOps)}. ` +
        `All they assert is that the two SEED LOADERS agree about a state nothing ` +
        `then mutates or reads. Give them ops, give them query steps, or delete them.`,
    ).toEqual([])
  })

  // The guard's own falsification, kept in-tree so its reach is not a claim.
  // `op_log_digest` is what a whole-snapshot comparison would key on, and it
  // moves for EVERY fixture with an op — so a guard that failed to drop it
  // could not fail at all. These pin that it is dropped, in both directions.
  it('ignores `op_log_digest` and consults every other section', () => {
    const seedOnly = { blocks: [{ id: 'B1' }], op_log_digest: { count: 0, ops: [] } }
    const recorded = { blocks: [{ id: 'B1' }], op_log_digest: { count: 3, ops: [{ x: 1 }] } }
    // A grown op log alone does NOT make a fixture non-inert.
    expect(canonicalJson(snapshotDomainOnly(seedOnly))).toBe(
      canonicalJson(snapshotDomainOnly(recorded)),
    )
    // A moved domain row DOES.
    const moved = {
      blocks: [{ id: 'B1', content: 'edited' }],
      op_log_digest: { count: 0, ops: [] },
    }
    expect(canonicalJson(snapshotDomainOnly(seedOnly))).not.toBe(
      canonicalJson(snapshotDomainOnly(moved)),
    )
    // Key order is not a difference (the fixture JSON and the mock disagree
    // about it routinely).
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }))
  })

  // Every entry in the escape hatch must name a fixture that exists, and must
  // carry a reason — the same two-way staleness contract the query-leg
  // allowlists carry. Without this an entry survives the fixture it waives.
  it('SNAPSHOT_OPS_INERT names only live fixtures, each with a reason', () => {
    const names = new Set(fixtures.map(({ fixture }) => fixture.name))
    const stale = [...SNAPSHOT_OPS_INERT.keys()].filter((n) => !names.has(n))
    expect(
      stale,
      `SNAPSHOT_OPS_INERT names fixtures that no longer exist ${JSON.stringify(stale)}.`,
    ).toEqual([])
    const unreasoned = [...SNAPSHOT_OPS_INERT.entries()]
      .filter(([, reason]) => !reason.trim())
      .map(([name]) => name)
    expect(
      unreasoned,
      `SNAPSHOT_OPS_INERT entries with a blank reason ${JSON.stringify(unreasoned)}. ` +
        `An escape hatch from a vacuity guard must cost a sentence.`,
    ).toEqual([])
  })
})

// #3833 items 7/12 — the duplicate-step-name guard's own test. `runQuerySteps`
// calls `assertUniqueStepNames` on every fixture, but no fixture has a
// duplicate, so without this the guard body never executes and the check is
// decoration. The Rust twin's copy of this property lives in
// `conformance_query.rs::step_name_uniqueness_tests`.
describe('#3833 query step names are unique within a fixture', () => {
  const step = (name: string): QueryStep => ({ name, command: 'list_page_links', args: {} })

  it('accepts distinct names', () => {
    expect(() => assertUniqueStepNames([step('a'), step('b'), step('c')])).not.toThrow()
    expect(() => assertUniqueStepNames([])).not.toThrow()
  })

  it('rejects a duplicate and names every offender once', () => {
    expect(() => assertUniqueStepNames([step('a'), step('b'), step('a')])).toThrow(
      /duplicate query step name\(s\) \["a"\]/,
    )
    // Three copies of one name report it once, not twice.
    expect(() => assertUniqueStepNames([step('a'), step('a'), step('a')])).toThrow(
      /duplicate query step name\(s\) \["a"\]/,
    )
    // Two distinct duplicated names are both reported.
    expect(() => assertUniqueStepNames([step('a'), step('b'), step('a'), step('b')])).toThrow(
      /duplicate query step name\(s\) \["a","b"\]/,
    )
  })

  // The two twins must AGREE on a step with no usable `name`.
  // `QueryStep.name` is typed `string`, but the fixture is an unvalidated
  // `JSON.parse(...) as Fixture`, so this is reachable. Unchecked, `undefined`
  // flowed into the `Set` and this side reported a duplicate of `[null]` —
  // a name no step has — while the Rust twin dropped the step in silence.
  // TWO nameless steps, because that is the shape that fabricated the `[null]`
  // (one alone collided with nothing); plus a non-string `name`, the other half
  // of what the Rust `as_str()` rejects. The Rust twin runs the same three.
  it('rejects a step with no string name, as the Rust twin does', () => {
    const nameless = [
      { command: 'list_page_links', args: {} },
      { command: 'list_page_links', args: {} },
      { name: 7, command: 'list_page_links' },
    ] as unknown as QueryStep[]
    expect(() => assertUniqueStepNames(nameless)).toThrow(
      /query step\(s\) at index \[0,1,2\] with no string `name`/,
    )
  })

  // The CALL SITE, not just the body: a guard function that is tested in
  // isolation and never wired in is the half-covered pair this repo has
  // shipped before. `runQuerySteps` must reject before it replays anything.
  it('is enforced by runQuerySteps itself, before any step is replayed', async () => {
    await expect(runQuerySteps([step('dup'), step('dup')], new Map())).rejects.toThrow(
      /duplicate query step name\(s\) \["dup"\]/,
    )
  })
})
