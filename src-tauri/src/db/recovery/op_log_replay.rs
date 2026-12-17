//! The op-log replay: the per-op-type rebuild of `blocks` and its dependent
//! tables from the locally-authored `op_log` rows.
//!
//! The engine reprojection does not replace it. Personal and Work are in no
//! doc, so their blocks and the `spaces` rows their `is_space` rows register
//! come from here, and the reprojection stamps a block's `space_id` only into
//! a registered space (`a_lost_blocks_table_comes_back_with_its_spaces_7457`).

use agaric_core::attachment_filename::sanitize_attachment_filename;
// #4232: the recursion-depth cap every recursive CTE in this file carries. The
// SQL still spells it `100` inline — raw-string statements cannot interpolate a
// `const`, and the #1655 drift guard greps every `descendants` recursive arm in
// this crate for that literal — exactly as `agaric_store::block_descendants`
// documents for its own macros. Importing the name here means the cap has ONE
// definition across the engine, the store and this pre-migration replay: it is
// what the truncation reports below carry as their `depth`, what the report
// names, and what the tests build their chains against, so none of those can
// drift from the bound the SQL enforces.
use agaric_store::block_descendants::DESCENDANT_DEPTH_CAP;
use sqlx::{Row, SqlitePool};

use super::engine::{
    ENGINE_REPROJECT_PENDING_KEY, load_engine_snapshots, persisted_engine_snapshot_count,
};
use crate::db::now_ms;
// `reserved_key_blocks_column` moved down into `agaric_store::db` (#2621, wave
// E1); reach it via the `db` module's re-export so the replay calls below stay
// unqualified.
use crate::db::reserved_key_blocks_column;

/// #616: `app_settings` key marking that block-table recovery fired and the
/// post-migration derived-state replay has not yet completed. Written by
/// [`ensure_blocks_table_exists`] (same tx as the temp-table rebuild),
/// cleared by [`recover_attachments_from_op_log`] — the LAST pass of the
/// sequence (#3268) — in the same tx as its replay. So the whole recovery
/// retries on every boot until it lands in full, and never runs without a
/// positive corruption signal. Deliberately NOT cleared by
/// [`recover_derived_state_from_op_log`]: a crash between the two passes must
/// leave the signal armed, or the attachment replay is lost for good.
pub(crate) const DERIVED_RECOVERY_PENDING_KEY: &str = "recovery.derived_replay_pending";

/// #429: read an `op_log` row's `created_at` as an rfc3339 string, for use as
/// `blocks.deleted_at` when recovery replays a `delete_block` on a pre-0080
/// database (post-0080 the column is INTEGER ms — see [`op_created_at_ms`],
/// #618).
///
/// `created_at` is INTEGER-ms post-migration 0079/0080 but original-format
/// **TEXT rfc3339** on the older databases that actually reach this recovery
/// path — a partial-migration-73 DB has NOT run 0079 yet, so its `created_at`
/// is still TEXT. **TEXT is therefore tried FIRST**: reading a TEXT rfc3339
/// value as `i64` would otherwise yield the wrong timestamp (a coercion
/// artefact / the value's leading integer), silently defeating the
/// cohort-timestamp preservation on the exact population this fixes.
///
/// Robust to both column eras: if `created_at` is TEXT we get the rfc3339
/// string directly (and, defensively, convert it if it is actually an
/// all-digit ms value); if it is INTEGER we fall through to the `i64` read and
/// render rfc3339. `fallback` (boot-time `now`) is used only if neither read
/// succeeds — it never should for a well-formed op row.
pub(crate) fn op_created_at_rfc3339(row: &sqlx::sqlite::SqliteRow, fallback: &str) -> String {
    if let Ok(s) = row.try_get::<String, _>("created_at") {
        // Defensive: a TEXT column holding an all-digit ms value (or an
        // integer coerced to text) — render rfc3339 rather than emit a bare
        // integer string as `deleted_at`.
        if let Ok(ms) = s.parse::<i64>()
            && let Some(dt) = chrono::DateTime::from_timestamp_millis(ms)
        {
            return dt.to_rfc3339();
        }
        if !s.is_empty() {
            return s;
        }
    }
    if let Ok(ms) = row.try_get::<i64, _>("created_at")
        && let Some(dt) = chrono::DateTime::from_timestamp_millis(ms)
    {
        return dt.to_rfc3339();
    }
    fallback.to_string()
}

/// #618: read an `op_log` row's `created_at` as epoch-ms, for use as
/// `blocks.deleted_at` when recovery replays a `delete_block` on a database
/// where migration 0080 has already run (`deleted_at` is INTEGER ms there,
/// and no later migration converts — the 0085/0089 rebuild re-runs copy the
/// column RAW into a `STRICT` INTEGER column).
///
/// On that population `created_at` is INTEGER ms (0080 applied ⇒ 0079
/// applied), but a TEXT read is still tried (first, mirroring
/// [`op_created_at_rfc3339`]) so the helper is robust to either column era.
/// sqlx's `try_get` type-checks the stored value, so each read either
/// matches its era exactly or fails cleanly — an `i64` read of a TEXT value
/// errors (`ColumnDecode` mismatch) rather than coercing through the value's
/// leading integer, and vice versa. `fallback_ms` (boot-time `now_ms()`) is
/// used only if neither read succeeds — it never should for a well-formed
/// op row.
pub(crate) fn op_created_at_ms(row: &sqlx::sqlite::SqliteRow, fallback_ms: i64) -> i64 {
    if let Ok(s) = row.try_get::<String, _>("created_at") {
        // Defensive: a TEXT column holding an all-digit ms value.
        if let Ok(ms) = s.parse::<i64>() {
            return ms;
        }
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&s) {
            return dt.timestamp_millis();
        }
    }
    if let Ok(ms) = row.try_get::<i64, _>("created_at") {
        return ms;
    }
    fallback_ms
}

/// #3269 R5 / #3268: what one [`recover_blocks_from_op_log`] pass observed.
///
/// The replay accumulates rather than logs, because
/// [`ensure_blocks_table_exists`] may run it twice (constrained head table,
/// then the scaffold fallback) and only the attempt that COMMITS describes what
/// the vault actually ended up with. [`ReplayDiagnostics::emit`] is called once,
/// by that attempt.
#[derive(Default, Debug)]
pub(super) struct ReplayDiagnostics {
    /// `op_log` itself is absent (ancient database) — nothing could be replayed.
    pub(super) op_log_missing: bool,
    /// Persisted per-space Loro snapshots in `loro_doc_state`. Non-zero means
    /// this device has synced and the op-log-only rebuild is dropping every
    /// remote-authored block (#2504).
    pub(super) engine_snapshots: i64,
    /// Ops actually read and replayed.
    pub(super) ops_replayed: usize,
    /// `create_block` ops whose `INSERT OR IGNORE` matched an id ALREADY in the
    /// table — the op_log carried two creates for one id, i.e. log corruption.
    pub(super) duplicate_creates: Vec<String>,
    /// #3269 R4: `create_block` ops whose `INSERT OR IGNORE` inserted nothing
    /// and whose id is NOT in the table — the row was refused by a table
    /// CONSTRAINT (the head shape's `block_type_valid` / `page_id_self_for_pages`
    /// CHECK constraints, or STRICT typing), not by an id collision. A DIFFERENT event from
    /// a duplicate create, and the pre-#3269 code could not tell them apart:
    /// both landed in the duplicate warning, which would have told a
    /// post-mortem reader that a perfectly healthy op_log was corrupt — on the
    /// one path where the op_log is the only forensic artefact left.
    pub(super) constraint_rejected_creates: Vec<String>,
    /// #4187: ids of blocks a replayed `move_block` parked LIVE under a
    /// TOMBSTONED ancestor and which this pass swept into that ancestor's
    /// trash cohort — the recovery-side mirror of the materializer's
    /// `sweep_move_under_tombstoned_ancestor` (#4112). One entry per swept
    /// move op, not per block: a block can appear twice only if something
    /// made it LIVE again between the two moves (a `restore_block` op
    /// carrying its cohort token), because the sweep's own live-subject
    /// guard suppresses it on a block a previous sweep already tombstoned.
    pub(super) move_swept_under_tombstone: Vec<String>,
    /// #4204/#4188: ids of blocks a replayed `move_block` carried out of a
    /// deletion cohort they had only INHERITED, and whose inherited `deleted_at`
    /// this pass therefore cleared so the sweep could re-derive it from the new
    /// position. The recovery-side mirror of the materializer's
    /// `unsweep_inherited_cohort_after_move`.
    ///
    /// An entry does NOT mean the block ended up live: when the new position
    /// has a tombstoned ancestor of its own, the sweep re-stamps it at that
    /// ancestor's cohort in the same op (#4188's shape) and the block appears
    /// in `move_swept_under_tombstone` too. Only an entry here WITHOUT a
    /// matching sweep is a block that came back (#4204's shape).
    pub(super) move_unswept_inherited_cohort: Vec<String>,
    /// #4232: recursive cascades that stopped at [`DESCENDANT_DEPTH_CAP`] with
    /// tree still beyond it. One entry per truncated walk, naming WHICH walk
    /// and at what depth.
    pub(super) cascade_truncations: Vec<CascadeTruncation>,
    /// #4287: the heads of the subtrees a truncated `purge_block` cascade could
    /// not reach, which the replay finished purging instead of leaving for the
    /// orphan cleanup to adopt as live top-level blocks. One entry per
    /// re-anchored FRONTIER child (a row at `DESCENDANT_DEPTH_CAP + 1` relative
    /// to its own step's seed), not per removed block — see
    /// [`purge_truncated_tails`] for why the tail cannot simply be NULLed.
    ///
    /// Only heads whose step actually removed rows appear. A diagnostic that
    /// also named the seeds it skipped would send a post-mortem reader after
    /// ids that are still alive in the vault.
    pub(super) purge_tails_finished: Vec<String>,
    /// #4287: how many rows those follow-up cascades removed, i.e. the size of
    /// the hard-purged content that would otherwise have been resurrected. The
    /// count and the seed list say different things (a single unreachable
    /// frontier child can carry an arbitrarily large subtree) and a post-mortem
    /// reader needs both.
    pub(super) purge_tail_rows_removed: u64,
}

/// #4232: one recursive walk in this replay that hit the depth cap with more
/// tree beyond it — i.e. answered from an INCOMPLETE view of the tree.
///
/// STRUCTURAL, not semantic. An entry means "this walk was cut off", never
/// "the cut changed the answer" — the two probes below cannot tell those apart
/// without the unbounded walk this replay deliberately does not have (see
/// [`materialize_cascade_cohort`] for the two shapes that report despite a
/// provably correct result). Read an entry as "verify this subtree", not as
/// "this subtree is wrong".
///
/// The engine's walks (`collect_subtree_ids_unbounded`,
/// `nearest_tombstoned_ancestor`) re-anchor past the cap and warn when they
/// cross it. This replay's cascades cannot: they run before `sqlx::migrate!`,
/// at whatever era `max_applied_migration` names, and the batched re-anchoring
/// walk is written against the head shape. Truncating is therefore the
/// behaviour that stays; being unable to TELL is not. A merged sync tree may
/// legally be deeper than any locally-enforced bound — no single device's
/// create-path guard constrains what a merge produces — so a rebuild of such a
/// vault stamps a partial cohort, and the rebuilt `blocks` silently disagrees
/// with the live one on the one code path whose whole job is to be trustworthy
/// once everything else has failed. Reported, not logged, for the same #3269 R5
/// reason as every other entry here: the replay may run twice.
///
/// # No per-entry depth (#4289)
///
/// There is deliberately no `depth` field. The depth a walk stops at is
/// [`DESCENDANT_DEPTH_CAP`] for EVERY entry — invariant by construction, not
/// merely constant in practice: the cap is the same literal in BOTH recursive
/// arms [`materialize_cascade_cohort`] can run, so two entries in the same report
/// cannot differ in it and a comparison between them could only ever be
/// trivially true. The number is still named rather than implied — once, by
/// [`ReplayDiagnostics::emit`]'s `depth_cap` field and message body, instead of
/// being copied into every record.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct CascadeTruncation {
    /// Which walk was cut off — one of the `CASCADE_*` names below. A report
    /// that said only "something truncated" would leave a post-mortem reader
    /// unable to tell an incomplete delete cohort (rows that should be in the
    /// trash and are not) from an incomplete purge (rows the user destroyed
    /// that are still there).
    pub(super) cascade: &'static str,
    /// The op's subject block: the seed the truncated walk started from.
    pub(super) block_id: String,
}

/// The `move_block` arm's upward probe for the nearest tombstoned ancestor.
/// Truncation here means the sweep may have found NO tombstone where one
/// exists further up, so a live block was left parked under a trashed ancestor.
pub(super) const CASCADE_MOVE_SWEEP_ANCESTOR_PROBE: &str = "move_block ancestor probe";
/// The `move_block` arm's downward sweep into the ancestor's deletion cohort
/// (#4187). Truncation leaves the deep tail of the moved subtree live.
pub(super) const CASCADE_MOVE_SWEEP: &str = "move_block sweep cascade";
/// The `move_block` arm's downward un-sweep, clearing an INHERITED cohort the
/// reparent invalidated (#4204/#4188). Truncation leaves the deep tail of the
/// moved subtree stamped at the OLD cohort — split from the head it moved with,
/// and therefore unrestorable as one unit.
const CASCADE_MOVE_UNSWEEP: &str = "move_block un-sweep cascade";
/// The `delete_block` arm's soft-delete cascade (#429). Truncation leaves the
/// deep tail live under a tombstoned ancestor.
pub(super) const CASCADE_DELETE: &str = "delete_block cascade";
/// The `restore_block` arm's cohort un-delete (#613). Truncation leaves the
/// deep tail tombstoned after a restore that should have raised it.
pub(super) const CASCADE_RESTORE: &str = "restore_block cascade";
/// The `purge_block` arm's hard-delete cascade (#615). Truncation leaves the
/// deep tail of user-destroyed data in the table, which the orphan cleanup
/// after the replay loop then PROMOTES to live top-level blocks.
pub(super) const CASCADE_PURGE: &str = "purge_block cascade";

impl ReplayDiagnostics {
    /// [`ReplayDiagnostics::emit`]'s `create_block` anomalies: duplicate and
    /// constraint-rejected creates.
    fn emit_create_anomalies(&self) {
        for block_id in &self.duplicate_creates {
            tracing::warn!(
                block_id,
                "duplicate create_block skipped during recovery — \
                 op_log carries two create ops for the same id \
                 (first wins); possible op_log corruption"
            );
        }

        // #3269 R4: report the CHECK-rejected cohort as its own event, and as an
        // aggregate. Silently skipping these rows is defensible — a healthy
        // vault's `blocks` could not hold them either — but misattributing them
        // to op_log corruption is not.
        if !self.constraint_rejected_creates.is_empty() {
            tracing::warn!(
                dropped = self.constraint_rejected_creates.len(),
                block_ids = %self.constraint_rejected_creates.join(","),
                "{} create_block op(s) were REJECTED by the recovered `blocks` table's \
                 constraints and dropped (#3269). These are not duplicate creates: the payloads \
                 describe rows a healthy at-head vault could not hold either (an unknown \
                 `block_type`, a page whose `page_id` is not itself, a STRICT type mismatch). \
                 The surrounding ops still replayed.",
                self.constraint_rejected_creates.len()
            );
        }
    }

    /// [`ReplayDiagnostics::emit`]'s `move_block` reconciliations: the #4187
    /// sweep and its #4204/#4188 mirror image.
    fn emit_move_reconciliations(&self) {
        // #4187: a cross-device reconciliation, not a user action — the same
        // reason the materializer's sweep (#4112) and R9's snapshot-import
        // sweep both warn. Reported here rather than logged at the site so the
        // twice-run replay (#3269 R5) cannot double-report it.
        if !self.move_swept_under_tombstone.is_empty() {
            tracing::warn!(
                swept = self.move_swept_under_tombstone.len(),
                block_ids = %self.move_swept_under_tombstone.join(","),
                "{} replayed move_block op(s) landed a LIVE block under a TOMBSTONED ancestor \
                 (the concurrent delete-vs-move merge) and were swept into that ancestor's \
                 deletion cohort (#4187), which is what the live materializer's \
                 `sweep_move_under_tombstoned_ancestor` (#4112) produces for the same op set. \
                 Leaving them live would have rebuilt an invisible orphan: absent from the tree \
                 (its ancestor is trashed) and absent from the trash (it is not).",
                self.move_swept_under_tombstone.len()
            );
        }

        // #4204/#4188: the sweep's mirror image, and reported separately
        // because it is the louder of the two — a block whose new position has
        // no tombstoned ancestor comes BACK, visible again on a device where
        // the user had watched it go into the trash with its old parent. Same
        // twice-run-replay reason as every other entry: reported, not logged at
        // the site.
        if !self.move_unswept_inherited_cohort.is_empty() {
            tracing::warn!(
                unswept = self.move_unswept_inherited_cohort.len(),
                block_ids = %self.move_unswept_inherited_cohort.join(","),
                "{} replayed move_block op(s) carried a subtree OUT of a deletion cohort it had \
                 only INHERITED, so the inherited `deleted_at` was cleared and re-derived from \
                 the new position (#4204/#4188) — matching what the live materializer's \
                 `unsweep_inherited_cohort_after_move` produces for the same op set. A block \
                 also listed as swept was re-stamped into its new ancestor's cohort; one listed \
                 ONLY here is live again, which is the converged answer for a delete of a \
                 parent racing a move out onto a live one.",
                self.move_unswept_inherited_cohort.len()
            );
        }
    }

