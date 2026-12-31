//! Count of the ops the engine could not take.
//!
//! An op on a block the engine lacks and a create or move under a parent it
//! lacks go to SQL alone. No local command leaves a block out of the engine,
//! so in production each one is a gap: what it wrote does not sync, but for the
//! text of an edit ([`crate::draft::keep_until_block_arrives`]). SQL stands,
//! Settings › App health shows the count, and the integrity check names the
//! block. It is a warning and not an
//! error, since refusing the op would lose what the user typed.

use std::sync::atomic::{AtomicU64, Ordering};

/// Never reset, which keeps test assertions robust under nextest parallelism.
static SQL_ONLY_FALLBACK_COUNT: AtomicU64 = AtomicU64::new(0);

/// Record that `op` reached SQL and not the engine.
///
/// The event keeps its module path as target: the default log filter is
/// `agaric=info`, which a custom target outside `agaric*` would not pass.
pub fn record(op: &'static str) {
    SQL_ONLY_FALLBACK_COUNT.fetch_add(1, Ordering::Relaxed);
    tracing::warn!(
        op,
        "materializer: SQL stands for this block with no engine mirror"
    );
}

/// Current process-global SQL-only fallback count. Monotonic.
pub fn count() -> u64 {
    SQL_ONLY_FALLBACK_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_increments_count_monotonically() {
        let before = count();
        record("test_op");
        // `>`: other tests may record concurrently.
        assert!(count() > before);
    }
}
