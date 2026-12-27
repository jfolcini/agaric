// Bench helpers cast small loop indices between usize/i64 freely.
#![allow(clippy::cast_possible_wrap)]
#![allow(clippy::cast_precision_loss)]

//! What one import costs a pull at `TOTAL_BLOCKS` blocks, in SQL and in the
//! document.
//!
//! - `edit`: another device's edit of one block.
//! - `purge`: another device's purge of a page of `PAGE_BLOCKS` blocks.
//!
//! Measurement only: each case prints `sync_import_bench: <case> @ 100K = …`
//! and has no budget.

use std::cell::Cell;
use std::time::{Duration, Instant};

use agaric_engine::loro::doc_key::DocKey;
use agaric_engine::loro::engine::LoroEngine;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_lib::db::init_pool;
use agaric_sync::sync_protocol::loro_sync::{ApplyOutcome, apply_remote};
use agaric_sync::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
use criterion::{Criterion, criterion_group};
use sqlx::SqlitePool;
use tempfile::TempDir;
use tokio::runtime::Runtime;

const SPACE: &str = "01SYNCIMPORTBENCHSPACE0000";
const TOTAL_BLOCKS: usize = 100_000;
const PAGE_BLOCKS: usize = 1_000;
const PAGES: usize = TOTAL_BLOCKS / PAGE_BLOCKS;
const DEVICE_A: &str = "sync-import-bench-device-a";
const DEVICE_B: &str = "sync-import-bench-device-b";

/// Page `p` or its `c`-th block; `c = 0` is the page itself.
fn block_id(p: usize, c: usize) -> String {
    format!("01SIB{p:03}{c:04}00000000000000")
}

/// A's document: the space, and every page and block in it.
fn seeded() -> LoroEngine {
    let mut a = LoroEngine::with_peer_id(DEVICE_A).expect("engine");
    a.apply_create_block(SPACE, "page", "space", None, 0)
        .expect("create space");
    a.apply_set_property(SPACE, "is_space", Some("true"))
        .expect("mark space");
    for p in 0..PAGES {
        let page = block_id(p, 0);
        a.apply_create_block(&page, "page", &format!("Page {p}"), None, p as i64)
            .expect("create page");
        a.place_in_space(&page, SPACE, 0).expect("place page");
        for c in 1..PAGE_BLOCKS {
            a.apply_create_block(&block_id(p, c), "content", "x", Some(&page), c as i64)
                .expect("create block");
        }
    }
    a
}

/// Import into B what A wrote since `from_vv`, and return how long it took.
async fn import(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    a: &LoroEngine,
    from_vv: Vec<u8>,
) -> Duration {
    let message = LoroSyncMessage::Update {
        protocol_version: LORO_SYNC_PROTOCOL_VERSION,
        space_id: DocKey::vault(),
        bytes: a.export_update_since(&from_vv).expect("export"),
        from_vv,
    };
    let start = Instant::now();
    let outcome = apply_remote(pool, registry, DEVICE_B, message)
        .await
        .expect("apply_remote");
    let elapsed = start.elapsed();
    assert!(
        matches!(outcome, ApplyOutcome::Imported { .. }),
        "the update imports, got {outcome:?}"
    );
    elapsed
}

async fn count_blocks(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id LIKE '01SIB%'")
        .fetch_one(pool)
        .await
        .unwrap()
}

fn bench_sync_import(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt
        .block_on(init_pool(&dir.path().join("sync_import.db")))
        .unwrap();
    let registry = LoroEngineRegistry::new();
    let mut a = seeded();
    let empty = LoroEngine::with_peer_id(DEVICE_B)
        .expect("engine")
        .version_vector();
    let first = rt.block_on(import(&pool, &registry, &a, empty));
    assert_eq!(rt.block_on(count_blocks(&pool)), TOTAL_BLOCKS as i64);
    println!(
        "sync_import_bench: first sync @ 100K = {:.0} ms",
        first.as_secs_f64() * 1000.0
    );

    let mut group = c.benchmark_group("sync_import_bench");
    group.sample_size(10);
    group.warm_up_time(Duration::from_millis(1));
    group.measurement_time(Duration::from_secs(5));
    let report = |case: &str, total: &Cell<Duration>, ran: &Cell<u64>| {
        if ran.get() > 0 {
            let mean_ms = total.get().as_secs_f64() * 1000.0 / ran.get() as f64;
            println!("sync_import_bench: {case} @ 100K = {mean_ms:.2} ms (no budget)");
        }
    };

    let (total, ran) = (Cell::new(Duration::ZERO), Cell::new(0));
    group.bench_function("edit", |b| {
        b.iter_custom(|iters| {
            let mut elapsed = Duration::ZERO;
            for _ in 0..iters {
                let from_vv = a.version_vector();
                ran.set(ran.get() + 1);
                let block = block_id(PAGES - 1, 1);
                a.apply_edit_via_diff_splice(&block, &format!("x {}", ran.get()))
                    .expect("edit");
                elapsed += rt.block_on(import(&pool, &registry, &a, from_vv));
            }
            total.set(total.get() + elapsed);
            elapsed
        });
    });
    report("edit", &total, &ran);

    let (total, ran) = (Cell::new(Duration::ZERO), Cell::new(0));
    group.bench_function("purge", |b| {
        b.iter_custom(|iters| {
            let mut elapsed = Duration::ZERO;
            for _ in 0..iters {
                let from_vv = a.version_vector();
                let page = block_id(PAGES, usize::try_from(ran.get()).unwrap());
                a.apply_create_block(&page, "page", "Gone", None, 0)
                    .expect("create page");
                a.place_in_space(&page, SPACE, 0).expect("place page");
                for c in 1..PAGE_BLOCKS {
                    let block = format!("{}{c:04}", page.get(..22).unwrap());
                    a.apply_create_block(&block, "content", "x", Some(&page), c as i64)
                        .expect("create block");
                }
                rt.block_on(import(&pool, &registry, &a, from_vv));
                let from_vv = a.version_vector();
                a.apply_purge_block(&page).expect("purge");
                elapsed += rt.block_on(import(&pool, &registry, &a, from_vv));
                ran.set(ran.get() + 1);
            }
            total.set(total.get() + elapsed);
            elapsed
        });
    });
    report("purge", &total, &ran);
    group.finish();
    assert_eq!(rt.block_on(count_blocks(&pool)), TOTAL_BLOCKS as i64);
}

criterion_group!(benches, bench_sync_import);