    /// [`ReplayDiagnostics::emit`]'s #4232 report of the walks that hit the
    /// depth cap.
    fn emit_cascade_truncations(&self) {
        // #4232: a walk that ran out of rope answered from a PARTIAL view of
        // the tree, so the rebuilt table may be wrong and no longer merely
        // noisy — hence an error, alongside the #2504 data-loss report, rather
        // than a warning. Before this the failure was indistinguishable from
        // success, which is the worst property a recovery path can have.
        //
        // The message states what the probe actually establishes and no more.
        // The probe is STRUCTURAL (see `materialize_cascade_cohort`): it
        // proves the walk was cut off, NOT that the cut changed the answer, and
        // there are two shapes where the cut is provably harmless. Asserting
        // "the rebuilt table holds a truncated cohort" would therefore be false
        // on a correct rebuild, and telling an operator to distrust a correct
        // rebuild — on the disaster path, where the rebuild may be all they
        // have — is its own kind of wrong answer.
        //
        // The site list rides ONLY in the `sites` field, matching
        // `constraint_rejected_creates` / `move_swept_under_tombstone` above:
        // interpolating it into the message body too would carry the payload
        // twice in one record. Unlike those two it is also HEAD-BOUNDED (#4289,
        // see `format_truncation_sites`) — this vector grows per truncated OP,
        // and its documented high-frequency benign trigger floods exactly the
        // deep merged vault the record exists for.
        if !self.cascade_truncations.is_empty() {
            let sites = format_truncation_sites(&self.cascade_truncations);
            // Level is chosen by what actually truncated, not by the topic.
            // The ancestor probe's false positive is the DOCUMENTED
            // high-frequency one — on a merged tree deeper than the cap with
            // no tombstone anywhere, every `move_block` under that chain
            // reports, against a provably correct rebuild
            // (`recover_move_ancestor_probe_reports_a_deep_live_chain_with_no_tombstone`
            // pins exactly that). Logging ERROR for the common benign case is
            // how a disaster-path signal gets tuned out, so a report made up
            // ONLY of ancestor probes warns; anything touching a descendant
            // cascade — where a cut walk more often did change the rebuilt
            // rows — keeps ERROR.
            let only_ancestor_probes = self
                .cascade_truncations
                .iter()
                .all(|t| t.cascade == CASCADE_MOVE_SWEEP_ANCESTOR_PROBE);
            macro_rules! emit_truncation {
                ($level:ident) => {
                    tracing::$level!(
                        truncated = self.cascade_truncations.len(),
                        depth_cap = DESCENDANT_DEPTH_CAP,
                        sites = %sites,
                        only_ancestor_probes = only_ancestor_probes,
                        "INCOMPLETE RECOVERY CASCADE (#4232): {} recursive walk(s) stopped at the \
                         depth-{} runaway cap with tree still beyond it, so each answered from a \
                         PARTIAL view; `sites` names which walk, on which seed. A merged sync tree can \
                         legally be deeper than any locally-enforced bound, so this is reachable on a \
                         healthy vault. Where the cut mattered, the rebuilt `blocks` table disagrees \
                         with the live one below that depth: deep descendants left live under a \
                         tombstoned ancestor (delete / move sweep), left tombstoned after a restore, \
                         or a move sweep that never fired at all because the ancestor probe could not \
                         see the tombstone above the cap. The purge arm is the exception: its \
                         unreached tail is re-anchored and finished off before the orphan cleanup \
                         (#4287), so a truncated purge no longer resurrects user-destroyed data — see \
                         the `purge_tail_rows_removed` report. The probe is structural: it proves the \
                         walk was cut off, not that the \
                         cut changed the answer — a deep tail that was already tombstoned, outside the \
                         restored cohort, or under no tombstoned ancestor at all reports here despite \
                         a correct rebuild. Verify the named subtrees against a peer or \
                         `loro_doc_state` before trusting this rebuild below the cap.",
                        self.cascade_truncations.len(),
                        DESCENDANT_DEPTH_CAP
                    );
                };
            }
            if only_ancestor_probes {
                emit_truncation!(warn);
            } else {
                emit_truncation!(error);
            }
        }
    }

    /// [`ReplayDiagnostics::emit`]'s #4287 report of the truncated purge tails
    /// the replay finished.
    fn emit_purge_tails_finished(&self) {
        // #4287: the repair, reported separately from the truncation that
        // caused it. A truncated purge used to end with its unreached tail
        // adopted by the orphan cleanup as a live, FTS-indexed top-level block
        // — hard-purged content the user could neither find in the outline nor
        // re-delete from the trash. It is now finished off instead, and a
        // post-mortem reader is told how much went, because "recovery deleted
        // rows nothing in the op_log names" must never be silent even when it
        // is the correct thing to have done.
        if !self.purge_tails_finished.is_empty() {
            tracing::warn!(
                tails = self.purge_tails_finished.len(),
                rows_removed = self.purge_tail_rows_removed,
                depth_cap = DESCENDANT_DEPTH_CAP,
                block_ids = %bounded_site_list(self.purge_tails_finished.iter().map(String::as_str)),
                "TRUNCATED PURGE FINISHED (#4287): {} subtree head(s) sat one level past the \
                 depth-{} cap of a replayed `purge_block` cascade and survived it with a dangling \
                 `parent_id`. The post-replay orphan cleanup would have adopted them as LIVE \
                 TOP-LEVEL blocks — invisible to every page-scoped read, absent from the trash, and \
                 yet indexed by `rebuild_fts_index`, i.e. hard-purged content back as a searchable \
                 block the user cannot re-delete. The cascade was re-anchored past the cap instead \
                 and removed {} row(s), which is what an unbounded purge would have done.",
                self.purge_tails_finished.len(),
                DESCENDANT_DEPTH_CAP,
                self.purge_tail_rows_removed
            );
        }
    }

    /// Emit everything this pass observed, exactly once.
    pub(super) fn emit(&self) {
        if self.op_log_missing {
            tracing::warn!("op_log table missing — cannot recover blocks data");
            return;
        }

        // #2504: loudly surface the device-local-only limitation of this
        // rebuild. The op-log replay reconstructs only locally-authored content
        // (and, post-#3268, only ops this device authored). If the device has
        // synced, the per-space Loro engine snapshots in `loro_doc_state` hold
        // the complete convergent state — including remote-authored content
        // this replay cannot see — and it is about to be dropped. This is a
        // disaster-path last resort; it must not fail silently.
        if self.engine_snapshots > 0 {
            tracing::error!(
                engine_snapshots = self.engine_snapshots,
                "DISASTER RECOVERY DATA LOSS (#2504): rebuilding `blocks` from the device-local \
                 op_log only. This device has synced ({} Loro engine snapshot(s) in \
                 `loro_doc_state`), but the op_log holds only locally-authored ops — every \
                 remote-authored block, property, and tag WILL BE MISSING from the rebuilt table. \
                 The complete convergent state survives in `loro_doc_state`; recover it via an \
                 engine-first reprojection or a fresh re-sync from a peer.",
                self.engine_snapshots
            );
        } else {
            tracing::warn!(
                "Recovering `blocks` from the device-local op_log (#2504). No synced Loro engine \
                 state present, so local content is complete; note this replay would omit any \
                 remote-authored content if the device had synced."
            );
        }

        if self.ops_replayed == 0 {
            return;
        }
        tracing::info!(
            "Replayed {} ops into the recovered blocks table",
            self.ops_replayed
        );

        self.emit_create_anomalies();
        self.emit_move_reconciliations();
        self.emit_cascade_truncations();
        self.emit_purge_tails_finished();
    }
}

/// #4289: how many truncation sites the report names before it starts counting
/// instead of listing.
///
/// `cascade_truncations` grows per truncated OP and has a documented
/// high-frequency BENIGN trigger: on a merged tree deeper than the cap with no
/// tombstone anywhere, every `move_block` under that chain reports an ancestor
/// probe truncation, and every one of those reports is correct-but-harmless
/// (`recover_move_ancestor_probe_reports_a_deep_live_chain_with_no_tombstone`
/// pins the case). That is precisely the deep merged vault the record exists
/// for, so the field most likely to matter is the one most likely to be
/// flooded. A head-N list keeps the record readable; the TRUE total is never
/// lost — it rides in the `truncated` field, in the message body, and in this
/// list's own `…and N more` suffix.
pub(super) const MAX_REPORTED_TRUNCATION_SITES: usize = 20;

/// Render `cascade_truncations` as a bounded `; `-joined site list (#4289).
///
/// Free function rather than a method so the bound itself is unit-testable
/// without capturing a `tracing` subscriber.
pub(super) fn format_truncation_sites(truncations: &[CascadeTruncation]) -> String {
    bounded_site_list(
        truncations
            .iter()
            .map(|t| format!("{} at `{}`", t.cascade, t.block_id)),
    )
}

/// Join at most [`MAX_REPORTED_TRUNCATION_SITES`] entries with `; `, appending
/// `…and N more` when there were more — so the record stays bounded while still
/// reporting the true total.
fn bounded_site_list<T: std::fmt::Display>(sites: impl IntoIterator<Item = T>) -> String {
    let sites: Vec<String> = sites.into_iter().map(|s| s.to_string()).collect();
    let total = sites.len();
    let mut out = sites
        .iter()
        .take(MAX_REPORTED_TRUNCATION_SITES)
        .cloned()
        .collect::<Vec<_>>()
        .join("; ");
    if total > MAX_REPORTED_TRUNCATION_SITES {
        if !out.is_empty() {
            out.push_str("; ");
        }
        out.push_str(&format!(
            "…and {} more",
            total - MAX_REPORTED_TRUNCATION_SITES
        ));
    }
    out
}

/// #4289: the connection-local scratch table each descendant cascade
/// materialises its ONE depth-capped walk into.
///
/// Deliberately carries NO `PRIMARY KEY`/`UNIQUE` on `id`: the row set must
/// stay identical to what the recursive CTE emitted, duplicates included. A
/// corrupted `parent_id` CYCLE re-emits the same id at every depth up to the
/// cap, and that is exactly what makes the truncation probe below fire on a
/// cycle (see [`materialize_cascade_cohort`]); de-duplicating on insert would
/// keep only the id's shallowest depth and silence that report. The consumers
/// that want a SET (`id IN (SELECT id FROM …)`) de-duplicate themselves, as
/// the CTE-subquery form already did.
const CASCADE_COHORT_DDL: &str = "CREATE TEMP TABLE IF NOT EXISTS recovery_cascade_cohort ( \
     id TEXT NOT NULL, \
     depth INTEGER NOT NULL \
 )";

/// #4233: which children a cascade's walk descends INTO. This is the cascade's
/// REACH, and it is a different question from the outer `WHERE` each caller
/// puts on its own DML — the reach decides which rows are candidates at all,
/// the predicate decides which candidates are written.
#[derive(Clone, Copy)]
pub(super) enum CascadeReach {
    /// Descend through EVERY child regardless of `deleted_at` — the
    /// [`descendants_cte_standard`](agaric_store::descendants_cte_standard)
    /// shape. The arms whose target rows are THEMSELVES tombstoned need the
    /// descent: `restore_block` and the move un-sweep look for cohort members
    /// below a tombstone, and `purge_block` hard-deletes a trashed subtree.
    Standard,
    /// Descend only through still-active children — the
    /// [`descendants_cte_active`](agaric_store::descendants_cte_active) shape,
    /// and the `DescendantWalkFilter::Active` one the engine's
    /// `project_delete_block_to_sql` walks. The two arms that write LIVE rows,
    /// `delete_block` and the move sweep, stop at a tombstoned child, so a live
    /// block BELOW one keeps its `NULL`.
    ///
    /// WHY the `NULL` matters, stated once for both arms and both their tests:
    /// on the disaster path `reproject_blocks_from_engine` (Pass C) drives every
    /// block through the live-under-tombstone sweep. A `NULL` reads there as
    /// `(sql None, ancestor Some)`, so the sweep fires and stamps the NEAREST
    /// tombstoned ancestor's cohort — the converged-tree answer of #4188/#4204,
    /// where `deleted_at` is a function of the tree and not of replay order. A
    /// row this op stamped instead reads as `(sql Some, ancestor Some)`, which
    /// the resurrection guard leaves alone. So the wider `Standard` reach did
    /// not merely over-stamp: it CEMENTED the wrong cohort past the only healer
    /// in the boot path.
    ///
    /// The two arms must also carry the SAME reach as each other. They are the
    /// two replay orders of one op pair — `{Move(B → P), Delete(P)}` lands in
    /// the delete arm, `{Delete(P), Move(B → P)}` in the sweep — so a split
    /// between them is exactly the replay-order divergence #4187 exists to
    /// remove.
    Active,
}

/// #4232/#4289: run the cascades' depth-capped descendant walk ONCE, and answer
/// from it both "which rows does the cascade touch" and "was the walk cut off
/// with tree still beyond it".
///
/// Before #4289 those were two statements: a probe that walked the whole
/// depth-100 subtree for an `EXISTS`, and then the cascade's own DML which
/// walked it again. The two recursive arms were kept byte-identical so they
/// could not answer different questions, but "textually identical" is a
/// property a future edit can break silently. Materialising the walk into
/// [`CASCADE_COHORT_DDL`]'s temp table and reading BOTH answers off those rows
/// makes divergence structurally impossible — and halves the work on every
/// `delete_block` / `restore_block` / `purge_block` / swept `move_block`,
/// including the overwhelming majority of vaults nowhere near the cap.
///
/// Returns whether the walk was TRUNCATED: does a row it reached at exactly
/// the cap still have a child? That child sits at `DESCENDANT_DEPTH_CAP + 1`,
/// i.e. is a descendant the cascade provably did not touch, so the answer is
/// the same as walking one level deeper. Asking it in a follow-up query over
/// the materialised rows — rather than in a second, one-level-deeper recursive
/// arm — is also what keeps the #1655 drift guard
/// (`every_descendants_cte_keeps_depth_cap`, agaric-store) satisfied without
/// loosening it. Since #4233 both walks come from the store's
/// `descendants_cte_*!()` macros, so the literal `d.depth < 100` lives — and is
/// pinned — there rather than here; an interpolated `{cap} + 1` arm written
/// into this file would fail that guard, correctly, since such an arm is by
/// construction not the cascades' walk.
///
/// Era-agnostic by construction, like the cascades' own statements: it reads
/// `id`, `parent_id` and (under [`CascadeReach::Active`]) `deleted_at IS NULL`,
/// binds no timestamp, and all three behave the same in every era this
/// pre-migration pass can run at — the #618 TEXT/INTEGER split is about the
/// STAMP, not about nullness. That is why it does not call
/// `agaric_store::block_descendants::cascade_depth_saturated`, which is
/// additionally deliberately conservative (`>= CAP - 1`, so it fires on a tree
/// sitting exactly AT the cap that was not truncated at all) — a false
/// truncation report on the disaster path is its own kind of silence.
///
/// A corrupted `parent_id` CYCLE saturates any bound and so reports here too.
/// That is correct: the cascade's answer is equally untrustworthy either way,
/// and the cycle is not hypothetical — this replay carries no cycle probe
/// (#2894), so a corrupt op_log can close one.
///
/// # What the truncation flag does NOT establish
///
/// It answers the STRUCTURAL question — "is there tree the walk could not
/// reach" — and not the semantic one, "did not reaching it change the row set
/// the cascade wrote". Those differ because each caller narrows the cohort with
/// its OWN outer predicate, which this flag deliberately does not mirror
/// (mirroring it would still be inexact: the deep tail can be arbitrarily far
/// past `DESCENDANT_DEPTH_CAP + 1`, so only an unbounded walk could decide it).
/// It DOES mirror the `reach`, because that is part of the walk: an `Active`
/// walk stopping at a tombstoned child did not fail to reach anything.
/// Two reachable shapes therefore report a truncation on a rebuild that is
/// byte-identical to the uncapped one:
///
/// * `restore_block`, when the deep tail is not a member of the restored
///   cohort (e.g. a peer created it under the trashed frontier after the
///   delete), so `deleted_at = ?ref` excludes it.
/// * the `move_block` arm's UPWARD probe, on a deep chain carrying no
///   tombstoned ancestor at ANY depth — the sweep was right not to fire.
///
/// This is the accepted trade: a "verify this subtree" false positive on a very
/// deep tree costs a post-mortem read, whereas the false NEGATIVE it replaces
/// is #4232 itself. [`ReplayDiagnostics::emit`] states the distinction in the
/// report rather than letting the reader infer a certainty that is not there.
///
/// `purge_block` is the one arm where the flag is not merely advisory — see
/// [`purge_truncated_tails`] (#4287).
pub(super) async fn materialize_cascade_cohort(
    executor: &mut sqlx::SqliteConnection,
    seed: &str,
    reach: CascadeReach,
) -> Result<bool, sqlx::Error> {
    // `IF NOT EXISTS`, re-issued on EVERY cascade op rather than once per
    // replay. Hoisting it to the top of `recover_blocks_from_op_log` was
    // considered and not taken: it would make every cascade arm depend on a
    // setup step that runs far away from it, for one no-op DDL round trip on a
    // path that only runs during recovery. The self-contained form is what lets
    // this function be called from any arm — and from a test — with no
    // precondition.
    // dynamic-sql: DDL, which the `query!` family cannot express at all.
    sqlx::query(CASCADE_COHORT_DDL)
        .execute(&mut *executor)
        .await?;
    // dynamic-sql: a TEMP table this module owns; `query!`'s compile-time
    // check has no schema for it.
    sqlx::query("DELETE FROM recovery_cascade_cohort")
        .execute(&mut *executor)
        .await?;
    // dynamic-sql: the cascades' recursive CTE, at the pre-migration era where
    // `query!`'s head-shaped check must not be assumed (same reason as the
    // cascade statements below). Both arms read `id` / `parent_id` /
    // `deleted_at IS NULL` and bind no timestamp, so both stay era-agnostic —
    // the #618 TEXT/INTEGER split is about the STAMP, not the walk.
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    // #4233: the CTE bodies come from the store's macros rather than being
    // copied, so recovery's reach cannot drift from the shape the engine
    // walks — the parity this function exists to hold is structural, not
    // maintained by review. The macros expand to string literals precisely so
    // a `sqlx::query(…)` site can `concat!()` them (`block_descendants.rs`).
    const STANDARD_WALK: &str = concat!(
        "INSERT INTO recovery_cascade_cohort(id, depth) ",
        agaric_store::descendants_cte_standard!(),
        "SELECT id, depth FROM descendants"
    );
    const ACTIVE_WALK: &str = concat!(
        "INSERT INTO recovery_cascade_cohort(id, depth) ",
        agaric_store::descendants_cte_active!(),
        "SELECT id, depth FROM descendants"
    );
    sqlx::query(match reach {
        CascadeReach::Standard => STANDARD_WALK,
        CascadeReach::Active => ACTIVE_WALK,
    })
    .bind(seed)
    .execute(&mut *executor)
    .await?;
    // dynamic-sql: reads the TEMP table above plus the era-varying `blocks`.
    // The probe mirrors the WALK's own filter: under `Active` a tombstoned
    // frontier child is not tree the walk failed to reach, it is tree the walk
    // would have stopped at anyway.
    const STANDARD_PROBE: &str = "SELECT EXISTS ( \
             SELECT 1 FROM blocks c \
               JOIN recovery_cascade_cohort d ON c.parent_id = d.id \
              WHERE d.depth = 100 \
         )";
    const ACTIVE_PROBE: &str = "SELECT EXISTS ( \
             SELECT 1 FROM blocks c \
               JOIN recovery_cascade_cohort d ON c.parent_id = d.id \
              WHERE c.deleted_at IS NULL AND d.depth = 100 \
         )";
    sqlx::query_scalar::<_, bool>(match reach {
        CascadeReach::Standard => STANDARD_PROBE,
        CascadeReach::Active => ACTIVE_PROBE,
    })
    .fetch_one(executor)
    .await
}

