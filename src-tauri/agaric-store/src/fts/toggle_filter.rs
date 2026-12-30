//! toggle row pipeline for `Aa` / `Ab|` / `.*` search modes.
//!
//! Sits between `commands::search_blocks_inner` and the two
//! candidate-set sources (FTS5 for the literal/whole-word/case-sensitive
//! path; recency-ordered SQL scan for the regex path). The default
//! (all-toggles-off) value short-circuits to today's
//! [`super::search::search_fts`] result — zero overhead.
//!
//! ## Pipeline shape
//!
//! ```text
//!                    ┌────────────────────────────────────┐
//!                    │ search_blocks_inner (queries.rs)   │
//!                    └─────────────┬──────────────────────┘
//!                                  │ SearchToggles
//!                       ┌──────────┴──────────────┐
//!                       │ search_with_toggles     │
//!                       └──┬───────────────────┬──┘
//!                          │                   │
//!                  off ────┘                   └──── any toggle on
//!                          │                   │
//!                          ▼                   ▼
//!                  search_fts (FTS5)   compose_post_filter
//!                          │                   │
//!                          └────────┬──────────┘
//!                                   ▼
//!                          post_filter_results
//!                          (offsets + caps)
//! ```
//!
//! ## Caps (all locked-in via constants)
//!
//! - [`MAX_PATTERN_LEN`] — reject patterns > 1 KiB up front before
//!   handing the string to `regex::RegexBuilder` so a degenerate
//!   client can't trigger megabyte-scale parser work.
//! - [`REGEX_SIZE_LIMIT_BYTES`] — handed to
//!   `RegexBuilder::size_limit`; matches the plan's
//!   `10 * 1024 * 1024` recommendation and bounds compiled-DFA memory.
//! - [`REGEX_DFA_SIZE_LIMIT_BYTES`] — bounds the lazy-DFA cache.
//! - [`MAX_OFFSETS_PER_BLOCK`] — caps the per-row offset vector so
//!   `.` against a long block doesn't balloon the IPC payload.
//! - [`REGEX_PRE_FILTER_CAP`] — bounds the regex-mode pre-filter
//!   row count so a worst-case scan stays sub-second on personal-
//!   notes-scale corpora.
//!
//! ## UTF-16 offset emission
//!
//! Rust string slicing uses byte indices; JavaScript indexes UTF-16
//! code units. Emit UTF-16 offsets so the frontend can splice
//! `row.content.substring(start, end)` against the same string it
//! rendered. See [`byte_to_utf16_offsets`].

use crate::filters::NOT_SAVED_VIEW;
use crate::pagination::{PageRequest, PageResponse};
use crate::search_types::{MatchOffset, SearchBlockRow, SearchScope};
use agaric_core::error::AppError;
use agaric_core::error::ValidationCode;
use agaric_core::text_utils::nfc_normalise;
use regex::{Regex, RegexBuilder};
use sqlx::SqlitePool;

use super::metadata_filter::MetadataPredicates;
use super::search::{SNIPPET_HL_CLOSE, SNIPPET_HL_OPEN, SNIPPET_WHOLE_CHARS};
use super::strip::Shown;

/// Bundle of the three search toggles.
///
/// The all-false value is plain FTS search
/// (zero overhead — `search_with_toggles` short-circuits before
/// invoking the post-filter).
#[derive(Debug, Clone, Copy, Default)]
pub struct SearchToggles {
    /// Case-sensitive post-filter (FTS5 trigram tokenizer is
    /// `case_sensitive 0`, so this always forces the regex pass).
    pub case_sensitive: bool,
    /// Whole-word match: no word character (`\w`, any script) on either
    /// side, as find in page counts them.
    pub whole_word: bool,
    /// Regex-mode. FTS5 MATCH is bypassed; candidates come
    /// from a recency-ordered SQL scan capped at
    /// `REGEX_PRE_FILTER_CAP`.
    pub is_regex: bool,
}

impl SearchToggles {
    /// `true` iff any toggle is on. Used to gate the post-filter cost.
    #[must_use]
    pub fn any(&self) -> bool {
        self.case_sensitive || self.whole_word || self.is_regex
    }
}

/// Maximum length of the user-supplied regex pattern (in bytes).
///
/// Rejected up-front before invoking `RegexBuilder` so a pathological
/// client cannot force the parser to walk a megabyte-scale input. 1 KiB
/// is well above realistic hand-written patterns (the longest VS Code
/// preset regex is < 200 bytes).
pub const MAX_PATTERN_LEN: usize = 1024;

/// `RegexBuilder::size_limit` cap. Plan recommendation: `10 * 1024 *
/// 1024`. Caps the compiled regex's in-memory representation so a
/// repetition like `(a|b|c|...){200}` fails compilation instead of
/// allocating gigabytes.
pub const REGEX_SIZE_LIMIT_BYTES: usize = 10 * 1024 * 1024;

/// `RegexBuilder::dfa_size_limit` cap. Matches `size_limit`; the
/// lazy-DFA cache occupies a comparable budget at runtime.
pub const REGEX_DFA_SIZE_LIMIT_BYTES: usize = 10 * 1024 * 1024;

/// Maximum number of per-row match offsets emitted on the wire.
///
/// Prevents `.` against a long block from emitting thousands of
/// offsets and ballooning the IPC payload. Trailing matches are
/// dropped; the frontend documents this as "highlights truncated".
pub const MAX_OFFSETS_PER_BLOCK: usize = 50;

/// Pre-filter cap for the regex-mode SQL scan. Bounds the worst-case
/// wall-time of a regex that doesn't have a literal seed.
///
/// `10 * MAX_SEARCH_RESULTS` so the post-cap can still fill a page of
/// 100 results from a dense match. Document in `docs/SEARCH.md`.
pub const REGEX_PRE_FILTER_CAP: i64 = 1000;

/// [`search_with_toggles`]'s FTS5 side: the straight `search_fts` path
/// when every toggle is off, else the post-filtered cursor page.
#[allow(clippy::too_many_arguments)]
async fn fts_page_with_toggles(
    pool: &SqlitePool,
    query: &str,
    page: &PageRequest,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    block_type_filter: Option<&str>,
    metadata: &MetadataPredicates,
    snippet_len: Option<usize>,
) -> Result<PageResponse<SearchBlockRow>, AppError> {
    if !toggles.any() {
        // All toggles off → straight FTS path.
        let mut response = super::search::search_fts(
            pool,
            query,
            page,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            block_type_filter,
            metadata,
            snippet_len,
        )
        .await?;
        highlight_short_term_rows(pool, &mut response.items, query).await?;
        return Ok(response);
    }

    // `case_sensitive` and/or `whole_word` is on. Calling `search_fts`
    // (which fixes `has_more` / `next_cursor` on a `limit + 1` candidate
    // window) and THEN dropping non-matching rows would under-fill the
    // page and permanently lose survivors dropped inside the window (the
    // next page's cursor would point past them). Instead use
    // `fts_fetch_post_filtered_page`, which walks candidate windows,
    // applies the post-filter per row, and computes `has_more` /
    // `next_cursor` from the SURVIVOR set so the page is full up to
    // `limit` and no survivor is skipped across pages.
    let pattern = compose_literal_pattern(query, toggles);
    let re = build_regex(&pattern)?;
    let mut response = super::search::fts_fetch_post_filtered_page(
        pool,
        query,
        page,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        block_type_filter,
        metadata,
        |row| post_filter_row(row, &re),
    )
    .await?;
    mark_toggle_rows(pool, &mut response.items, &re, false).await?;
    // P4 — the post-filter regex matched against FULL content (so
    // matches / offsets beyond `snippet_len` are correct), but the MCP
    // caller still wants the shipped `content` truncated. Apply the cut in
    // Rust here (codepoint-safe, same `substr(content, 1, n)` semantics as
    // the SQL paths) only for the survivors that survived the post-filter.
    truncate_row_content(&mut response.items, snippet_len);
    Ok(response)
}

