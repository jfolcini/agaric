//! Random filters over random vaults, against a reference answer (#7855).
//!
//! Example tests check the filters someone thought of. These build a small
//! vault ([`model`]), draw filters over every primitive an advanced query
//! takes ([`generate`]), and hold the engine to a plain evaluator over the
//! same rows ([`evaluate`]).
//!
//! **Adding a primitive:** `Vault::matches_leaf` stops compiling until it says
//! what the primitive means; write that from `docs/architecture/filters.md`.
//! Then add it to `generate::primitive`, or
//! `every_allowed_primitive_is_generated` fails. A primitive that reads
//! something the vault lacks adds it to `model::Row`.
//!
//! **Adding a sort:** the same with `Vault::sort_value` and
//! `generate::SORT_COLUMNS`. **A group key or a summary:** `Vault::labels` or
//! `Vault::number`, and `generate::group_key` or `generate::summaries`.
//!
//! A day asked of a datetime key, and the day a group of creations or edits is
//! of, is the device's day. On a machine in UTC that
//! is the stored day: `TZ=Pacific/Chatham`, which CI sets, tells them apart.

mod evaluate;
mod fixture;
mod generate;
mod model;

use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::future::Future;

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::{Config, RngAlgorithm, TestCaseError, TestRng, TestRunner};
use sqlx::SqlitePool;

use super::*;
use crate::filters::primitive::{FilterPrimitive, Projection as _};
use crate::test_support::Part;
use model::Vault;

/// How many vaults each property is tried on, and filters on each: a vault
/// costs a database, a filter one query.
const VAULTS: u32 = 20;
const FILTERS: usize = 30;

/// A summary the engine computed, beside the reference's: equal but for the
/// order the numbers were added in.
fn assert_summaries(
    got: &[AggregateResult],
    expected: &[Option<f64>],
    specs: &[AggregateSpec],
) -> Result<(), TestCaseError> {
    prop_assert_eq!(got.len(), expected.len());
    for (got, expected) in got.iter().zip(expected) {
        #[allow(clippy::cast_precision_loss, reason = "a vault has few rows")]
        let got = got.count.map(|n| n as f64).or(got.value);
        let near = match (got, expected) {
            (Some(got), Some(expected)) => (got - expected).abs() < 1e-9,
            (got, expected) => got == *expected,
        };
        prop_assert!(near, "{:?} is not {:?} in {:?}", got, expected, specs);
    }
    Ok(())
}

/// Try `law` on the part's share of random vaults, each with random `input`.
/// The seed is fixed, so a run answers for the change it is on;
/// `QUERY_TEST_VAULTS=2000` tries that many vaults from a new seed.
fn for_vaults<S, F>(part: Part, input: S, law: impl Fn(Vault, SqlitePool, S::Value) -> F)
where
    S: Strategy,
    F: Future<Output = Result<(), TestCaseError>>,
{
    let more = std::env::var("QUERY_TEST_VAULTS").ok();
    let config = Config {
        cases: part.share(more.as_ref().map_or(VAULTS, |n| n.parse().unwrap())),
        failure_persistence: None,
        // Under the 60 s a test may run.
        max_shrink_time: 20_000,
        max_shrink_iters: u32::MAX,
        ..Config::default()
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let mut runner = if more.is_some() {
        TestRunner::new(config)
    } else {
        let seed = [u8::try_from(part.number).unwrap(); 32];
        TestRunner::new_with_rng(config, TestRng::from_seed(RngAlgorithm::ChaCha, &seed))
    };
    let outcome = runner.run(&(input, generate::vault()), |(input, vault)| {
        runtime.block_on(async {
            let (pool, _dir) = crate::test_support::test_pool().await;
            vault.write(&pool).await;
            law(vault, pool, input).await
        })
    });
    if let Err(failure) = outcome {
        panic!("{failure}");
    }
}

fn filters() -> impl Strategy<Value = Vec<FilterExpr>> {
    prop::collection::vec(generate::filter(), FILTERS)
}

fn request(filter: FilterExpr) -> AdvancedQueryRequest {
    AdvancedQueryRequest {
        space_id: model::SPACES[0].to_owned(),
        filter,
        sort: Vec::new(),
        cursor: None,
        limit: None,
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    }
}

/// The ids the engine returns for `filter`, in one page.
async fn engine_ids(pool: &SqlitePool, filter: &FilterExpr) -> BTreeSet<String> {
    let response = compile_and_run(pool, request(filter.clone()))
        .await
        .unwrap();
    assert!(!response.has_more, "a vault fits one page");
    response
        .rows
        .iter()
        .map(|row| row.block.id.as_str().to_owned())
        .collect()
}

fn a_random_filter_returns_what_the_reference_says(part: Part) {
    for_vaults(part, filters(), |vault, pool, filters| async move {
        for filter in filters {
            let expected: BTreeSet<String> =
                vault.answer(&filter).into_iter().map(model::id).collect();
            prop_assert_eq!(engine_ids(&pool, &filter).await, expected, "{:?}", filter);
        }
        Ok(())
    });
}
crate::in_parts! {
    a_random_filter_returns_what_the_reference_says:
        part_0 part_1
}

/// The evaluator's `match` makes a new primitive compile only once it has a
/// meaning; this makes it be drawn too.
#[test]
fn every_allowed_primitive_is_generated() {
    let mut drawn = BTreeSet::new();
    let mut runner = TestRunner::deterministic();
    for _ in 0..2000 {
        let filter = generate::filter().new_tree(&mut runner).unwrap().current();
        note_primitives(&filter, &mut drawn);
    }
    let mut allowed: BTreeSet<&str> = QueryProjection::allowed_keys().iter().copied().collect();
    allowed.insert("tag-or-ref");
    assert_eq!(
        drawn, allowed,
        "draw the new primitive in generate::primitive"
    );
}

/// The primitive's key, but `Tag` and `TagOrRef` share one.
fn name(primitive: &FilterPrimitive) -> &'static str {
    match primitive {
        FilterPrimitive::TagOrRef { .. } => "tag-or-ref",
        other => other.allowed_key(),
    }
}