/// #4287: the ids one level past the cap that the walk just materialised could
/// not reach — the frontier rows' children.
///
/// Only meaningful straight after a [`materialize_cascade_cohort`] call that
/// returned `true`, and only BEFORE the cascade's own DML has run (the purge
/// arm deletes the very rows this joins through). Rows that are themselves in
/// the cohort — which a `parent_id` cycle produces — are NOT filtered out here.
/// [`purge_truncated_tails`] absorbs them without a guard of its own: the
/// cascade that named such an id has already deleted it, so re-seeding from it
/// materialises an empty cohort, its step removes no rows, and the
/// `step.rows_removed == 0` skip drops it before it can be recorded as a
/// finished head or contribute successors. (The retired `still_orphaned` guard
/// is what used to do this in the post-loop version — see that function's
/// "Why this runs INSIDE the replay loop" for why it went.)
pub(super) async fn cascade_cohort_unreached_children(
    executor: &mut sqlx::SqliteConnection,
) -> Result<Vec<String>, sqlx::Error> {
    // dynamic-sql: as `materialize_cascade_cohort` above.
    sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT c.id FROM blocks c \
           JOIN recovery_cascade_cohort d ON c.parent_id = d.id \
          WHERE d.depth = 100",
    )
    .fetch_all(executor)
    .await
}

/// One `purge_block` cascade step: materialise the walk, take the frontier it
/// could not reach, hard-delete the cohort.
///
/// Factored out so the replay arm (#615) and the post-loop finisher
/// ([`purge_truncated_tails`], #4287) drive the SAME `DELETE FROM blocks`
/// statement — one purge cascade in this file, not two that could drift.
struct PurgeCascadeStep {
    /// Did this step's walk stop at the cap with tree still beyond it (#4232)?
    truncated: bool,
    /// The unreached frontier children, if so — the seeds the next step needs.
    unreached: Vec<String>,
    /// Rows this step hard-deleted.
    rows_removed: u64,
}

async fn purge_cascade_step(
    executor: &mut sqlx::SqliteConnection,
    seed: &str,
) -> Result<PurgeCascadeStep, sqlx::Error> {
    let truncated =
        materialize_cascade_cohort(&mut *executor, seed, CascadeReach::Standard).await?;
    // Read the frontier BEFORE the DELETE: afterwards the rows it joins
    // through are gone and the answer would always be empty.
    let unreached = if truncated {
        cascade_cohort_unreached_children(&mut *executor).await?
    } else {
        Vec::new()
    };
    // dynamic-sql: era-varying `blocks` at the pre-migration era, keyed on the
    // TEMP cohort materialised above.
    let rows_removed =
        sqlx::query("DELETE FROM blocks WHERE id IN (SELECT id FROM recovery_cascade_cohort)")
            .execute(&mut *executor)
            .await?
            .rows_affected();
    Ok(PurgeCascadeStep {
        truncated,
        unreached,
        rows_removed,
    })
}

/// What [`purge_truncated_tails`] actually did, as opposed to what it was asked
/// to do. The two differ whenever a seed no longer exists by the time its step
/// runs, and a diagnostic that conflated them would name ids the reader can
/// still find in the vault (#4287 review).
#[derive(Debug, Default, PartialEq, Eq)]
struct PurgeTailRepair {
    /// The frontier heads this REALLY re-anchored from and purged — never a
    /// seed whose step removed nothing.
    heads: Vec<String>,
    /// Rows those follow-up cascades removed. The count and [`Self::heads`] say
    /// different things — a single unreachable frontier child can carry an
    /// arbitrarily large subtree — and a post-mortem reader needs both.
    rows_removed: u64,
}

/// First occurrence wins, order preserved.
///
/// The cohort table keeps duplicate rows by design, so one frontier child can
/// be named more than once by a single walk; re-running a step for an id
/// already purged would be wasted work and, worse, would report the same head
/// twice.
fn dedup_preserving_order(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    ids.into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

/// #4287: finish the purge the depth cap cut short, instead of letting the
/// orphan cleanup adopt its survivors.
///
/// A `purge_block` whose subtree is deeper than the cap deletes rows 0..=CAP
/// and leaves the row at `CAP + 1` — plus everything under it — in the table,
/// pointing at a parent that no longer exists. `HEAD_BLOCKS_TABLE_DDL` declares
/// `parent_id TEXT REFERENCES blocks(id)` with no `ON DELETE` action, and
/// `rebuild_blocks_table` runs the head-shaped attempt under
/// `PRAGMA defer_foreign_keys = ON`, so that dangling reference does not abort
/// the statement; the blanket orphan cleanup after the replay loop then NULLs
/// it, the deferred check passes at COMMIT, and the surviving tail commits as a
/// LIVE, TOP-LEVEL block. Which is worse than it sounds: `parent_id IS NULL` +
/// `block_type = 'content'` leaves `page_id` NULL, so it is invisible to every
/// page-scoped read AND absent from the trash (`deleted_at IS NULL`) — but
/// `rebuild_fts_index` indexes `WHERE deleted_at IS NULL AND content IS NOT
/// NULL` with no tree filter at all, so hard-purged content comes back as a
/// live, SEARCHABLE block the user can neither find in the outline nor
/// re-delete. Purge is the one operation whose entire contract is that the data
/// is gone.
///
/// So the cleanup must not adopt them. Deleting is what an unbounded cascade
/// would have done — a block whose ancestor was purged follows it — and it is
/// the only outcome that keeps the purge's contract: leaving the dangling
/// `parent_id` in place would instead fail the deferred FK check at COMMIT,
/// dropping the whole head-shaped rebuild into the #3269 scaffold fallback,
/// which has no FK constraints at all and resurrects the tail unconditionally.
///
/// Each step re-anchors `DESCENDANT_DEPTH_CAP` levels further down, so a
/// subtree of any depth is finished in `ceil(depth / CAP)` steps rather than
/// needing the unbounded walk this pre-migration pass deliberately does not
/// have. Termination: a seed that still exists costs at least its own row, and
/// a seed that does not yields an empty cohort and hence no successors, so the
/// row count strictly decreases while `pending` is non-empty. A `parent_id`
/// cycle terminates for the same reason — its members are inside the cohort and
/// are deleted by the step that named them.
///
/// # Why this runs INSIDE the replay loop (#4287 review)
///
/// It must observe the tree as the purge left it, not as the end of the replay
/// left it. Deferring the frontier to a post-loop pass was wrong in BOTH
/// directions, because `create_block` (`INSERT OR IGNORE`, no parent-existence
/// check) and `move_block` (an unconditional `UPDATE`) both accept a
/// `parent_id` that does not exist, so ops replayed after the purge can still
/// restructure the surviving tail:
///
/// * **Over-delete.** A later op parking a live block `X` under the surviving
///   tail made `X` — and its whole subtree — part of the re-anchored cascade,
///   hard-deleting content that was never purged and that an unbounded cascade
///   would have left alone (it would have been orphaned at purge time and then
///   adopted by the cleanup).
/// * **Under-delete.** A later op moving a row OUT of the tail let it escape
///   the cascade entirely, leaving hard-purged content live and FTS-indexed —
///   the exact resurrection this function exists to prevent. Under an unbounded
///   cascade that row was already gone, and the later op would have matched no
///   rows at all.
///
/// Running here, immediately after the arm's own cascade, both holes close by
/// construction: nothing has happened in between. It also retires the
/// `still_orphaned` guard the post-loop version needed — a frontier child at
/// `CAP + 1` is necessarily orphaned the instant the cascade above it commits,
/// so the guard could only ever have been trivially true, or wrongly false
/// after some later op had already corrupted the answer.
///
/// Reports rather than logs, like every other [`ReplayDiagnostics`] entry: the
/// replay may run twice (#3269 R5).
async fn purge_truncated_tails(
    executor: &mut sqlx::SqliteConnection,
    frontier: &[String],
) -> Result<PurgeTailRepair, sqlx::Error> {
    let mut repair = PurgeTailRepair::default();
    let mut pending = dedup_preserving_order(frontier.iter().cloned());
    while !pending.is_empty() {
        let mut next: Vec<String> = Vec::new();
        // One `purge_cascade_step` — four statements — per seed, so a WIDE
        // frontier costs 4xN round trips per level. Batching was considered and
        // deliberately not taken: seeding the cohort from a whole round at once
        // (`SELECT id, 0 FROM blocks WHERE id IN (…)`) would collapse each level
        // to a single step, but it also merges the per-seed answers this loop
        // reads apart — `rows_removed == 0` is what distinguishes a seed that
        // was really purged from one already gone, and `heads` names seeds
        // individually. Recovery replay is rare and runs once per boot at worst,
        // so the clearer per-seed shape wins over the round-trip saving.
        for seed in pending {
            let step = purge_cascade_step(&mut *executor, &seed).await?;
            // A seed that no longer exists yields an empty cohort. Reporting it
            // as "finished" would name an id a post-mortem reader could still
            // find alive, so only seeds this actually purged are recorded.
            if step.rows_removed == 0 {
                continue;
            }
            repair.rows_removed += step.rows_removed;
            repair.heads.push(seed);
            next.extend(step.unreached);
        }
        pending = dedup_preserving_order(next);
    }
    Ok(repair)
}

/// Replay block-level ops from `op_log` into an existing (temporary)
/// `blocks` table.  Called by [`ensure_blocks_table_exists`] inside a
/// transaction so the rebuild is atomic.
///
/// `deleted_at_is_ms` (#618) selects the era-correct encoding the delete arm
/// writes into `deleted_at`: INTEGER epoch-ms once `_sqlx_migrations` shows
/// 0080 applied (nothing converts after 0080 — the 0085/0089 rebuilds copy
/// RAW into a STRICT INTEGER column), rfc3339 TEXT before that (0080's
/// julianday() backfill is the designated converter).
///
/// **Device-local recovery caveat (#2504).** This rebuild replays the op_log,
/// and replays only the LOCALLY-AUTHORED rows in it (#3268: post-#2481-phase-1
/// the log is no longer strictly device-local — the sync puller lands foreign
/// audit records stamped `is_replicated = 1`, which migration 0099 defines as
/// inert for state). On a device that has ever synced it therefore reconstructs
/// **only locally-authored content** and silently omits every remote-authored
/// block, property, and tag. The complete convergent state lives in the
/// per-space Loro engine snapshots (`loro_doc_state`); when those are present
/// the returned diagnostics say loudly that remote content is being dropped
/// (see [`ReplayDiagnostics::emit`]). The complete content is
/// restored by [`reproject_blocks_from_engine`] (the engine-first rebuild, #2504),
/// which the caller runs after migrations; this op-log replay remains the
/// device-local scaffold that gives migration 73's rebuild a target table and
/// the last-resort fallback when the engine snapshots are themselves unreadable.
///
/// **Reports, does not log (#3269 R5).** `ensure_blocks_table_exists` may run
/// this replay twice — once into the constrained head table, once into the
/// scaffold fallback — so logging from in here double-reported the
/// `DISASTER RECOVERY DATA LOSS (#2504)` error and every per-op warning to a
/// post-mortem reader. Everything worth saying is accumulated into
/// [`ReplayDiagnostics`] and emitted by the caller, for the attempt that
/// actually committed.
pub(super) async fn recover_blocks_from_op_log(
    executor: &mut sqlx::SqliteConnection,
    deleted_at_is_ms: bool,
) -> Result<ReplayDiagnostics, agaric_core::error::AppError> {
    let mut diagnostics = ReplayDiagnostics::default();
    let ops = load_local_ops(&mut *executor, &mut diagnostics).await?;
    if ops.is_empty() {
        return Ok(diagnostics);
    }

    // #429: fallbacks only — used when an op's own `created_at` cannot be
    // read/converted (it never should). The delete arm stamps the op's OWN
    // timestamp so each delete cohort keeps a distinct `(seed, deleted_at)`
    // identity that `list_trash` / `restore_block` group on; a shared
    // boot-time `now` would collapse every recovered deletion into one cohort.
    let now_rfc3339 = chrono::Utc::now().to_rfc3339();
    let now_ms_fallback = now_ms();

    for row in ops {
        let op_type: String = row.try_get("op_type")?;
        let payload_str: String = row.try_get("payload")?;

        let payload: serde_json::Value =
            serde_json::from_str(&payload_str).map_err(agaric_core::error::AppError::Json)?;

        match op_type.as_str() {
            "create_block" => {
                replay_create_block(&mut *executor, &payload, &mut diagnostics).await?;
            }
            "edit_block" => replay_edit_block(&mut *executor, &payload).await?,
            "move_block" => {
                replay_move_block(&mut *executor, &payload, &mut diagnostics).await?;
            }
            "delete_block" => {
                replay_delete_block(
                    &mut *executor,
                    &payload,
                    &mut diagnostics,
                    &row,
                    &now_rfc3339,
                    now_ms_fallback,
                    deleted_at_is_ms,
                )
                .await?;
            }
            "restore_block" => {
                replay_restore_block(&mut *executor, &payload, &mut diagnostics, deleted_at_is_ms)
                    .await?;
            }
            "purge_block" => replay_purge_block(&mut *executor, &payload, &mut diagnostics).await?,
            _ => {
                // set_property / delete_property / add_tag are handled
                // post-migration so they survive migration 73's DROP TABLE.
            }
        }
    }

    finish_block_recovery(&mut *executor).await?;
    Ok(diagnostics)
}

/// The LOCALLY-AUTHORED ops to replay, oldest first, and the diagnostics that
/// describe the op_log they came from.
///
/// Extracted from [`recover_blocks_from_op_log`] (#4639); body unchanged.
/// Returns an EMPTY vec both when `op_log` does not exist (ancient database)
/// and when it holds no local ops — the caller has nothing to replay either
/// way, and `diagnostics.op_log_missing` distinguishes them.
async fn load_local_ops(
    executor: &mut sqlx::SqliteConnection,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<Vec<sqlx::sqlite::SqliteRow>, agaric_core::error::AppError> {
    // Guard: op_log might not exist on ancient databases.
    // R4 (#347): propagate with `?` — a transient probe failure must not
    // silently skip block recovery.
    let op_log_exists = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'op_log'"
    )
    .fetch_one(&mut *executor)
    .await?
        > 0;

    if !op_log_exists {
        diagnostics.op_log_missing = true;
        return Ok(Vec::new());
    }

    // #2504: the device-local-only limitation of this rebuild. Recorded here,
    // reported by `ReplayDiagnostics::emit` on the attempt that commits.
    // (Engine-first reprojection that would recover the missing remote content
    // is a separate rework: #2503 / #2504.)
    diagnostics.engine_snapshots = persisted_engine_snapshot_count(&mut *executor).await?;

    // C8 (#345): replay in ascending `(created_at, device_id, seq)` order —
    // this function's own deterministic last-writer-wins convention.
    // Replaying in `(device_id, seq)` order alone would let the
    // lexically-largest `device_id` win regardless of wall-clock time;
    // replaying ascending by `created_at` and letting each later write
    // overwrite an earlier one reproduces `created_at DESC` last-writer-wins
    // semantics without a second pass. `created_at` is an indexed
    // INTEGER-ms column post-migration 0079/0080; `(device_id, seq)` is the
    // deterministic tiebreaker for ops sharing a millisecond. (This is NOT
    // the canonical `(created_at, seq, device_id)` order that
    // `agaric_store::op_log::BlockEditScan`, `commands::history`, and every
    // `reverse::*` scan use — a pre-existing divergence, unrelated to and
    // not widened by #4402.)
    // #3268: replay LOCALLY-AUTHORED ops only. Post-#2481-phase-1 the op_log is
    // no longer strictly device-local: the sync puller lands foreign audit
    // records through `dag::insert_replicated_op`, stamped `is_replicated = 1`.
    // Migration 0099 makes the filter the isolation boundary — "Boot replay and
    // the apply-cursor bookkeeping filter on `is_replicated = 0` so a replicated
    // audit row can never be enqueued onto the materializer … that filter is
    // what keeps replicated records provably inert for state" — and every other
    // consumer honours it (`recovery::replay`, all of `reverse::*`). This read
    // did not, so a rebuild replayed a PEER's create/edit/move/delete ops into
    // this device's `blocks`.
    //
    // The column-existence probe is required, not defensive: unlike the derived
    // pass below, this function runs BEFORE `sqlx::migrate!`, at whatever era
    // `max_applied_migration` names. On a pre-0099 vault the column does not
    // exist yet and the filtered statement would fail to prepare ("no such
    // column: is_replicated"), turning a recoverable vault into a boot failure.
    // Filtering is also unnecessary there: 0099's own note records that before
    // phase 1 "no op_log ever held a foreign device's ops".
    // dynamic-sql: a `pragma_table_info` probe. This function runs BEFORE
    // `sqlx::migrate!`, so it must ask the LIVE database what era it is in; the
    // macro form would check the query against head's schema, which is exactly
    // the assumption the probe exists to avoid making.
    let has_is_replicated: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('op_log') WHERE name = 'is_replicated'",
    )
    .fetch_one(&mut *executor)
    .await?;
    let ops_sql: &'static str = if has_is_replicated > 0 {
        "SELECT op_type, payload, created_at FROM op_log WHERE is_replicated = 0 \
         ORDER BY created_at, device_id, seq"
    } else {
        "SELECT op_type, payload, created_at FROM op_log ORDER BY created_at, device_id, seq"
    };
    // dynamic-sql: `ops_sql` is genuinely selected at runtime — the filtered
    // form is only legal on a vault whose `op_log` already carries 0099's
    // `is_replicated` column, and this pass runs before migrations. A macro
    // would have to pick one of the two at build time.
    let ops = sqlx::query(ops_sql).fetch_all(&mut *executor).await?;

    diagnostics.ops_replayed = ops.len();
    Ok(ops)
}