/// Public entry-point. Dispatches between the FTS5 path
/// (`super::search::search_fts`) and the regex-mode path
/// (`regex_mode_query`) based on `toggles.is_regex`, then applies
/// the post-FTS filter when any non-regex toggle is on.
#[allow(clippy::too_many_arguments)]
pub async fn search_with_toggles(
    pool: &SqlitePool,
    query: &str,
    page: &PageRequest,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    block_type_filter: Option<&str>,
    metadata: &MetadataPredicates,
    // P4 — `Some(n)` truncates each result's `content` to the first
    // `n` codepoints. The plain-FTS / filter-only / regex paths push the
    // `substr(b.content, 1, n)` into SQL; the toggle post-filter path keeps
    // full content for regex matching and truncates survivors afterwards
    // (see the post-filter branch). The FE/IPC path passes `None`
    // (full content); the MCP `search` tool passes `Some(SEARCH_SNIPPET_CAP)`.
    snippet_len: Option<usize>,
) -> Result<PageResponse<SearchBlockRow>, AppError> {
    // A blank free-text query has nothing for FTS5
    // MATCH (cannot express "match all") or the regex engine (an empty
    // pattern matches everything) to act on, so dispatch BEFORE the
    // mode branch: with at least one STRUCTURAL filter, return the
    // structurally-filtered blocks recency-ordered (mode-independent);
    // with NO filter, preserve the prior behaviour of returning empty
    // (never the whole DB). `scope` is always supplied so
    // it is NOT a user filter and is excluded from `has_filters`.
    if query.trim().is_empty() {
        let has_filters = parent_id.is_some()
            || tag_ids.is_some_and(|t| !t.is_empty())
            || !include_page_globs.is_empty()
            || !exclude_page_globs.is_empty()
            || block_type_filter.is_some()
            || !metadata.is_empty();
        if !has_filters {
            return Ok(PageResponse {
                items: vec![],
                next_cursor: None,
                has_more: false,
                total_count: None,
            });
        }
        return fts_fetch_filter_only_page(
            pool,
            page,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            block_type_filter,
            metadata,
            snippet_len,
        )
        .await;
    }

    if toggles.is_regex {
        // `block_type_filter` is pushed into the regex SQL builder so we
        // don't drag the full 1000-row pre-filter window through Rust just to
        // discard non-matching types.
        return regex_mode_query(
            pool,
            query,
            page,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            toggles,
            block_type_filter,
            metadata,
            snippet_len,
        )
        .await;
    }

    fts_page_with_toggles(
        pool,
        query,
        page,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        toggles,
        block_type_filter,
        metadata,
        snippet_len,
    )
    .await
}

/// P4 — codepoint-safe content truncation applied in Rust for the
/// toggle post-filter path (the only `search_with_toggles` branch that must
/// match its regex against full content before truncating output).
///
/// Mirrors the SQL `substr(content, 1, n)` semantics: keep the first `n`
/// Unicode scalar values of each row's `content`. `None` is a no-op (full
/// content). Rows with `content == None` are left untouched.
fn truncate_row_content(rows: &mut [SearchBlockRow], snippet_len: Option<usize>) {
    let Some(n) = snippet_len else { return };
    for row in rows.iter_mut() {
        if let Some(ref content) = row.content {
            // Only reallocate when the content actually exceeds `n`
            // codepoints; `chars().count()` short-circuits on the common
            // already-short case via the take/collect below.
            if content.chars().count() > n {
                row.content = Some(content.chars().take(n).collect());
            }
        }
    }
}

/// [`search_with_toggles_partitioned`]'s regex side: two parallel
/// [`regex_mode_query`] scans raced against `cancel`.
#[allow(clippy::too_many_arguments)]
async fn regex_partitioned_scan(
    pool: &SqlitePool,
    query: &str,
    page_limit: u32,
    block_limit: u32,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    metadata: &MetadataPredicates,
    cancel: Option<crate::cancellation::CancellationToken>,
) -> Result<super::search::FtsPartitionedScan, AppError> {
    // Early-cancel before launching the scans,
    // mirroring `fts_fetch_rows`' up-front `is_cancelled()` check.
    // The palette's next-keystroke pattern fires fresh IPCs faster
    // than the scans can start, so bail before doing any work.
    if let Some(ref token) = cancel
        && token.is_cancelled()
    {
        return Err(AppError::Cancelled);
    }
    // Two parallel regex scans, each with a
    // `limit + 1` probe. The pages scan pushes
    // `block_type = 'page'` into SQL. `REGEX_PRE_FILTER_CAP`
    // still bounds each scan's worst-case row count.
    let pages_page = PageRequest::new(None, Some(probe_limit_i64(page_limit)))?;
    let blocks_page = PageRequest::new(None, Some(probe_limit_i64(block_limit)))?;
    let pages_future = regex_mode_query(
        pool,
        query,
        &pages_page,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        toggles,
        Some("page"),
        metadata,
        // P4 — partitioned (palette) path always returns full content.
        None,
    );
    let blocks_future = regex_mode_query(
        pool,
        query,
        &blocks_page,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        toggles,
        None,
        metadata,
        // P4 — partitioned (palette) path always returns full content.
        None,
    );
    // Race the two parallel scans against the
    // cancel signal so an in-flight regex burst bails the same way
    // the FTS path does (`fts_fetch_rows` uses the identical
    // `biased` `tokio::select!` shape). The `try_join!` is kept as a
    // *future* (not awaited yet) so the scans run concurrently with
    // the cancel watcher; `biased;` polls the cancel arm first each
    // tick so a fast-fire from the next keystroke wins against an
    // already-ready join. When the cancel arm fires, the joined
    // future is dropped, cancelling both underlying SQL statements
    // at their next yield point, and we return
    // [`AppError::Cancelled`] — the exact outcome the FTS path
    // returns. When `cancel` is `None` it is a plain `try_join!`.
    let join_future = async { tokio::try_join!(pages_future, blocks_future) };
    let (pages_resp, blocks_resp) = match cancel {
        Some(mut token) => {
            tokio::select! {
                biased;
                () = token.cancelled() => {
                    return Err(AppError::Cancelled);
                }
                res = join_future => res?,
            }
        }
        None => join_future.await?,
    };

    let page_limit_usize = usize::try_from(page_limit).unwrap_or(usize::MAX);
    let block_limit_usize = usize::try_from(block_limit).unwrap_or(usize::MAX);
    // `limit == 0` — same degenerate-ask guard as the FTS path;
    // the caller asked for nothing, so don't claim there's more.
    let pages_has_more = page_limit_usize > 0 && pages_resp.items.len() > page_limit_usize;
    let blocks_has_more = block_limit_usize > 0 && blocks_resp.items.len() > block_limit_usize;

    let mut pages = pages_resp.items;
    pages.truncate(page_limit_usize);
    let mut blocks = blocks_resp.items;
    blocks.truncate(block_limit_usize);
    Ok(super::search::FtsPartitionedScan {
        pages,
        blocks,
        pages_has_more,
        blocks_has_more,
    })
}

/// [`search_with_toggles_partitioned`]'s FTS5 side: the straight
/// `search_fts_partitioned` scan when every toggle is off, else the
/// over-fetched, post-filtered partitions.
#[allow(clippy::too_many_arguments)]
async fn fts_partitioned_with_toggles(
    pool: &SqlitePool,
    query: &str,
    page_limit: u32,
    block_limit: u32,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    metadata: &MetadataPredicates,
    cancel: Option<crate::cancellation::CancellationToken>,
) -> Result<super::search::FtsPartitionedScan, AppError> {
    if !toggles.any() {
        // All toggles off → straight FTS partitioned scan, snippets kept.
        let mut scan = super::search::search_fts_partitioned(
            pool,
            query,
            page_limit,
            block_limit,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            metadata,
            true,
            // P4 — display-only path: `content` is only the
            // no-snippet fallback (highlight comes from `snippet()`), so cap
            // it to the preview prefix. No post-filter runs on this path, so
            // truncation cannot drop a row.
            Some(super::search::PALETTE_CONTENT_PREVIEW_CAP),
            cancel,
        )
        .await?;
        highlight_short_term_rows(pool, &mut scan.pages, query).await?;
        highlight_short_term_rows(pool, &mut scan.blocks, query).await?;
        return Ok(scan);
    }

    // `case_sensitive` and/or `whole_word` is on. This path has NO
    // cursor (the palette doesn't paginate), so it cannot fetch
    // successive windows like the cursor path. Fetching only
    // `limit + 1` candidates per partition and then dropping
    // non-matching rows would under-fill each partition AND derive
    // `has_more` from the pre-filter count (so a partition could
    // report `has_more = true` while rendering far fewer than `limit`
    // survivors). Instead OVER-FETCH up to the `MAX_SEARCH_RESULTS`
    // ceiling per partition BEFORE the post-filter, then truncate to the
    // partition limit and derive `has_more` from the SURVIVOR count.
    //
    // This is best-effort within the over-fetch ceiling: lacking a
    // cursor, if a partition's survivors are sparser than `limit` within
    // the newest `MAX_SEARCH_RESULTS` candidates, matches beyond that
    // ceiling are not surfaced (documented trade-off, same spirit as the
    // regex-mode `REGEX_PRE_FILTER_CAP`).
    let overfetch = u32::try_from(super::search::MAX_SEARCH_RESULTS).unwrap_or(u32::MAX);

    // `mark_toggle_rows` makes the snippets on this path,
    // so omit the SQL `snippet()` call (skips the per-row tokenizer walk).
    //
    // P4 — pass `None` (FULL content), NOT the display cap.
    // `apply_post_filter` below runs a literal regex against `row.content`
    // and DROPS rows with no match; a DB-side `substr(content, 1, 512)`
    // truncation would hide any match that first appears after codepoint 512
    // and silently drop that row (a search-correctness regression). Full
    // content also keeps the emitted UTF-16 match offsets valid against the
    // shipped `content`. The blocks partition here ships only post-filter
    // survivors (≤ the caller's small palette limit), so the wire cost of
    // full content on this less-common toggle path is bounded.
    let mut scan = super::search::search_fts_partitioned(
        pool,
        query,
        overfetch,
        overfetch,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        metadata,
        false,
        None,
        cancel,
    )
    .await?;

    let pattern = compose_literal_pattern(query, toggles);
    let re = build_regex(&pattern)?;
    apply_post_filter(&mut scan.pages, &re);
    apply_post_filter(&mut scan.blocks, &re);

    // Derive `has_more` from the SURVIVOR count against the caller's real
    // per-partition limit, then truncate to that limit. `limit == 0` is a
    // degenerate ask (mirrors the FTS path's guard) — nothing to "have
    // more" of.
    let page_limit_usize = usize::try_from(page_limit).unwrap_or(usize::MAX);
    let block_limit_usize = usize::try_from(block_limit).unwrap_or(usize::MAX);
    let pages_has_more = page_limit_usize > 0 && scan.pages.len() > page_limit_usize;
    let blocks_has_more = block_limit_usize > 0 && scan.blocks.len() > block_limit_usize;
    scan.pages.truncate(page_limit_usize);
    scan.blocks.truncate(block_limit_usize);
    scan.pages_has_more = pages_has_more;
    scan.blocks_has_more = blocks_has_more;
    mark_toggle_rows(pool, &mut scan.pages, &re, false).await?;
    mark_toggle_rows(pool, &mut scan.blocks, &re, false).await?;
    Ok(scan)
}