fn note_primitives(filter: &FilterExpr, drawn: &mut BTreeSet<&'static str>) {
    match filter {
        FilterExpr::Leaf { primitive } => {
            drawn.insert(name(primitive));
            if let Some(matcher) = primitive.matcher() {
                note_primitives(matcher, drawn);
            }
        }
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            for child in children {
                note_primitives(child, drawn);
            }
        }
        FilterExpr::Not { child } => note_primitives(child, drawn),
    }
}

/// The pages of an answer, joined, and the count its first page gives.
async fn engine_pages(
    pool: &SqlitePool,
    request: &AdvancedQueryRequest,
) -> (Vec<String>, Option<i64>) {
    let mut request = request.clone();
    let mut ids = Vec::new();
    let mut total = None;
    loop {
        let response = compile_and_run(pool, request.clone()).await.unwrap();
        if request.cursor.is_none() {
            total = response.total_count;
        }
        ids.extend(response.rows.iter().map(|r| r.block.id.as_str().to_owned()));
        assert_eq!(response.has_more, response.next_cursor.is_some());
        assert!(ids.len() <= 10 * model::SLOTS, "the pages do not end");
        request.cursor = response.next_cursor;
        if request.cursor.is_none() {
            return (ids, total);
        }
    }
}

/// Ties and missing values included: `Vault::sorted` is one total order, and
/// the pages must follow it row by row.
fn the_pages_joined_are_the_whole_answer_in_order(part: Part) {
    let runs = prop::collection::vec((generate::filter(), generate::sort(), 1..7_i64), 12);
    for_vaults(part, runs, |vault, pool, runs| async move {
        for (filter, sort, limit) in runs {
            let expected: Vec<String> = vault
                .sorted(vault.answer(&filter), &sort)
                .into_iter()
                .map(model::id)
                .collect();
            let mut request = request(filter);
            request.sort = sort;
            request.limit = Some(limit);
            let (ids, total) = engine_pages(&pool, &request).await;
            prop_assert_eq!(total, i64::try_from(expected.len()).ok());
            prop_assert_eq!(ids, expected, "{:?}", request);
        }
        Ok(())
    });
}
crate::in_parts! {
    the_pages_joined_are_the_whole_answer_in_order:
        part_0 part_1
}

