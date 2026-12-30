/**
 * Post-op READ-command query steps for the conformance harness
 * (TS / tauri-mock side).
 *
 * This is the twin of `src-tauri/tests/command_integration/conformance_query.rs`.
 * The backend AUTHORS each fixture's `expected_queries` (via the same
 * `CONFORMANCE_UPDATE=1` flow that authors `expected`); this module replays the
 * SAME `queries` steps through the tauri-mock and produces the SAME projection,
 * so one recorded expectation binds both implementations.
 *
 * Keep the two in lockstep: the arg-token expansion, the per-command wire-key
 * table, the row-token grammar, the canonical relabeling and the sort rule are
 * duplicated deliberately, exactly as `conformance-snapshot.ts` duplicates the
 * snapshot builder.
 *
 * Two capabilities beyond "read the ids out of the envelope": a row
 * token may carry ATTRIBUTES so a projection bug that keeps the right ids is
 * still visible ({@link TokenSpec}), and a step may take its page cursor from
 * an earlier step's `next_cursor` ({@link QueryStep.cursor_from}) so a fixture
 * can pin a SECOND page.
 *
 * Two more since: a step records the `AppErrorKind` of a command that REFUSED
 * ({@link QueryResult.error}), and the keyset SHAPE of the cursor it
 * minted ({@link cursorShape}). The cursor BYTES are still never
 * recorded.
 *
 * ## The space model is fabricated on both sides
 *
 * The backend scopes a block via the `blocks.space_id` COLUMN, which the Rust
 * runner stamps out-of-band with `assign_all_to_test_space`. The mock has the
 * same column, and `stampMockSpace` is the mirror image of the Rust stamp —
 * without it every space-scoped read returns empty on the mock and the two
 * stacks would "agree" only on emptiness. It is called BOTH before and after
 * the op replay (mirroring the Rust runner's two `assign_all_to_test_space`
 * calls) and writes the column directly with no op-log entry, which the #763
 * snapshot does not project.
 */

import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, opLog } from '@/lib/tauri-mock/seed'

const ENGINE_SEMANTICS =
  'engine semantics (#6529); asserted by the backend, and on the bridge by the ' +
  'REAL_BACKEND_SPECS specs'

/**
 * Read commands whose query steps the mock leg does not run: the mock
 * answers them with a thin stub (`handlers/search.ts`), so their steps pin the
 * engine on the backend alone. `conformance.test.ts` drops these steps and
 * `conformance-coverage.test.ts` counts them as backend-only. The filters
 * of `query_random_filters.json` run on both, in `query-random-filters.test.ts`.
 */
export const QUERY_COMMANDS_BACKEND_ONLY: Readonly<Record<string, string>> = {
  search_blocks: ENGINE_SEMANTICS,
  search_blocks_partitioned: ENGINE_SEMANTICS,
  run_advanced_query: ENGINE_SEMANTICS,
  filtered_blocks_query: ENGINE_SEMANTICS,
}

/**
 * The harness space id. MUST equal `TEST_SPACE_ID` in
 * `src-tauri/tests/command_integration/common.rs` — fixtures never spell it
 * out, they use the `$SPACE` token which both runners expand to this literal.
 */
export const CONFORMANCE_SPACE_ID = '01TESTSPACE000000000000001'

/** Token expanded to {@link CONFORMANCE_SPACE_ID} in every query-step arg. */
const SPACE_TOKEN = '$SPACE'

export interface QueryStep {
  name: string
  command: string
  args?: Record<string, unknown>
  /**
   * Opt OUT of comparing `rows` in the order the command returned
   * them, NAMING why the two stacks' orders are not comparable. Ordered is the
   * default; a bare `true` is rejected here and by the Rust twin, because an
   * escape hatch nobody has to justify is one every step takes.
   *
   * Two benign reasons, and no others. The command has NO `ORDER BY`, so its
   * sequence is the query plan's rather than a contract — the three current
   * opt-outs, all point reads. Or its terminal sort key is the RAW block id
   * over rows the fixture created through ops, which are a random ULID on the
   * backend and a mock-local id in the mock. Two stacks that both sort and
   * disagree is a divergence to fix: #3821 (`run_advanced_query` ordered
   * `b.id ASC`, the engine `b.id DESC`) and #3873 (`list_tags_for_block` in
   * insertion order) both hid behind the old set comparison and were found
   * head-on, not by it.
   */
  unordered?: string
  /**
   * Take this step's page cursor from the `next_cursor` an EARLIER step of the
   * same fixture returned — the only honest way to spell "the second page",
   * since the cursor is an opaque per-stack keyset blob. Both runners feed each
   * stack its OWN cursor, so the recorded comparison is over the rows the page
   * contains (an ordering divergence changes WHICH rows a page holds).
   */
  cursor_from?: string
  /**
   * DECLARATION, not input: this runner and its Rust twin both ignore it
   * completely, and nothing about the replay or the projection changes if it
   * is added, removed or wrong here. It exists for the guards that read the
   * fixture FILE — see "Declaration keys" below.
   *
   * "The empty result this step records is the assertion, not an accident."
   * Required on any step whose recorded `rows` is `[]` without a recorded
   * `error`: an empty projection is authored and compared exactly like a
   * populated one, so a step whose args select nothing passes the differential
   * having compared nothing. #3937: a DECLARED-empty step also counts as live
   * coverage of its branch, since a mock answering with rows fails it — an
   * undeclared one does not.
   */
  expect_empty?: boolean
  /**
   * DECLARATION, not input, exactly like {@link QueryStep.expect_empty}: the
   * `AppErrorKind` wire string ({@link QueryResult.error}) this step's command
   * is expected to REFUSE with.
   *
   * "The refusal is the point." Required on any step that records an `error`.
   * `run_step` propagates production errors rather than `expect`ing
   * them, which is what made an intended refusal expressible — and
   * also what made a fixture-authoring mistake (an out-of-range `limit`, a bad
   * argument combination, a malformed id) record as `"error": "validation"`
   * instead of panicking. Both look identical downstream, so the author says
   * which was meant.
   *
   * ## Declaration keys
   *
   * Every key in this group is inert to BOTH runners and enforced elsewhere,
   * in two places that must agree:
   *
   * - `run_query_steps` in the Rust twin, at AUTHORING time — it panics on a
   *   non-string `expect_error`, an undeclared refusal, a declaration that
   *   succeeded and a declaration naming a different kind, all before
   *   `CONFORMANCE_UPDATE=1` can write the recording. This is the gate that
   *   actually stops a mistake reaching a fixture.
   * - the `#3083 conformance-coverage ratchet` suite in
   *   `conformance-coverage.test.ts`, over the fixture FILE — the same four
   *   arms plus `expect_empty`'s (`vacuous`, `staleEmptyClaim`,
   *   `misdeclaredRefusal`, and a `comment` requirement on both keys). It
   *   catches a hand-edit with no Rust toolchain and names every offender at
   *   once, and it is where the liveness verdict reads the declarations.
   */
  expect_error?: string
  /**
   * Which NEGATIVE the declaration above pins, in prose. Required alongside
   * `expect_empty` and alongside `expect_error` (enforced by the ratchet, not
   * here): both keys are escape hatches from a guard, and a bare one waves off
   * a step that is empty — or that refuses — by MISTAKE as cheaply as one that
   * is so on purpose. Inert here.
   */
  comment?: string
}

export interface QueryResult {
  name: string
  rows: string[]
  has_more: boolean | null
  total_count: number | null
  /**
   * The keyset SHAPE of this step's `next_cursor`, or `null` when it minted
   * none. See {@link cursorShape} for what the shape holds and why the
   * raw bytes are deliberately not it.
   */
  cursor: string | null
  /**
   * The `AppErrorKind` wire string when the command REFUSED, else `null`.
   * A refusal is an answer — `get_block` 404s a tombstone — and
   * recording it is what lets a fixture step pin one.
   */
  error: string | null
}

// ---------------------------------------------------------------------------
// Arg-token expansion (mirror of `expand_query_args` in the Rust twin)
// ---------------------------------------------------------------------------

const SEED_LABEL = /^S\d+$/
/** `\d{1,6}`, as `resolveOpArgId` bounds it in `conformance-replay.ts`. */
const CREATED_LABEL = /^C(\d{1,6})$/

/**
 * The ids of blocks CREATED by the ops replayed so far, in op order,
 * read from the mock op_log's `create_block` entries. This is the mock twin of
 * the Rust runner's `read_created_block_ids_in_op_order`, and it is what makes
 * a `Cn` label resolvable, in an op arg (`expandOpArgs`) and in a query arg.
 */
export function createdBlockIdsInOpOrder(): string[] {
  const out: string[] = []
  for (const entry of opLog) {
    if (entry.op_type !== 'create_block') continue
    let id: unknown
    try {
      id = (JSON.parse(entry.payload) as Record<string, unknown>)['block_id']
    } catch {
      continue // malformed payload: no create id to contribute
    }
    if (typeof id === 'string' && !out.includes(id)) out.push(id)
  }
  return out
}

