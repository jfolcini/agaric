//! Scratch stand-in: main has one document per space and nothing else.
use agaric_core::error::AppError;
pub struct Joined {
    pub blocks: usize,
    pub written_over: usize,
}
#[must_use]
pub fn one_doc() -> bool {
    false
}
pub fn set_one_doc(_: bool) {}
pub fn join(
    _: &super::registry::LoroEngineRegistry,
    _: &str,
    _: u64,
) -> Result<(super::engine::LoroEngine, Joined), AppError> {
    unreachable!("main does not convert")
}
