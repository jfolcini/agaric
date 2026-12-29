//! Which derived caches boot rebuilds: those a changed rule left behind, and
//! those that are empty or incomplete.

use crate::materializer;

/// Wrap a boot-time `SELECT EXISTS …` probe result so DB errors get a tracing
/// breadcrumb instead of being silently coerced to `0`. The fall-through
/// behaviour is unchanged — callers still see `0` on error — but operators
/// now have a chance of noticing when boot scheduling is being skipped
/// because a probe failed.
fn log_or_zero(r: Result<i64, sqlx::Error>, ctx: &str) -> i64 {
    match r {
        Ok(n) => n,
        Err(e) => {
            tracing::warn!(error = %e, ctx, "boot probe query failed; treating as 0");
            0
        }
    }
}

/// [`boot_cache_gating`]'s FTS check. An empty index with rows to index
/// is a damaged vault (a migration that empties it also drops its derivation
/// record), not a fresh install.
async fn schedule_fts_rebuild_if_empty(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    let fts_empty = log_or_zero(
        sqlx::query_scalar::<_, i64>("SELECT EXISTS (SELECT 1 FROM fts_blocks)")
            .fetch_one(read_pool)
            .await,
        "fts_blocks_exists",
    ) == 0;
    if fts_empty {
        let indexable = log_or_zero(
            sqlx::query_scalar::<_, i64>(
                "SELECT EXISTS (SELECT 1 FROM blocks WHERE deleted_at IS NULL \
                 AND content IS NOT NULL)",
            )
            .fetch_one(read_pool)
            .await,
            "fts_indexable_block_exists",
        ) != 0;
        if indexable {
            tracing::info!("FTS index empty — scheduling rebuild");
            if let Err(e) =
                materializer_handle.try_enqueue_background(MaterializeTask::RebuildFtsIndex)
            {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue FTS rebuild at boot",
                );
            }
        }
    }
}

/// [`boot_cache_gating`]'s version check: rebuild every cache whose
/// rule's version is not the one its last vault-wide rebuild recorded
/// (`agaric_store::derivations`). The queued rebuilds record it themselves;
/// the two passes with no task run here, on the writer, each in one
/// transaction that records it. Answers the stale ones.
async fn rebuild_stale_derivations(
    write_pool: &sqlx::SqlitePool,
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) -> Vec<agaric_store::derivations::Derivation> {
    use agaric_store::derivations::Derivation;
    use materializer::MaterializeTask;

    let stale = match agaric_store::derivations::stale(read_pool).await {
        Ok(stale) => stale,
        Err(e) => {
            tracing::warn!(error = %e, "could not read the derivation versions at boot");
            return Vec::new();
        }
    };
    for &derivation in &stale {
        tracing::info!(
            ?derivation,
            "rebuilding a cache its rule's version left behind"
        );
        let tasks = match derivation {
            Derivation::FtsStrip => vec![MaterializeTask::RebuildFtsIndex],
            Derivation::TagRefTokens => vec![
                MaterializeTask::RebuildBlockTagRefsCache,
                MaterializeTask::RebuildTagsCache,
            ],
            Derivation::Agenda => vec![MaterializeTask::RebuildAgendaCache],
            Derivation::TagUsage => vec![MaterializeTask::RebuildTagsCache],
            Derivation::PageLink => vec![MaterializeTask::RebuildPageLinkCache],
            Derivation::TagInheritance => vec![MaterializeTask::RebuildTagInheritanceCache],
            Derivation::LinkTokens => {
                match agaric_store::cache::rederive_block_links(write_pool).await {
                    Ok(()) => vec![
                        MaterializeTask::RebuildPageLinkCache,
                        MaterializeTask::RebuildPagesCacheCounts,
                    ],
                    Err(e) => {
                        tracing::error!(error = %e, "link re-derive failed; the next boot retries it");
                        Vec::new()
                    }
                }
            }
            Derivation::TitleSortKey => {
                if let Err(e) = agaric_store::cache::rekey_title_sort_keys(write_pool).await {
                    tracing::error!(error = %e, "title re-key failed; the next boot retries it");
                }
                Vec::new()
            }
        };
        for task in tasks {
            if let Err(e) = materializer_handle.try_enqueue_background(task) {
                tracing::warn!(error = %e, "failed to enqueue a derivation rebuild at boot");
            }
        }
    }
    stale
}