fn groups_and_summaries_are_the_references(part: Part) {
    let run = (
        generate::filter(),
        generate::group_key(),
        prop::option::of(generate::group_key()),
        // 0 is the count, another number a summary where there is one.
        prop::option::of((0..4_u32, any::<bool>())),
        generate::summaries(),
        1..5_i64,
    );
    let runs = prop::collection::vec(run, 12);
    for_vaults(part, runs, |vault, pool, runs| async move {
        for (filter, key, inner, sort, summaries, limit) in runs {
            let slots = vault.answer(&filter);
            let summary = |slots: &[usize]| -> Vec<Option<f64>> {
                summaries
                    .iter()
                    .map(|spec| vault.summary(slots, spec))
                    .collect()
            };
            let mut request = request(filter);
            request.aggregates.clone_from(&summaries);
            let flat = compile_and_run(&pool, request.clone()).await.unwrap();
            assert_summaries(&flat.aggregates, &summary(&slots), &summaries)?;

            let expected = vault.grouped(&slots, &key);
            let sort = sort.map(|(index, desc)| GroupSort {
                aggregate: index
                    .checked_sub(1)
                    .filter(|i| (*i as usize) < summaries.len()),
                desc,
            });
            request.group_by = Some(GroupSpec { key, inner, sort });
            request.limit = Some(limit);
            let first = compile_and_run(&pool, request.clone()).await.unwrap();
            let total = i64::try_from(expected.len()).ok();
            prop_assert_eq!(first.total_count, total, "{:?}", request);
            assert_summaries(&first.aggregates, &summary(&slots), &summaries)?;
            let mut groups = first.groups;
            let mut cursor = first.next_cursor;
            while cursor.is_some() {
                request.cursor = cursor;
                let next = compile_and_run(&pool, request.clone()).await.unwrap();
                prop_assert!(!next.groups.is_empty() && groups.len() <= expected.len());
                groups.extend(next.groups);
                cursor = next.next_cursor;
            }
            let spec = request.group_by.clone().unwrap();
            assert_order(&groups, spec.sort.as_ref())?;
            groups.sort_by_key(|g| (g.key.is_empty(), Reverse(g.count), g.key.clone()));
            prop_assert_eq!(labels(&groups), expected_labels(&expected), "{:?}", request);
            for (group, (_, slots)) in groups.iter().zip(&expected) {
                assert_summaries(&group.aggregates, &summary(slots), &summaries)?;
                let Some(inner) = &spec.inner else {
                    assert_members(&vault, group, slots)?;
                    prop_assert_eq!(group.group_count, None);
                    continue;
                };
                prop_assert!(group.members.is_empty());
                let inside = vault.grouped(slots, inner);
                prop_assert_eq!(group.group_count, i64::try_from(inside.len()).ok());
                let shown = usize::try_from(engine::SUBGROUP_PREVIEW).unwrap();
                prop_assert_eq!(group.groups.len(), inside.len().min(shown), "{:?}", request);
                assert_order(&group.groups, spec.sort.as_ref())?;
                for subgroup in &group.groups {
                    let slots = inside.iter().find(|(label, _)| *label == subgroup.key);
                    let Some((_, slots)) = slots else {
                        return Err(TestCaseError::fail(format!("{subgroup:?} of {request:?}")));
                    };
                    prop_assert_eq!(subgroup.count, i64::try_from(slots.len()).unwrap());
                    assert_summaries(&subgroup.aggregates, &summary(slots), &summaries)?;
                    assert_members(&vault, subgroup, slots)?;
                }
            }
        }
        Ok(())
    });
}
crate::in_parts! {
    groups_and_summaries_are_the_references:
        part_0 part_1 part_2
}

fn labels(groups: &[QueryGroup]) -> Vec<(String, i64)> {
    groups.iter().map(|g| (g.key.clone(), g.count)).collect()
}

fn expected_labels(groups: &[evaluate::Group]) -> Vec<(String, i64)> {
    groups
        .iter()
        .map(|(label, slots)| (label.clone(), i64::try_from(slots.len()).unwrap()))
        .collect()
}

fn assert_members(vault: &Vault, group: &QueryGroup, slots: &[usize]) -> Result<(), TestCaseError> {
    let preview = usize::try_from(engine::GROUP_MEMBER_PREVIEW).unwrap();
    let members: Vec<String> = vault
        .sorted(slots.to_vec(), &[])
        .into_iter()
        .take(preview)
        .map(model::id)
        .collect();
    let got: Vec<String> = group
        .members
        .iter()
        .map(|row| row.block.id.as_str().to_owned())
        .collect();
    prop_assert_eq!(got, members, "group {}", group.key);
    Ok(())
}