/// Partitioned sibling of [`search_with_toggles`].
///
/// Returns two pre-partitioned candidate sets (pages-only +
/// unrestricted) via two parallel scans. Each partition's `has_more`
/// is derived from a `limit + 1` probe so the
/// frontend can paginate accurately without inferring from the global
/// SQL ceiling.
///
/// Toggle dispatch mirrors [`search_with_toggles`]:
///
/// - `is_regex` → two parallel `regex_mode_query` scans; the pages
///   Scan pushes `block_type = 'page'` into SQL instead
///   of post-fetch `Vec::retain()`. Each scan asks for `limit + 1`.
/// - `case_sensitive` / `whole_word` → FTS5 candidate set narrowed by
///   the post-filter regex pass. Snippets are omitted at SQL build
///   time because `mark_toggle_rows` makes them.
/// - All toggles off → straight FTS5 partitioned scan, snippets kept.
///
/// Returns a [`FtsPartitionedScan`](crate::fts::FtsPartitionedScan) with per-partition `has_more`.
///
/// `cancel` is an optional cancellation token threaded into
/// the FTS path. The regex-mode branch honours the same token:
/// it checks `is_cancelled()` up front (mirroring
/// `fts_fetch_rows`' early-cancel) and races the two parallel regex
/// scans against `cancel.cancelled()` via a `biased` `tokio::select!`,
/// returning [`AppError::Cancelled`] when the signal fires — the exact
/// outcome the FTS path returns.
#[allow(clippy::too_many_arguments)]
pub async fn search_with_toggles_partitioned(
    pool: &SqlitePool,
    query: &str,
    page_limit: u32,
    block_limit: u32,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    metadata: &MetadataPredicates,
    cancel: Option<crate::cancellation::CancellationToken>,
) -> Result<super::search::FtsPartitionedScan, AppError> {
    // Blank free-text query dispatch (mode-independent),
    // mirroring `search_with_toggles`. This path has NO `block_type_filter`
    // param (partitioning handles block_type), so it is excluded from
    // `has_filters`; `scope` is always supplied and excluded
    // too. With NO user filter, preserve the prior empty-partitions
    // behaviour; with at least one filter, return the structurally-
    // filtered partitions recency-ordered.
    if query.trim().is_empty() {
        let has_filters = parent_id.is_some()
            || tag_ids.is_some_and(|t| !t.is_empty())
            || !include_page_globs.is_empty()
            || !exclude_page_globs.is_empty()
            || !metadata.is_empty();
        if !has_filters {
            return Ok(super::search::FtsPartitionedScan {
                pages: Vec::new(),
                blocks: Vec::new(),
                pages_has_more: false,
                blocks_has_more: false,
            });
        }
        if let Some(ref token) = cancel
            && token.is_cancelled()
        {
            return Err(AppError::Cancelled);
        }
        return fts_fetch_filter_only_partitioned(
            pool,
            page_limit,
            block_limit,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            metadata,
        )
        .await;
    }

    if toggles.is_regex {
        return regex_partitioned_scan(
            pool,
            query,
            page_limit,
            block_limit,
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            toggles,
            metadata,
            cancel,
        )
        .await;
    }

    fts_partitioned_with_toggles(
        pool,
        query,
        page_limit,
        block_limit,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        toggles,
        metadata,
        cancel,
    )
    .await
}

/// Compute the `limit + 1` probe value for a regex-mode
/// pre-filter scan as an `i64` clamped to fit
/// [`PageRequest::new`]'s domain.
fn probe_limit_i64(limit: u32) -> i64 {
    let raw: u64 = u64::from(limit).saturating_add(1);
    i64::try_from(raw).unwrap_or(i64::MAX)
}

/// Whole-word edges: no word character before the match, none after it. The
/// half boundaries test only the neighbour, as find in page does
/// (`matcher.ts` `isWholeWord`), so a term's own edge characters do not matter.
const WORD_START: &str = r"\b{start-half}";
const WORD_END: &str = r"\b{end-half}";

/// Compose the post-FTS regex pattern for the **non-regex** toggle
/// combinations (i.e. one or both of `case_sensitive` / `whole_word`).
///
/// The user input is escaped via [`regex::escape`] so the FTS-mode
/// path never interprets metacharacters; only the regex-mode path
/// accepts metacharacters verbatim.
///
/// The pattern is for a text without accents, as [`post_filter_row`] makes the
/// row's: the toggles narrow what the plain search finds by case and by word
/// edge, and the plain search reads `é` as `e`.
fn compose_literal_pattern(query: &str, toggles: SearchToggles) -> String {
    let escaped = regex::escape(&super::strip::without_accents(query));
    let prefix = if toggles.case_sensitive {
        "(?-i)"
    } else {
        "(?i)"
    };
    if toggles.whole_word {
        format!("{prefix}{WORD_START}{escaped}{WORD_END}")
    } else {
        format!("{prefix}{escaped}")
    }
}

/// Compile a user-supplied regex pattern through the capped
/// [`RegexBuilder`] and map errors onto
/// [`AppError::Validation`] with the structured `InvalidRegex` code.
pub(crate) fn build_regex(pattern: &str) -> Result<Regex, AppError> {
    if pattern.len() > MAX_PATTERN_LEN {
        return Err(AppError::validation_coded(
            ValidationCode::InvalidRegex,
            format!(
                "pattern length {} exceeds cap {MAX_PATTERN_LEN}",
                pattern.len()
            ),
        ));
    }
    RegexBuilder::new(pattern)
        .size_limit(REGEX_SIZE_LIMIT_BYTES)
        .dfa_size_limit(REGEX_DFA_SIZE_LIMIT_BYTES)
        .build()
        .map_err(|e| AppError::validation_coded(ValidationCode::InvalidRegex, e.to_string()))
}

/// Apply a compiled regex to the rows in-place — narrows the candidate
/// set to only those rows whose `content` matches, and attaches
/// UTF-16 match offsets.
fn apply_post_filter(rows: &mut Vec<SearchBlockRow>, re: &Regex) {
    rows.retain_mut(|row| post_filter_row(row, re));
}