/// [`boot_cache_gating`]'s `block_tag_refs` check. An empty table while live
/// content carries an inline `#[` token is the post-migration state, not a
/// fresh install. Without such a token the rebuild can only write nothing,
/// so a vault with no inline tag refs, whose table stays empty, skips it.
async fn schedule_block_tag_refs_rebuild_if_empty(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    // Migration 0034 creates the table but intentionally does not
    // SQL-backfill (SQLite lacks the regex support we need). The `LIKE` is a
    // superset of `TAG_REF_RE`, whose every match opens with `#[`.
    let btr_empty = log_or_zero(
        sqlx::query_scalar::<_, i64>("SELECT EXISTS (SELECT 1 FROM block_tag_refs)")
            .fetch_one(read_pool)
            .await,
        "block_tag_refs_exists",
    ) == 0;
    if btr_empty {
        let has_inline_tag_ref = log_or_zero(
            sqlx::query_scalar::<_, i64>(
                "SELECT EXISTS (SELECT 1 FROM blocks WHERE deleted_at IS NULL \
                 AND content LIKE '%#[%')",
            )
            .fetch_one(read_pool)
            .await,
            "btr_inline_tag_ref_exists",
        ) != 0;
        if has_inline_tag_ref {
            tracing::info!(
                "block_tag_refs empty (migration 0034 backfill) — scheduling \
                 rebuild",
            );
            if let Err(e) = materializer_handle
                .try_enqueue_background(MaterializeTask::RebuildBlockTagRefsCache)
            {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue block_tag_refs rebuild at boot",
                );
            }
        }
    }
}

/// [`boot_cache_gating`]'s `pages_cache` check: schedules the
/// page-row rebuild when a live page's row is missing, unfilled or in another
/// space, since the Pages list reads its rows from there. An unfilled row
/// (`last_edited_ms = 0`) is migration 0123's, whose NFKD `title_sort_key`
/// SQLite cannot compute; a missing or misplaced one is what recovery's
/// engine reproject leaves, as it writes `blocks` without the cache. The
/// rebuild repairs all three, so a sound vault schedules nothing.
async fn schedule_pages_cache_rebuild_if_stale(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    let stale = log_or_zero(
        sqlx::query_scalar!(
            r#"SELECT EXISTS (
                   SELECT 1 FROM blocks b
                     LEFT JOIN pages_cache pc ON pc.page_id = b.id
                    WHERE b.block_type = 'page' AND b.deleted_at IS NULL AND b.content IS NOT NULL
                      AND (pc.page_id IS NULL
                           OR pc.last_edited_ms = 0
                           OR pc.space_id IS NOT b.space_id)
               ) AS "stale!: i64""#
        )
        .fetch_one(read_pool)
        .await,
        "pages_cache_stale_exists",
    ) != 0;
    if stale {
        tracing::info!("pages_cache rows missing, unfilled or misplaced — scheduling rebuild");
        if let Err(e) =
            materializer_handle.try_enqueue_background(MaterializeTask::RebuildPagesCache)
        {
            tracing::warn!(error = %e, "failed to enqueue pages_cache rebuild at boot");
        }
    }
}