/// The post-replay repair pass: re-home orphans, re-derive `page_id`, and drop
/// the temp cascade table.
///
/// Extracted from [`recover_blocks_from_op_log`] (#4639); body unchanged.
async fn finish_block_recovery(
    executor: &mut sqlx::SqliteConnection,
) -> Result<(), agaric_core::error::AppError> {
    // #4287: the truncated purges were already finished in the loop above, each
    // one immediately after its own cascade. That ordering matters: the cleanup
    // below cannot tell "orphaned by a truncated purge" from "orphaned by
    // legitimate historical damage" — it sees only a dangling `parent_id` — and
    // adopting the first kind resurrects hard-purged content as a live,
    // FTS-indexed, untrashable top-level block. By the time control reaches
    // here there is no such orphan left for it to adopt.

    // Clean up orphaned parent_ids so migration 73's INSERT into _new_blocks
    // doesn't fail on dangling FK references (e.g. parent created on another
    // device and not present in the local op_log).
    sqlx::query(
        "UPDATE blocks SET parent_id = NULL \
          WHERE parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM blocks)",
    )
    .execute(&mut *executor)
    .await?;

    // Compute page_id: pages self-reference, content blocks inherit from
    // nearest page ancestor, tags stay NULL.
    sqlx::query("UPDATE blocks SET page_id = id WHERE block_type = 'page'")
        .execute(&mut *executor)
        .await?;

    loop {
        let rows = sqlx::query(
            "UPDATE blocks SET page_id = (
            SELECT CASE WHEN block_type = 'page' THEN id ELSE page_id END
            FROM blocks AS parent WHERE parent.id = blocks.parent_id
        )
        WHERE block_type = 'content' AND page_id IS NULL AND parent_id IS NOT NULL
          AND EXISTS (
              SELECT 1 FROM blocks AS parent
              WHERE parent.id = blocks.parent_id AND parent.page_id IS NOT NULL
          )",
        )
        .execute(&mut *executor)
        .await?
        .rows_affected();

        if rows == 0 {
            break;
        }
    }

    // #4287 review: the cohort table is TEMP, so it dies with the connection —
    // but this connection goes back to the pool and then serves normal app
    // traffic, carrying the last cascade's rows in its temp schema for the rest
    // of the process. Drop it rather than leave recovery-scoped residue on a
    // live connection. Not correctness-critical, which is also why it is not
    // guarded against the early returns: every `?` above leaves the table
    // behind, and a later `materialize_cascade_cohort` on that connection
    // still reads exactly its own walk, because every read is preceded by a
    // `DELETE` and a re-materialise. The drop is hygiene, not an invariant, so
    // it does not need a scope guard or a `finally` shape.
    // dynamic-sql: DDL, which the `query!` family cannot express at all.
    sqlx::query("DROP TABLE IF EXISTS recovery_cascade_cohort")
        .execute(&mut *executor)
        .await?;

    Ok(())
}