/// Mark the matches of a query that has a short term. FTS5's
/// `snippet()` marks only what the trigram index matched, so such a query's
/// rows get a snippet and offsets for every term instead. A query without a
/// short term is untouched.
///
/// The terms are matched in the text the editor shows, as the scan and FTS5
/// match them. `match_offsets` map each match back to the raw content; a match
/// in a resolved name (a tag's, a link's page title, a block ref's first
/// line) has no raw counterpart, so there it covers the whole token.
async fn highlight_short_term_rows(
    pool: &SqlitePool,
    rows: &mut [SearchBlockRow],
    query: &str,
) -> Result<(), AppError> {
    let parsed = super::search::parse_query(query);
    if parsed.short_terms.is_empty() {
        return Ok(());
    }
    // Longest first: at one position the regex takes the first alternative.
    let mut terms = parsed.terms;
    terms.sort_by_key(|term| std::cmp::Reverse(term.len()));
    let alternatives: Vec<String> = terms.iter().map(|term| regex::escape(term)).collect();
    // A query past `MAX_PATTERN_LEN` keeps its rows, unmarked.
    let Ok(re) = build_regex(&format!("(?i)(?:{})", alternatives.join("|"))) else {
        return Ok(());
    };
    mark_snippets(pool, rows, |row, shown| {
        let raw = shown_matches(&shown.without_accents(), &re);
        if let Some(content) = row.content.as_deref() {
            row.match_offsets = byte_to_utf16_offsets(content, &raw);
        }
        shown_matches(&Shown::verbatim(&shown.text).without_accents(), &re)
    })
    .await
}

/// Mark what a toggle's `re` matched in each row's content: `accents` when it
/// tells them apart. The matches are the ones that kept the row; what of them
/// is markup shows nothing to mark.
async fn mark_toggle_rows(
    pool: &SqlitePool,
    rows: &mut [SearchBlockRow],
    re: &Regex,
    accents: bool,
) -> Result<(), AppError> {
    mark_snippets(pool, rows, |row, shown| {
        let content = Shown::verbatim(row.content.as_deref().unwrap_or_default());
        let content = if accents {
            content
        } else {
            content.without_accents()
        };
        let mut marks = Vec::new();
        for raw in shown_matches(&content, re) {
            let range = shown.range_showing(raw);
            if !range.is_empty() {
                push_range(&mut marks, (range.start, range.end));
            }
        }
        marks
    })
    .await
}

/// Give each row a snippet of the text the editor shows for it, names in place
/// of ids, with the ranges of that text `marks` returns marked. A row with none
/// keeps the snippet it has.
async fn mark_snippets(
    pool: &SqlitePool,
    rows: &mut [SearchBlockRow],
    marks: impl Fn(&mut SearchBlockRow, &Shown) -> Vec<(usize, usize)>,
) -> Result<(), AppError> {
    let contents: Vec<&str> = rows
        .iter()
        .filter_map(|row| row.content.as_deref())
        .collect();
    let (tag_names, page_titles, block_titles) =
        super::strip::load_ref_maps_for_contents(pool, &contents).await?;
    for row in rows {
        let Some(content) = row.content.as_deref() else {
            continue;
        };
        let shown = super::strip::shown_text(content, &tag_names, &page_titles, &block_titles);
        let ranges = marks(row, &shown);
        if !ranges.is_empty() {
            row.snippet = Some(marked_snippet(&shown.text, &ranges));
        }
    }
    Ok(())
}

/// How much of a long text stands before its first match, in letters.
const SNIPPET_LEAD_CHARS: usize = 32;

/// `text` with the byte ranges `marks` between the snippet sentinels: whole
/// when short, else `…` and [`SNIPPET_WHOLE_CHARS`] letters around the first.
fn marked_snippet(text: &str, marks: &[(usize, usize)]) -> String {
    let length = text.chars().count();
    // Measured as the index holds it, so a block is whole in every search or in none.
    let is_whole = nfc_normalise(text).chars().count() <= SNIPPET_WHOLE_CHARS;
    let taken = if is_whole {
        length
    } else {
        SNIPPET_WHOLE_CHARS.min(length)
    };
    let first = marks.first().map_or(0, |mark| mark.0);
    let before = text.char_indices().take_while(|&(at, _)| at < first);
    let lead = before.count().saturating_sub(SNIPPET_LEAD_CHARS);
    let from = lead.min(length - taken);

    let mut snippet = String::new();
    if from > 0 {
        snippet.push('…');
    }
    let mut open = false;
    for (at, letter) in text.char_indices().skip(from).take(taken) {
        let marked = marks.iter().any(|mark| (mark.0..mark.1).contains(&at));
        if marked != open {
            snippet.push(if marked {
                SNIPPET_HL_OPEN
            } else {
                SNIPPET_HL_CLOSE
            });
            open = marked;
        }
        snippet.push(letter);
    }
    if open {
        snippet.push(SNIPPET_HL_CLOSE);
    }
    if from + taken < length {
        snippet.push('…');
    }
    snippet
}

/// The raw-content byte ranges `re`'s matches in `shown` show, in order.
/// Matches in one resolved name map to the same token, so ranges that
/// overlap merge into one.
fn shown_matches(shown: &Shown, re: &Regex) -> Vec<(usize, usize)> {
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for m in re.find_iter(&shown.text).filter(|m| m.end() > m.start()) {
        push_range(&mut ranges, shown.raw_range(m.range()));
        if ranges.len() > MAX_OFFSETS_PER_BLOCK {
            ranges.pop();
            break;
        }
    }
    ranges
}

/// Add `range`, which starts no earlier than the last of `ranges`, to it when they overlap.
fn push_range(ranges: &mut Vec<(usize, usize)>, (start, end): (usize, usize)) {
    match ranges.last_mut() {
        Some(last) if start < last.1 => last.1 = last.1.max(end),
        _ => ranges.push((start, end)),
    }
}

/// Per-row post-filter predicate over the row's content without its accents,
/// for a [`compose_literal_pattern`] regex. Extracted
/// from [`apply_post_filter`] so the filter-aware cursor pagination loop
/// ([`super::search::fts_fetch_post_filtered_page`]) can apply the same
/// logic one row at a time while tracking each survivor's rank.
///
/// Returns `true` to KEEP the row (after mutating its `match_offsets` and
/// clearing `snippet`) and `false` to DROP it (no content, or no
/// non-zero-width match).
fn post_filter_row(row: &mut SearchBlockRow, re: &Regex) -> bool {
    let Some(content) = row.content.as_deref() else {
        // No content → cannot match a post-filter regex. Drop.
        return false;
    };
    let byte_matches = shown_matches(&Shown::verbatim(content).without_accents(), re);
    if byte_matches.is_empty() {
        return false;
    }
    let utf16 = byte_to_utf16_offsets(content, &byte_matches);
    row.match_offsets = utf16;
    // It marks what the plain search matched; `mark_toggle_rows` makes the toggles'.
    row.snippet = None;
    true
}

/// Convert `(byte_start, byte_end)` pairs into UTF-16 code-unit offsets.
///
/// Walks the string once via `char_indices`, building a byte-to-UTF-16
/// table on the fly. ASCII-only content is a no-op (`len_utf16 == 1`,
/// `byte == utf16_index`).
pub(crate) fn byte_to_utf16_offsets(
    text: &str,
    byte_matches: &[(usize, usize)],
) -> Vec<MatchOffset> {
    if byte_matches.is_empty() {
        return Vec::new();
    }
    // Build a `byte_index → utf16_index` map. Sized for the full
    // string length + 1 (end sentinel) so callers can index past the
    // last byte for end positions.
    let mut byte_to_u16: Vec<u32> = Vec::with_capacity(text.len() + 1);
    let mut u16_pos: u32 = 0;
    for (b_idx, c) in text.char_indices() {
        while byte_to_u16.len() <= b_idx {
            byte_to_u16.push(u16_pos);
        }
        // `c.len_utf16()` returns 1 (BMP) or 2 (surrogate pair) — always fits a u32.
        u16_pos = u16_pos.saturating_add(u32::try_from(c.len_utf16()).unwrap_or(0));
    }
    // Final sentinel — end-of-string maps to the total UTF-16 length.
    while byte_to_u16.len() <= text.len() {
        byte_to_u16.push(u16_pos);
    }

    byte_matches
        .iter()
        .map(|&(s, e)| MatchOffset {
            start: byte_to_u16.get(s).copied().unwrap_or(u16_pos),
            end: byte_to_u16.get(e).copied().unwrap_or(u16_pos),
        })
        .collect()
}