/** `$SPACE`, `Sn`, and `Cn` — the n-th block the ops created, failing closed
 *  past the last one. Mirror of `expand_token` in the Rust twin. */
function expandToken(s: string, createdIds: readonly string[]): string {
  if (s === SPACE_TOKEN) return CONFORMANCE_SPACE_ID
  if (SEED_LABEL.test(s)) return s.padStart(26, '0')
  const created = CREATED_LABEL.exec(s)
  if (created) {
    const n = Number(created[1])
    const id = n >= 1 ? createdIds[n - 1] : undefined
    if (id == null) {
      throw new Error(
        `conformance query arg '${s}' names the ${n}th op-created block, but the ops ` +
          `created ${createdIds.length}`,
      )
    }
    return id
  }
  return s
}

export function expandQueryArgs(v: unknown, createdIds: readonly string[]): unknown {
  if (typeof v === 'string') return expandToken(v, createdIds)
  if (Array.isArray(v)) return v.map((val) => expandQueryArgs(val, createdIds))
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = expandQueryArgs(val, createdIds)
    }
    return out
  }
  return v
}

// ---------------------------------------------------------------------------
// Per-command wire-key table (mirror of the Rust `run_step` arms)
// ---------------------------------------------------------------------------

/**
 * Where the row array lives in a command's response. Most read commands answer
 * with a pagination envelope (`{ items, has_more, total_count }`), but some
 * return the rows BARE — a flat `Vec<T>`, or a single `Option<T>` — with no
 * envelope at all.
 */
type RowsLocation =
  /** The envelope holds the row array under this key. */
  | { readonly kind: 'key'; readonly key: string }
  /** The response IS the row array (a bare `Vec<T>` command). */
  | { readonly kind: 'bare-array' }
  /** The response IS one row, or null/undefined for a miss (`Option<T>`). */
  | { readonly kind: 'bare-row' }
  /**
   * The response IS one bare scalar (`count_trash`'s `i64`), with no
   * row identity to hang a token on, so the whole answer becomes the single
   * token `<head>#value=<n>`. `token` is inert for this shape: there is no row
   * to build one from.
   */
  | { readonly kind: 'value'; readonly head: string }
  /**
   * The response IS a keyed COUNT map: `HashMap<K, number>`
   * (`count_backlinks_batch`, `trash_descendant_counts`) or the nested
   * `HashMap<K, HashMap<K2, number>>` (`count_agenda_batch_by_source`). Each
   * entry projects `<key>#count=<n>`, `<key>-><subkey>#count=<n>` for the
   * nested form — see {@link countMapTokens}, the mirror of `count_map_tokens`
   * in the Rust twin, which carries the rationale. `token` is inert for this
   * shape, as it is for `value`: there is no row to build one from.
   */
  | { readonly kind: 'count-map' }
  /**
   * The response holds several `PageResponse` partitions under `keys` (#3823 —
   * `search_blocks_partitioned`'s `{ pages, blocks }`). Every row carries its
   * partition as an attribute and each partition closes with its own
   * `<key>#has_more=<bool>` token, so two independently-capped envelopes become
   * one comparable row list; `hasMoreKey` / `totalKey` stay `null`.
   */
  | { readonly kind: 'partitions'; readonly keys: readonly string[] }
  /** The response is a `HashMap<K, Row>`; each entry projects `K-><row>`. */
  | { readonly kind: 'map-of-row' }
  /**
   * The response is a `PageBuffer`: each line of its `text` is one
   * row, the tuple of the id its `line_ids` entry gives it (or `line` for
   * none) and the line. MUST match the `get_page_buffer` arm in the Rust twin.
   */
  | { readonly kind: 'buffer-lines' }
  /**
   * The response is a `HashMap<K, Row[]>`; each entry projects one `K-><row>`
   * per element, and `K->(none)` when the key is present holding an EMPTY
   * array. That last case is the point: `get_batch_properties_inner` OMITS a
   * block with no properties, so "key absent" vs "key present holding `[]`" is
   * a real difference a flattened projection would hide.
   */
  | { readonly kind: 'map-of-rows' }
  /**
   * The response is a `GroupedBacklinkResponse`: `groups[]` of
   * `{ page_id, page_title, blocks, truncated }` and no flat row list. Each
   * group projects a head, one `page_id-><row>` per member (or `->(none)`), and
   * the envelope closes with a `filtered#…` trailer — see
   * {@link backlinkGroupTokens}.
   */
  | { readonly kind: 'backlink-groups' }

/**
 * How one row becomes a token.
 *
 *     token := head ("#" attr-name "=" attr-value)*
 *     head  := <id> | <id> "->" <id> | <opaque key>
 *
 * {@link relabelToken} rewrites both sides of an arrow head AND every attr
 * value through the canonical `Bn` map. Attributes exist because an id-only
 * token cannot see a projection bug — the right rows with the wrong `page_id`,
 * the wrong `deleted` flag or the wrong typed value compare equal. Two rules
 * keep them comparable: never attach a clock-derived column verbatim
 * (`deleted_at` normalises to the `DELETED` sentinel the snapshot uses),
 * and never attach content containing `#` or `->`.
 */
type TokenSpec =
  /**
   * `row[idKey]`, plus one `#key=value` segment per `attrKeys` entry, then one
   * `#key=<element>` segment per element of each `listKeys` list (`#key=null`
   * for none), so each element relabels as an id-valued attribute does. Mirror
   * of `list_segments` in the Rust twin.
   */
  | {
      readonly kind: 'id'
      readonly idKey: string
      readonly attrKeys?: readonly string[]
      readonly listKeys?: readonly string[]
    }
  /** The `list_page_links` edge pair — an edge's stable name is both ends — and its weight. */
  | { readonly kind: 'pair' }
  /** A `PropertyRow`: `key#<ValueType>=<value>`. */
  | { readonly kind: 'property' }
  /** The row IS a bare string (the tag-id readers) — relabeled like any id. */
  | { readonly kind: 'scalar' }
  /**
   * A bare struct with no id (`ReminderSettings`): a FIXED head plus
   * one `#key=value` segment per `attrKeys` entry — the row-shaped cousin of
   * the `value` location's `<head>#value=<n>`.
   */
  | { readonly kind: 'headed'; readonly head: string; readonly attrKeys: readonly string[] }
  /**
   * The row is a JSON ARRAY (a Rust tuple), so no key exists for `id`'s
   * `idKey` to name: element 0 is the head and every later element an attribute
   * under the name at the same index of `names`. MUST match `tuple_token` in
   * the Rust twin, which zips the same array against the same names.
   */
  | { readonly kind: 'tuple'; readonly names: readonly string[] }
  /** An `AttachmentRow`, per {@link attachmentToken}. */
  | { readonly kind: 'attachment' }

interface WireShape {
  /** How the row array is located in the response. */
  rows: RowsLocation
  /** How each located row becomes a comparable token. */
  token: TokenSpec
  /** Envelope key for the scalar, or `null` when the response has no envelope
   *  to carry one — both runners then report `null`. */
  hasMoreKey: string | null
  totalKey: string | null
  /** Envelope key holding the next page cursor. Defaults to the `PageResponse`
   *  key `next_cursor`; `run_advanced_query` answers in camelCase. Read to
   *  thread a `cursor_from` chain AND, since #3893, projected through
   *  {@link cursorShape} into the recorded `cursor` field — no longer "never
   *  recorded". */
  cursorKey?: string
  /**
   * Also project `groups`, the GROUPED-mode payload, and append
   * it to the row tokens. Mirror of `group_tokens` in the Rust twin, which
   * carries the full rationale; the two modes are mutually exclusive
   * (`groupBy` absent fills `rows`, present fills `groups`), so exactly one
   * side of the concatenation ever contributes and flat steps are unchanged.
   *
   * Set on `run_advanced_query` only — it is the sole command with a grouped
   * response shape.
   */
  groups?: true
}

/**
 * Attributes carried by every `BlockRow`-shaped row. MUST match `BLOCK_ATTRS`
 * in the Rust twin.
 */
const BLOCK_ATTRS = ['parent_id', 'page_id', 'position', 'deleted_at'] as const

/** Attributes of a `ResolvedBlock` — `title` is the RENAMED `content` column
 *  and `deleted` the derived tombstone flag. Mirrors `RESOLVED_ATTRS`. */
const RESOLVED_ATTRS = ['title', 'block_type', 'deleted', 'page_id'] as const

/**
 * The wire keys each command's response is read through. Deliberately literal:
 * a mock handler that returns the right rows under the wrong envelope key
 * projects to an EMPTY `rows` and fails, rather than being normalised into
 * agreement by a shape-tolerant extractor.
 */
const PAGED = { kind: 'key', key: 'items' } as const
const ID_TOKEN = { kind: 'id', idKey: 'id' } as const
const BLOCK_TOKEN = { kind: 'id', idKey: 'id', attrKeys: BLOCK_ATTRS } as const
/** A `TagCacheRow`: `updated_at` is a clock and stays off the token. */
const TAG_TOKEN = { kind: 'id', idKey: 'tag_id', attrKeys: ['name', 'usage_count'] } as const
/** A `HistoryEntry`. Its head is the `op_type`, not an id — see the
 *  `list_page_history` entry below for why that is the whole vocabulary. */