/// `groups` stand in the order `sort` asks for, by the numbers they show, the
/// group without a value last.
fn assert_order(groups: &[QueryGroup], sort: Option<&GroupSort>) -> Result<(), TestCaseError> {
    let number = |g: &QueryGroup| -> Option<f64> {
        match sort.and_then(|sort| sort.aggregate) {
            None => Some(g.count as f64),
            Some(i) => {
                let shown = &g.aggregates[i as usize];
                shown.count.map(|count| count as f64).or(shown.value)
            }
        }
    };
    let desc = sort.is_none_or(|sort| sort.desc);
    for pair in groups.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        let by_number = match (number(a), number(b)) {
            (Some(x), Some(y)) if desc => y.total_cmp(&x),
            (Some(x), Some(y)) => x.total_cmp(&y),
            (x, y) => x.is_none().cmp(&y.is_none()),
        };
        let order = a
            .key
            .is_empty()
            .cmp(&b.key.is_empty())
            .then(by_number)
            .then_with(|| b.count.cmp(&a.count))
            .then_with(|| a.key.cmp(&b.key));
        prop_assert!(order.is_lt(), "{:?} before {:?}", a, b);
    }
    Ok(())
}

// ── Laws that need no reference ─────────────────────────────────────────

/// The filter asks the engine for templates by name, or to leave them out, so
/// it also decides what "everything" is; the laws that compare a filter with
/// its negation hold for the rest.
fn names_templates(filter: &FilterExpr) -> bool {
    evaluate::asks_for_templates(filter, true) || evaluate::asks_for_templates(filter, false)
}

fn not(filter: &FilterExpr) -> FilterExpr {
    FilterExpr::Not {
        child: Box::new(filter.clone()),
    }
}

fn a_filter_and_its_negation_split_the_space(part: Part) {
    for_vaults(part, filters(), |_, pool, filters| async move {
        let everything = engine_ids(&pool, &default_filter()).await;
        for filter in filters.iter().filter(|f| !names_templates(f)) {
            let matching = engine_ids(&pool, filter).await;
            let rest = engine_ids(&pool, &not(filter)).await;
            prop_assert!(matching.is_disjoint(&rest), "in both: {:?}", filter);
            let both: BTreeSet<String> = matching.union(&rest).cloned().collect();
            prop_assert_eq!(&both, &everything, "in neither: {:?}", filter);
        }
        Ok(())
    });
}
crate::in_parts! {
    a_filter_and_its_negation_split_the_space:
        part_0 part_1 part_2
}

fn a_double_negation_changes_nothing(part: Part) {
    for_vaults(part, filters(), |_, pool, filters| async move {
        for filter in &filters {
            prop_assert_eq!(
                engine_ids(&pool, &not(&not(filter))).await,
                engine_ids(&pool, filter).await,
                "{:?}",
                filter
            );
        }
        Ok(())
    });
}
crate::in_parts! {
    a_double_negation_changes_nothing:
        part_0 part_1 part_2
}

/// The order of children is free, and so is De Morgan's way round.
fn children_commute_and_de_morgan_holds(part: Part) {
    let children = prop::collection::vec(prop::collection::vec(generate::filter(), 0..4), 10);
    for_vaults(part, children, |_, pool, runs| async move {
        for children in runs {
            let mut reversed = children.clone();
            reversed.reverse();
            let negated: Vec<FilterExpr> = children.iter().map(not).collect();
            let all = |children: Vec<FilterExpr>| FilterExpr::And { children };
            let any = |children: Vec<FilterExpr>| FilterExpr::Or { children };
            for (one, other) in [
                (all(children.clone()), all(reversed.clone())),
                (any(children.clone()), any(reversed)),
                (not(&all(children.clone())), any(negated.clone())),
                (not(&any(children)), all(negated)),
            ] {
                prop_assert_eq!(
                    engine_ids(&pool, &one).await,
                    engine_ids(&pool, &other).await,
                    "{:?}",
                    one
                );
            }
        }
        Ok(())
    });
}
crate::in_parts! {
    children_commute_and_de_morgan_holds:
        part_0 part_1 part_2 part_3
}