/// The OLD parent's id when the subject's tombstone is INHERITED from it.
///
/// Extracted from [`replay_move_block`] (#4639); body unchanged. Must run
/// BEFORE the reparent — one `SET parent_id` from now the old parent is
/// unrecoverable, because `move_block`'s payload does not carry it.
async fn probe_inherited_tombstone(
    executor: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<Option<String>, agaric_core::error::AppError> {
    // #4204/#4188: classify the subject's tombstone BEFORE the
    // reparent. An INHERITED tombstone (the subject is a cascade
    // member of its parent's cohort, not a cohort ROOT) is a fact
    // about the OLD parent, and one `SET parent_id` from now that
    // parent is unrecoverable — `move_block`'s payload does not
    // carry it. Returns the OLD PARENT's id, which the un-sweep
    // below uses as the era-agnostic handle on the cohort's
    // timestamp: the subject's own `deleted_at` is about to be
    // cleared, but the old parent's copy of the same value stays
    // put (it is an ancestor, never a member of the subject's
    // descendant cohort).
    //
    // dynamic-sql: era-varying `blocks` at the pre-migration era
    // (`query_scalar!` would check it against HEAD). The whole
    // probe is an EQUALITY between two stored `deleted_at` values,
    // so it never moves the column through Rust and holds in both
    // the pre-0080 rfc3339-TEXT era and the at-head INTEGER one —
    // the same era-agnostic-by-construction argument the sweep's
    // statements below make.
    let inherited_from_parent: Option<String> = sqlx::query_scalar::<_, String>(
        "SELECT b.parent_id FROM blocks b \
           JOIN blocks parent ON parent.id = b.parent_id \
          WHERE b.id = ?1 \
            AND b.deleted_at IS NOT NULL \
            AND parent.deleted_at IS NOT NULL \
            AND parent.deleted_at = b.deleted_at",
    )
    .bind(block_id)
    .fetch_optional(&mut *executor)
    .await?;

    Ok(inherited_from_parent)
}

/// The nearest tombstoned ancestor of `block_id`.
///
/// Extracted from [`replay_move_block`] (#4639); body unchanged.
async fn climb_to_tombstoned_ancestor(
    executor: &mut sqlx::SqliteConnection,
    block_id: &str,
    inherited_from_parent: Option<&str>,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<Option<String>, agaric_core::error::AppError> {
    // #4187: the UPDATE above may have parked a LIVE block under a
    // TOMBSTONED ancestor — the ordinary concurrent
    // `{Delete(P), Move(B → P)}` pair, replayed delete-first
    // because this loop orders by `created_at`. That rebuilds an
    // invisible orphan: `B` is absent from the tree (its ancestor
    // is trashed) and absent from the trash (it is not). The live
    // materializer's two arms stopped producing that state in
    // #4112; this is the third interpreter of the same op (#2894)
    // and it must agree with them, or the rebuild diverges from the
    // table it is supposed to reconstruct. Nothing downstream heals
    // it either: `reproject_block_deleted_at_from_engine`'s
    // sweep resolves the same merge, but only over a sync import's
    // changed set, so a block nobody touches again stays orphaned.
    //
    // The rule (cascade-soft-delete the moved subtree at the
    // nearest tombstoned ancestor's `deleted_at`) is the sweep's and
    // #4112's. Since #4233 the downward REACH of the two walks it
    // is built from agrees; what still differs is the DEPTH bound
    // (the engine re-anchors past the cap, this replay stops at it and
    // REPORTS the truncation, #4232) — see
    // `sweep_move_under_tombstoned_ancestor`'s doc comment for why
    // sweeping is the only candidate behaviour that CONVERGES with
    // the move-first replay order, and why a move whose SUBJECT is
    // already tombstoned must be applied unswept (that is the
    // ordinary trash shape, and both orders already agree on it).
    //
    // That helper cannot be CALLED from here, for three independent
    // reasons, so this arm hand-rolls the same rule the way the
    // `delete_block` arm below hand-rolls the same cascade (#2043):
    //
    //  1. It is `pub(crate)` to `agaric-engine`; the app crate's
    //     `materializer::handlers::sql_only` re-export cannot see
    //     it. Widening it is a change to the shared item, not a
    //     reuse of it.
    //  2. It is i64-only end to end — `nearest_tombstoned_ancestor`
    //     decodes `deleted_at` as `i64` and
    //     `project_delete_block_to_sql` BINDS an `i64`. This pass
    //     runs before `sqlx::migrate!`, at whatever era
    //     `max_applied_migration` names, and pre-0080 `deleted_at`
    //     is rfc3339 TEXT (#618) — the decode would fail outright
    //     and the stamp would be the wrong era. The two statements
    //     below never move `deleted_at` through Rust at all (the
    //     probe only tests `IS NOT NULL`; the cascade copies the
    //     ancestor's stored value with a subquery), so they are
    //     era-agnostic by construction — strictly better than the
    //     delete arm's era switch, since the cohort is stamped with
    //     the ancestor's OWN bytes.
    //  3. Its tail runs `tag_inheritance::remove_subtree_inherited`
    //     against a head-shaped `block_tags`. Recovery does no tag
    //     maintenance at all — the `delete_block` arm's cascade
    //     does not either — because the tables it would touch are
    //     at pre-migration era here and the derived pass rebuilds
    //     that cache later.
    //
    // Runs on every move, including a same-parent reorder: like the
    // materializer's sweep, it doubles as a repair pass for a
    // subtree that was ALREADY an orphan in the log's own history.
    //
    // dynamic-sql: a recursive ancestor CTE. `query_scalar!` would
    // check it against HEAD's `blocks`, which is exactly the
    // assumption this pre-migration pass must not make (see the
    // `pragma_table_info` probe above); the columns it reads
    // (`id` / `parent_id` / `deleted_at`) exist in every era, but
    // their TYPES do not, which is the whole point of reason 2.
    // The seed's `deleted_at IS NULL` WAS the live-subject guard: a
    // move whose subject is already tombstoned yielded no seed row,
    // hence no sweep. #4204 widens it by exactly one case — the
    // subject whose tombstone is INHERITED (`?2`), which the
    // un-sweep below MAY clear, in which case it is a live subject
    // one statement from now and the sweep must be able to
    // re-derive its cohort from the new position. A tombstoned
    // subject that is a cohort ROOT still yields no seed row and is
    // still never swept
    // (`recover_move_of_an_already_tombstoned_block_keeps_its_original_cohort`).
    //
    // MAY, not WILL: the un-sweep short-circuits when the new
    // position already implies the same cohort, and then the
    // subject is STILL tombstoned when the sweep runs. So this
    // probe answering `Some` no longer means "safe to sweep", and
    // the live-subject guard moved to where the answer is CONSUMED
    // — see the re-read below the un-sweep.
    // depth<100: DESCENDANT_DEPTH_CAP, mirroring
    // the `delete_block` arm's bound (a corrupt `parent_id` cycle
    // terminates at the cap rather than re-anchoring past it the
    // way `nearest_tombstoned_ancestor` does).
    //
    // #4289: the climb's TRUNCATION answer rides in the same
    // statement, off the same CTE. `ancestors` is a recursive CTE,
    // which SQLite materialises once, so both subqueries below read
    // one walk — where #4232's separate `ancestor_probe_truncated`
    // (deleted by #4289; named here only as the shape this
    // replaced) climbed the whole chain a second time, and the two
    // answers were only textually guaranteed to agree. The extra
    // level is
    // asked for in the outer query, exactly as the descendant
    // cohort asks it (see [`materialize_cascade_cohort`]): does the
    // ancestor at exactly the cap still have a parent? That parent
    // is the `DESCENDANT_DEPTH_CAP + 1`-th, the first one this
    // probe could not see. Structural, not semantic: a block moved
    // anywhere under a chain deeper than the cap reports here even
    // when the vault holds no tombstone at all — see
    // `recover_move_ancestor_probe_reports_a_deep_live_chain_with_no_tombstone`.
    let (tombstoned_ancestor, ancestor_climb_truncated): (Option<String>, bool) =
        sqlx::query_as::<_, (Option<String>, bool)>(
            "WITH RECURSIVE ancestors(id, depth) AS ( \
                 SELECT parent_id, 1 FROM blocks \
                  WHERE id = ?1 AND (deleted_at IS NULL OR ?2) \
                    AND parent_id IS NOT NULL \
                 UNION ALL \
                 SELECT b.parent_id, a.depth + 1 FROM blocks b \
                   JOIN ancestors a ON b.id = a.id \
                  WHERE b.parent_id IS NOT NULL AND a.depth < 100 \
             ) \
             SELECT ( \
                 SELECT a.id FROM ancestors a JOIN blocks b ON b.id = a.id \
                  WHERE b.deleted_at IS NOT NULL \
                  ORDER BY a.depth LIMIT 1 \
             ), EXISTS ( \
                 SELECT 1 FROM blocks b JOIN ancestors a ON b.id = a.id \
                  WHERE a.depth = 100 AND b.parent_id IS NOT NULL \
             )",
        )
        .bind(block_id)
        .bind(inherited_from_parent.is_some())
        .fetch_one(&mut *executor)
        .await?;

    // #4232: only when the probe found NOTHING. A tombstone found
    // within the cap is by construction the nearest one
    // (`ORDER BY a.depth LIMIT 1`), so anything above the cap could
    // not have changed the answer and reporting it would be noise.
    // With no hit, though, "no tombstoned ancestor" and "ran out of
    // rope at depth 100" are the same empty result — and only one
    // of them means the sweep was correct to stay quiet. That
    // suppression rule is pinned by
    // `recover_move_ancestor_probe_suppressed_when_a_tombstone_was_found_within_the_cap`.
    if tombstoned_ancestor.is_none() && ancestor_climb_truncated {
        diagnostics.cascade_truncations.push(CascadeTruncation {
            cascade: CASCADE_MOVE_SWEEP_ANCESTOR_PROBE,
            block_id: block_id.to_owned(),
        });
    }
    Ok(tombstoned_ancestor)
}

/// Lift the subject's cohort back out of its OLD parent's tombstone.
///
/// Extracted from [`replay_move_block`] (#4639); body unchanged.
async fn unsweep_old_parent(
    executor: &mut sqlx::SqliteConnection,
    block_id: &str,
    inherited_from_parent: Option<String>,
    tombstoned_ancestor: Option<&str>,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<(), agaric_core::error::AppError> {
    // #4204/#4188: the un-sweep, the sweep's mirror image. An
    // INHERITED tombstone is POSITIONAL — it says "my parent's
    // cohort swallowed me" — so the reparent above invalidated it.
    // Clear it and let the sweep below re-derive the cohort from
    // the new position; see
    // `agaric_engine::apply::sql_only::unsweep_inherited_cohort_after_move`
    // for the rule and its order-independence argument, which this
    // arm implements rather than restates. Recovery is the third
    // interpreter of the same op (#2894), so leaving it out would
    // let a boot rebuild reintroduce exactly the divergence the
    // materializer just stopped producing.
    //
    // The short-circuit (the ancestor at the NEW position already
    // carries the subject's own cohort ts) covers the same-parent
    // reorder and the move within one cohort, and is expressed as
    // an equality between two stored `deleted_at` values, so it is
    // era-agnostic for the same reason the probe above is.
    //
    // #4390 — the engine mirror is OUT OF SCOPE here, decided
    // explicitly rather than left implicit. #4390 made the
    // materializer's un-sweep durable by threading the ids it
    // cleared out to an engine fan-out
    // (`materializer::handlers::apply::dispatch_unswept_cohort`),
    // so the SQL re-derivation survives a snapshot import. This arm
    // has no such fan-out and cannot have one: it runs BEFORE
    // `sqlx::migrate!`, at whatever era `max_applied_migration`
    // names, on a raw `executor` — there is no `LoroState`, no
    // per-space engine registry and no `SpaceId` in scope at this
    // point in boot, and reaching for one would import the
    // head-shaped, i64-only engine API into a pass whose whole
    // premise is that the schema is NOT at head (see reasons 2 and
    // 3 above).
    //
    // The residue, stated plainly: a vault whose `blocks` table is
    // rebuilt by this pass gets the correct SQL answer, while its
    // per-space engine keeps whatever `deleted_at` register its
    // persisted snapshot holds — so a snapshot import after such a
    // rebuild can still re-trash the subtree, exactly as the whole
    // op path did before #4390. It is narrower than what #4390
    // closed (that was every remote move; this is only a move
    // replayed by a corrupt-DB rebuild) and it is not made worse by
    // #4390. Widening the derived pass to cover it means giving
    // recovery an engine handle after migration, which is a change
    // to the boot sequence, not to this arm.
    if let Some(old_parent_id) = inherited_from_parent {
        let same_cohort_at_new_position = match tombstoned_ancestor {
            None => false,
            Some(ancestor_id) => {
                // dynamic-sql: era-varying `blocks` at the
                // pre-migration era; a stored-value equality that
                // never decodes the column, so it holds in both the
                // pre-0080 rfc3339-TEXT era and the at-head INTEGER
                // one. `query_scalar!` would pin the statement to
                // the HEAD schema this replay is precisely NOT
                // running against.
                sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS ( \
                     SELECT 1 FROM blocks subject, blocks ancestor \
                      WHERE subject.id = ?1 AND ancestor.id = ?2 \
                        AND subject.deleted_at = ancestor.deleted_at \
                 )",
                )
                .bind(block_id)
                .bind(ancestor_id)
                .fetch_one(&mut *executor)
                .await?
            }
        };
        if !same_cohort_at_new_position {
            // The cohort to clear is recovery's own FLAT
            // `(subtree, deleted_at)` shape — the `restore_block`
            // arm's, not the projection's connected-cohort walk,
            // for the #2043 reason that arm states: recovery
            // deliberately keeps one cascade shape across its arms
            // rather than importing the head-shaped one.
            //
            // #4204 — the residual third-interpreter disagreement,
            // stated rather than left to be rediscovered. The
            // materializer's `unsweep_inherited_cohort_after_move`
            // routes through `clear_cohort_deleted_at_downward`,
            // whose walk is `DescendantWalkFilter::Cohort(ts)` —
            // CONTIGUOUS, so it stops descending at a child whose
            // `deleted_at` is not `ts`. This walk is the standard
            // flat subtree, filtered afterwards. They part on one
            // shape: `B(t1) > X(live) > Y(t1)`, where `Y` carries
            // the cohort ts but is not connected to `B` through it.
            // Recovery clears `Y`; the materializer leaves it
            // trashed.
            //
            // Left as-is deliberately: this arm clears rows that
            // are TOMBSTONED, so it shares the `restore_block`
            // arm's flat `(subtree, deleted_at)` shape and its
            // standard walk (the members it looks for sit below a
            // tombstone by construction). Importing the contiguous
            // one HERE would make recovery disagree with ITSELF —
            // a `RestoreBlock` on the cleared cohort would cover
            // rows this un-sweep would not — which is the
            // self-consistency #4187 exists to keep. Closing it
            // means changing this arm and `restore_block`
            // together, not this one alone. (#4233 aligned the two
            // arms that write LIVE rows, `delete_block` and the
            // move sweep; this pair is the other axis and stays
            // pinned.) Reaching it also needs a pre-existing
            // `deleted_at`-equal-but-disconnected row, which only a
            // #4188/#4204-shaped history produces.
            if materialize_cascade_cohort(&mut *executor, block_id, CascadeReach::Standard).await? {
                diagnostics.cascade_truncations.push(CascadeTruncation {
                    cascade: CASCADE_MOVE_UNSWEEP,
                    block_id: block_id.to_owned(),
                });
            }
            // dynamic-sql: era-varying `blocks`, keyed on the TEMP
            // cohort materialised above and on the OLD PARENT's
            // stored `deleted_at` — the subject's own copy is one
            // of the values this statement NULLs, so keying on it
            // would be self-referential. `id <> ?1` keeps the
            // subquery's row out of the updated set even in the
            // corrupt case where a `parent_id` cycle put the old
            // parent inside the subject's own subtree (this arm
            // has no cycle probe, by design — see the UPDATE
            // above).
            sqlx::query(
                "UPDATE blocks SET deleted_at = NULL \
                  WHERE id IN (SELECT id FROM recovery_cascade_cohort) \
                    AND id <> ?1 \
                    AND deleted_at IS NOT NULL \
                    AND deleted_at = (SELECT deleted_at FROM blocks WHERE id = ?1)",
            )
            .bind(&old_parent_id)
            .execute(&mut *executor)
            .await?;
            diagnostics
                .move_unswept_inherited_cohort
                .push(block_id.to_owned());
        }
    }

    Ok(())
}

/// Stamp the subject's live cohort with its NEW tombstoned ancestor's cohort.
///
/// Extracted from [`replay_move_block`] (#4639); body unchanged.
async fn sweep_under_ancestor(
    executor: &mut sqlx::SqliteConnection,
    block_id: &str,
    tombstoned_ancestor: Option<String>,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<(), agaric_core::error::AppError> {
    // #4204: the sweep's OWN live-subject guard, re-read AFTER the
    // un-sweep has had its chance to run. It is the exact mirror of
    // `sweep_move_under_tombstoned_ancestor`'s
    // `matches!(own_deleted_at, Some(None))` early return, and it
    // exists because the probe above no longer carries that
    // guarantee: `?2` widened the seed's `deleted_at IS NULL` so an
    // INHERITED-tombstone subject would still get an ancestor
    // answer to re-derive its cohort FROM. That widening is only
    // sound when the un-sweep then CLEARS — and it does not clear
    // in the short-circuit case (the new position implies the same
    // cohort), which leaves a `Some(ancestor)` in hand for a
    // subject that is still tombstoned. Consuming it there ran the
    // cascade below over the moved subtree and stamped every LIVE
    // descendant into the ancestor's cohort — a pre-existing live
    // orphan (a peer's child of a concurrently deleted block)
    // silently moved into the trash by a boot repair, in exactly
    // the materializer-vs-recovery lockstep the un-sweep exists to
    // preserve.
    //
    // Phrased as a re-read of the subject's own row rather than as
    // "did the un-sweep branch fire", for two reasons: it is
    // literally the materializer's condition, so the two cannot
    // drift; and it answers from the state the cascade is about to
    // read rather than from a Rust-side belief about what the
    // UPDATE did. The three cases it separates:
    //
    //  * subject live all along (`?2` false) — unchanged, sweeps;
    //  * subject inherited-tombstoned and UN-SWEPT — now live,
    //    sweeps, which is #4188's re-stamp to the target cohort;
    //  * subject inherited-tombstoned and SHORT-CIRCUITED — still
    //    tombstoned, declines. (A cohort-ROOT tombstone never got
    //    an ancestor out of the probe in the first place, so it
    //    declines one step earlier, as before.)
    //
    // Costs one PK lookup, and only on a move that actually found a
    // tombstoned ancestor — the same price the materializer pays.
    // Pinned by `recover_move_within_one_cohort_leaves_a_live_orphan_alone_4188`
    // (the recovery mirror of the materializer's
    // `unsweep_short_circuits_a_move_within_one_cohort_4188`), and
    // by the `move_swept_under_tombstone` half of
    // `recover_move_within_one_cohort_does_not_unsweep_4188`.
    let sweep_ancestor = match tombstoned_ancestor {
        None => None,
        Some(ancestor_id) => {
            // dynamic-sql: era-varying `blocks` at the
            // pre-migration era; an `IS NULL` test that never
            // decodes the column, so it holds in both the pre-0080
            // rfc3339-TEXT era and the at-head INTEGER one, for the
            // same reason the probe above does. `query_scalar!`
            // would pin the statement to the HEAD schema this
            // replay is precisely NOT running against.
            let subject_is_live = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS ( \
                     SELECT 1 FROM blocks WHERE id = ?1 AND deleted_at IS NULL \
                 )",
            )
            .bind(block_id)
            .fetch_one(&mut *executor)
            .await?;
            subject_is_live.then_some(ancestor_id)
        }
    };

    if let Some(ancestor_id) = sweep_ancestor {
        // The `delete_block` arm's cascade shape, keyed on the
        // ancestor's own stored `deleted_at` (era-agnostic, and
        // byte-identical to the cohort a delete-last replay would
        // have produced, which is what makes the result restorable
        // as one unit — `RestoreBlock` groups on the shared
        // timestamp). The `deleted_at IS NULL` guard preserves an
        // already-trashed descendant's original cohort, exactly as
        // it does there.
        //
        // REACH (#4233): `CascadeReach::Active` — see the variant's
        // doc for why, and why this arm and the `delete_block` arm
        // below must carry the SAME reach. The residual gap to the
        // engine is depth only: its walk is unbounded (it
        // re-anchors), this one stops at the depth-100 cap and
        // REPORTS the truncation (#4232).
        // #4232/#4289: the sweep's own reach, answered off the
        // SAME walk the UPDATE below is keyed on — one enumeration
        // per swept move, not two.
        if materialize_cascade_cohort(&mut *executor, block_id, CascadeReach::Active).await? {
            diagnostics.cascade_truncations.push(CascadeTruncation {
                cascade: CASCADE_MOVE_SWEEP,
                block_id: block_id.to_owned(),
            });
        }
        // dynamic-sql: era-varying `blocks` at the pre-migration
        // era, keyed on the TEMP cohort materialised above.
        sqlx::query(
            "UPDATE blocks \
                SET deleted_at = (SELECT deleted_at FROM blocks WHERE id = ?1) \
              WHERE deleted_at IS NULL \
                AND id IN (SELECT id FROM recovery_cascade_cohort)",
        )
        .bind(&ancestor_id)
        .execute(&mut *executor)
        .await?;
        diagnostics
            .move_swept_under_tombstone
            .push(block_id.to_owned());
    }
    Ok(())
}

/// Replay one `move_block` op into the pre-migration `blocks` table.
///
/// Five phases, each its own function above: probe the inherited tombstone
/// BEFORE the reparent, apply the move, climb for a tombstoned ancestor,
/// un-sweep the old cohort, then sweep under the new one.
async fn replay_move_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    let new_parent_id = payload
        .get("new_parent_id")
        .and_then(serde_json::Value::as_str);
    // #1252: prefer the new-scheme 0-based `new_index` (as a
    // 1-based provisional position) when present, else the legacy
    // `new_position`. Mirrors `apply_move_block_sql_only`. The
    // `move_block` arm was less broken than `create_block`
    // (`MoveBlockPayload.new_position` is always serialized and
    // mirrors `new_index`), but routing on `new_index` keeps
    // recovery consistent with the live materializer.
    let new_position = payload
        .get("new_index")
        .and_then(serde_json::Value::as_i64)
        .map(agaric_store::pagination::index_to_provisional_position)
        .or_else(|| {
            payload
                .get("new_position")
                .and_then(serde_json::Value::as_i64)
        });

    // #2894: this arm shares the byte-identical UPDATE shape with the
    // shared projection (`project_move_block_to_sql`:
    // `UPDATE blocks SET parent_id = ?, position = ? WHERE id = ?`),
    // but is INTENTIONALLY left inline rather than routed through it.
    // The projection binds `snapshot.position: i64` (a concrete rank —
    // the engine read-back is never NULL); this recovery replay reads
    // a raw op-log payload and binds `new_position: Option<i64>`,
    // preserving a defensive `position = NULL` write for the
    // (well-formed ops never hit it, but corruption-path) case where
    // BOTH `new_index` and `new_position` are absent from the JSON.
    // Converging would force that NULL corner onto the projection's
    // non-nullable `i64` — there is no move-side sentinel mapping to
    // fall back on (unlike the *create* path, where
    // `apply_create_block_sql_only` folds an absent position into the
    // `i64::MAX` NULL_POSITION_SENTINEL; `MoveBlockPayload.new_position`
    // is a non-optional `i64`, so `apply_move_block_sql_only` never
    // synthesizes that sentinel and `index_to_provisional_position`
    // caps strictly below it). Converging is therefore an observable
    // change in exactly the malformed-op-log corner this recovery
    // exists to survive, and inconsistent with the `create_block`
    // arm's NULL convention. The convergence is the UPDATE *shape*
    // (which already matches), not the bind: leaving it inline is
    // behaviour-preserving. The projection also has no cycle probe
    // here (unlike the engine-less `apply_move_block_sql_only`
    // fallback, which runs the shared `move_would_cycle` probe), so
    // recovery's cycle-probe-free behaviour is likewise unchanged.
    let inherited_from_parent = probe_inherited_tombstone(&mut *executor, block_id).await?;
    sqlx::query("UPDATE blocks SET parent_id = ?, position = ? WHERE id = ?")
        .bind(new_parent_id)
        .bind(new_position)
        .bind(block_id)
        .execute(&mut *executor)
        .await?;

    // The truncation diagnostic is pushed inside the climb, next to the probe
    // that produces it, so the flag never leaves that function.
    let tombstoned_ancestor = climb_to_tombstoned_ancestor(
        &mut *executor,
        block_id,
        inherited_from_parent.as_deref(),
        diagnostics,
    )
    .await?;
    unsweep_old_parent(
        &mut *executor,
        block_id,
        inherited_from_parent,
        tombstoned_ancestor.as_deref(),
        diagnostics,
    )
    .await?;
    sweep_under_ancestor(&mut *executor, block_id, tombstoned_ancestor, diagnostics).await?;
    Ok(())
}

/// Replay one `create_block` op into the pre-migration `blocks` table.
///
/// Extracted from [`recover_blocks_from_op_log`]'s `match` (#4639); the body is
/// unchanged.
async fn replay_create_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    let block_type = payload["block_type"].as_str().unwrap_or("content");
    let content = payload
        .get("content")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let parent_id = payload.get("parent_id").and_then(serde_json::Value::as_str);
    // #1252: a new-scheme (#400/#603) `create_block` carries a
    // 0-based `index` and OMITS the legacy sparse `position`
    // (`CreateBlockPayload.position` is
    // `skip_serializing_if = "Option::is_none"`). Reading only
    // `position` here wrote `blocks.position = NULL` for every
    // such block, collapsing recovered siblings to ULID order.
    // Mirror the SQL-only materializer fallback
    // (`apply_create_block_sql_only`): prefer the legacy
    // `position`, else derive a 1-based provisional position from
    // `index` via `index_to_provisional_position`.
    let position = payload
        .get("position")
        .and_then(serde_json::Value::as_i64)
        .or_else(|| {
            payload
                .get("index")
                .and_then(serde_json::Value::as_i64)
                .map(agaric_store::pagination::index_to_provisional_position)
        });

    // #1536: keep `OR IGNORE` so recovery is idempotent (a re-run,
    // or a row already materialized by an earlier op in this same
    // replay, must not abort). But unlike the keyed UPDATE/DELETE
    // arms, a silently-ignored create is invisible: ULIDs make a
    // real id collision impossible, so `rows_affected == 0` means
    // the op_log carried two `create_block` ops for the same id —
    // i.e. corruption. The first create wins and is preserved
    // (success behaviour unchanged); we only surface the drop so a
    // corrupted log is observable rather than silently flattened.
    // #3269: `page_id` stays NULL here even under the head-shaped
    // recovery table (`CONSTRAINT page_id_self_for_pages CHECK
    // (block_type != 'page' OR page_id = id)`). A SQLite CHECK
    // rejects only a FALSE result, and for a page row the
    // expression evaluates to `false OR (NULL = id)` = NULL, which
    // passes; the post-loop `UPDATE ... SET page_id = id WHERE
    // block_type = 'page'` then makes it TRUE before COMMIT.
    let result = sqlx::query(
        "INSERT OR IGNORE INTO blocks \
         (id, block_type, content, parent_id, position, deleted_at, \
          todo_state, priority, due_date, scheduled_date, page_id) \
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)",
    )
    .bind(block_id)
    .bind(block_type)
    .bind(content)
    .bind(parent_id)
    .bind(position)
    .execute(&mut *executor)
    .await?;
    if result.rows_affected() == 0 {
        // #3269 R4: `rows_affected() == 0` now has TWO causes, and
        // reporting the wrong one is worse than reporting nothing.
        //
        //  * The id is already in the table → the op_log really did
        //    carry two creates for one id (ULIDs make a genuine
        //    collision impossible), i.e. log corruption. The
        //    pre-existing diagnostic.
        //  * The id is NOT in the table → the head-shaped table
        //    REFUSED the row (`block_type_valid` /
        //    `page_id_self_for_pages` CHECK, STRICT typing) and
        //    `OR IGNORE` swallowed the violation. Before the head
        //    CHECK constraints existed this was unreachable; with them live it
        //    is routine, and calling it "possible op_log corruption"
        //    would slander a healthy log on the one path where that
        //    log is the only forensic artefact left.
        //
        // One extra probe, only on the (rare) zero-row branch.
        // The compile-checked macro: `blocks.id` is the one column
        // every era of this table has, so checking the probe against
        // head's schema is sound even though the table it runs on may
        // be the scaffold.
        let already_present: i64 =
            sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", block_id)
                .fetch_one(&mut *executor)
                .await?;
        if already_present > 0 {
            diagnostics.duplicate_creates.push(block_id.to_owned());
        } else {
            diagnostics
                .constraint_rejected_creates
                .push(block_id.to_owned());
        }
    }
    Ok(())
}