const HISTORY_TOKEN = {
  kind: 'id',
  idKey: 'op_type',
  attrKeys: ['is_replicated', 'is_undo', 'agent'],
} as const
/** A `PropertyDefinition`: the registry `key` plus what the
 *  declaration says. `created_at` is a wall clock and stays off the token.
 *  `multiple?` and `description?` are on it only when the row carries
 *  them. MUST match `PROPERTY_DEF_ATTRS` in the Rust twin. */
export const PROPERTY_DEF_ATTRS = [
  'value_type',
  'options',
  'builtin',
  'multiple?',
  'description?',
] as const
const PROPERTY_DEF_TOKEN = {
  kind: 'id',
  idKey: 'key',
  attrKeys: PROPERTY_DEF_ATTRS,
} as const
/** An `AttachmentRow`: the attachment id plus every other column.
 *  `created_at` is fixture-authored epoch-ms on a seeded row, not a clock, and
 *  it is the sort key the ordered steps pin. MUST match `ATTACHMENT_ATTRS` in
 *  the Rust twin. */
const ATTACHMENT_ATTRS = [
  'block_id',
  'filename',
  'mime_type',
  'size_bytes',
  'fs_path',
  'created_at',
  'content_hash',
] as const
/** The columns of an op-added attachment the caller supplied; its `id`,
 *  `fs_path`, `content_hash` and `created_at` are minted per stack. MUST match
 *  `ADDED_ATTACHMENT_ATTRS` in the Rust twin. */
const ADDED_ATTACHMENT_ATTRS = ['block_id', 'filename', 'mime_type', 'size_bytes'] as const

/** The id of each attachment an `add_attachment` op added, in op order: the
 *  n-th is what an `An` label names. Rust twin: `added_attachment_ids` in
 *  `conformance.rs`. */
export function addedAttachmentIds(): string[] {
  const added: string[] = []
  for (const entry of opLog) {
    if (entry.op_type !== 'add_attachment') continue
    const id = (JSON.parse(entry.payload) as Record<string, unknown>)['attachment_id'] as string
    if (!added.includes(id)) added.push(id)
  }
  return added
}

/** An `AttachmentRow` token: an op-added row as `An#<the caller's columns>`,
 *  the label an `attachmentId` arg names it by, a seeded row whole. Rust twin:
 *  `attachment_token`. */
function attachmentToken(row: Record<string, unknown>): string {
  const n = addedAttachmentIds().indexOf(row['id'] as string) + 1
  return n === 0
    ? idToken(row, 'id', ATTACHMENT_ATTRS)
    : idToken({ ...row, id: `A${n}` }, 'id', ADDED_ATTACHMENT_ATTRS)
}
const ATTACHMENT_TOKEN = { kind: 'attachment' } as const
/** A `LinkMetadata`: the url plus every other column. `fetched_at` is
 *  fixture-authored epoch-ms on a seeded row, not a clock. MUST match
 *  `LINK_METADATA_ATTRS` in the Rust twin. */
const LINK_METADATA_TOKEN = {
  kind: 'id',
  idKey: 'url',
  attrKeys: ['title', 'favicon_url', 'description', 'fetched_at', 'auth_required', 'not_found'],
} as const
/** A `PeerRef`: the `peer_id` plus the other twelve columns
 *  `list_peer_refs` selects, in SELECT order. The three timestamps are
 *  fixture-authored epoch-ms on a seeded row, not a clock. MUST match
 *  `PEER_REF_ATTRS` in the Rust twin. */
const PEER_REF_TOKEN = {
  kind: 'id',
  idKey: 'peer_id',
  attrKeys: [
    'last_hash',
    'last_sent_hash',
    'synced_at',
    'streamed_at',
    'reset_count',
    'last_reset_at',
    'cert_hash',
    'device_name',
    'remote_device_name',
    'last_address',
    'endpoint_id',
    'unpaired_by_peer_at_ms',
  ],
} as const
/** An `McpAgent`: keyed by name, since a created agent's id, token
 *  and `created_at_ms` are minted per stack. MUST match `MCP_AGENT_ATTRS` and
 *  the `list_mcp_agents` arm in the Rust twin. */
const MCP_AGENT_TOKEN = {
  kind: 'id',
  idKey: 'name',
  attrKeys: ['mode', 'last_used_ms'],
  listKeys: ['space_ids', 'read_only_space_ids'],
} as const
/** The `ReminderSettings` struct: no id, so a fixed head. MUST match
 *  the `get_reminder_settings` arm in the Rust twin. */
const REMINDER_SETTINGS_TOKEN = {
  kind: 'headed',
  head: 'reminder_settings',
  attrKeys: ['enabled', 'time'],
} as const

/** The `SyncRelaySettings` struct: no id, so a fixed head. MUST match
 *  the `get_sync_relay_settings` arm in the Rust twin. */
const SYNC_RELAY_SETTINGS_TOKEN = {
  kind: 'headed',
  head: 'sync_relay_settings',
  attrKeys: ['enabled'],
} as const

/** The `CompactionStatus` struct: no id, so a fixed head.
 *  `oldest_op_date` is deliberately absent — it is `MIN(op_log.created_at)`,
 *  a clock read during the replay. MUST match the `get_compaction_status` arm
 *  in the Rust twin. */
const COMPACTION_STATUS_TOKEN = {
  kind: 'headed',
  head: 'compaction_status',
  attrKeys: ['total_ops', 'eligible_ops', 'retention_days'],
} as const

/** `preview_property_merge`'s `PropertyMergeCounts` (#5841 S2): no id, so a fixed head. */
const PROPERTY_MERGE_COUNTS_TOKEN = {
  kind: 'headed',
  head: 'property_merge_counts',
  attrKeys: ['moved', 'dropped'],
} as const

/** `preview_property_type_change`'s `PropertyTypeChangeCounts` (#5841 S3): no id, so a fixed head. */
const PROPERTY_TYPE_CHANGE_COUNTS_TOKEN = {
  kind: 'headed',
  head: 'property_type_change_counts',
  attrKeys: ['converted', 'unfit'],
} as const

/** `preview_unfit_property_move`'s `UnfitMoveCounts`: no id, so a fixed head. */
const UNFIT_MOVE_COUNTS_TOKEN = {
  kind: 'headed',
  head: 'unfit_move_counts',
  attrKeys: ['moved', 'occupied', 'unfit_there'],
} as const

/** `resolve_page_title`'s `ResolvedPageTitle`: no id when no page holds the title. */
const RESOLVED_PAGE_TITLE_TOKEN = {
  kind: 'headed',
  head: 'resolved_page_title',
  attrKeys: ['page_id', 'title'],
} as const

/** `resolve_page_by_alias`'s `(page_id, title)` hit. */
const PAGE_ALIAS_HIT_TOKEN = { kind: 'tuple', names: ['page_id', 'title'] } as const
/** `list_page_aliases_by_prefix`'s `(page_id, alias, title)` rows. */
const PAGE_ALIAS_PREFIX_TOKEN = { kind: 'tuple', names: ['page_id', 'alias', 'title'] } as const