/// Compose the regex-mode pattern: the user's input verbatim (NOT
/// escaped), NFC-normalised, under the `case_sensitive` / `whole_word`
/// flags. The literal-mode sibling is [`compose_literal_pattern`].
fn compose_regex_pattern(query: &str, toggles: SearchToggles) -> Result<String, AppError> {
    // Reject an over-long RAW pattern up front,
    // BEFORE the NFC-normalise + regex-compile walk. Mirrors the FTS
    // path's `MAX_QUERY_LEN` guard (`search_fts` / `search_fts_partitioned`)
    // so a pathological multi-megabyte raw input is rejected before we
    // pay to normalise it. `build_regex` already caps the *composed*
    // pattern at `MAX_PATTERN_LEN`, but that check runs only after
    // normalisation; this up-front guard bounds the normalise work too.
    // Same byte-length basis and error shape as the FTS path.
    if query.len() > super::search::MAX_QUERY_LEN {
        return Err(AppError::validation(format!(
            "search query is too long ({} bytes); maximum is {} bytes",
            query.len(),
            super::search::MAX_QUERY_LEN
        )));
    }

    // NFC-normalise the user pattern so a composed pattern (e.g. a paste
    // containing NFD diacritics) is canonical before regex compilation.
    let query_nfc = super::strip::nfc_normalise(query);
    let query: &str = &query_nfc;

    // `case_sensitive` flips the (?i) flag; `whole_word` wraps in the word edges.
    let mut pattern = String::with_capacity(query.len() + 16);
    if toggles.case_sensitive {
        pattern.push_str("(?-i)");
    } else {
        pattern.push_str("(?i)");
    }
    if toggles.whole_word {
        pattern.push_str(WORD_START);
        pattern.push_str("(?:");
        pattern.push_str(query);
        pattern.push(')');
        pattern.push_str(WORD_END);
    } else {
        // Wrap the user pattern in a non-capturing
        // group so a leading inline flag in the user's input (e.g.
        // `(?i)foo|bar`) cannot rebind the case flag we just emitted
        // and bleed precedence across the top-level `|`. Symmetric with
        // the whole-word branch above.
        pattern.push_str("(?:");
        pattern.push_str(query);
        pattern.push(')');
    }
    Ok(pattern)
}

/// Recency-ordered SQL scan of the structurally-filtered block set:
/// the newest [`REGEX_PRE_FILTER_CAP`] candidates for the regex post-filter.
async fn scan_regex_candidates(
    pool: &SqlitePool,
    inputs: &StructuralFilterInputs<'_>,
) -> Result<Vec<RegexScanRow>, AppError> {
    let mut sql = format!(
        r"SELECT b.id, b.block_type, b.content, b.parent_id, b.position,
                  b.deleted_at, b.todo_state, b.priority, b.due_date,
                  b.scheduled_date, b.page_id
           FROM blocks b
           WHERE b.deleted_at IS NULL
             AND b.content IS NOT NULL
             AND {NOT_SAVED_VIEW}",
    );

    // `StructuralFilterBuilder` owns the dynamic fragment,
    // the running `?N` index, and the ordered binds atomically (no
    // separate hand-tracked bind pass to drift out of sync). This
    // builder has no fixed base params, so dynamic filters start at
    // `?1`; 13-space `AND ` prefix.
    const PREFIX: &str = "\n             AND ";
    let mut fb = super::filter_builder::StructuralFilterBuilder::new(1);

    // Shared structural-filter clause sequence (parent → ALL-tags → space →
    // page globs → metadata → block_type), identical to `filter_only_scan`.
    // `block_type` is pushed into SQL here so page-only regex queries do not
    // drag the 1000-row pre-filter window through Rust.
    apply_structural_filters(&mut fb, PREFIX, inputs);

    sql.push_str(fb.sql());

    let cap_idx = fb.next_param();
    // ULID prefixes are monotonically time-sortable, so
    // `ORDER BY b.id DESC` yields most-recent-first without a
    // dedicated `created_at` column (the `blocks` table doesn't carry
    // one — see migration `0001_initial.sql`). Document this in
    // `docs/SEARCH.md`'s regex-mode trade-off section.
    //
    // IX3 — EQP verified on a 6k-row seed (5k alive+content):
    // this scan already runs `SCAN … USING INDEX sqlite_autoindex_blocks_1`
    // (the `id` PK) with NO temp B-tree — the PK walk satisfies
    // `ORDER BY b.id DESC` directly. A partial `idx_blocks_alive_content
    // ON blocks(id) WHERE deleted_at IS NULL AND content IS NOT NULL`
    // *is* picked by the planner and removes residual-predicate
    // rejection, but only helps measurably when a large fraction of the
    // highest-id blocks are soft-deleted / content-less; in the common
    // high-alive case the PK scan reaches the 1000-row cap almost
    // immediately. Marginal + write-amplifying — left as a low-priority
    // follow-up, NOT added here (no migration in this group).
    sql.push_str(&format!(
        "\n           ORDER BY b.id DESC\n           LIMIT ?{cap_idx}"
    ));

    // base query has no fixed params; the builder replays
    // every dynamic filter bind in declaration order, then the trailing
    // `LIMIT ?cap_idx` cap is bound last (its placeholder index was
    // reserved last via `fb.next_param()`).
    let db_query = sqlx::query_as::<_, RegexScanRow>(sqlx::AssertSqlSafe(sql.as_str()));
    let db_query = fb.apply(db_query);
    let db_query = db_query.bind(REGEX_PRE_FILTER_CAP);

    let rows = db_query.fetch_all(pool).await.map_err(AppError::Database)?;

    // The SQL scan returns at most the newest
    // `REGEX_PRE_FILTER_CAP` (1000) structurally-filtered rows, ordered
    // `b.id DESC` (recency). If the scan returns *exactly* the cap, there
    // were at least that many candidate rows and OLDER matches beyond the
    // window are silently invisible — yet this path always reports
    // `has_more: false` (it emits no cursor; the candidate set is
    // intentionally bounded). We cannot surface a richer truncation
    // signal without changing the `PageResponse` wire type (which would
    // force a `bindings.ts` regen, out of scope here), so for now we emit
    // a `warn!` breadcrumb when the window is saturated. Wiring a typed
    // truncation flag onto the wire is DEFERRED to a follow-up that
    // touches the IPC surface.
    let prefilter_cap_usize = usize::try_from(REGEX_PRE_FILTER_CAP).unwrap_or(usize::MAX);
    if rows.len() >= prefilter_cap_usize {
        tracing::warn!(
            prefilter_cap = REGEX_PRE_FILTER_CAP,
            "regex-mode pre-filter window saturated — matches older than the \
             newest {REGEX_PRE_FILTER_CAP} structurally-filtered blocks are not \
             scanned (has_more reported false; no truncation signal on the wire)"
        );
    }
    Ok(rows)
}