/// Replay one `edit_block` op into the pre-migration `blocks` table.
///
/// Extracted from [`recover_blocks_from_op_log`]'s `match` (#4639); the body is
/// unchanged.
async fn replay_edit_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    if let Some(to_text) = payload.get("to_text").and_then(serde_json::Value::as_str) {
        // #2043: route the content UPDATE through the shared
        // projection (`project_edit_block_to_sql`) so its shape
        // (`SET content = ? WHERE id = ?`, with no `deleted_at`
        // filter, #2909) cannot drift from the engine/sql-only
        // arms. The recovered
        // `blocks` table's `content` column is `TEXT` under BOTH
        // shapes — plain TEXT in the scaffold, `TEXT` in a STRICT
        // table under the head shape (#3269) — and the projection
        // binds a Rust `String`, which is exactly what STRICT `TEXT`
        // accepts, so the macro-checked query runs unchanged against
        // either. We
        // synthesize the `BlockSnapshot` the projection expects from
        // the op payload; only `content` + `block_id` are read (the
        // other fields are inert placeholders), exactly as
        // `apply_edit_block_sql_only` does.
        let snapshot = agaric_engine::loro::engine::BlockSnapshot {
            block_id: block_id.to_owned(),
            block_type: String::new(),
            content: to_text.to_owned(),
            parent_id: None,
            position: 0,
        };
        agaric_engine::loro::projection::project_edit_block_to_sql(&mut *executor, &snapshot)
            .await?;
    }
    Ok(())
}

/// Replay one `delete_block` op into the pre-migration `blocks` table.
///
/// Extracted from [`recover_blocks_from_op_log`]'s `match` (#4639); the body is
/// unchanged.
async fn replay_delete_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
    diagnostics: &mut ReplayDiagnostics,
    row: &sqlx::sqlite::SqliteRow,
    now_rfc3339: &str,
    now_ms_fallback: i64,
    deleted_at_is_ms: bool,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    // #429: a `delete_block` op encodes ONLY the root, but the
    // production path (`delete_block_inner`) soft-deletes the whole
    // active subtree and stamps every member with the op's single
    // timestamp. Recovery must do the same or descendants reappear
    // live under a tombstoned ancestor, and the deletion cohort is
    // lost. Stamp the op's OWN `created_at` (not boot-time `now`)
    // so distinct delete ops keep distinct cohorts, and cascade
    // through the temp `blocks` tree (depth-bounded, same shape as
    // production). The `deleted_at IS NULL` guard preserves an
    // already-deleted descendant's original cohort timestamp.
    //
    // REACH (#4233): `CascadeReach::Active` — see the variant's doc.
    // The `deleted_at IS NULL` guard above was not enough on its
    // own: it prunes the WRITE, while the walk kept descending, so
    // a LIVE block under a tombstoned child was still reached and
    // stamped. The move sweep above carries the same reach, and the
    // two move together (#4187).
    //
    // #618: encode per era — INTEGER epoch-ms once 0080 has run
    // (any later rebuild re-run copies `deleted_at` RAW into a
    // STRICT INTEGER column, so rfc3339 TEXT wedges 0085/0089 and
    // corrupts at-head i64 reads), rfc3339 TEXT before that
    // (0080's julianday() backfill converts it).
    //
    // #2043: this arm is INTENTIONALLY left inline, not routed
    // through `project_delete_block_to_sql`. The reach is now the
    // same, but that projection is i64-only (`deleted_at` INTEGER):
    // the era-switched TEXT/INTEGER stamp above cannot be expressed
    // through it, so unifying would mis-stamp the pre-0080 (TEXT)
    // era. The walk FILTER carries no timestamp, which is why the
    // reach could be aligned while the stamp stayed hand-rolled.
    // #4232: a truncated delete cohort leaves the subtree's deep
    // tail LIVE under a tombstoned ancestor — the invisible orphan
    // this arm exists to prevent, below depth 100.
    if materialize_cascade_cohort(&mut *executor, block_id, CascadeReach::Active).await? {
        diagnostics.cascade_truncations.push(CascadeTruncation {
            cascade: CASCADE_DELETE,
            block_id: block_id.to_owned(),
        });
    }
    // dynamic-sql: era-varying `deleted_at` stamp (#618) against
    // the pre-migration `blocks`, keyed on the TEMP cohort
    // materialised above (#4289).
    let query = sqlx::query(
        "UPDATE blocks SET deleted_at = ?1 \
         WHERE deleted_at IS NULL \
           AND id IN (SELECT id FROM recovery_cascade_cohort)",
    );
    let query = if deleted_at_is_ms {
        query.bind(op_created_at_ms(row, now_ms_fallback))
    } else {
        query.bind(op_created_at_rfc3339(row, now_rfc3339))
    };
    query.execute(&mut *executor).await?;
    Ok(())
}

/// Replay one `restore_block` op into the pre-migration `blocks` table.
///
/// Extracted from [`recover_blocks_from_op_log`]'s `match` (#4639); the body is
/// unchanged.
async fn replay_restore_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
    diagnostics: &mut ReplayDiagnostics,
    deleted_at_is_ms: bool,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    // #613: a `restore_block` op encodes ONLY the root. This arm
    // un-deletes a FLAT subtree cohort keyed on the originating
    // delete op's `deleted_at_ref`, by design.
    //
    // #2043: this is INTENTIONALLY DIVERGENT from the projection
    // (`project_restore_block_to_sql` / `collect_restore_cohort`)
    // and MUST NOT be unified with it. The projection uses the
    // stricter connected-cohort walk (#1055) plus upward ancestor
    // restore (#1884/#2017); routing recovery through it would
    // CHANGE which blocks get un-deleted (the exact
    // orphan-promotion / RestoreBlock regression class #2043
    // cites). Recovery deliberately keeps the flat
    // `(seed, deleted_at_ref)` cohort + no ancestor restore.
    //
    // The previous root-only UPDATE left every descendant
    // tombstoned after a delete(root)+restore(root) replay, and
    // ignored the cohort token entirely (a root deleted
    // independently earlier would get resurrected by a later
    // unrelated restore op).
    //
    // Use the #429 delete-arm cascade shape, keyed on the cohort
    // timestamp: `deleted_at_ref` is the originating delete op's
    // `created_at` in epoch-ms — exactly what the delete arm
    // above stamped into `deleted_at` (per era, #618). Pre-0080
    // (TEXT era) the delete arm stored rfc3339, so the guard
    // compares via the same julianday()→ms conversion migration
    // 0079/0080 use; this is the deliberate TEXT-era exception
    // to the "no julianday on INTEGER columns" rule.
    //
    // A legacy payload missing `deleted_at_ref` (pre-cohort
    // producers) falls back to un-deleting the whole subtree
    // unconditionally — the legacy restore semantics.
    let deleted_at_ref = payload
        .get("deleted_at_ref")
        .and_then(serde_json::Value::as_i64);
    // #4232: the mirror-image truncation — a restore that stops at
    // the cap leaves the deep tail TOMBSTONED, orphaned from the
    // cohort it was raised with. Probed before the UPDATE for
    // symmetry; the walk is the standard one, so the answer does
    // not depend on that.
    if materialize_cascade_cohort(&mut *executor, block_id, CascadeReach::Standard).await? {
        diagnostics.cascade_truncations.push(CascadeTruncation {
            cascade: CASCADE_RESTORE,
            block_id: block_id.to_owned(),
        });
    }
    // #4289: keyed on the TEMP cohort the probe above materialised,
    // so the un-delete and the truncation answer come from one walk.
    const RESTORE_CASCADE_PREFIX: &str = "UPDATE blocks SET deleted_at = NULL \
         WHERE id IN (SELECT id FROM recovery_cascade_cohort)";
    match deleted_at_ref {
        Some(ref_ms) if deleted_at_is_ms => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "{RESTORE_CASCADE_PREFIX} AND deleted_at = ?1"
            )))
            .bind(ref_ms)
            .execute(&mut *executor)
            .await?;
        }
        Some(ref_ms) => {
            // TEXT era: `deleted_at` is rfc3339 (possibly the op
            // row's original string formatting), so compare on
            // the parsed ms value rather than string equality.
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "{RESTORE_CASCADE_PREFIX} \
                 AND deleted_at IS NOT NULL \
                 AND CAST(ROUND((julianday(deleted_at) - 2440587.5) * 86400000.0) \
                     AS INTEGER) = ?1"
            )))
            .bind(ref_ms)
            .execute(&mut *executor)
            .await?;
        }
        None => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "{RESTORE_CASCADE_PREFIX} AND deleted_at IS NOT NULL"
            )))
            .execute(&mut *executor)
            .await?;
        }
    }
    Ok(())
}

/// Replay one `purge_block` op into the pre-migration `blocks` table.
///
/// Extracted from [`recover_blocks_from_op_log`]'s `match` (#4639); the body is
/// unchanged.
async fn replay_purge_block(
    executor: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
    diagnostics: &mut ReplayDiagnostics,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    // #615: production purge (`apply_purge_block_*`) hard-deletes
    // the whole subtree, but the temp recovery table has no FK
    // cascade (created constraint-free above), so a root-only
    // DELETE left every purged descendant alive — and the orphan
    // cleanup after this loop then PROMOTED them to live
    // top-level blocks (`parent_id = NULL`), resurrecting
    // user-destroyed data. Cascade with the same depth-bounded
    // recursive CTE shape as the delete arm.
    //
    // #4232: the walk is materialised BEFORE the DELETE — unlike
    // the soft-delete arms, this one removes the very rows it
    // walks, so afterwards there is nothing left to ask.
    // Truncation here is the worst of the four descendant walks:
    // the unreached tail survives the purge with a dangling
    // `parent_id`.
    //
    // #4287: which is why this arm does not just report it. The
    // frontier the walk could not reach is finished off by
    // [`purge_truncated_tails`] right here, so the blanket orphan
    // cleanup after this loop never NULLs a `parent_id` whose
    // ancestor was purged in this same replay — the promotion that
    // turned user-destroyed data back into a live, searchable
    // top-level block. Right here, and not after the loop, because
    // ops replayed later can still move rows into or out of the
    // surviving tail; see that function's doc.
    let step = purge_cascade_step(&mut *executor, block_id).await?;
    if step.truncated {
        diagnostics.cascade_truncations.push(CascadeTruncation {
            cascade: CASCADE_PURGE,
            block_id: block_id.to_owned(),
        });
    }
    // #4287: finish the tail NOW, while the tree still looks the
    // way this purge left it. See [`purge_truncated_tails`] for why
    // a post-loop pass was wrong in both directions.
    let repair = purge_truncated_tails(&mut *executor, &step.unreached).await?;
    diagnostics.purge_tail_rows_removed += repair.rows_removed;
    diagnostics.purge_tails_finished.extend(repair.heads);
    Ok(())
}

/// [`recover_derived_state_from_op_log`]'s `set_property` arm for a payload
/// with no value set: an explicit clear.
async fn replay_set_property_clear(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    key: &str,
) -> Result<(), agaric_core::error::AppError> {
    // #534: reserved keys are column-backed on `blocks` (the
    // single source of truth); a clear is replayed as nulling
    // the column, never a `block_properties` DELETE (which is
    // now CHECK-forbidden for these keys anyway).
    if let Some(col) = reserved_key_blocks_column(key) {
        // `col` is a fixed internal literal from the allowlist
        // in `reserved_key_blocks_column`, never user input.
        // `space` fans out to the whole owning-page group, like
        // `project_delete_property_to_sql`; the others are 1:1.
        let q = if col == "space_id" {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE blocks SET {col} = NULL WHERE id = ? OR page_id = ?"
            )))
            .bind(block_id)
            .bind(block_id)
        } else {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE blocks SET {col} = NULL WHERE id = ?"
            )))
            .bind(block_id)
        };
        q.execute(&mut *conn).await?;
        return Ok(());
    }
    sqlx::query("DELETE FROM block_properties WHERE block_id = ? AND key = ?")
        .bind(block_id)
        .bind(key)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// [`recover_derived_state_from_op_log`]'s `set_property` arm for a reserved