/// [`crate::background_jobs::spawn_boot_maintenance`]'s off-critical-path work: link-metadata GC on
/// the writer, the derivation version check, then the FTS, `block_tag_refs`
/// and `pages_cache` gating on the reader, in that order.
pub(crate) async fn boot_cache_gating(
    write_pool: sqlx::SqlitePool,
    read_pool: sqlx::SqlitePool,
    materializer_handle: materializer::Materializer,
) {
    // Clean up stale link metadata entries (>30 days, non-auth).
    match agaric_store::link_metadata::cleanup_stale(&write_pool, 30).await {
        Ok(deleted) => {
            if deleted > 0 {
                tracing::info!(deleted, "cleaned up stale link metadata entries");
            }
        }
        Err(e) => {
            tracing::warn!(error = %e, "failed to clean up stale link metadata");
        }
    }

    let stale = rebuild_stale_derivations(&write_pool, &read_pool, &materializer_handle).await;
    // A migration that makes the index again leaves it both stale and empty:
    // one rebuild, not a second one emptying what the first just filled.
    if !stale.contains(&agaric_store::derivations::Derivation::FtsStrip) {
        schedule_fts_rebuild_if_empty(&read_pool, &materializer_handle).await;
    }
    schedule_block_tag_refs_rebuild_if_empty(&read_pool, &materializer_handle).await;
    schedule_pages_cache_rebuild_if_stale(&read_pool, &materializer_handle).await;
}

// Unit test for the boot-count error-logging helper.
#[cfg(test)]
mod log_or_zero_tests {
    use super::log_or_zero;

    #[test]
    fn log_or_zero_returns_inner_value_on_ok() {
        assert_eq!(log_or_zero(Ok(42), "test_ctx"), 42);
        assert_eq!(log_or_zero(Ok(0), "test_ctx"), 0);
    }

    #[test]
    fn log_or_zero_returns_zero_on_err() {
        let err = sqlx::Error::PoolTimedOut;
        assert_eq!(log_or_zero(Err(err), "test_ctx"), 0);
    }
}

#[cfg(test)]
mod boot_cache_gating_tests {
    use super::boot_cache_gating;
    use crate::{db, materializer};

    const TAG: &str = "0000000000000000000TAG5420";
    const SOURCE: &str = "0000000000000000000BLK5420";

    async fn count(pool: &sqlx::SqlitePool, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
    }