/// Regex-mode query path. **Bypasses FTS5 entirely**: FTS5
/// MATCH cannot accept a regex, so we run a recency-ordered SQL scan
/// over the structurally-filtered block set and apply the user's
/// regex post-hoc.
///
/// Wall-time scales with the structurally-filtered block count, not
/// the FTS candidate count. The pre-filter cap
/// ([`REGEX_PRE_FILTER_CAP`]) bounds the worst case.
///
/// `block_type_filter` is pushed into the SQL WHERE
/// clause so a page-only regex query doesn't waste the 1000-row
/// pre-filter budget on content blocks that would be dropped client-
/// side. The caller passes `Some("page")` for the pages partition,
/// `None` for the unrestricted set.
#[allow(clippy::too_many_arguments)]
async fn regex_mode_query(
    pool: &SqlitePool,
    query: &str,
    page: &PageRequest,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    toggles: SearchToggles,
    block_type_filter: Option<&str>,
    metadata: &MetadataPredicates,
    // P4 — `Some(n)` truncates each emitted row's `content` to the
    // first `n` codepoints. The regex matches against FULL `blocks.content`
    // (so matches / offsets are correct), then the truncation is applied
    // when the output row is built — NOT pushed into the SQL `SELECT`,
    // which would let the regex see only the truncated prefix.
    snippet_len: Option<usize>,
) -> Result<PageResponse<SearchBlockRow>, AppError> {
    // **contract**: regex mode runs the user's
    // pattern against the **raw `blocks.content`** column, NOT against
    // the stripped / reference-resolved / NFC-normalised text that the
    // FTS5 index (`fts_blocks.stripped`, written by
    // `strip_for_fts_with_maps`) matches. The two search modes therefore
    // see DIFFERENT text for the same block, with three concrete
    // consequences the caller must understand:
    //
    //   1. **Reference tokens are visible to regex, invisible to FTS.**
    //      A `#[ULID]` tag/page reference is left verbatim in
    //      `blocks.content` but resolved to its target name in the FTS
    //      index. A regex on a tag/page *name* will MISS a block that
    //      only references that name via `#[ULID]`; FTS would match it.
    //   2. **Raw markdown is matchable by regex only.** Markup the FTS
    //      strip pass removes (link syntax, formatting markers) is still
    //      present in `blocks.content`, so a regex can match it.
    //   3. **NFC/NFD.** `blocks.content` is stored as the user typed it
    //      (may be NFD, e.g. a macOS paste); the FTS index is NFC. We
    //      NFC-normalise the *pattern* in `compose_regex_pattern` (cheap, safe) so an
    //      NFC-typed pattern reaches NFC content consistently, but we do
    //      NOT normalise the stored content on this path — a regex
    //      against NFD-stored content can still diverge from FTS.
    //
    // Changing the column scanned (stripped vs raw) is a behaviour change
    // deliberately out of scope here; this comment is the documented
    // contract. See `docs/SEARCH.md`'s regex-mode section.

    let pattern = compose_regex_pattern(query, toggles)?;
    let re = build_regex(&pattern)?;

    // Build a recency-ordered SQL scan with the structural filters
    // applied. We do not use cursor pagination on this path (the
    // candidate set is bounded by `REGEX_PRE_FILTER_CAP`); the
    // `next_cursor` field returns `None`.
    //
    // The upper clamp is `MAX_SEARCH_RESULTS + 1`,
    // NOT `MAX_SEARCH_RESULTS`. The partitioned regex caller
    // (`search_with_toggles_partitioned`) passes a `limit + 1` PROBE
    // (`probe_limit_i64`) so it can detect overflow against its own
    // per-partition cap. With the previous `clamp(1, 100)` that probe
    // collapsed back to 100 at the cap, so a partition could return at
    // most 100 survivors and `items.len() > page_limit` (100 > 100) was
    // never true — `has_more` was dead at exactly `MAX_SEARCH_RESULTS`.
    // Allowing one extra row through lets the probe see the (cap+1)th
    // match. The cursor regex path (via `search_with_toggles`) is still
    // capped at `MAX_SEARCH_RESULTS`: its `page.limit` is the validated
    // user limit, which `search_blocks_inner` rejects above 100, so the clamp never
    // lifts it past the cap there.
    let limit = page.limit.clamp(1, super::search::MAX_SEARCH_RESULTS + 1);

    let rows = scan_regex_candidates(
        pool,
        &StructuralFilterInputs {
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            block_type_filter,
            metadata,
        },
    )
    .await?;

    // Run the regex post-filter. Trim to `limit` survivors.
    let limit_usize = usize::try_from(limit).unwrap_or(usize::MAX);
    let mut out: Vec<SearchBlockRow> = Vec::new();
    for r in rows {
        if out.len() >= limit_usize {
            break;
        }
        let Some(ref content) = r.content else {
            continue;
        };
        let byte_matches: Vec<(usize, usize)> = re
            .find_iter(content)
            .filter(|m| m.end() > m.start())
            .take(MAX_OFFSETS_PER_BLOCK)
            .map(|m| (m.start(), m.end()))
            .collect();
        if byte_matches.is_empty() {
            continue;
        }
        let offsets = byte_to_utf16_offsets(content, &byte_matches);
        out.push(r.into_search_row(offsets));
    }
    mark_toggle_rows(pool, &mut out, &re, true).await?;
    // P4 — matching is done; only the SHIPPED content is cut.
    truncate_row_content(&mut out, snippet_len);

    // Regex-mode never emits a cursor — the candidate set is bounded
    // by `REGEX_PRE_FILTER_CAP`. Document the trade-off in
    // `docs/SEARCH.md`.
    Ok(PageResponse {
        items: out,
        next_cursor: None,
        has_more: false,
        total_count: None,
    })
}

/// Row from the regex-mode SQL scan. No `search_rank` because FTS is
/// bypassed; recency ordering is used instead.
#[derive(Debug, sqlx::FromRow)]
struct RegexScanRow {
    id: agaric_core::ulid::BlockId,
    block_type: String,
    content: Option<String>,
    parent_id: Option<agaric_core::ulid::BlockId>,
    position: Option<i64>,
    // blocks.deleted_at is INTEGER epoch-ms (migration 0080, #109);
    // the scan SQL filters `deleted_at IS NULL`, so always None here.
    deleted_at: Option<i64>,
    todo_state: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    scheduled_date: Option<String>,
    page_id: Option<String>,
}

impl RegexScanRow {
    /// Map a raw scan row onto a [`SearchBlockRow`] with the supplied match
    /// offsets. Shared by [`regex_mode_query`] and [`filter_only_scan`], which
    /// has no pattern, so passes none.
    fn into_search_row(self, match_offsets: Vec<MatchOffset>) -> SearchBlockRow {
        SearchBlockRow {
            id: agaric_core::ulid::ActiveBlockId::from_trusted_active(self.id.as_str()),
            block_type: self.block_type,
            content: self.content,
            parent_id: self.parent_id.map(agaric_core::ulid::BlockId::into_string),
            position: self.position,
            deleted_at: self.deleted_at,
            todo_state: self.todo_state,
            priority: self.priority,
            due_date: self.due_date,
            scheduled_date: self.scheduled_date,
            page_id: self.page_id,
            snippet: None,
            match_offsets,
        }
    }
}

/// Borrowed bundle of the structural-filter inputs shared by the two
/// toggle-search SQL builders. See [`apply_structural_filters`].
struct StructuralFilterInputs<'a> {
    parent_id: Option<&'a str>,
    tag_ids: Option<&'a [String]>,
    scope: &'a SearchScope,
    include_page_globs: &'a [String],
    exclude_page_globs: &'a [String],
    block_type_filter: Option<&'a str>,
    metadata: &'a MetadataPredicates,
}

/// Append the common structural-filter clause sequence
/// (parent → ALL-tags → space → include/exclude page globs → metadata →
/// block_type) onto `fb`, in the exact order both toggle builders emitted it.
///
/// Tag ids are deduped/UPPERCASE-normalised via
/// [`super::filter_builder::normalize_tag_ids`]. `filter_only_scan`
/// appends its extra `after_id` keyset predicate itself, after this call.
fn apply_structural_filters(
    fb: &mut super::filter_builder::StructuralFilterBuilder,
    prefix: &str,
    inputs: &StructuralFilterInputs<'_>,
) {
    fb.add_parent(prefix, inputs.parent_id);

    // The ALL-tags + page-glob filters go through `SearchProjection` (the
    // cross-surface filter compiler), as in `fts_fetch_rows`, with the same
    // already-prepared deduped/uppercased tags + globs.
    let tag_ids_active = super::filter_builder::normalize_tag_ids(inputs.tag_ids);
    fb.add_tags_via_projection(
        prefix,
        &tag_ids_active,
        inputs.metadata.tags_match_inline_and_inherited,
    );
    for group in &inputs.metadata.tag_any_of {
        fb.add_any_tag_via_projection(
            prefix,
            group,
            inputs.metadata.tags_match_inline_and_inherited,
        );
    }

    fb.add_space(prefix, inputs.scope);

    // P2 — shared page-glob sub-select helper (via the builder).
    fb.add_page_globs_via_projection(prefix, false, inputs.include_page_globs);
    fb.add_page_globs_via_projection(prefix, true, inputs.exclude_page_globs);

    // Metadata predicates. NOTE: the toggle builders emit `block_type` LAST
    // (the FTS builder emits it before metadata) — the builder records each
    // fragment's binds in call order, so this ordering stays self-consistent.
    fb.add_metadata(inputs.metadata, "b");

    // Routed through `SearchProjection::compile_block_type`.
    fb.add_block_type_via_projection(prefix, inputs.block_type_filter);
}