/// key: the value lands on its `blocks` column (#534), never in
/// `block_properties`.
async fn replay_reserved_set_property(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    key: &str,
    col: &str,
    col_value: Option<&str>,
) -> Result<(), agaric_core::error::AppError> {
    if key == agaric_store::op::SPACE_PROPERTY_KEY {
        // #605: `blocks.space_id` carries an FK and recovery
        // runs with `foreign_keys=ON`, so an op whose target
        // is absent (purged locally, or created on another
        // device and never present in the local op_log) would
        // trip FK 787 — and because recovery re-runs on every
        // boot until it succeeds, that single dangling ref
        // becomes a PERMANENT boot failure. Skip the op
        // instead, exactly like the generic value_ref branch
        // below: a dead ref means the assignment is dead.
        // #708: the FK target is now `spaces(id)` (migration
        // 0089), so the guard checks the registry — a target
        // that exists as a block but was never flagged
        // `is_space` (the #612 mis-stamp class) is skipped
        // too. Replay order keeps legitimate targets
        // registered before they are referenced: the
        // `SetProperty(is_space)` op precedes any
        // `SetProperty(space)` pointing at it, and its
        // `block_properties` INSERT fires the 0089
        // `spaces_register_is_space` trigger.
        // The block keeps its prior (NULL/unchanged) space_id;
        // a later import / rebuild reconciles once the space
        // block exists (same degrade contract as
        // `project_block_full_to_sql`'s subquery stamp).
        if let Some(target) = col_value {
            let target_exists: i64 =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?)")
                    .bind(target)
                    .fetch_one(&mut *conn)
                    .await?;
            if target_exists == 0 {
                tracing::warn!(
                    block_id,
                    space_id = target,
                    "recovery: set_property(space) references a block that \
                 is not a registered space — skipping (dangling or \
                 mis-stamped value_ref, #605/#708)"
                );
                return Ok(());
            }
        }
        // `space` fans out to the whole owning-page group, like
        // the live projection (`blocks.space_id`).
        // `col` is a fixed internal literal from the allowlist
        // in `reserved_key_blocks_column`, never user input.
        let sql = format!("UPDATE blocks SET {col} = ? WHERE id = ? OR page_id = ?");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(col_value)
            .bind(block_id)
            .bind(block_id)
            .execute(&mut *conn)
            .await?;
    } else {
        // `col` is a fixed internal literal from the allowlist
        // in `reserved_key_blocks_column`, never user input.
        let sql = format!("UPDATE blocks SET {col} = ? WHERE id = ?");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(col_value)
            .bind(block_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// [`recover_derived_state_from_op_log`]'s `set_property` arm.
async fn replay_set_property_op(
    conn: &mut sqlx::SqliteConnection,
    payload: &serde_json::Value,
) -> Result<(), agaric_core::error::AppError> {
    let block_id = payload["block_id"].as_str().unwrap_or("");
    let key = payload["key"].as_str().unwrap_or("");
    let value_text = payload
        .get("value_text")
        .and_then(serde_json::Value::as_str);
    let value_num = payload.get("value_num").and_then(serde_json::Value::as_f64);
    let value_date = payload
        .get("value_date")
        .and_then(serde_json::Value::as_str);
    let value_ref = payload.get("value_ref").and_then(serde_json::Value::as_str);
    let value_bool = payload
        .get("value_bool")
        .and_then(serde_json::Value::as_bool)
        .map(i64::from);
    // A list (#6741), as the JSON array text `value_list` holds.
    let value_list = payload
        .get("value_list")
        .filter(|list| list.as_array().is_some_and(|items| !items.is_empty()))
        .map(ToString::to_string);

    // A `SetProperty` with NO value set is an explicit *clear*
    // (value = None) — the live projection represents a cleared
    // property as row-absent, never an all-NULL row. Inserting
    // the all-NULL row here would violate the `exactly_one_value`
    // CHECK (migration 0062, which requires exactly one value
    // column non-NULL) and abort startup with a (275) panic.
    // Replay it as a DELETE so the LWW order is preserved: a
    // clear removes any prior value for this (block_id, key).
    let value_count = i32::from(value_text.is_some())
        + i32::from(value_num.is_some())
        + i32::from(value_date.is_some())
        + i32::from(value_ref.is_some())
        + i32::from(value_bool.is_some())
        + i32::from(value_list.is_some());
    if value_count == 0 {
        replay_set_property_clear(conn, block_id, key).await?;
        return Ok(());
    }

    // #534: reserved keys (`todo_state` / `priority` / `due_date` /
    // `scheduled_date` / `space`) are column-backed on `blocks` and
    // are FORBIDDEN in `block_properties` by the migration-0088
    // CHECK constraint. Route the set to the dedicated `blocks` column
    // (the same reserved-key→column mapping the projection uses)
    // instead of inserting a (now-rejected) property row.
    //
    // #2043: this arm is INTENTIONALLY left inline, not routed
    // through `project_set_property_to_sql`. Recovery adds
    // FK-existence guards the projection LACKS — it skips the op if
    // the owning block is absent (purged / never reached this
    // device, below) and skips a dangling `space` ref (#605/#708) —
    // because recovery runs with `foreign_keys=ON` on every boot, so
    // a dangling write would trip FK 787 and PERMANENTLY wedge boot.
    // Dropping those guards to share the projection is unsafe.
    if let Some(col) = reserved_key_blocks_column(key) {
        // `space` is value_ref-typed; the date/text keys carry their
        // value in value_date / value_text respectively. Pick the
        // payload field that matches the column's storage.
        let col_value: Option<&str> = match key {
            "due_date" | "scheduled_date" => value_date,
            agaric_store::op::SPACE_PROPERTY_KEY => value_ref,
            _ => value_text,
        };
        replay_reserved_set_property(conn, block_id, key, col, col_value).await?;
        return Ok(());
    }

    // #4020: this `EXISTS` skip now also fires on a
    // LOCALLY-authored op whose target block is PEER-authored.
    // `recover_blocks_from_op_log` filters `is_replicated = 0`,
    // so peer-authored blocks are still absent from `blocks`
    // while this pass runs — the identical drop that forced the
    // attachment arms into their own post-reprojection pass
    // (#3268). It is safe HERE, and only here, because
    // `reproject_blocks_from_engine` runs next and
    // DELETE-then-reinserts `block_properties` (and
    // `block_tags`) per block straight from the engine, which
    // holds local and peer state alike — so anything this guard
    // skipped is rewritten from the authoritative source
    // moments later. `attachments` has no such downstream
    // repair (it is not Loro-modelled — `pool.rs` states this
    // for attachments and nothing stated it here), and THAT
    // asymmetry, not a difference in the guards, is the whole
    // reason only the attachment arms moved. Do not "fix" this
    // by moving the property/tag arms after the reprojection
    // too: they would then be overwritten by it and the local
    // op-log pass would stop contributing anything.
    //
    // Guard the two FK columns (block_id, value_ref → blocks(id)).
    // An op may reference a block that was purged or created on
    // another device and is absent from the local op_log, so
    // inserting blindly would trip FOREIGN KEY constraint failed
    // (787) and abort startup. Skip the row entirely if its owning
    // block is gone, or if a non-null value_ref dangles: under the
    // exactly-one-value invariant (migration 0062) value_ref is the
    // row's sole value, and its FK is ON DELETE CASCADE, so a dead
    // ref means the whole property is dead — nulling it would just
    // trade FK 787 for a CHECK violation on the now all-NULL row.
    // A list of refs keeps an item whose block is gone until the reprojection
    // that follows rewrites the row (#6741).
    sqlx::query(
        "INSERT OR REPLACE INTO block_properties \
     (block_id, key, value_text, value_num, value_date, value_ref, value_bool, value_list) \
     SELECT ?, ?, ?, ?, ?, ?, ?, ? \
     WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?) \
       AND (? IS NULL OR EXISTS (SELECT 1 FROM blocks WHERE id = ?))",
    )
    .bind(block_id)
    .bind(key)
    .bind(value_text)
    .bind(value_num)
    .bind(value_date)
    .bind(value_ref)
    .bind(value_bool)
    .bind(value_list)
    .bind(block_id)
    .bind(value_ref)
    .bind(value_ref)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`recover_derived_state_from_op_log`]'s per-op dispatch, in LWW replay
/// order.
async fn replay_derived_op(
    conn: &mut sqlx::SqliteConnection,
    op_type: &str,
    payload: &serde_json::Value,
) -> Result<(), agaric_core::error::AppError> {
    match op_type {
        "set_property" => replay_set_property_op(conn, payload).await?,
        "delete_property" => {
            let block_id = payload["block_id"].as_str().unwrap_or("");
            let key = payload["key"].as_str().unwrap_or("");

            // #2043: route through the shared projection
            // (`project_delete_property_to_sql`) instead of re-hand-rolling
            // the per-key fan-out. It is genuinely equivalent: reserved
            // keys clear the dedicated `blocks` column (single source of
            // truth); `space` clears `space_id` for the whole owning-page
            // group; non-reserved keys DELETE the `block_properties` row —
            // the same `reserved_key_blocks_column` / `is_reserved_property_key`
            // dispatch. This arm runs post-migration against the REAL
            // schema, and a clear-to-NULL / row DELETE cannot trip FK 787,
            // so there is no FK-guard concern (unlike `set_property` /
            // `add_tag`, which keep their guards inline). All branches are
            // idempotent (0-row UPDATE/DELETE no-ops).
            agaric_engine::loro::projection::project_delete_property_to_sql(
                &mut *conn, block_id, key,
            )
            .await?;
        }
        "add_tag" => {
            let block_id = payload["block_id"].as_str().unwrap_or("");
            let tag_id = payload["tag_id"].as_str().unwrap_or("");

            // Both columns are FKs to blocks(id): skip the tag if either
            // the tagged block or the tag block is absent (purged, or
            // never created in the local op_log) to avoid FK 787 panic.
            // #4020: as on the `set_property` arm above, that "absent"
            // set now includes PEER-authored blocks, which
            // `recover_blocks_from_op_log`'s `is_replicated = 0` filter
            // leaves out of `blocks` until the engine reprojection runs.
            // Safe for the same reason and only that reason:
            // `reproject_blocks_from_engine` DELETE-then-reinserts
            // `block_tags` per block from the engine right after this
            // pass. `attachments` is the exception with no downstream
            // repair — see the `set_property` arm for the full argument
            // and for why the fix must not be applied in reverse here.
            sqlx::query(
                "INSERT OR IGNORE INTO block_tags (block_id, tag_id) \
             SELECT ?, ? \
             WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?) \
               AND EXISTS (SELECT 1 FROM blocks WHERE id = ?)",
            )
            .bind(block_id)
            .bind(tag_id)
            .bind(block_id)
            .bind(tag_id)
            .execute(&mut *conn)
            .await?;
        }
        // #614: a later `remove_tag` must win over its earlier `add_tag`
        // (LWW replay order) — the exact analogue of the #374
        // `delete_attachment` arm below. Without this arm every tag the
        // user added and later removed resurrected after a recovery.
        "remove_tag" => {
            let block_id = payload["block_id"].as_str().unwrap_or("");
            let tag_id = payload["tag_id"].as_str().unwrap_or("");

            // #2894: route the `block_tags` delete through the shared
            // projection (`project_remove_tag_to_sql`) — the exact fn the
            // engine arm (`apply_remove_tag_via_loro`) and the SQL-only
            // fallback (`apply_remove_tag_sql_only`) both run — so the
            // `DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?`
            // shape lives in ONE place and cannot drift between the three
            // paths. This is the exact analogue of the already-converged
            // `delete_property` arm above (#2043): a keyed DELETE cannot
            // trip FK 787 (it removes a child row), is idempotent (0-row
            // no-op when the pair is absent), and reads only `block_id` /
            // `tag_id` straight from the payload — so unlike the `add_tag`
            // / `set_property` arms it needs NO recovery-only FK-existence
            // guard, and routing it through the projection is
            // byte-for-byte equivalent. The inherited-tag cleanup that the
            // command/sql_only wrappers run AFTER the projection
            // (`remove_inherited_tag`) is deliberately NOT invoked here:
            // this replay rebuilds only `block_tags`, exactly as the old
            // inline DELETE did (the `block_tag_inherited` view is
            // reconstructed by its own recompute path, not this loop).
            agaric_engine::loro::projection::project_remove_tag_to_sql(
                &mut *conn, block_id, tag_id,
            )
            .await?;
        }
        // #5387: the alias arms route through the forward projections, which
        // skip a page with no `blocks` row and keep an alias with the page
        // that claimed it first in this replay order.
        "add_page_alias" => {
            let page_id = payload["page_id"].as_str().unwrap_or("");
            let alias = payload["alias"].as_str().unwrap_or("");
            agaric_engine::loro::projection::project_add_page_alias_to_sql(
                &mut *conn, page_id, alias,
            )
            .await?;
        }
        "remove_page_alias" => {
            let page_id = payload["page_id"].as_str().unwrap_or("");
            let alias = payload["alias"].as_str().unwrap_or("");
            agaric_engine::loro::projection::project_remove_page_alias_to_sql(
                &mut *conn, page_id, alias,
            )
            .await?;
        }
        _ => {}
    }
    Ok(())
}

/// After migrations run, recover the dependent tables (`block_properties`,
/// `block_tags`) from `op_log` — but only when block-table
/// recovery actually fired (#616: `blocks_recovered_this_boot`, or the
/// persisted pending marker from a prior crashed attempt) AND the derived
/// tables are empty. Reserved-key properties (todo_state, priority,
/// due_date, scheduled_date, space) are replayed directly onto their
/// denormalised `blocks` columns (#534), not into `block_properties`.
///
/// #3268: this pass replays locally-authored STATE ops only. The ATTACHMENT
/// arms live in [`recover_attachments_from_op_log`], which the caller must run
/// AFTER [`reproject_blocks_from_engine`] — see that function for why the
/// ordering is load-bearing.
///
/// Returns `true` when the recovery gate opened, i.e. when the caller still owes
/// the attachment pass (which is what clears [`DERIVED_RECOVERY_PENDING_KEY`]).
/// This pass deliberately does NOT clear that marker: a crash between the two
/// passes must leave the retry signal armed.
pub(crate) async fn recover_derived_state_from_op_log(
    pool: &SqlitePool,
    blocks_recovered_this_boot: bool,
) -> Result<bool, agaric_core::error::AppError> {
    // #616: require a POSITIVE corruption signal before replaying anything.
    //
    // The old gate ("recover iff block_properties AND block_tags are both
    // empty", C9/#345) assumed the two tables never empty independently of
    // corruption. Post-0088 that premise is dead: reserved-key properties
    // (todo_state / priority / due_date / scheduled_date / space) live on
    // `blocks` columns and create NO `block_properties` rows, so a vault
    // using only TODO states/dates and no tags legitimately keeps both
    // counts at 0 forever — and the old gate re-ran the full O(op_count)
    // op-log replay (plus a scary warn) on EVERY boot.
    //
    // The positive signal is "block-table recovery fired": either this very
    // boot (`blocks_recovered_this_boot`, threaded from
    // `ensure_blocks_table_exists`) or a prior boot that crashed before this
    // replay completed (the durable `DERIVED_RECOVERY_PENDING_KEY` marker,
    // written in the recovery tx and cleared by the attachment pass that
    // follows the engine reprojection).
    let marker_pending: i64 =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(DERIVED_RECOVERY_PENDING_KEY)
            .fetch_one(pool)
            .await?;

    // #5420: before the op_log count, which reads the whole log: a healthy
    // boot owes neither replay.
    if !blocks_recovered_this_boot && marker_pending == 0 {
        return Ok(false);
    }

    // Guard: skip if op_log is empty or missing.
    //
    // R4 (#347): propagate probe errors with `?` rather than masking them
    // as `0` (which would wrongly skip recovery against an already-populated
    // DB, or silently swallow a transient query failure at boot).
    //
    // #3268: count exactly the population the two replays read, no more. This
    // guard must AGREE with the replay it gates — an unfiltered count sent a
    // vault whose op_log holds nothing either pass would act on into the full
    // replay, the call-site half of the same defect. The predicate here is the
    // UNION of [`STATE_REPLAYABLE`] (this pass) and [`ATTACHMENT_REPLAYABLE`]
    // (the pass that follows the engine reprojection), which is why it gates
    // both: `(is_replicated = 0 AND NOT attachment) OR attachment` reduces to
    // exactly the predicate below. See [`recover_attachments_from_op_log`] for
    // why the attachment ops are exempt from the provenance filter.
    //
    // This pass runs AFTER `sqlx::migrate!`, so migration 0099's
    // `is_replicated` column is always present here (unlike
    // `recover_blocks_from_op_log`, which runs before migrations and has to
    // probe for it) — which is what makes the compile-checked MACRO usable, and
    // this is the one place in this file where it is. `query_scalar!` resolves
    // `is_replicated` against the real schema at build time, so a migration that
    // renamed or dropped the column would fail the build here instead of at
    // boot on a damaged vault. Its sibling in `recover_blocks_from_op_log` has
    // to probe for that very column at runtime and can never have that; giving
    // up the one checkable site to avoid a `.sqlx` cache entry would be trading
    // the guarantee for nothing.
    let op_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE is_replicated = 0 \
            OR op_type IN ('add_attachment', 'delete_attachment', 'rename_attachment')"
    )
    .fetch_one(pool)
    .await?;

    // #3268 (review follow-up): "nothing to replay" must also RETIRE the
    // marker, not just skip. The filtered count reaches 0 on strictly MORE
    // vaults than the old unfiltered one — an op_log holding only replicated
    // non-attachment rows now counts as empty here — and a marker nothing
    // will ever clear re-trips this probe on every boot. The
    // `prop_count > 0 || tag_count > 0` branch below already retires it in the
    // same "there is nothing left for a retry to do" situation; these two must
    // agree.
    //
    // #4020: why this retire needs NO `ENGINE_REPROJECT_PENDING_KEY` check,
    // unlike the one at the end of [`recover_attachments_from_op_log`]. That
    // one is conditional because an incomplete engine reprojection means the
    // attachment arms' `EXISTS` guard DROPPED rows a later boot could still
    // restore — there is replayable work outstanding, so the marker must stay
    // armed. Here `op_count == 0` says the replayable set is empty for BOTH
    // passes (the count is the union of `STATE_REPLAYABLE` and
    // `ATTACHMENT_REPLAYABLE`), so no boot can ever restore anything through
    // this marker, whatever the engine reprojection does or does not finish.
    // Nor does retiring it strand that reprojection: `init_pools` gates the
    // engine pass on `engine_reproject_pending(..)` independently of this
    // marker, so the engine retry survives on its own signal.
    //
    // Outside a transaction on purpose: it is one idempotent DELETE with
    // nothing to be atomic WITH — this branch performs no replay — and the
    // replay tx below has not been opened yet. Losing it to a crash costs one
    // re-probe on the next boot, the same cost the marker already trades for.
    if op_count == 0 {
        if marker_pending > 0 {
            clear_derived_recovery_marker(pool).await?;
        }
        return Ok(false);
    }

    // Secondary duplicate-protection guard: only replay into EMPTY derived
    // tables — otherwise we would duplicate / clobber rows.
    //
    // R4 (#347): propagate probe errors with `?` rather than masking them
    // as `0` (which would wrongly trigger a full re-replay against an
    // already-populated DB).
    let prop_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_properties")
        .fetch_one(pool)
        .await?;

    let tag_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_tags")
        .fetch_one(pool)
        .await?;

    // C9 (#345) — the OR is intentional; a per-table gate is NOT safe here.
    // The corruption this recovery targets (a rebuild migration's
    // `DROP TABLE blocks` CASCADE) empties both tables *together*, so any
    // rows in EITHER table mean the DB is already populated and replaying
    // would duplicate.
    //
    // #3268 (the ordering fix): this returns `true`, so the ATTACHMENT pass
    // still runs — and it, not this branch, retires the marker. A populated
    // `block_properties` is exactly what a crash between the two passes leaves
    // behind, so clearing the marker here would strand the attachment replay
    // permanently. The attachment arms are idempotent against a populated
    // `attachments` (`INSERT OR IGNORE` + keyed DELETE/UPDATE in LWW order), so
    // running them here costs a re-read, never a duplicate.
    if prop_count > 0 || tag_count > 0 {
        return Ok(true);
    }

    tracing::warn!(
        "block recovery fired and derived tables are empty (op_log has {} replayable ops) — \
         recovering properties and tags (attachments follow the engine reprojection)",
        op_count
    );

    let mut tx = pool.begin().await?;

    // C8 (#345): replay derived-state ops in the same ascending
    // `(created_at, device_id, seq)` order as `recover_blocks_from_op_log`
    // (`created_at DESC` last-writer-wins semantics via ascending replay
    // with each later write overwriting an earlier one, `(device_id, seq)`
    // as the same-ms tiebreaker). See the rationale there — this is this
    // pass's own convention, not the canonical `(created_at, seq,
    // device_id)` order used elsewhere.
    //
    // #616: streamed in keyset-paginated chunks — see [`fetch_derived_replay_chunk`].
    //
    // #3268: `is_replicated = 0` — replay LOCALLY-AUTHORED ops. Migration 0099
    // makes that filter the isolation boundary that keeps replicated audit rows
    // "provably inert for state"; without it this pass replayed a PEER's
    // `set_property` / `add_tag` ops onto this device. The attachment ops are
    // excluded here entirely and handled by [`recover_attachments_from_op_log`]
    // after the engine reprojection.
    let mut cursor: Option<(i64, String, i64)> = None;
    loop {
        let chunk = fetch_derived_replay_chunk(&mut tx, STATE_REPLAYABLE, cursor.as_ref()).await?;
        if chunk.is_empty() {
            break;
        }

        for row in chunk {
            let op_type: String = row.try_get("op_type")?;
            let payload_str: String = row.try_get("payload")?;
            cursor = Some((
                row.try_get("created_at")?,
                row.try_get("device_id")?,
                row.try_get("seq")?,
            ));
            let payload: serde_json::Value =
                serde_json::from_str(&payload_str).map_err(agaric_core::error::AppError::Json)?;

            replay_derived_op(&mut tx, &op_type, &payload).await?;
        }
    }

    // #534: the denormalised reserved-key columns (`todo_state` / `priority`
    // / `due_date` / `scheduled_date` / `space_id`) are written directly in
    // the replay loop above — they are the single source of truth and no
    // longer have backing `block_properties` rows (migration-0088 forbids
    // them), so there is nothing to backfill from `block_properties` here.

    // #3268: the pending marker is NOT cleared here. It is retired by
    // [`recover_attachments_from_op_log`], the second half of this recovery,
    // so a crash between the two passes still leaves the retry signal armed.
    tx.commit().await?;
    Ok(true)
}

/// #616 (the marker's retire path): drop [`DERIVED_RECOVERY_PENDING_KEY`].
/// Standalone (not on the replay tx) for the "nothing left to replay" early
/// returns; the replay path uses the transaction-bound form inline.
async fn clear_derived_recovery_marker(
    pool: &SqlitePool,
) -> Result<(), agaric_core::error::AppError> {
    sqlx::query("DELETE FROM app_settings WHERE key = ?")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .execute(pool)
        .await?;
    Ok(())
}

/// #3268: the op-log rows [`recover_derived_state_from_op_log`] replays —
/// LOCALLY-AUTHORED state ops. The attachment op types are excluded because
/// they are replayed by [`recover_attachments_from_op_log`] in a later pass,
/// and replaying them twice in one boot would run them out of LWW order
/// relative to each other.
const STATE_REPLAYABLE: &str = "is_replicated = 0 \
     AND op_type NOT IN ('add_attachment', 'delete_attachment', 'rename_attachment')";

/// #3268: the op-log rows [`recover_attachments_from_op_log`] replays — every
/// attachment op, BOTH provenances (the `add_attachment` arm gates a replicated
/// op on blob possession instead; see that function).
const ATTACHMENT_REPLAYABLE: &str =
    "op_type IN ('add_attachment', 'delete_attachment', 'rename_attachment')";

/// One keyset-paginated chunk of the derived replay, in the same ascending
/// `(created_at, device_id, seq)` last-writer-wins order as
/// `recover_blocks_from_op_log` (see the rationale there).
///
/// #616: the replay streams in chunks instead of one unbounded `fetch_all` — at
/// the 100k-op target a whole-log buffer inside a write tx is a multi-second,
/// multi-MB boot stall. The row-value comparison
/// `(created_at, device_id, seq) > (?, ?, ?)` continues exactly where the
/// previous chunk ended under the same total order; the caller's surrounding tx
/// gives a stable snapshot, so the iteration is consistent.
///
/// #374: `created_at` is selected so the `add_attachment` arm can restore
/// `attachments.created_at` (a NOT NULL column) from the originating op's
/// timestamp — the same value the live `apply_add_attachment_tx` writes.
///
/// Shared by both passes so the paginated and first-chunk forms — and the two
/// passes' column lists — cannot drift apart.
async fn fetch_derived_replay_chunk(
    conn: &mut sqlx::SqliteConnection,
    predicate: &'static str,
    cursor: Option<&(i64, String, i64)>,
) -> Result<Vec<sqlx::sqlite::SqliteRow>, agaric_core::error::AppError> {
    const DERIVED_REPLAY_CHUNK: i64 = 500;
    let rows = match cursor {
        None => {
            // dynamic-sql: the SELECT list and ORDER BY are fixed; the only
            // interpolation is `predicate`, an internal `&'static str` that is
            // one of the two `*_REPLAYABLE` constants above. The macro forms
            // cannot express that sharing.
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT op_type, payload, created_at, device_id, seq, is_replicated \
                 FROM op_log WHERE {predicate} \
                 ORDER BY created_at, device_id, seq LIMIT ?"
            )))
            .bind(DERIVED_REPLAY_CHUNK)
            .fetch_all(&mut *conn)
            .await?
        }
        Some((ca, dev, seq)) => {
            // dynamic-sql: see the first-chunk query above — same fixed shape,
            // same caller-supplied internal predicate, plus the keyset
            // continuation. All values are bound.
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT op_type, payload, created_at, device_id, seq, is_replicated \
                 FROM op_log WHERE {predicate} \
                   AND (created_at, device_id, seq) > (?, ?, ?) \
                 ORDER BY created_at, device_id, seq LIMIT ?"
            )))
            .bind(ca)
            .bind(dev)
            .bind(seq)
            .bind(DERIVED_REPLAY_CHUNK)
            .fetch_all(&mut *conn)
            .await?
        }
    };
    Ok(rows)
}