const WIRE: Readonly<Record<string, WireShape>> = {
  run_advanced_query: {
    rows: { kind: 'key', key: 'rows' },
    token: ID_TOKEN,
    hasMoreKey: 'hasMore',
    totalKey: 'totalCount',
    cursorKey: 'nextCursor',
    groups: true,
  },
  filtered_blocks_query: {
    rows: PAGED,
    token: ID_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  list_pages_with_metadata: {
    rows: PAGED,
    token: ID_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // ── Boundary steps over the property and tag filters ──
  query_by_property: {
    rows: PAGED,
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  query_by_tags: {
    rows: PAGED,
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  search_blocks: { rows: PAGED, token: ID_TOKEN, hasMoreKey: 'has_more', totalKey: 'total_count' },
  search_blocks_partitioned: {
    rows: { kind: 'partitions', keys: ['pages', 'blocks'] },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_undated_tasks: {
    rows: PAGED,
    token: ID_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // An edge is a PAIR, so its stable token is `source->target`; `truncated` /
  // `total` map onto the same two scalars every other command reports.
  list_page_links: {
    rows: { kind: 'key', key: 'edges' },
    token: { kind: 'pair' },
    hasMoreKey: 'truncated',
    totalKey: 'total',
  },
  // A backlink row is the SOURCE block, so it carries the block attributes:
  // the right ids under the wrong `page_id` (the grouping key the backlink UI
  // renders by) must not compare equal.
  get_backlinks: {
    rows: PAGED,
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // The two GROUPED siblings answer with a `GroupedBacklinkResponse`;
  // `backlinkGroupTokens` mirrors `backlink_groups_result` in the Rust twin.
  list_backlinks_grouped: {
    rows: { kind: 'backlink-groups' },
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  list_unlinked_references: {
    rows: { kind: 'backlink-groups' },
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // The collapsed panel's count-only read answers the same envelope
  // with no groups, so only the trailer and `total_count` are recorded.
  count_unlinked_references: {
    rows: { kind: 'backlink-groups' },
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // ── Op-log history ──
  //
  // A `HistoryEntry` has no id the two stacks share: `device_id`, `seq` and
  // `created_at` are op identities each stack generates independently, and
  // `payload` is a JSON blob carrying stack-local ids and free text, so no
  // stack could match the other's.
  // `op_type` is what remains, and it is what the op-log digest already
  // compares cross-stack; `is_replicated` rides along because it is the one
  // other per-entry column both stacks fill (migration 0099) and what keeps a
  // foreign op out of a revert, and `agent` because the History row badges it.
  // A fixture using these steps therefore has to pick ops whose TYPES
  // discriminate — see `query_history.json`.
  list_page_history: {
    rows: PAGED,
    token: HISTORY_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  get_block_history: {
    rows: PAGED,
    token: HISTORY_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },

  // Journal reads answer BARE — `get_journal_page_by_date` with one row or
  // null, `list_journal_pages_in_range` with a flat array. There is no
  // envelope, so neither scalar exists and both runners report `null`.
  get_journal_page_by_date: {
    rows: { kind: 'bare-row' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_journal_pages_in_range: {
    rows: { kind: 'bare-array' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Trash roots and the unpaginated page listings ──
  //
  // `list_trash` serves tombstones, so its tokens carry the block attributes:
  // a root listed without its `deleted_at`, or a cascade child served as a
  // root of its own, must not compare equal to the backend's answer.
  list_trash: {
    rows: PAGED,
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  search_trash: {
    rows: PAGED,
    token: { kind: 'id', idKey: 'id', attrKeys: ['deleted_at', 'inside'] },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // The trash BADGE's count, beside the listing it counts: a bare `i64`, so
  // the token is the value itself and both scalars stay `null`.
  count_trash: {
    rows: { kind: 'value', head: 'count_trash' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // The trash listing's per-root cascade badge, beside the listing it
  // annotates: a keyed count map, so the token is `<root>#count=<n>`
  // and both scalars stay `null`. Unscoped — the command takes only ids.
  trash_descendant_counts: {
    rows: { kind: 'count-map' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // The backlink badge's counts, the same keyed-count shape over
  // `block_links`.
  count_backlinks_batch: {
    rows: { kind: 'count-map' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // A page's per-block reference counts, the same keyed-count shape.
  count_backlinks_in_page: {
    rows: { kind: 'count-map' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // A page's outgoing links; mirrors `OUTGOING_LINK_ATTRS` in the Rust twin.
  list_outgoing_links: {
    rows: PAGED,
    token: {
      kind: 'id',
      idKey: 'source_id',
      attrKeys: ['target_id', 'kind', 'target_page_id', 'target_page_title'],
    },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // The calendar's per-day agenda counts — the NESTED keyed map
  // (`date -> source -> count`), projected `<date>-><source>#count=<n>`.
  count_agenda_batch_by_source: {
    rows: { kind: 'count-map' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // Bare `Vec<Draft>`. Only `block_id` and `content` are comparable:
  // `updated_at` is a wall clock and the two anchor columns carry an op-log
  // `(device_id, seq)` coordinate each stack mints for itself. Their SEMANTICS
  // are pinned by outcome instead — a superseded draft leaves no row and
  // appends no op.
  list_drafts: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'block_id', attrKeys: ['content'] },
    hasMoreKey: null,
    totalKey: null,
  },
  // Bare `Vec<SpaceRow>`, no envelope. `name` and `accent_color` ride
  // as attributes because the id alone cannot see either property write, and
  // both are what `create_space` puts on the block.
  list_spaces: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'id', attrKeys: ['name', 'accent_color'] },
    hasMoreKey: null,
    totalKey: null,
  },
  // The task columns ride as attributes: the graph's filters read them.
  list_all_pages_in_space: {
    rows: { kind: 'bare-array' },
    token: {
      kind: 'id',
      idKey: 'id',
      attrKeys: ['todo_state', 'priority', 'due_date', 'scheduled_date'],
    },
    hasMoreKey: null,
    totalKey: null,
  },
  list_template_page_ids_in_space: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },
  list_all_tags_in_space: {
    rows: { kind: 'bare-array' },
    token: TAG_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_tags_by_prefix: {
    rows: { kind: 'bare-array' },
    token: TAG_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_property_keys: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },
  list_property_values: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },

  // ── The property-definition registry ──
  //
  // Seeded on both stacks by a fixture's `seed.property_defs` section, which
  // is what lifted the "registry, not projected block state" waiver on these
  // two. `list_property_defs` is `ORDER BY key ASC` on the backend, so the
  // ordered comparison pins the mock's sort rather than its insertion order.
  list_property_defs: {
    rows: PAGED,
    token: PROPERTY_DEF_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  get_property_def: {
    rows: { kind: 'bare-row' },
    token: PROPERTY_DEF_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Per-space usage count ──
  //
  // A bare `Vec<PropertyUsage>` ordered by key, with each key's values that
  // don't fit it. MUST match the arm in the Rust twin.
  count_property_usage: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'key', attrKeys: ['count', 'unfit', 'unfit_in_trash'] },
    hasMoreKey: null,
    totalKey: null,
  },

  // ── What a cross-space move drops (#5841 S0.6) ──
  //
  // A bare `Vec<PropertyLoss>` ordered by key, then one key's values paged by
  // block id. MUST match the two arms in the Rust twin.
  preview_space_move: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'key', attrKeys: ['count'] },
    hasMoreKey: null,
    totalKey: null,
  },
  // ── What a property merge moves and drops ──
  //
  // One `PropertyMergeCounts` struct, no id. MUST match the
  // `preview_property_merge` arm in the Rust twin.
  preview_property_merge: {
    rows: { kind: 'bare-row' },
    token: PROPERTY_MERGE_COUNTS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // ── What changing a property's type converts and removes ──
  //
  // MUST match the `preview_property_type_change` and
  // `list_property_type_change_values` arms in the Rust twin.
  preview_property_type_change: {
    rows: { kind: 'bare-row' },
    token: PROPERTY_TYPE_CHANGE_COUNTS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_property_type_change_values: {
    rows: PAGED,
    token: {
      kind: 'id',
      idKey: 'block_id',
      attrKeys: ['page_id', 'deleted', 'value', 'converted'],
    },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // ── A key's values that don't fit it ──
  //
  // Paged by block id. MUST match the `list_unfit_property_values` arm in the
  // Rust twin.
  list_unfit_property_values: {
    rows: PAGED,
    token: { kind: 'id', idKey: 'block_id', attrKeys: ['page_id', 'deleted', 'value', 'form'] },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  // ── A tag's suggested properties ──
  //
  // A bare `Vec<SuggestedProperty>` in the order offered, then the counts a
  // set on the tag's blocks writes. MUST match the two arms in the Rust twin.
  list_suggested_properties: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'key', attrKeys: ['tag_id', 'tag_name'] },
    hasMoreKey: null,
    totalKey: null,
  },
  list_referencing_keys: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'key', attrKeys: ['tags'] },
    hasMoreKey: null,
    totalKey: null,
  },
  list_reference_classes: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'tag_id', attrKeys: ['name', 'page_ids'] },
    hasMoreKey: null,
    totalKey: null,
  },
  preview_set_property_on_tagged_blocks: {
    rows: { kind: 'bare-row' },
    token: { kind: 'headed', head: 'tagged_write_counts', attrKeys: ['added', 'changed'] },
    hasMoreKey: null,
    totalKey: null,
  },
  // MUST match the `preview_unfit_property_move` arm in the Rust twin.
  preview_unfit_property_move: {
    rows: { kind: 'bare-row' },
    token: UNFIT_MOVE_COUNTS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // Grouped by the value as shown and paged by it. MUST match the
  // `list_distinct_unfit_property_values` arm in the Rust twin.
  list_distinct_unfit_property_values: {
    rows: PAGED,
    token: { kind: 'id', idKey: 'value', attrKeys: ['unfit', 'unfit_in_trash'] },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  list_property_loss_values: {
    rows: PAGED,
    token: { kind: 'id', idKey: 'block_id', attrKeys: ['page_id', 'deleted', 'value_text'] },
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },

  // ── Attachment metadata ──
  //
  // Seeded on both stacks by a fixture's `seed.attachments` section, which is
  // what lifted the "blob store outside the snapshot scope" waiver on these
  // three; the bytes stay out of scope. `list_attachments` and each entry of
  // the batch map are `ORDER BY created_at, id` on the backend, so the ordered
  // comparison pins the mock's sort rather than its insertion order.
  // `read_attachment_meta` REFUSES a miss (`not_found`) rather than answering
  // `null`, so its miss step is an `expect_error`, not a `bare-row` miss.
  list_attachments: {
    rows: { kind: 'bare-array' },
    token: ATTACHMENT_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_attachments_batch: {
    rows: { kind: 'map-of-rows' },
    token: ATTACHMENT_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  read_attachment_meta: {
    rows: { kind: 'bare-row' },
    token: ATTACHMENT_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Link metadata cache ──
  //
  // Seeded on both stacks by a fixture's `seed.link_metadata` section, which
  // is what lifted the "cache outside the snapshot scope" waiver. An
  // `Option<LinkMetadata>`: a hit is one token, a miss is `null`, zero rows.
  get_link_metadata: {
    rows: { kind: 'bare-row' },
    token: LINK_METADATA_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // ── Device-local state ──
  //
  // Seeded on both stacks by a fixture's `seed.app_settings` / `seed.peer_refs`
  // section, which is what lifted the "outside the snapshot scope" waiver on
  // these two. `get_reminder_settings` answers one bare struct, so its token
  // sits under a fixed head; `list_peer_refs` is `ORDER BY synced_at DESC`
  // (NULLs last) on the backend, so the ordered comparison pins the mock's
  // sort rather than its insertion order.
  get_reminder_settings: {
    rows: { kind: 'bare-row' },
    token: REMINDER_SETTINGS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // Same shape as the reminder pair, one `app_settings` row.
  get_sync_relay_settings: {
    rows: { kind: 'bare-row' },
    token: SYNC_RELAY_SETTINGS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // One `app_settings` row again, answered as a bare `bool`.
  get_keep_running: {
    rows: { kind: 'value', head: 'keep_running' },
    token: ID_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_peer_refs: {
    rows: { kind: 'bare-array' },
    token: PEER_REF_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  // `ORDER BY name, id` over a NOCASE name, seeded on both stacks by
  // `seed.mcp_agents`.
  list_mcp_agents: {
    rows: { kind: 'bare-array' },
    token: MCP_AGENT_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Op-log maintenance counters ──
  //
  // The op-log digest already compares the log itself across the stacks, so
  // the counters over it are comparable too — which is what lifted the "not
  // projected block state" waiver on this one and on `compact_op_log_cmd`
  // beside it.
  get_compaction_status: {
    rows: { kind: 'bare-row' },
    token: COMPACTION_STATUS_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Page aliases ──
  //
  // Seeded on both stacks by a fixture's `seed.page_aliases` section, which is
  // what lifted the "outside the snapshot scope" waiver on these three.
  // `get_page_aliases` is `ORDER BY alias` under the column's NOCASE collation
  // and `list_page_aliases_by_prefix` is `ORDER BY length(alias), alias`, so the
  // ordered comparison pins both sorts rather than the mock's insertion order;
  // the two joined readers answer tuples, projected by position.
  // ── The page buffer by line ids ──
  //
  // One row per line of the text, the id its line carries beside it. `source`
  // stays off the token: the mock approximates the anchored render, writing no
  // id in the text as a name.
  get_page_buffer: {
    rows: { kind: 'buffer-lines' },
    token: { kind: 'tuple', names: ['id', 'text'] },
    hasMoreKey: null,
    totalKey: null,
  },
  // The import dialog's pages, the title an attribute: a mock
  // matching another spelling of it lists that page.
  list_import_merges: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'page_id', attrKeys: ['title'] },
    hasMoreKey: null,
    totalKey: null,
  },
  get_page_aliases: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },
  resolve_page_by_alias: {
    rows: { kind: 'bare-row' },
    token: PAGE_ALIAS_HIT_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  resolve_page_title: {
    rows: { kind: 'bare-row' },
    token: RESOLVED_PAGE_TITLE_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  list_page_aliases_by_prefix: {
    rows: { kind: 'bare-array' },
    token: PAGE_ALIAS_PREFIX_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },

  // ── Point reads over blocks / properties / tags ──
  //
  // The snapshot already diffs the ROWS these serve; what it does not
  // diff is each command's own projection, filtering and pagination of them.
  // Hence the block attributes on every row token: an id-only comparison
  // cannot tell a correct `page_id` from a stale one, or a served tombstone
  // from a filtered one.
  list_blocks: {
    rows: PAGED,
    token: BLOCK_TOKEN,
    hasMoreKey: 'has_more',
    totalKey: 'total_count',
  },
  get_block: { rows: { kind: 'bare-row' }, token: BLOCK_TOKEN, hasMoreKey: null, totalKey: null },
  batch_resolve: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'id', attrKeys: RESOLVED_ATTRS },
    hasMoreKey: null,
    totalKey: null,
  },
  first_child_for_blocks: {
    rows: { kind: 'map-of-row' },
    token: BLOCK_TOKEN,
    hasMoreKey: null,
    totalKey: null,
  },
  get_properties: {
    rows: { kind: 'bare-array' },
    token: { kind: 'property' },
    hasMoreKey: null,
    totalKey: null,
  },
  get_property: {
    rows: { kind: 'bare-row' },
    token: { kind: 'property' },
    hasMoreKey: null,
    totalKey: null,
  },
  get_batch_properties: {
    rows: { kind: 'map-of-rows' },
    token: { kind: 'property' },
    hasMoreKey: null,
    totalKey: null,
  },
  list_block_tags_in_page: {
    rows: { kind: 'bare-array' },
    token: { kind: 'id', idKey: 'block_id', attrKeys: ['tag_id'] },
    hasMoreKey: null,
    totalKey: null,
  },
  list_tags_for_block: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },
  list_inherited_tags_for_block: {
    rows: { kind: 'bare-array' },
    token: { kind: 'scalar' },
    hasMoreKey: null,
    totalKey: null,
  },
  // `truncated` / `total` are the PAGE_SUBTREE_MAX_BLOCKS cap signal, mapping
  // onto the same two scalars every other command reports.
  load_page_subtree: {
    rows: { kind: 'key', key: 'blocks' },
    token: BLOCK_TOKEN,
    hasMoreKey: 'truncated',
    totalKey: 'total',
  },
}

/**
 * Where a command's opaque page cursor lives in its args (mirror of
 * `cursor_path` in the Rust twin) — `list_blocks`, `run_advanced_query` and
 * `query_by_property` nest every query param under their request DTO,
 * everything else takes a top-level `cursor`.
 *
 * `run_advanced_query` was missing here until #3893 added the first fixture
 * that chains it: `AdvancedQueryRequest.cursor` is a field of the DTO, so a
 * top-level `args.cursor` would have been ignored and the "second page" would
 * silently have been the FIRST page again.
 */
function cursorPath(command: string): readonly string[] {
  return command === 'list_blocks' ||
    command === 'run_advanced_query' ||
    command === 'query_by_property'
    ? ['request', 'cursor']
    : ['cursor']
}

/** Write `cursor` into `args` at the command's {@link cursorPath}, creating the
 *  intermediate object when the fixture omitted it. */
function injectCursor(command: string, args: Record<string, unknown>, cursor: string | null): void {
  const path = cursorPath(command)
  let node = args
  for (const key of path.slice(0, -1)) {
    if (typeof node[key] !== 'object' || node[key] === null) node[key] = {}
    node = node[key] as Record<string, unknown>
  }
  node[path.at(-1) as string] = cursor
}

// ---------------------------------------------------------------------------
// Cursor shape — mirror of `cursor_shape` / `shape_of_cursor` in Rust
// ---------------------------------------------------------------------------

/**
 * Decode a `next_cursor` and render its keyset SHAPE, or `null` when the step
 * minted none.
 *
 * Before #3893 the harness captured `next_cursor` only to thread it into a
 * `cursor_from` step, and never put any part of it in the recorded
 * {@link QueryResult} — so no fixture assertion could see a cursor at all, and
 * a cursor-format change on the RUST side could land with the mock silently
 * diverging and every fixture green.
 *
 * The recorded value is deliberately NOT the raw cursor string. A cursor's
 * payload is the boundary row's sort tuple — block ids (stack-local for
 * op-created rows), page titles, and for a `LastEdited` sort an op-log clock
 * stamp — i.e. exactly the values the row-token grammar refuses to carry
 * verbatim. It would also false-redden on a `COALESCE(position, sentinel)`
 * whose sentinel is `i64::MAX` on one stack and `Number.MAX_SAFE_INTEGER` on
 * the other while both paginate identically.
 *
 * What IS comparable is the structure the two encoders agreed on: the schema
 * `version`, plus either the ORDERED `t` tags of the engine's `QueryCursor`
 * tuple (the class — a mock carrying `{id}` alone differs in arity) or
 * the sorted set of POPULATED slots of the `pagination::Cursor` struct (whose
 * optional fields are `skip_serializing_if = "Option::is_none"`, so presence
 * IS the keyset).
 *
 * The base64 decode is part of the assertion: strict URL-safe and unpadded, so
 * a `btoa` (standard alphabet, padded) on either side renders
 * `<not-base64url>` and reddens instead of being tolerated into agreement.
 * Written out here rather than routed through `@/lib/base64url` or the mock's
 * own `decodeCursor` on purpose — a projection that used the production codec
 * could not see a change the codec made to itself.
 *
 * The concrete boundary VALUES are pinned elsewhere and better: a `cursor_from`
 * step compares the ROWS the resumed page holds, which is what a wrong boundary
 * value actually changes.
 *
 * MUST render byte-identically to `shape_of_cursor` in the Rust twin — with
 * two known, narrow exceptions, neither reachable from
 * a cursor either stack actually MINTS today; see `shape_of_cursor`'s own doc
 * comment for the full reachability argument on both:
 *
 *  1. Non-canonical trailing bits (e.g. `"AB"`, whose leftover 4 bits are not
 *     zero) decode silently here via `atob`, where the Rust twin's
 *     `URL_SAFE_NO_PAD` rejects them as `InvalidLastSymbol`. The SAME
 *     divergence every mock cursor decoder deliberately leaves unmirrored
 *     (`isBase64UrlNoPad`, `@/lib/base64url`) for the same reason: neither
 *     encoder can produce such bytes, only a hand-built cursor can.
 *  2. A JSON version literal written with a decimal point (`"version":1.0`)
 *     renders `v1` here — `Number.isInteger(1.0)` is `true`, and JSON's `1`
 *     vs `1.0` are indistinguishable once parsed into a JS `number` — where
 *     the Rust twin renders `v?` (`Value::as_u64` returns `None` for any
 *     float-typed `serde_json::Number`, decimal point and all). This
 *     direction cannot be closed from the TS side at all: by the time this
 *     function sees the value, the information it would need is already
 *     gone.
 */
export function cursorShape(raw: string | null): string | null {
  if (raw == null) return null
  // `URL_SAFE_NO_PAD`: the url-safe alphabet, no `=`, and never a 1-symbol
  // remainder (which carries no whole byte — Rust rejects it as InvalidLength).
  if (!/^[A-Za-z0-9_-]*$/.test(raw) || raw.length % 4 === 1) return '<not-base64url>'
  let bytes: Uint8Array
  try {
    const binary = atob(raw.replaceAll('-', '+').replaceAll('_', '/'))
    bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  } catch {
    return '<not-base64url>'
  }
  let json: string
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return '<not-utf8>'
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(json) as unknown
  } catch {
    return '<not-json>'
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '<not-an-object>'
  }
  const obj = parsed as Record<string, unknown>
  const rawVersion = obj['version']
  const version =
    typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion >= 0
      ? String(rawVersion)
      : '?'
  const values = obj['values']
  if (Array.isArray(values)) {
    const tags = values.map((e) => {
      const tag = (e as Record<string, unknown> | null)?.['t']
      return typeof tag === 'string' ? tag : '<untagged>'
    })
    // Any SIBLING key of `values` is rendered too — without it the tuple branch
    // reads `version` and `values` and discards the rest, so `QueryCursor`
    // growing a field would be a cursor-format change with no effect on the
    // recorded shape (invisible on the axis #3893 exists to watch, and
    // asymmetric with the slot branch below). Empty today.
    const extra = Object.keys(obj)
      .filter((k) => k !== 'version' && k !== 'values')
      .toSorted()
    const suffix = extra.length === 0 ? '' : `+{${extra.join(',')}}`
    return `v${version}:[${tags.join(',')}]${suffix}`
  }
  const slots = Object.keys(obj)
    .filter((k) => k !== 'version')
    .toSorted()
  return `v${version}:{${slots.join(',')}}`
}

// ---------------------------------------------------------------------------
// Canonical relabeling + ordering (mirror of the Rust twin)
// ---------------------------------------------------------------------------

function tokenKey(token: string): [string, number, string] {
  const m = /^B(\d+)$/.exec(token)
  if (m) return ['B', Number(m[1]), '']
  return ['~', 0, token]
}

function cmpTokens(a: string, b: string): number {
  const [ap, an, as_] = tokenKey(a)
  const [bp, bn, bs] = tokenKey(b)
  if (ap !== bp) return ap < bp ? -1 : 1
  if (an !== bn) return an - bn
  return as_ < bs ? -1 : as_ > bs ? 1 : 0
}

/** Relabel one raw id (or an `a->b` pair) through the canonical map. */
function relabelHead(head: string, labels: ReadonlyMap<string, string>): string {
  const arrow = head.indexOf('->')
  if (arrow >= 0) {
    const src = head.slice(0, arrow)
    const tgt = head.slice(arrow + 2)
    return `${labels.get(src) ?? src}->${labels.get(tgt) ?? tgt}`
  }
  return labels.get(head) ?? head
}

/**
 * Relabel a full row token: the head and every attribute VALUE, so id-valued
 * attributes like `page_id` read `B1` rather than a stack-local id. Attribute
 * NAMES pass through untouched. Mirror of `relabel_token` in the Rust twin.
 */
export function relabelToken(token: string, labels: ReadonlyMap<string, string>): string {
  const [head, ...attrs] = token.split('#')
  let out = relabelHead(head ?? token, labels)
  for (const attr of attrs) {
    const eq = attr.indexOf('=')
    out += eq < 0 ? `#${attr}` : `#${attr.slice(0, eq)}=${relabelHead(attr.slice(eq + 1), labels)}`
  }
  return out
}

// ---------------------------------------------------------------------------
// Space stamping (mirror image of the Rust `assign_all_to_test_space`)
// ---------------------------------------------------------------------------

/**
 * Stamp `blocks.space_id` as the Rust `assign_all_to_test_space` does, in its
 * three statements:
 *
 *   1. `UPDATE blocks SET page_id = id WHERE page_id IS NULL` — a root row owns
 *      itself. Mirrored READ-ONLY by {@link ownerPageOf} rather than by
 *      mutating `page_id`, which the mock's handlers read everywhere.
 *   2. `UPDATE blocks SET space_id = ?TEST WHERE id <> ?TEST AND id = page_id
 *      AND space_id IS NULL` — a DEFAULT, never an overwrite: a
 *      page a fixture placed in another space keeps it, and the space block is
 *      not a member of itself.
 *   3. `UPDATE blocks SET space_id = (SELECT pg.space_id … WHERE pg.id =
 *      blocks.page_id) WHERE id <> ?TEST AND id <> page_id` — propagate a
 *      root's membership to every block paged to it.
 *
 * TOMBSTONED rows are stamped too: the Rust stamp has no `deleted_at` filter,
 * so skipping them would make a tombstone-visible scoped read (trash / a
 * restore fixture) return rows on the backend and nothing on the mock.
 */
export function stampMockSpace(): void {
  for (const b of blocks.values()) {
    const id = b['id'] as string
    if (id === CONFORMANCE_SPACE_ID || ownerPageOf(b) !== id) continue
    b['space_id'] ??= CONFORMANCE_SPACE_ID
  }
  for (const b of blocks.values()) {
    const id = b['id'] as string
    if (id === CONFORMANCE_SPACE_ID) continue
    const owner = ownerPageOf(b)
    if (owner === id) continue
    b['space_id'] = (blocks.get(owner)?.['space_id'] as string | null) ?? null
  }
}

/**
 * The owning page of a mock block, with the backend stamp's
 * `UPDATE blocks SET page_id = id WHERE page_id IS NULL` normalisation applied
 * READ-ONLY.
 *
 * The normalisation matters rather than being a formality: the backend's
 * `insert_block` gives a parentless non-page `page_id = id`, while the mock's
 * `makeBlock` gives it `page_id = parent_id`, i.e. `null` — a seeded top-level
 * TAG is a root on the backend and page_id-less here. Reading through this
 * helper makes the two agree on which rows statements 2 and 3 apply to without
 * writing `page_id`, which every mock handler reads and which is not this
 * function's to change.
 */
function ownerPageOf(b: Record<string, unknown>): string {
  return (b['page_id'] as string | null) ?? (b['id'] as string)
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/**
 * The `deleted_at` sentinel — mirrors the snapshot's normalisation of the
 * epoch-ms tombstone stamp, which is never comparable verbatim.
 */
const DELETED_SENTINEL = 'DELETED'

/**
 * Render one attribute value as a token segment (mirror of `attr_value`).
 *
 * `String(n)` switches to exponent notation outside ±[1e-6, 1e21) and prints
 * `-0` as `0`, where Rust's `Display` does neither. The Rust twin ASSERTS the
 * magnitude is inside that range before recording, so no expectation can exist
 * for a value the two renderings disagree on — hence no guard is needed here.
 */
function attrValue(name: string, v: unknown): string {
  if (v == null) return 'null'
  if (name === 'deleted_at') return DELETED_SENTINEL
  if (typeof v === 'string') return escapeSeparators(v)
  // Numbers and booleans are the whole of the Rust twin's remaining arms.
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  // Nothing else can reach here from a mock row. If one ever does, `String()`
  // would render every distinct object as "[object Object]", collapsing them
  // onto a single token — an expectation that cannot disagree.
  return escapeSeparators(JSON.stringify(v))
}

/** `%`, `#` and `->` percent-escaped, so a value cannot run into the next
 *  segment. Mirror of `escape_separators` in the Rust twin, which says why. */
function escapeSeparators(rendered: string): string {
  return rendered.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('->', '-%3E')
}

/** Build `<row[idKey]>#<attr>=<value>…` for one row. Mirror of `row_token` in the Rust twin. */
export function idToken(
  row: Record<string, unknown>,
  idKey: string,
  attrKeys: readonly string[],
): string {
  return withAttrs((row[idKey] as string | undefined) ?? '<missing-id>', row, attrKeys)
}

/**
 * `head` plus one `#<attr>=<value>` segment per `attrKeys` entry. An attribute
 * named with a trailing `?` is left off the token when the row lacks it.
 */
function withAttrs(
  head: string,
  row: Record<string, unknown>,
  attrKeys: readonly string[],
): string {
  let token = head
  for (const key of attrKeys) {
    const attr = key.endsWith('?') ? key.slice(0, -1) : key
    if (attr !== key && row[attr] == null) continue
    token += `#${attr}=${attrValue(attr, row[attr])}`
  }
  return token
}

/**
 * Build `<key>#<ValueType>=<value>` for one `PropertyRow`. The
 * first-non-null-column precedence is the SAME rule the snapshot uses
 * (`propertyTypedValue` in `conformance-snapshot.ts`), so a property read and
 * the snapshot row behind it disagree only when the command's own projection is
 * wrong. `Bool` keeps SQLite's raw `0`/`1` INTEGER — both stacks store it. A
 * list is `List=[item,item]`, each item rendered as a single value is.
 */
function propertyToken(row: Record<string, unknown>): string {
  const key = (row['key'] as string | undefined) ?? '<missing-key>'
  for (const [column, tag] of [
    ['value_text', 'Text'],
    ['value_num', 'Num'],
    ['value_date', 'Date'],
    ['value_ref', 'Ref'],
    ['value_bool', 'Bool'],
  ] as const) {
    if (row[column] != null) return `${key}#${tag}=${attrValue(column, row[column])}`
  }
  const list = row['value_list']
  if (Array.isArray(list)) {
    return `${key}#List=[${list.map((item) => attrValue('value_list', item)).join(',')}]`
  }
  return `${key}#null=null`
}

/** Turn one located row into its token, per the command's {@link TokenSpec}. */
function rowToken(raw: unknown, spec: TokenSpec): string {
  if (spec.kind === 'scalar') return typeof raw === 'string' ? raw : '<not-a-string>'
  const row = (raw ?? {}) as Record<string, unknown>
  switch (spec.kind) {
    case 'id': {
      let token = idToken(row, spec.idKey, spec.attrKeys ?? [])
      for (const key of spec.listKeys ?? []) {
        const items = row[key]
        if (!Array.isArray(items)) token += `#${key}=null`
        else for (const item of items) token += `#${key}=${attrValue(key, item)}`
      }
      return token
    }
    case 'pair': {
      const src = (row['source_id'] as string | undefined) ?? '?'
      const tgt = (row['target_id'] as string | undefined) ?? '?'
      return `${src}->${tgt}#ref_count=${(row['ref_count'] as number | undefined) ?? -1}`
    }
    case 'property': {
      return propertyToken(row)
    }
    case 'headed': {
      return withAttrs(spec.head, row, spec.attrKeys)
    }
    case 'attachment': {
      return attachmentToken(row)
    }
    case 'tuple': {
      const cells = Array.isArray(raw) ? (raw as unknown[]) : []
      let token = (cells[0] as string | undefined) ?? '<missing-id>'
      for (const [i, name] of spec.names.entries()) {
        if (i === 0) continue
        token += `#${name}=${attrValue(name, cells[i])}`
      }
      return token
    }
  }
}

/** Locate the row array in a response, per the command's {@link RowsLocation}. */
function locateRows(response: unknown, where: RowsLocation): unknown {
  switch (where.kind) {
    case 'key': {
      return (response as Record<string, unknown> | null)?.[where.key]
    }
    case 'bare-array': {
      return response
    }
    case 'bare-row': {
      // A miss (`null` / `undefined`) is zero rows, a hit is exactly one.
      return response == null ? [] : [response]
    }
    case 'value':
    case 'count-map':
    case 'buffer-lines':
    case 'map-of-row':
    case 'map-of-rows':
    case 'partitions':
    case 'backlink-groups': {
      // Handled by `rawRows` — the map KEY / partition is part of every token,
      // so the entries cannot be flattened into a bare row array first.
      return response
    }
  }
}

/** Mirror of `partitioned_result` in the Rust twin. */
function partitionRows(response: unknown, keys: readonly string[], token: TokenSpec): string[] {
  const envelope = (response ?? {}) as Record<string, unknown>
  const out: string[] = []
  for (const key of keys) {
    const part = (envelope[key] ?? {}) as Record<string, unknown>
    const items = Array.isArray(part['items']) ? part['items'] : []
    for (const r of items) out.push(`${rowToken(r, token)}#partition=${key}`)
    out.push(`${key}#has_more=${attrValue('has_more', part['has_more'])}`)
  }
  return out
}

/**
 * One `#agg<i>=<op>/<value>/<count>` segment per entry of a bucket's
 * `aggregates`. Mirror of `aggregate_segments` in the Rust twin, which carries
 * the rationale — including why all three cells are recorded rather than only
 * the populated one, and why this per-GROUP field is bound where the
 * response-level `aggregates` sibling is not.
 */
function aggregateSegments(g: Record<string, unknown>): string {
  const aggs = Array.isArray(g['aggregates']) ? g['aggregates'] : []
  let out = ''
  for (const [i, raw] of aggs.entries()) {
    const a = (raw ?? {}) as Record<string, unknown>
    out +=
      `#agg${i}=${attrValue('aggregates[].op', a['op'])}` +
      `/${attrValue('aggregates[].value', a['value'])}` +
      `/${attrValue('aggregates[].count', a['count'])}`
  }
  return out
}

/**
 * Project `AdvancedQueryResponse.groups`. Mirror of
 * `group_tokens` in the Rust twin, which carries the design rationale (why the
 * bucket COUNT is the load-bearing number, why an empty member preview still
 * emits a `->(none)` token, and why the per-group `aggregates` field IS bound
 * while the response-level one is not).
 *
 * Exported so the grammar has a test of its own: no fixture authors a grouped
 * step today, and an unexported projector nothing reaches would be the same
 * decoration this issue collects.
 */
export function groupTokens(response: unknown): string[] {
  const groups = (response as Record<string, unknown> | null)?.['groups']
  if (!Array.isArray(groups)) return []
  const out: string[] = []
  for (const raw of groups) {
    const g = (raw ?? {}) as Record<string, unknown>
    const head = (g['key'] as string | undefined) ?? '<missing-key>'
    out.push(`${head}#count=${attrValue('count', g['count'])}${aggregateSegments(g)}`)
    const members = Array.isArray(g['members']) ? g['members'] : []
    if (members.length === 0) {
      out.push(`${head}->(none)`)
      continue
    }
    for (const m of members) {
      out.push(`${head}->${rowToken(m, ID_TOKEN)}`)
    }
  }
  return out
}

/**
 * Project a `GroupedBacklinkResponse` (`list_backlinks_grouped`,
 * `list_unlinked_references`). Mirror of `backlink_groups_result` in the Rust
 * twin, which carries the rationale: every `BacklinkGroup` field is bound
 * (`page_title` is the group SORT key, `truncated` the cap flag), a group
 * served with no rows stays visible as `->(none)`, and the envelope's
 * `filtered_count` and `truncated` close the list as a trailer because the
 * recorded shape has a slot for `total_count` only.
 *
 * Exported so the grammar has a test of its own, as {@link groupTokens} does.
 */
export function backlinkGroupTokens(response: unknown, token: TokenSpec): string[] {
  const envelope = (response ?? {}) as Record<string, unknown>
  const groups = Array.isArray(envelope['groups']) ? envelope['groups'] : []
  const out: string[] = []
  for (const raw of groups) {
    const g = (raw ?? {}) as Record<string, unknown>
    const head = (g['page_id'] as string | undefined) ?? '<missing-id>'
    out.push(
      `${head}#page_title=${attrValue('page_title', g['page_title'])}` +
        `#truncated=${attrValue('truncated', g['truncated'])}`,
    )
    const members = Array.isArray(g['blocks']) ? g['blocks'] : []
    if (members.length === 0) {
      out.push(`${head}->(none)`)
      continue
    }
    for (const m of members) {
      out.push(`${head}->${rowToken(m, token)}`)
    }
  }
  out.push(
    `filtered#count=${attrValue('filtered_count', envelope['filtered_count'])}` +
      `#truncated=${attrValue('truncated', envelope['truncated'])}`,
  )
  return out
}

/**
 * Project a keyed COUNT map into one `<key>#count=<n>` token per entry,
 * `<key>-><subkey>#count=<n>` for the nested form. Mirror of `count_map_tokens`
 * in the Rust twin, which carries the rationale: why the key is the token HEAD
 * (only heads are relabeled), why the nested level reuses the `->` of the
 * map-of-row projections, why an unanswered key is ABSENT rather than zero, and
 * why the tokens are sorted here rather than through the `unordered` opt-out.
 *
 * Module-local, unlike {@link groupTokens} and {@link backlinkGroupTokens}:
 * those two are exported because no fixture drives them and an unreached
 * projector is worth nothing. This one is driven by four steps across
 * `query_backlinks.json` and `query_keyed_counts.json`, flat and nested.
 */
function countMapTokens(response: unknown): string[] {
  const map = (response ?? {}) as Record<string, unknown>
  if (typeof map !== 'object') return []
  const out: string[] = []
  for (const [key, entry] of Object.entries(map)) {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      for (const [sub, count] of Object.entries(entry as Record<string, unknown>)) {
        out.push(`${key}->${sub}#count=${attrValue('count', count)}`)
      }
      continue
    }
    out.push(`${key}#count=${attrValue('count', entry)}`)
  }
  return out.toSorted()
}

function rawRows(response: unknown, shape: WireShape): string[] {
  if (shape.rows.kind === 'value') {
    return [`${shape.rows.head}#value=${attrValue('value', response)}`]
  }
  if (shape.rows.kind === 'count-map') {
    return countMapTokens(response)
  }
  if (shape.rows.kind === 'buffer-lines') {
    const { text, line_ids: ids } = response as { text: string; line_ids: Array<string | null> }
    const lines = text.split('\n')
    if (lines.length !== ids.length) {
      throw new Error(`get_page_buffer answered ${ids.length} line ids for ${lines.length} lines`)
    }
    return lines.map((line, i) => rowToken([ids[i] ?? 'line', line], shape.token))
  }
  if (shape.rows.kind === 'partitions') {
    return partitionRows(response, shape.rows.keys, shape.token)
  }
  if (shape.rows.kind === 'backlink-groups') {
    return backlinkGroupTokens(response, shape.token)
  }
  if (shape.rows.kind === 'map-of-row' || shape.rows.kind === 'map-of-rows') {
    const map = (response ?? {}) as Record<string, unknown>
    if (typeof map !== 'object') return []
    const out: string[] = []
    // Key-sorted, because the Rust twin's is: it serializes the command's
    // `HashMap` through `serde_json::Map`, a `BTreeMap`, so its entries arrive
    // sorted by RAW key whatever order the map held. `Object.entries` is
    // insertion-ordered, which is the mock handler's iteration order — not a
    // contract on either stack. Sorting here (before relabel, as there) is what
    // lets an ordered step pin the order WITHIN an entry (#3830,
    // `list_attachments_batch`) without pinning the entries' own order.
    const entries = Object.entries(map).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [key, value] of entries) {
      if (shape.rows.kind === 'map-of-row') {
        out.push(`${key}->${rowToken(value, shape.token)}`)
        continue
      }
      const rows = Array.isArray(value) ? value : []
      if (rows.length === 0) {
        out.push(`${key}->(none)`)
        continue
      }
      for (const r of rows) {
        out.push(`${key}->${rowToken(r, shape.token)}`)
      }
    }
    return out
  }
  const rows = locateRows(response, shape.rows)
  const flat = Array.isArray(rows) ? rows.map((r) => rowToken(r, shape.token)) : []
  // FLAT rows and GROUPED buckets are mutually exclusive, so exactly one side
  // of this concatenation ever contributes.
  return shape.groups === true ? [...flat, ...groupTokens(response)] : flat
}

/**
 * #3833 item 7/12 — mirror of the Rust twin's duplicate-name check
 * (`conformance_query.rs::assert_unique_step_names`, which carries the full
 * rationale). Positional alignment (both twins index into `queries[i]` /
 * `expected_queries[i]`) does not NEED unique names to be correct, but a diff
 * message that names a step by `name` cannot be attributed to the right one
 * when two steps share it.
 *
 * The name-PRESENCE check ahead of the duplicate scan is what keeps this an
 * exact mirror (#3980 note 6). `QueryStep.name` is typed `string`, but the
 * fixture is an unvalidated `JSON.parse(...) as Fixture`, so `undefined` is
 * reachable here — and unchecked it flowed into the `Set` and surfaced as a
 * duplicate of `[null]`, where the Rust side silently skipped the step. Both
 * twins now reject it by index instead.
 *
 * Exported so the property has a test of its own. No fixture can trip it
 * today, so leaving it private would make it a guard whose body never runs —
 * the failure mode it was written to prevent, one level up.
 */
export function assertUniqueStepNames(steps: ReadonlyArray<QueryStep>): void {
  const unnamed = steps.flatMap((step, i) => (typeof step.name === 'string' ? [] : [i]))
  if (unnamed.length > 0) {
    throw new Error(
      `fixture has query step(s) at index ${JSON.stringify(unnamed)} with no string ` +
        `\`name\` — every \`queries[]\` entry must carry one, or the step cannot be ` +
        `named in any diff.`,
    )
  }
  const seen = new Set<string>()
  const dupes = new Set<string>()
  for (const step of steps) {
    if (seen.has(step.name)) dupes.add(step.name)
    seen.add(step.name)
  }
  if (dupes.size === 0) return
  throw new Error(
    `fixture has duplicate query step name(s) ${JSON.stringify([...dupes])} — every ` +
      `\`queries[].name\` in a fixture must be unique, or a failure cannot be attributed ` +
      `to the right step.`,
  )
}

/**
 * Whether a step compares its rows as a set, which needs a non-empty reason.
 * Re-read as `unknown`, not through the declared `string?`: this
 * runner's input is `JSON.parse` output, so a fixture spelling
 * `"unordered": true` reaches here typed as a string and would buy the
 * weaker comparison for free. Mirror of the Rust twin's `match`.
 */
function stepIsUnordered(step: QueryStep): boolean {
  const unordered: unknown = (step as unknown as Record<string, unknown>)['unordered']
  if (unordered === undefined || unordered === null) return false
  if (typeof unordered !== 'string' || unordered.trim() === '') {
    throw new Error(
      `query step '${step.name}' (command '${step.command}'): \`unordered\` must be a ` +
        `NON-EMPTY reason string saying why the backend's row order is not comparable ` +
        `with the mock's, got ${JSON.stringify(unordered)}. Ordered is the default: if ` +
        `the two stacks simply disagree, that is a divergence to fix, not a reason.`,
    )
  }
  return true
}

/**
 * Replay a fixture's `queries` steps through the tauri-mock and project each
 * response exactly as the Rust twin does.
 */
export async function runQuerySteps(
  steps: ReadonlyArray<QueryStep>,
  labels: ReadonlyMap<string, string>,
): Promise<QueryResult[]> {
  assertUniqueStepNames(steps)
  const out: QueryResult[] = []
  const cursors = new Map<string, string | null>()
  const createdIds = createdBlockIdsInOpOrder()
  for (const step of steps) {
    const shape = WIRE[step.command]
    if (!shape) {
      throw new Error(
        `conformance query command '${step.command}' is not wired in the TS runner ` +
          `(add an entry to WIRE in conformance-query.ts and the matching arm in ` +
          `conformance_query.rs)`,
      )
    }
    const isUnordered = stepIsUnordered(step)
    const args = expandQueryArgs(step.args ?? {}, createdIds) as Record<string, unknown>
    if (step.cursor_from != null) {
      if (!cursors.has(step.cursor_from)) {
        throw new Error(
          `query step '${step.name}' reads \`cursor_from\` '${step.cursor_from}', which is ` +
            `not an EARLIER step in this fixture`,
        )
      }
      injectCursor(step.command, args, cursors.get(step.cursor_from) ?? null)
    }
    // A handler that REJECTS has behaved, and the refusal is recorded like any
    // other answer. Only an `AppError`-shaped rejection is treated as
    // one: a bare `Error` (or a thrown non-object) is a MOCK BUG, not a
    // backend-comparable refusal, and it re-throws so it cannot be authored
    // into a fixture as if the backend had answered that way. The kind the
    // handlers mint (`notFoundRejection` → `'not_found'`) is the same snake_case
    // `AppErrorKind` string the Rust twin records.
    let response: unknown
    let error: string | null = null
    try {
      response = (await dispatch(step.command, args)) as unknown
    } catch (err) {
      const kind = (err as Record<string, unknown> | null)?.['kind']
      if (typeof kind !== 'string') throw err
      response = null
      error = kind
    }
    const nextCursor =
      error === null
        ? ((((response ?? {}) as Record<string, unknown>)[shape.cursorKey ?? 'next_cursor'] as
            | string
            | null) ?? null)
        : null
    cursors.set(step.name, nextCursor)
    const rows = error === null ? rawRows(response, shape).map((t) => relabelToken(t, labels)) : []
    // Scalars are read off the ENVELOPE; a bare response has none, and the
    // Rust twin reports `None` for those commands.
    const envelope = (response ?? {}) as Record<string, unknown>
    out.push({
      name: step.name,
      rows: isUnordered ? rows.toSorted(cmpTokens) : rows,
      has_more:
        error !== null || shape.hasMoreKey === null
          ? null
          : ((envelope[shape.hasMoreKey] as boolean) ?? null),
      total_count:
        error !== null || shape.totalKey === null
          ? null
          : ((envelope[shape.totalKey] as number | null) ?? null),
      cursor: cursorShape(nextCursor),
      error,
    })
  }
  return out
}
