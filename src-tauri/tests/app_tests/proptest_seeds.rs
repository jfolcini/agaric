//! Every proptest seed file replays: proptest reads a seed only from the path
//! its `SourceParallel` default derives from the test's source file, so a seed
//! left behind when a test moves or goes is silently never read.

use std::path::{Path, PathBuf};

const SEEDS_DIR: &str = "proptest-regressions";

/// The seed file proptest 1.x derives for `source`: below the nearest
/// ancestor holding `lib.rs` or `main.rs`, mirrored into a `SEEDS_DIR`
/// beside that ancestor.
fn seed_file_of(source: &Path) -> Option<PathBuf> {
    let root = source
        .ancestors()
        .skip(1)
        .find(|dir| dir.join("lib.rs").is_file() || dir.join("main.rs").is_file())?;
    let below = source.strip_prefix(root).ok()?;
    Some(
        root.parent()?
            .join(SEEDS_DIR)
            .join(below)
            .with_extension("txt"),
    )
}

/// The seed files under `dir`, skipping build output and dot directories.
fn seed_files(dir: &Path, in_seeds: bool, found: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("read {}: {e}", dir.display()));
    for entry in entries {
        let path = entry
            .unwrap_or_else(|e| panic!("read {}: {e}", dir.display()))
            .path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        if path.is_dir() {
            if name != "target" && !name.starts_with('.') {
                seed_files(&path, in_seeds || name == SEEDS_DIR, found);
            }
        } else if in_seeds {
            found.push(path);
        }
    }
}

/// The source holding a proptest whose seeds `seed` would be, if any: a
/// sibling directory of the seed directory, at the seed's path.
fn source_of(seed: &Path) -> Option<PathBuf> {
    let seeds_root = seed
        .ancestors()
        .find(|dir| dir.file_name().is_some_and(|name| name == SEEDS_DIR))?;
    let below = seed.strip_prefix(seeds_root).ok()?.with_extension("rs");
    let crate_dir = seeds_root.parent()?;
    std::fs::read_dir(crate_dir)
        .ok()?
        .filter_map(|entry| Some(entry.ok()?.path().join(&below)))
        .find(|source| {
            seed_file_of(source).as_deref() == Some(seed)
                && std::fs::read_to_string(source).is_ok_and(|text| text.contains("proptest"))
        })
}

#[test]
fn every_proptest_seed_file_belongs_to_a_proptest_source() {
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the tests package sits in the workspace");
    let mut seeds = Vec::new();
    seed_files(workspace, false, &mut seeds);
    assert!(
        !seeds.is_empty(),
        "no seed file under {}: the scan looked in the wrong place",
        workspace.display()
    );
    let mut orphans: Vec<String> = seeds
        .iter()
        .filter(|seed| source_of(seed).is_none())
        .map(|seed| {
            seed.strip_prefix(workspace)
                .unwrap_or(seed)
                .display()
                .to_string()
        })
        .collect();
    orphans.sort();
    assert_eq!(
        orphans,
        Vec::<String>::new(),
        "proptest never reads these: move each beside its test's source path, or delete it"
    );
}