/// Filter-only structural scan (NO free-text pattern).
///
/// A blank query has nothing for FTS5 MATCH (which cannot express
/// "match all") or the regex engine (an empty pattern matches every
/// row) to act on. When the caller still supplies at least one
/// STRUCTURAL filter (`tag:`, `parent_id`, page globs, `block_type`, a
/// metadata predicate), the intent is "give me the blocks that match
/// those filters", recency-ordered. This helper builds the SAME
/// structural-filter SQL as [`regex_mode_query`] (deduped/UPPERCASE tag
/// ids AND-joined per tag via `add_tags_via_projection`, space scope,
/// include/exclude page globs, metadata predicates via `add_metadata`,
/// optional `block_type`) but:
///
///   * compiles NO regex and applies NO post-filter — every
///     structurally-matching row is returned;
///   * supports id-DESC cursor pagination via `after_id` (`AND b.id < ?`);
///     ULIDs sort lexicographically by recency, so `id DESC` is
///     recency-descending.
///   * emits `snippet: None` / `match_offsets: vec![]` (no pattern → no
///     highlight offsets).
///
/// The `fetch_limit` cap is bound to the `LIMIT` placeholder; callers
/// pass `effective_limit + 1` so a one-row overflow probe can drive
/// `has_more`.
#[allow(clippy::too_many_arguments)]
async fn filter_only_scan(
    pool: &SqlitePool,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    block_type_filter: Option<&str>,
    metadata: &MetadataPredicates,
    after_id: Option<&str>,
    fetch_limit: i64,
    // P4 — `Some(n)` truncates `content` at the DB via
    // `substr(b.content, 1, n)`. This path does NO content matching (no
    // free-text pattern), so DB-side truncation is fully equivalent to the
    // old Rust-side `.chars().take(n)` — push it down.
    snippet_len: Option<usize>,
) -> Result<Vec<SearchBlockRow>, AppError> {
    let content_select = super::search::content_select_expr(snippet_len);
    // This blank-query path does NO content matching (no free-text
    // pattern); it only applies structural filters (parent / tag / space /
    // glob / metadata / block-type). The `AND b.content IS NOT NULL` clause
    // was inherited from `regex_mode_query`, where it is required because the
    // regex runs against `content`. Here it merely hides NULL-content blocks
    // that satisfy the structural filters — diverging from `eval_tag_query`,
    // which has no such clause. Drop it so tag/prop filters see every matching
    // block regardless of whether it carries text content.
    let mut sql = format!(
        r"SELECT b.id, b.block_type, {content_select}, b.parent_id, b.position,
                  b.deleted_at, b.todo_state, b.priority, b.due_date,
                  b.scheduled_date, b.page_id
           FROM blocks b
           WHERE b.deleted_at IS NULL
             AND {NOT_SAVED_VIEW}",
    );

    // same `StructuralFilterBuilder` as `regex_mode_query`,
    // with the extra `after_id` keyset predicate. No fixed base params;
    // dynamic filters start at `?1`, 13-space `AND ` prefix.
    const PREFIX: &str = "\n             AND ";
    let mut fb = super::filter_builder::StructuralFilterBuilder::new(1);

    // Shared structural-filter clause sequence, identical to
    // `regex_mode_query` (parent → ALL-tags → space → page globs → metadata →
    // block_type). The extra `after_id` keyset predicate is appended AFTER.
    apply_structural_filters(
        &mut fb,
        PREFIX,
        &StructuralFilterInputs {
            parent_id,
            tag_ids,
            scope,
            include_page_globs,
            exclude_page_globs,
            block_type_filter,
            metadata,
        },
    );

    // id-DESC cursor pagination — ULID prefixes sort lexicographically by
    // recency, so `b.id < ?` resumes strictly after the previous page's
    // last (oldest) returned row.
    fb.add_after_id(PREFIX, after_id);

    sql.push_str(fb.sql());

    let cap_idx = fb.next_param();
    sql.push_str(&format!(
        "\n           ORDER BY b.id DESC\n           LIMIT ?{cap_idx}"
    ));

    // The builder replays every dynamic bind in declaration order, then
    // the trailing `LIMIT ?cap_idx` (reserved last) is bound last.
    let db_query = sqlx::query_as::<_, RegexScanRow>(sqlx::AssertSqlSafe(sql.as_str()));
    let db_query = fb.apply(db_query);
    let db_query = db_query.bind(fetch_limit);

    let rows = db_query.fetch_all(pool).await.map_err(AppError::Database)?;

    // No free-text pattern → no truncation here (`content` was already capped at
    // the DB via `content_select_expr`, so pass `None`) and no match offsets.
    let out: Vec<SearchBlockRow> = rows
        .into_iter()
        .map(|r| r.into_search_row(vec![]))
        .collect();

    Ok(out)
}

/// Cursor-paginated filter-only page (mode-independent;
/// no free-text pattern). Drives [`filter_only_scan`] with a `limit + 1`
/// overflow probe and emits an id-DESC `next_cursor` so the palette /
/// search view can page through the structurally-filtered set without
/// dropping or duplicating a row.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fts_fetch_filter_only_page(
    pool: &SqlitePool,
    page: &PageRequest,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    block_type_filter: Option<&str>,
    metadata: &MetadataPredicates,
    // P4 — propagated to the SQL `substr(b.content, 1, n)` truncation.
    snippet_len: Option<usize>,
) -> Result<PageResponse<SearchBlockRow>, AppError> {
    let effective_limit = page.limit.min(super::search::MAX_SEARCH_RESULTS);
    let fetch_limit = effective_limit + 1;
    let after_id = page.after.as_ref().map(|c| c.id.as_str());

    let mut rows = filter_only_scan(
        pool,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        block_type_filter,
        metadata,
        after_id,
        fetch_limit,
        snippet_len,
    )
    .await?;

    let effective_limit_usize = usize::try_from(effective_limit).unwrap_or(usize::MAX);
    let has_more = rows.len() > effective_limit_usize;
    rows.truncate(effective_limit_usize);

    let next_cursor = if has_more {
        // `next_cursor` keys on the LAST RETURNED (post-truncate) row's id;
        // the next page resumes with `b.id < that_id`. The cursor stores
        // the raw String id, matching `SearchBlockRow.id` (an
        // `ActiveBlockId` whose `as_str()` is the canonical ULID).
        let last = rows
            .last()
            .expect("has_more implies at least `limit` rows (limit >= 1)");
        Some(crate::pagination::Cursor::for_id(last.id.as_str().to_string()).encode()?)
    } else {
        None
    };

    Ok(PageResponse {
        items: rows,
        next_cursor,
        has_more,
        total_count: None,
    })
}

/// Partitioned filter-only scan (mode-independent; no
/// free-text pattern). Mirrors [`search_with_toggles_partitioned`]'s two
/// partitions: a pages partition (`block_type = 'page'`) and an
/// unrestricted blocks partition, each with a `limit + 1` overflow probe
/// driving its `has_more`. No cursor — the palette doesn't paginate.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fts_fetch_filter_only_partitioned(
    pool: &SqlitePool,
    page_limit: u32,
    block_limit: u32,
    parent_id: Option<&str>,
    tag_ids: Option<&[String]>,
    scope: &SearchScope,
    include_page_globs: &[String],
    exclude_page_globs: &[String],
    metadata: &MetadataPredicates,
) -> Result<super::search::FtsPartitionedScan, AppError> {
    let mut pages = filter_only_scan(
        pool,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        Some("page"),
        metadata,
        None,
        i64::from(page_limit) + 1,
        // P4 — partitioned (palette) path always returns full content.
        None,
    )
    .await?;
    let mut blocks = filter_only_scan(
        pool,
        parent_id,
        tag_ids,
        scope,
        include_page_globs,
        exclude_page_globs,
        None,
        metadata,
        None,
        i64::from(block_limit) + 1,
        // P4 — see the pages partition above; full content here too.
        None,
    )
    .await?;

    let page_limit_usize = usize::try_from(page_limit).unwrap_or(usize::MAX);
    let block_limit_usize = usize::try_from(block_limit).unwrap_or(usize::MAX);
    // `limit == 0` — same degenerate-ask guard as the FTS / regex paths;
    // the caller asked for nothing, so don't claim there's more.
    let pages_has_more = page_limit_usize > 0 && pages.len() > page_limit_usize;
    let blocks_has_more = block_limit_usize > 0 && blocks.len() > block_limit_usize;
    pages.truncate(page_limit_usize);
    blocks.truncate(block_limit_usize);

    Ok(super::search::FtsPartitionedScan {
        pages,
        blocks,
        pages_has_more,
        blocks_has_more,
    })
}