/// [`recover_attachments_from_op_log`]'s `add_attachment` arm.
async fn replay_add_attachment(
    conn: &mut sqlx::SqliteConnection,
    row: &sqlx::sqlite::SqliteRow,
    payload: &serde_json::Value,
) -> Result<(), agaric_core::error::AppError> {
    let attachment_id = payload["attachment_id"].as_str().unwrap_or("");
    let block_id = payload["block_id"].as_str().unwrap_or("");
    let mime_type = payload["mime_type"].as_str().unwrap_or("");
    // #3029 (SECURITY): the filename comes from a peer's op —
    // sanitize before it lands in `attachments.filename` so a
    // hostile `../../evil.sh` can never be replayed into a
    // traversal-shaped name. Sanitize (never reject): a reject
    // here would wedge the entire recovery replay on one op.
    let raw_filename = payload["filename"].as_str().unwrap_or("");
    let filename = sanitize_attachment_filename(raw_filename);
    if filename != raw_filename {
        tracing::warn!(
            attachment_id,
            original = raw_filename,
            sanitized = %filename,
            "sanitized traversal-unsafe peer attachment filename on recovery replay (add_attachment)"
        );
    }
    let size_bytes = payload["size_bytes"].as_i64().unwrap_or(0);
    // #3370 (SECURITY): same argument as the filename above, but
    // for a value that actually reaches the filesystem. Parse the
    // peer's `fs_path` into the confined canonical form; a value
    // that cannot be made safe becomes this device's own
    // `attachments/<attachment_id>` path. Coerce, never reject —
    // rejecting would wedge the recovery replay.
    let raw_fs_path = payload["fs_path"].as_str().unwrap_or("");
    let fs_path = agaric_core::attachment_path::AttachmentFsPath::coerce_from_peer(
        raw_fs_path,
        attachment_id,
    );
    let fs_path = fs_path.as_str();
    if fs_path != raw_fs_path {
        tracing::warn!(
            attachment_id,
            original = raw_fs_path,
            canonical = fs_path,
            "rewrote unsafe or non-canonical peer attachment fs_path on recovery replay (add_attachment)"
        );
    }
    let created_at: i64 = row.try_get("created_at")?;

    // #3268: a REPLICATED `add_attachment` is restored only when
    // this device actually holds the bytes it names. The
    // `attachment_blobs` row is written by
    // `register_received_blob` after a hash-verified receive
    // (agaric-sync/src/sync_files.rs) and keyed by the canonical
    // `on_disk_path` — the same value the received file was
    // written to and the same value the op's coerced `fs_path`
    // resolves to. `attachment_blobs` has no FK to `blocks`, so
    // it survived the `DROP TABLE blocks` cascade that destroyed
    // the `attachments` row this op describes.
    //
    // Present ⇒ the row was a legitimate, locally-held peer
    // attachment and dropping it would orphan real bytes forever.
    // Absent ⇒ the op names a file this device never received,
    // so materialising a row for it would invent the foreign
    // metadata #3268 is about. Locally-authored ops are never
    // gated on this: their blob row may not exist yet (a
    // pre-0094 vault, or before the boot-time blob backfill has
    // run), and their provenance is not in question.
    //
    // Known conservative case, and it errs the safe way. #1993
    // dedup (`maybe_link_local_blob`) can repoint an
    // `attachments` row at ANOTHER blob's canonical file, after
    // which the originating op's own `fs_path` is no longer a
    // registered `on_disk_path` and this gate declines — even
    // though byte-identical content is present under the other
    // path. Declining costs one unrestored metadata row on the
    // disaster path; the opposite error would be inventing the
    // foreign row #3268 was filed about. The tighter key would
    // be `content_hash`, which `attachment_blobs` is actually
    // keyed by — but `AddAttachmentPayload`
    // (agaric-store/src/op.rs) does not carry it, so the op
    // cannot name its own blob and `fs_path` is the only link
    // the wire format gives us.
    let is_replicated: i64 = row.try_get("is_replicated")?;
    if is_replicated != 0 {
        // The compile-checked macro: this pass runs AFTER
        // `sqlx::migrate!`, so `attachment_blobs` (0094) is
        // always present, and its shape is the guarantee the
        // gate rests on.
        let blob_held: i64 = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM attachment_blobs WHERE on_disk_path = ?",
            fs_path
        )
        .fetch_one(&mut *conn)
        .await?;
        if blob_held == 0 {
            tracing::warn!(
                attachment_id,
                fs_path,
                "skipped a replicated add_attachment on recovery replay: this \
                 device holds no blob for its fs_path, so the row would describe \
                 bytes that are not here (#3268)"
            );
            return Ok(());
        }
    }

    // Guard the `block_id` FK (→ blocks(id)): an attachment whose
    // owning block was purged (or never reached this device) must
    // stay deleted — restoring it would trip FK 787 and abort
    // startup. `INSERT OR IGNORE` makes a duplicate `add_attachment`
    // (same id) a no-op and keeps recovery idempotent across boots.
    //
    // #3268: this is why the pass runs after the engine
    // reprojection. `blocks` must already be COMPLETE here —
    // peer-authored rows included — or this guard reads "the
    // block is gone" for a block that is merely not restored
    // YET, and drops metadata nothing downstream can rebuild.
    // The guard is correct; only its position was not.
    sqlx::query(
        "INSERT OR IGNORE INTO attachments \
     (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
     SELECT ?, ?, ?, ?, ?, ?, ? \
     WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)",
    )
    .bind(attachment_id)
    .bind(block_id)
    .bind(mime_type)
    .bind(filename)
    .bind(size_bytes)
    .bind(fs_path)
    .bind(created_at)
    .bind(block_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`recover_attachments_from_op_log`]'s per-op dispatch, in LWW replay order.
async fn replay_attachment_op(
    conn: &mut sqlx::SqliteConnection,
    row: &sqlx::sqlite::SqliteRow,
    op_type: &str,
    payload: &serde_json::Value,
) -> Result<(), agaric_core::error::AppError> {
    match op_type {
        // #374: `attachments` is the one AUTHORITATIVE child of `blocks`
        // (its rows are the source of truth for fs_path / mime_type /
        // filename / size_bytes — NOT a derived cache). Migration 0061
        // gave `attachments.block_id` an `ON DELETE CASCADE` to
        // `blocks(id)`, so the `DROP TABLE blocks` in the 0073/0080
        // rebuilds cascade-deleted every attachment row under
        // `foreign_keys=ON`, silently destroying that metadata and
        // orphaning the on-disk files. The op-log `add_attachment`
        // payload carries every column the row needs, so replay it here
        // to restore the table (this pass runs on the same corruption
        // signal as the property/tag pass, one step later — see the
        // function docs).
        "add_attachment" => replay_add_attachment(conn, row, payload).await?,
        // #374: a later `delete_attachment` must win over its earlier
        // `add_attachment` (LWW replay order), so drop any row this op
        // removed — otherwise recovery would resurrect a deleted file.
        "delete_attachment" => {
            let attachment_id = payload["attachment_id"].as_str().unwrap_or("");

            sqlx::query("DELETE FROM attachments WHERE id = ?")
                .bind(attachment_id)
                .execute(&mut *conn)
                .await?;
        }
        // #651: replay `rename_attachment` so a recovered attachment
        // keeps its post-rename filename instead of reverting to the
        // `add_attachment` original. LWW replay order means the last
        // rename wins, mirroring the live `apply_rename_attachment_tx`.
        // No-op if the row was never restored (owning block purged —
        // the add_attachment arm above skipped it).
        "rename_attachment" => {
            let attachment_id = payload["attachment_id"].as_str().unwrap_or("");
            let raw_new_filename = payload["new_filename"].as_str().unwrap_or("");

            // Preserve the existing empty-skip (an empty rename is a
            // no-op), but #3029: sanitize any non-empty peer filename
            // before store so a hostile rename can't replay a
            // traversal-shaped name onto the attachment.
            if !raw_new_filename.is_empty() {
                let new_filename = sanitize_attachment_filename(raw_new_filename);
                if new_filename != raw_new_filename {
                    tracing::warn!(
                        attachment_id,
                        original = raw_new_filename,
                        sanitized = %new_filename,
                        "sanitized traversal-unsafe peer attachment filename on recovery replay (rename_attachment)"
                    );
                }
                sqlx::query("UPDATE attachments SET filename = ? WHERE id = ?")
                    .bind(new_filename)
                    .bind(attachment_id)
                    .execute(&mut *conn)
                    .await?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// #5608: every attachment id an engine snapshot holds under a block of its
/// tree, live or tombstoned — the ids [`reproject_blocks_from_engine`]
/// projects. A space whose snapshot does not decode contributes none, so its
/// rows still come from the op log.
async fn engine_held_attachment_ids(
    pool: &SqlitePool,
) -> Result<std::collections::HashSet<String>, agaric_core::error::AppError> {
    let mut held = std::collections::HashSet::new();
    for (_, bytes) in load_engine_snapshots(pool).await? {
        let mut engine = agaric_engine::loro::engine::LoroEngine::new();
        if engine.import(&bytes).is_err() {
            continue;
        }
        for block_id in engine.live_blocks_preorder() {
            if let Ok(Some(entries)) = engine.read_attachments(block_id.as_str()) {
                held.extend(entries.into_iter().map(|e| e.attachment_id));
            }
        }
    }
    Ok(held)
}

/// The second half of the derived recovery: replay the `attachments` ops of
/// the ids no engine holds (#5608). The engine is the merge truth for the
/// rest, and [`reproject_blocks_from_engine`] has already projected them.
///
/// **Run this AFTER [`reproject_blocks_from_engine`]** — the caller
/// ([`crate::db::pool::init_pools`] / [`crate::db::init_pool`]) does, and the
/// ordering is the whole point of this function existing separately.
///
/// #3268: every arm here writes through `attachments.block_id REFERENCES
/// blocks(id)`, so the `add_attachment` arm has to guard on the owning block
/// existing (an FK 787 abort at boot is worse than a missing row). But `blocks`
/// is rebuilt in TWO stages: [`recover_blocks_from_op_log`] replays only
/// DEVICE-LOCAL ops (0099's isolation boundary — a peer-authored block's
/// `create_block` is an inert `is_replicated = 1` audit row), and
/// [`reproject_blocks_from_engine`] is the pass that restores everything
/// peer-authored, from the Loro snapshots. Replaying the attachment arms in the
/// first stage's transaction therefore drops EVERY attachment on a
/// peer-authored block — the peer's own and this device's alike — because the
/// owning block does not exist yet. For an id no engine holds that loss is
/// permanent: `reproject_blocks_from_engine` cannot repair it, the bytes stay
/// orphaned on disk, and the pending marker would have been cleared in the
/// same transaction, so no later boot retries.
///
/// The provenance rules, unchanged from the single-pass version:
///
/// * The ids replayed here are the ones no engine holds: rows written before
///   #5608 whose backfill never reached a snapshot, or blocks outside every
///   doc. A wrong row among them is corrected by nothing downstream, and a
///   dropped one is rebuilt by nothing.
/// * `attachments.block_id ... ON DELETE CASCADE` (0081) with `foreign_keys=ON`
///   means the `DROP TABLE blocks` that triggers this recovery deletes EVERY
///   attachment row, including peer-authored ones this device legitimately
///   received via snapshot restore (agaric-sync/src/snapshot/restore.rs).
///   `attachment_blobs` carries no FK (0094), so the BYTES survive on disk. A
///   blanket `is_replicated = 0` filter would orphan them permanently.
/// * So the discriminator is POSSESSION, not authorship: a replicated
///   `add_attachment` is replayed iff this device's content-addressed blob store
///   still holds the file it names. Replicated `delete_attachment` /
///   `rename_attachment` replay unconditionally: they are keyed, idempotent,
///   and in LWW order they are what stops a restored peer row from resurrecting
///   an attachment the peer removed or reverting one it renamed.
///
/// Every arm is idempotent (`INSERT OR IGNORE`, keyed DELETE/UPDATE), so a
/// re-run against an already-populated `attachments` re-reads and changes
/// nothing — which is what lets the gate be "the recovery fired" alone.
pub(crate) async fn recover_attachments_from_op_log(
    pool: &SqlitePool,
) -> Result<(), agaric_core::error::AppError> {
    let engine_held = engine_held_attachment_ids(pool).await?;
    let mut tx = pool.begin().await?;

    let mut cursor: Option<(i64, String, i64)> = None;
    loop {
        let chunk =
            fetch_derived_replay_chunk(&mut tx, ATTACHMENT_REPLAYABLE, cursor.as_ref()).await?;
        if chunk.is_empty() {
            break;
        }

        for row in chunk {
            let op_type: String = row.try_get("op_type")?;
            let payload_str: String = row.try_get("payload")?;
            cursor = Some((
                row.try_get("created_at")?,
                row.try_get("device_id")?,
                row.try_get("seq")?,
            ));
            let payload: serde_json::Value =
                serde_json::from_str(&payload_str).map_err(agaric_core::error::AppError::Json)?;
            if payload["attachment_id"]
                .as_str()
                .is_some_and(|id| engine_held.contains(id))
            {
                continue;
            }

            replay_attachment_op(&mut tx, &row, &op_type, &payload).await?;
        }
    }

    // #616 / #3268: retire the pending marker only now — this is the LAST pass
    // of the recovery, so a crash anywhere before this commit leaves the whole
    // sequence armed for the next boot's retry.
    //
    // ...unless the engine reprojection is still incomplete. `attachments` rows
    // whose owning block lives in a space whose snapshot failed to decode are
    // still un-restorable this boot (the `EXISTS` guard drops them), and
    // `ENGINE_REPROJECT_PENDING_KEY` is precisely the "some blocks are still
    // missing" signal. Clearing the marker while it is armed would be the same
    // premature retirement this split exists to fix, one layer out. Keeping both
    // markers costs one idempotent re-replay per boot — the trade
    // `ENGINE_REPROJECT_PENDING_KEY` already documents for itself — until the
    // reprojection lands fully, at which point the next boot retires both.
    let engine_retry_pending: i64 =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(ENGINE_REPROJECT_PENDING_KEY)
            .fetch_one(&mut *tx)
            .await?;
    if engine_retry_pending == 0 {
        // dynamic-sql: a fixed literal with a bound key — no interpolation and
        // no runtime-assembled fragment. Runtime rather than `query!` only
        // because it shares this file's pre-migration era, where the macro's
        // compile-time schema check cannot be relied on.
        sqlx::query("DELETE FROM app_settings WHERE key = ?")
            .bind(DERIVED_RECOVERY_PENDING_KEY)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;
    Ok(())
}