    /// A tag block and a content block reading `source_content`.
    async fn seed_tag_and_source(pool: &sqlx::SqlitePool, source_content: String) {
        for (id, block_type, content) in [
            (TAG, "tag", "tag-name".to_owned()),
            (SOURCE, "content", source_content),
        ] {
            sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)")
                .bind(id)
                .bind(block_type)
                .bind(content)
                .execute(pool)
                .await
                .unwrap();
        }
    }

    /// The FTS and `block_tag_refs` emptiness probes read through the
    /// read pool. The writer handed in is closed: a probe on it errors, reads
    /// as "no indexable blocks", and schedules nothing. A second boot over the
    /// rebuilt tables schedules nothing either.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn boot_cache_gating_probes_through_the_read_pool_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, format!("note #[{TAG}]")).await;
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        let closed_writer = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        closed_writer.close().await;

        boot_cache_gating(closed_writer.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM fts_blocks").await,
            2,
            "an empty FTS index must be rebuilt over both blocks"
        );
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM block_tag_refs").await,
            1,
            "an empty block_tag_refs must be rebuilt from the inline tag ref"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(closed_writer, pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "populated tables must schedule no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A full FTS rebuild killed after its clear and part of its refill leaves
    /// an index that is neither empty nor whole. The clear marks the strip
    /// record as being rebuilt, so the next boot runs the rebuild again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_cut_short_fts_rebuild_reruns_at_the_next_boot() {
        const INDEXED: &str = "SELECT COUNT(*) FROM fts_blocks";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note".to_owned()).await;
        agaric_store::fts::rebuild_fts_index(&pools.write)
            .await
            .unwrap();
        assert_eq!(
            count(&pools.read, INDEXED).await,
            2,
            "the completed rebuild indexed both blocks"
        );

        // The kill: the next rebuild's clear, and one block of its refill.
        agaric_store::fts::clear_fts_index(&pools.write)
            .await
            .unwrap();
        agaric_store::fts::update_fts_for_block(&pools.write, TAG)
            .await
            .unwrap();
        assert_eq!(
            count(&pools.read, INDEXED).await,
            1,
            "the cut-short refill left one block of two"
        );

        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        assert_eq!(
            count(&pools.read, INDEXED).await,
            2,
            "boot reruns the rebuild the kill cut short"
        );
        mat.shutdown();
    }

    /// A vault upgrading past a change to the FTS strip holds rows the
    /// old rule wrote. The first boot re-strips them and leaves the marker; the
    /// next boot schedules nothing.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_row_stripped_by_an_older_rule_is_restripped_once_6488() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, format!("note #[{TAG}]")).await;
        for (id, stripped) in [(TAG, "tag-name"), (SOURCE, "an older strip")] {
            sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
                .bind(id)
                .bind(stripped)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        let stale_rows = || async {
            crate::reconciliation_oracle::reconcile_all(
                &pools.read,
                &agaric_engine::loro::shared::LoroState::new(),
                None,
                chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap(),
            )
            .await
            .unwrap()
            .into_iter()
            .filter(|d| d.artefact == "fts_blocks.stripped")
            .map(|d| d.key)
            .collect::<Vec<_>>()
        };
        assert_eq!(
            stale_rows().await,
            vec![SOURCE.to_owned()],
            "the seed is stale"
        );
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the first boot");
        assert_eq!(
            stale_rows().await,
            Vec::<String>::new(),
            "boot re-strips the row"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "the marker retires the re-strip: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A migration that makes the search index again leaves it empty and its
    /// record gone. Boot fills it with one rebuild: a second one would empty
    /// what the first had just filled.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_index_a_migration_emptied_is_rebuilt_once() {
        use agaric_store::derivations::{Derivation, record};
        use std::sync::atomic::Ordering::Relaxed;
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note".to_owned()).await;
        for derivation in Derivation::ALL {
            if derivation != Derivation::FtsStrip {
                record(&pools.write, derivation).await.unwrap();
            }
        }

        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the boot");
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM fts_blocks").await,
            2
        );
        let metrics = mat.metrics();
        assert_eq!(
            metrics.bg_processed.load(Relaxed) + metrics.bg_deduped.load(Relaxed),
            2,
            "one rebuild, and the flush barrier"
        );
        mat.shutdown();
    }

    /// Content with no inline `#[` token keeps `block_tag_refs` empty
    /// for good, so once the first boot has built the FTS index, a boot
    /// schedules nothing at all.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_without_inline_tag_refs_schedules_no_tag_refs_rebuild_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note with no inline tag".to_owned()).await;
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the first boot's FTS rebuild");

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "an empty block_tag_refs with no inline tag token must schedule no \
             rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A tag count written before template blocks were left out is
    /// recounted at boot. Every other rule is recorded as current, so the
    /// count rule's version alone schedules the rebuild.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tag_count_an_older_rule_wrote_is_recounted_at_boot_6659() {
        use agaric_store::derivations::{Derivation, record};
        const TEMPLATE: &str = "01J000000000000000TMPL6659";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "note".to_owned()).await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Tpl', ?)",
        )
        .bind(TEMPLATE)
        .bind(TEMPLATE)
        .execute(&pools.write)
        .await
        .unwrap();
        for sql in [
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?1, 'template', 'true')",
            "UPDATE blocks SET parent_id = ?1, page_id = ?1 WHERE block_type = 'content'",
        ] {
            sqlx::query(sql)
                .bind(TEMPLATE)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(SOURCE)
            .bind(TAG)
            .execute(&pools.write)
            .await
            .unwrap();
        // The row the older rule left: the template's block counted.
        sqlx::query(
            "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) VALUES (?, 'tag-name', 1, '')",
        )
        .bind(TAG)
        .execute(&pools.write)
        .await
        .unwrap();
        for derivation in Derivation::ALL {
            if derivation != Derivation::TagUsage {
                record(&pools.write, derivation).await.unwrap();
            }
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");

        assert_eq!(
            count(&pools.read, "SELECT usage_count FROM tags_cache").await,
            0,
            "the block on the template page no longer counts"
        );
        mat.shutdown();
    }

    /// `block_tag_inherited` is a cache a `blocks` table rebuild empties.
    /// Boot refills it for a vault whose last vault-wide rebuild of it is not
    /// on record, and a vault on record schedules nothing on the next boot.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_emptied_inherited_tag_table_is_refilled_at_boot() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "note".to_owned()).await;
        const CHILD: &str = "0000000000000000000KID5420";
        for sql in [
            "INSERT INTO blocks (id, block_type, content, parent_id) VALUES (?1, 'content', 'kid', ?2)",
            "INSERT INTO block_tags (block_id, tag_id) VALUES (?2, ?3)",
        ] {
            sqlx::query(sql)
                .bind(CHILD)
                .bind(SOURCE)
                .bind(TAG)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");

        let inherited: Vec<(String, String, String)> =
            sqlx::query_as("SELECT block_id, tag_id, inherited_from FROM block_tag_inherited")
                .fetch_all(&pools.read)
                .await
                .unwrap();
        assert_eq!(
            inherited,
            vec![(CHILD.to_owned(), TAG.to_owned(), SOURCE.to_owned())],
            "the child inherits its parent's tag again"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "every rule is on record now: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A `pages_cache` row migration 0123 left unfilled is filled by
    /// the boot-scheduled page-row rebuild, and a filled vault schedules
    /// nothing on the next boot.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_unfilled_pages_cache_row_is_filled_at_boot_5371() {
        const PAGE: &str = "01J00000000000000000PAGE5C";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Émile', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        sqlx::query("INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Émile', 1)")
            .bind(PAGE)
            .execute(&pools.write)
            .await
            .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        let created_ms = i64::try_from(ulid::Ulid::from_string(PAGE).unwrap().timestamp_ms())
            .expect("a ULID time fits i64");
        let row: (String, i64) = sqlx::query_as(
            "SELECT title_sort_key, last_edited_ms FROM pages_cache WHERE page_id = ?",
        )
        .bind(PAGE)
        .fetch_one(&pools.read)
        .await
        .unwrap();
        assert_eq!(
            row,
            ("emile".to_owned(), created_ms),
            "the key of the title, and the creation time of a page with no op"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "a filled pages_cache schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// Recovery's engine reproject writes `blocks` without the cache,
    /// so a live page can come out of it with no row, or with a row in another
    /// space when it writes the page's `space_id`. Boot schedules the page-row
    /// rebuild for each, and a repaired vault schedules nothing on the next
    /// boot. The page starts space-less, so only the missing-row term can see
    /// it the first time.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_missing_or_misplaced_pages_cache_row_is_repaired_at_boot_5371() {
        const SPACE: &str = "01J0000000000000000SPACE5D";
        const PAGE: &str = "01J00000000000000000PAGE5D";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'tag', 'space')")
            .bind(SPACE)
            .execute(&pools.write)
            .await
            .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(SPACE)
            .execute(&pools.write)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES (?, 'page', 'Recovered', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        let row_space = || {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT space_id FROM pages_cache WHERE page_id = ?",
            )
            .bind(PAGE)
            .fetch_optional(&pools.read)
        };

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the first boot");
        assert_eq!(
            row_space().await.unwrap(),
            Some(None),
            "a page with no row gets one"
        );

        sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
            .bind(SPACE)
            .bind(PAGE)
            .execute(&pools.write)
            .await
            .unwrap();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            row_space().await.unwrap(),
            Some(Some(SPACE.to_owned())),
            "a row in another space moves to the page's"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the third boot");
        assert_eq!(
            load() - before,
            1,
            "a repaired pages_cache schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A seeded space page's ULID time is 0, and compaction can leave
    /// it with no op. Its row is born at 1, not at the unfilled 0, so the
    /// next boot schedules no rebuild.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_seeded_space_page_with_no_op_is_filled_once_5371() {
        const PAGE: &str = crate::spaces::SPACE_PERSONAL_ULID;
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Personal', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Personal', 1)",
        )
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        let last_edited: i64 =
            sqlx::query_scalar("SELECT last_edited_ms FROM pages_cache WHERE page_id = ?")
                .bind(PAGE)
                .fetch_one(&pools.read)
                .await
                .unwrap();
        assert_eq!(
            last_edited, 1,
            "no op and a zero ULID time: born at the floor"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "a row born at the floor schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }
}