// ---------------------------------------------------------------------------
// Unit tests — pure functions (regex compose, UTF-16 conversion)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn toggles_default_is_all_off() {
        let t = SearchToggles::default();
        assert!(!t.any(), "default toggles must report any()==false");
        assert!(!t.case_sensitive);
        assert!(!t.whole_word);
        assert!(!t.is_regex);
    }

    #[test]
    fn compose_literal_pattern_case_sensitive_off_is_case_insensitive_flag() {
        let pat = compose_literal_pattern(
            "Alpha",
            SearchToggles {
                case_sensitive: false,
                whole_word: false,
                is_regex: false,
            },
        );
        assert!(pat.starts_with("(?i)"), "expected (?i) prefix: {pat}");
        assert!(pat.contains("Alpha"));
    }

    #[test]
    fn compose_literal_pattern_case_sensitive_on_emits_negative_flag() {
        let pat = compose_literal_pattern(
            "Alpha",
            SearchToggles {
                case_sensitive: true,
                whole_word: false,
                is_regex: false,
            },
        );
        assert!(pat.starts_with("(?-i)"), "expected (?-i) prefix: {pat}");
    }

    #[test]
    fn compose_literal_pattern_escapes_user_regex_metacharacters() {
        // Literal mode must escape `.`, `*`, `[`, etc. — those only
        // become metacharacters when `is_regex=true`.
        let pat = compose_literal_pattern(
            "a.b*c",
            SearchToggles {
                case_sensitive: false,
                whole_word: false,
                is_regex: false,
            },
        );
        assert!(
            pat.contains("a\\.b\\*c"),
            "expected escaped metachars: {pat}"
        );
    }

    #[test]
    fn build_regex_rejects_oversized_pattern() {
        let big = "a".repeat(MAX_PATTERN_LEN + 1);
        match build_regex(&big) {
            Err(AppError::Validation { code, .. }) => {
                assert_eq!(code, Some(ValidationCode::InvalidRegex));
            }
            other => panic!("expected Validation, got {other:?}"),
        }
    }

    #[test]
    fn build_regex_surfaces_compile_error_with_prefix() {
        // `*` at the start is invalid in Rust regex.
        match build_regex("*") {
            Err(AppError::Validation { code, .. }) => {
                assert_eq!(
                    code,
                    Some(ValidationCode::InvalidRegex),
                    "expected InvalidRegex code"
                );
            }
            other => panic!("expected Validation, got {other:?}"),
        }
    }

    #[test]
    fn byte_to_utf16_offsets_ascii_passthrough() {
        let text = "hello world";
        let offsets = byte_to_utf16_offsets(text, &[(0, 5), (6, 11)]);
        assert_eq!(
            offsets,
            vec![
                MatchOffset { start: 0, end: 5 },
                MatchOffset { start: 6, end: 11 }
            ]
        );
    }

    #[test]
    fn byte_to_utf16_offsets_cjk_single_units() {
        // `日本語` — three CJK chars, each 3 bytes UTF-8 / 1 UTF-16 unit.
        let text = "日本語";
        // Byte offsets for `本`: starts at byte 3, ends at byte 6.
        let offsets = byte_to_utf16_offsets(text, &[(3, 6)]);
        assert_eq!(offsets, vec![MatchOffset { start: 1, end: 2 }]);
    }

    #[test]
    fn byte_to_utf16_offsets_emoji_surrogate_pair() {
        // `🌟` = 4 bytes UTF-8 / 2 UTF-16 code units (surrogate pair).
        // `Hello` starts at byte 4, runs to byte 9.
        let text = "🌟Hello";
        let offsets = byte_to_utf16_offsets(text, &[(4, 9)]);
        assert_eq!(offsets, vec![MatchOffset { start: 2, end: 7 }]);
    }

    #[test]
    fn byte_to_utf16_offsets_mid_emoji_match() {
        // The existing test above covers a leading
        // emoji + trailing ASCII; this one matches the emoji itself
        // when it sits between ASCII runs. `🌟` = 4 bytes UTF-8 / 2
        // UTF-16 code units. `abc` = bytes 0-3 / units 0-3; `🌟` =
        // bytes 3-7 / units 3-5; `def` = bytes 7-10 / units 5-8.
        let text = "abc🌟def";
        let offsets = byte_to_utf16_offsets(text, &[(3, 7)]);
        assert_eq!(
            offsets,
            vec![MatchOffset { start: 3, end: 5 }],
            "the emoji match spans one code point but two UTF-16 units"
        );
    }

    #[test]
    fn apply_post_filter_caps_offsets_at_max() {
        // Build a row with `'a' * 100` content; regex `.` matches every
        // char; expect exactly `MAX_OFFSETS_PER_BLOCK` offsets.
        use agaric_core::ulid::ActiveBlockId;
        let mut rows = vec![SearchBlockRow {
            id: ActiveBlockId::from_trusted_active("01HQBLKA00000000000000BKA1"),
            block_type: "content".into(),
            content: Some("a".repeat(100)),
            parent_id: None,
            position: None,
            deleted_at: None,
            todo_state: None,
            priority: None,
            due_date: None,
            scheduled_date: None,
            page_id: None,
            snippet: Some("dropped".into()),
            match_offsets: vec![],
        }];
        let re = build_regex("a").unwrap();
        apply_post_filter(&mut rows, &re);
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].match_offsets.len(),
            MAX_OFFSETS_PER_BLOCK,
            "offsets must be capped at MAX_OFFSETS_PER_BLOCK"
        );
        assert!(
            rows[0].snippet.is_none(),
            "snippet must be cleared when offsets are emitted"
        );
    }

    #[test]
    fn apply_post_filter_drops_rows_with_no_match() {
        use agaric_core::ulid::ActiveBlockId;
        let mut rows = vec![SearchBlockRow {
            id: ActiveBlockId::from_trusted_active("01HQBLKA00000000000000BKA1"),
            block_type: "content".into(),
            content: Some("xyz".into()),
            parent_id: None,
            position: None,
            deleted_at: None,
            todo_state: None,
            priority: None,
            due_date: None,
            scheduled_date: None,
            page_id: None,
            snippet: Some("xyz".into()),
            match_offsets: vec![],
        }];
        let re = build_regex("notpresent").unwrap();
        apply_post_filter(&mut rows, &re);
        assert!(rows.is_empty(), "non-matching rows must be dropped");
    }

    #[test]
    fn apply_post_filter_drops_rows_with_null_content() {
        use agaric_core::ulid::ActiveBlockId;
        let mut rows = vec![SearchBlockRow {
            id: ActiveBlockId::from_trusted_active("01HQBLKA00000000000000BKA1"),
            block_type: "content".into(),
            content: None,
            parent_id: None,
            position: None,
            deleted_at: None,
            todo_state: None,
            priority: None,
            due_date: None,
            scheduled_date: None,
            page_id: None,
            snippet: None,
            match_offsets: vec![],
        }];
        let re = build_regex("anything").unwrap();
        apply_post_filter(&mut rows, &re);
        assert!(rows.is_empty(), "rows with NULL content cannot match");
    }

    #[test]
    fn whole_word_counts_every_letter_as_a_word_character() {
        // Find in page's rule (`matcher.ts` `WORD_RE`): the match is whole
        // when neither neighbour is a letter, digit or `_` of any script.
        for regex_mode in [false, true] {
            let toggles = SearchToggles {
                case_sensitive: false,
                whole_word: true,
                is_regex: regex_mode,
            };
            let re = |q: &str| {
                let pat = if regex_mode {
                    compose_regex_pattern(q, toggles).unwrap()
                } else {
                    compose_literal_pattern(q, toggles)
                };
                build_regex(&pat).unwrap()
            };
            assert!(re("cat").find("concat").is_none());
            assert!(re("cat").find("a cat.").is_some());
            assert!(re("caf").find("un café").is_none(), "é is a letter");
            // A literal search runs over the text without its accents.
            let noir = if regex_mode {
                "un café noir"
            } else {
                "un cafe noir"
            };
            assert!(re("café").find(noir).is_some());
            assert!(re("会議").find("会議に行く").is_none(), "に is a letter");
            assert!(re("会議").find("会議。行く").is_some());
            assert!(
                re("-x").find("a -x b").is_some(),
                "neighbours decide, not the term's own edges"
            );
        }
    }

    mod shown_match_tests {
        use super::*;
        use proptest::prelude::*;
        use std::collections::HashMap;

        fn text(alphabet: Vec<&'static str>, len: std::ops::Range<usize>) -> BoxedStrategy<String> {
            prop::collection::vec(prop::sample::select(alphabet), len)
                .prop_map(|parts| parts.concat())
                .boxed()
        }

        #[test]
        fn a_match_of_no_letter_is_no_match() {
            let re = build_regex("a*").unwrap();
            assert_eq!(shown_matches(&Shown::verbatim("bab"), &re), [(1, 2)]);
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(512))]

            /// Every offset lands on the raw content's char boundaries and
            /// covers the term, case-folded, once the markup the strip drops
            /// is taken out.
            #[test]
            fn every_offset_covers_the_term_on_char_boundaries(
                content in text(
                    vec!["a", "b", "A", "é", "É", "日", "🙂", " ", "\n", "*", "**", "~~",
                         "~~~", "==", "`", "\\", "\\*"],
                    0..40,
                ),
                term in text(vec!["a", "b", "A", "é", "日"], 1..3),
            ) {
                let empty = HashMap::new();
                let shown = crate::fts::strip::shown_text(&content, &empty, &empty, &empty);
                let re = build_regex(&format!("(?i){}", regex::escape(&term))).unwrap();
                let ranges = shown_matches(&shown, &re);
                prop_assert_eq!(
                    ranges.len(),
                    re.find_iter(&shown.text).count().min(MAX_OFFSETS_PER_BLOCK)
                );
                for (start, end) in ranges {
                    prop_assert!(start < end);
                    prop_assert!(content.is_char_boundary(start) && content.is_char_boundary(end));
                    let covered: String = content
                        .get(start..end)
                        .expect("char boundaries asserted above")
                        .chars()
                        .filter(|c| !matches!(c, '*' | '~' | '=' | '`' | '\\'))
                        .collect();
                    prop_assert_eq!(covered.to_lowercase(), term.to_lowercase());
                }
            }
        }
    }
}
