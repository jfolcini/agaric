//! One generated vault and a sample of the generated filters, written as the
//! conformance fixture `query_random_filters.json`, whose answers the backend
//! authors and the browser mock must give alike.
//!
//! Run by hand after the generators change, before the update run of
//! `src-tauri/tests/AGENTS.md` § Conformance fixtures:
//!
//! ```bash
//! cargo nextest run -p agaric-store --run-ignored only -E 'test(write_the_conformance_fixture)'
//! ```

use std::collections::{BTreeMap, BTreeSet};

use agaric_core::date_validation::is_valid_iso_date;
use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use serde_json::{Value as Json, json};

use super::evaluate::{asks_for_templates, block_type};
use super::model::{DEFINITIONS, Edited, Item, OPTIONS, Row, SPACES, Value, Vault, id};
use super::{generate, name};
use crate::filters::FilterExpr;
use crate::filters::primitive::{
    FilterPrimitive, LastEditedSpec, PropertyPredicate, PropertyValue, Relation,
};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../conformance/fixtures/query_random_filters.json"
);
/// How many leaves of each kind are asked that tell rows apart.
const LEAVES: usize = 6;
/// How many more that do not: they find nothing, or everything.
const EMPTY_LEAVES: usize = 2;
/// How many filters of several parts are asked.
const TREES: usize = 30;

/// The filters to choose from.
#[derive(Default)]
struct Drawn {
    leaves: BTreeMap<&'static str, Vec<FilterExpr>>,
    trees: Vec<FilterExpr>,
    /// Naming a template property changes which rows any part of a filter is
    /// asked of.
    templates: Vec<FilterExpr>,
    no_templates: Vec<FilterExpr>,
}

#[test]
#[ignore = "writes a fixture; see the module docs"]
fn write_the_conformance_fixture() {
    let mut runner = TestRunner::deterministic();
    let mut drawn = Drawn::default();
    let leaves = generate::primitive().prop_map(FilterExpr::leaf).boxed();
    let related = (generate::relation(), leaves.clone())
        .prop_map(|(by, matcher)| {
            FilterExpr::leaf(FilterPrimitive::Related {
                by,
                matcher: Box::new(matcher),
            })
        })
        .boxed();
    let filters = generate::filter().boxed();
    let draws = std::iter::repeat_n(&leaves, 40_000)
        .chain(std::iter::repeat_n(&related, 10_000))
        .chain(std::iter::repeat_n(&filters, 5_000));
    for draw in draws {
        let filter = draw.new_tree(&mut runner).unwrap().current();
        if asks_for_this_moment(&filter) {
            continue;
        }
        let pool = if asks_for_templates(&filter, true) {
            &mut drawn.templates
        } else if asks_for_templates(&filter, false) {
            &mut drawn.no_templates
        } else if let Some(kind) = leaf_kind(&filter) {
            drawn.leaves.entry(kind).or_default()
        } else {
            &mut drawn.trees
        };
        pool.push(filter);
    }
    let vaults = generate::vault().prop_map(as_a_fixture_holds_it);
    let (vault, sample) = (0..20_000)
        .map(|_| vaults.new_tree(&mut runner).unwrap().current())
        .filter(holds_what_is_left_out)
        .find_map(|vault| sample(&vault, &drawn).map(|sample| (vault, sample)))
        .expect("a vault on which every kind of leaf tells rows apart");
    let queries: Vec<Json> = (1..)
        .zip(&sample)
        .map(|(n, filter)| {
            let mut step = json!({
                "name": format!("random_{n}"),
                "command": "run_advanced_query",
                "args": { "request": { "spaceId": SPACES[0], "limit": 100, "filter": filter } },
            });
            if vault.answer(filter).is_empty() {
                step["expect_empty"] = json!(true);
                step["comment"] = json!("no block matches, by the reference evaluator");
            }
            step
        })
        .collect();
    let fixture = json!({
        "name": "query_random_filters",
        "description": "#7855: a vault and filters drawn by the generators of agaric-store/src/query/random_tests, for the mock to answer as the backend does. Written by write_the_conformance_fixture there, never by hand.",
        "seed": seed(&vault),
        "ops": ops(&vault),
        "queries": queries,
        "expected": {},
        "expected_queries": [],
    });
    let text = serde_json::to_string_pretty(&fixture).unwrap() + "\n";
    std::fs::write(FIXTURE, text).unwrap();
}

/// What to ask `vault`, or `None` when a kind of leaf tells no rows of it apart.
fn sample(vault: &Vault, drawn: &Drawn) -> Option<Vec<FilterExpr>> {
    let mut sample: Vec<FilterExpr> = Vec::new();
    let mut take = |from: &[FilterExpr], most: usize, wanted: &dyn Fn(&FilterExpr) -> bool| {
        let before = sample.len();
        for filter in from {
            if sample.len() - before == most {
                break;
            }
            if !sample.contains(filter) && wanted(filter) {
                sample.push(filter.clone());
            }
        }
        (sample.len() > before).then_some(())
    };
    let equal = &drawn.leaves["="];
    take(equal, 1, &|filter| finds_another_case(vault, filter))?;
    take(equal, 1, &|filter| misses_another_case(vault, filter))?;
    for (kind, leaves) in &drawn.leaves {
        let told = take(leaves, LEAVES, &|filter| tells_rows_apart(vault, filter));
        // Every row is in the fixture's one space.
        if *kind != "space" {
            told?;
        }
        take(leaves, EMPTY_LEAVES, &|filter| {
            !tells_rows_apart(vault, filter)
        });
    }
    let finds_some = |filter: &FilterExpr| !vault.answer(filter).is_empty();
    take(&drawn.templates, 2 * LEAVES, &finds_some)?;
    take(&drawn.no_templates, 2 * LEAVES, &finds_some)?;
    take(&drawn.trees, TREES, &finds_some)?;
    Some(sample)
}

/// What a filter of one leaf asks: its primitive, for a property the predicate
/// too, and for a related block the way to it.
fn leaf_kind(filter: &FilterExpr) -> Option<&'static str> {
    let FilterExpr::Leaf { primitive } = filter else {
        return None;
    };
    Some(match primitive {
        FilterPrimitive::HasProperty { key, predicate } => match predicate {
            // Read by the definition, whatever compares them.
            PropertyPredicate::Eq { value }
            | PropertyPredicate::Ne { value }
            | PropertyPredicate::Lt { value }
            | PropertyPredicate::Gt { value }
            | PropertyPredicate::Lte { value }
            | PropertyPredicate::Gte { value }
                if holds_a_moment(key) =>
            {
                match value {
                    PropertyValue::Text { value } if is_valid_iso_date(value) => {
                        "a day of a moment, as a text"
                    }
                    PropertyValue::Text { .. } => "a moment, as a text",
                    PropertyValue::Date { value } if is_valid_iso_date(value) => {
                        "a day of a moment"
                    }
                    _ => "a moment",
                }
            }
            PropertyPredicate::Exists => "exists",
            PropertyPredicate::NotExists => "not exists",
            PropertyPredicate::Eq { .. } => "=",
            PropertyPredicate::Ne { .. } => "<>",
            PropertyPredicate::Lt { .. } => "<",
            PropertyPredicate::Gt { .. } => ">",
            PropertyPredicate::Lte { .. } => "<=",
            PropertyPredicate::Gte { .. } => ">=",
            PropertyPredicate::Contains { .. } => "contains",
            PropertyPredicate::StartsWith { .. } => "starts with",
            PropertyPredicate::Between { .. } if holds_a_list(key) => "between, in a list",
            PropertyPredicate::Between { .. } => "between",
        },
        FilterPrimitive::Related { by, .. } => match by {
            Relation::Page => "on a page",
            Relation::LinksTo => "links to a page",
            Relation::LinkedFrom => "linked from a page",
            Relation::Below => "above a block",
            Relation::Property { key } if holds_a_list(key) => "lists a page",
            Relation::Property { .. } => "holds a page",
        },
        FilterPrimitive::LastEdited { spec } => match spec {
            LastEditedSpec::Rolling { .. } => "edited since",
            LastEditedSpec::OlderThan { .. } => "not edited since",
            LastEditedSpec::Range { .. } => "edited between",
        },
        other => name(other),
    })
}

fn holds_a_list(key: &str) -> bool {
    DEFINITIONS
        .iter()
        .any(|(space, name, _, multiple)| *space == 0 && *name == key && *multiple)
}

fn holds_a_moment(key: &str) -> bool {
    DEFINITIONS
        .iter()
        .any(|(space, name, held, _)| *space == 0 && *name == key && *held == "datetime")
}

/// Whether the leaf finds some rows and not all, and other rows than the leaves
/// it is easily taken for.
fn tells_rows_apart(vault: &Vault, filter: &FilterExpr) -> bool {
    let found = vault.answer(filter);
    let everything = vault.answer(&FilterExpr::And { children: vec![] });
    !found.is_empty()
        && found.len() < everything.len()
        && easily_taken_for(filter)
            .iter()
            .all(|other| vault.answer(other) != found)
        && !only_children_answer(vault, filter, &found)
}

fn easily_taken_for(filter: &FilterExpr) -> Vec<FilterExpr> {
    let FilterExpr::Leaf { primitive } = filter else {
        return Vec::new();
    };
    let anything = || Box::new(FilterExpr::And { children: vec![] });
    let property = |key: &String, predicate| {
        FilterExpr::leaf(FilterPrimitive::HasProperty {
            key: key.clone(),
            predicate,
        })
    };
    match primitive {
        // Inherited tags apart, the same.
        FilterPrimitive::TagUnder { tag } => {
            vec![FilterExpr::leaf(FilterPrimitive::Tag { tag: tag.clone() })]
        }
        // Nested tags and a query block's own tags apart, the same.
        FilterPrimitive::Tag { tag } => {
            vec![FilterExpr::leaf(FilterPrimitive::TagOrRef {
                tag: tag.clone(),
            })]
        }
        FilterPrimitive::HasProperty { key, predicate } => match predicate.clone() {
            PropertyPredicate::StartsWith { value } => {
                vec![property(key, PropertyPredicate::Contains { value })]
            }
            PropertyPredicate::Between { from, to } => {
                let ends = if holds_a_list(key) {
                    // Each met by an item of its own.
                    [
                        PropertyPredicate::Gte { value: from },
                        PropertyPredicate::Lte { value: to },
                    ]
                } else {
                    [
                        PropertyPredicate::Gt { value: from },
                        PropertyPredicate::Lt { value: to },
                    ]
                };
                vec![FilterExpr::And {
                    children: ends.map(|end| property(key, end)).into(),
                }]
            }
            _ => Vec::new(),
        },
        FilterPrimitive::HasParentMatching { matcher } => vec![
            matcher.as_ref().clone(),
            FilterExpr::leaf(FilterPrimitive::HasParentMatching {
                matcher: anything(),
            }),
        ],
        FilterPrimitive::Related { by, matcher } => {
            let related = |by: Relation, matcher: &FilterExpr| {
                FilterExpr::leaf(FilterPrimitive::Related {
                    by,
                    matcher: Box::new(matcher.clone()),
                })
            };
            let mut others = vec![
                matcher.as_ref().clone(),
                related(by.clone(), &anything()),
                FilterExpr::leaf(FilterPrimitive::HasParentMatching {
                    matcher: matcher.clone(),
                }),
            ];
            match by {
                Relation::LinksTo => others.push(related(Relation::LinkedFrom, matcher)),
                Relation::LinkedFrom => others.push(related(Relation::LinksTo, matcher)),
                Relation::Page | Relation::Below | Relation::Property { .. } => {}
            }
            others
        }
        _ => Vec::new(),
    }
}

/// `below:` that goes no further down than the children would do.
fn only_children_answer(vault: &Vault, filter: &FilterExpr, found: &[usize]) -> bool {
    let FilterExpr::Leaf {
        primitive:
            FilterPrimitive::Related {
                by: Relation::Below,
                matcher,
            },
    } = filter
    else {
        return false;
    };
    found.iter().all(|slot| {
        vault.rows.iter().any(|(child, row)| {
            row.parent == Some(*slot) && !row.trashed && vault.matches(matcher, *child)
        })
    })
}

/// The key and the text a leaf asks for with `=`.
fn asks_for_text(filter: &FilterExpr) -> Option<(&str, &str)> {
    match filter {
        FilterExpr::Leaf {
            primitive:
                FilterPrimitive::HasProperty {
                    key,
                    predicate:
                        PropertyPredicate::Eq {
                            value: PropertyValue::Text { value },
                        },
                },
        } => Some((key.as_str(), value.as_str())),
        _ => None,
    }
}

fn holds_in_another_case(row: &Row, key: &str, asked: &str) -> bool {
    let differs = |held: &str| held != asked && held.to_lowercase() == asked.to_lowercase();
    match row.props.get(key) {
        Some(Value::Text(held)) => differs(held),
        Some(Value::List(items)) => items
            .iter()
            .any(|item| matches!(item, Item::Text(held) if differs(held))),
        _ => false,
    }
}

/// A text is found whatever its case.
fn finds_another_case(vault: &Vault, filter: &FilterExpr) -> bool {
    asks_for_text(filter).is_some_and(|(key, asked)| {
        let mut found = vault.answer(filter).into_iter();
        found.any(|slot| holds_in_another_case(&vault.rows[&slot], key, asked))
    })
}

/// An option of a select is not.
fn misses_another_case(vault: &Vault, filter: &FilterExpr) -> bool {
    asks_for_text(filter).is_some_and(|(key, asked)| {
        let mut all = vault
            .answer(&FilterExpr::And { children: vec![] })
            .into_iter();
        key == "status" && all.any(|slot| holds_in_another_case(&vault.rows[&slot], key, asked))
    })
}

/// The rows a query leaves out unasked: a page saved as a view, a template, and
/// a query block among those its own tag finds.
fn holds_what_is_left_out(vault: &Vault) -> bool {
    let live = |found: &dyn Fn(&Row) -> bool| {
        let mut rows = vault.rows.values();
        rows.any(|row| !row.trashed && found(row))
    };
    let marked = |row: &Row, key: &str| row.props.contains_key(key);
    let names_a_tag = |row: &Row| {
        let mut tags = row.inline_tags.iter();
        tags.any(|tag| !row.tags.contains(tag) && !vault.rows[tag].trashed)
    };
    live(&|row| marked(row, "saved_view"))
        && live(&|row| {
            matches!(row.props.get("template"), Some(Value::Text(on)) if on == "true")
                && !marked(row, "saved_view")
        })
        && live(&|row| row.is_query && names_a_tag(row))
}

/// Whether an edit made as the fixture runs falls on either side of a bound.
fn asks_for_this_moment(filter: &FilterExpr) -> bool {
    match filter {
        FilterExpr::Leaf { primitive } => match primitive {
            FilterPrimitive::LastEdited {
                spec: LastEditedSpec::Rolling { days } | LastEditedSpec::OlderThan { days },
            } => *days == 0,
            _ => primitive.matcher().is_some_and(asks_for_this_moment),
        },
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            children.iter().any(asks_for_this_moment)
        }
        FilterExpr::Not { child } => asks_for_this_moment(child),
    }
}

/// The vault in the one space a fixture has, less what it has no place for: a
/// value its commands would refuse or that names a block left out, and a block
/// on no page with blocks under it, which the two seeders stamp differently.
/// What its ops change was edited as it runs, after every day a filter names.
fn as_a_fixture_holds_it(mut vault: Vault) -> Vault {
    for row in vault.rows.values_mut() {
        row.space = 0;
    }
    let loose: Vec<usize> = vault
        .rows
        .iter()
        .filter(|(slot, row)| row.parent.is_none() && block_type(**slot) == "content")
        .map(|(slot, _)| *slot)
        .collect();
    vault
        .rows
        .retain(|_, row| !row.parent.is_some_and(|p| loose.contains(&p)));
    while let Some(orphan) = vault
        .rows
        .iter()
        .find(|(_, row)| row.parent.is_some_and(|p| !vault.rows.contains_key(&p)))
        .map(|(slot, _)| *slot)
    {
        vault.rows.remove(&orphan);
    }
    let left: BTreeSet<usize> = vault.rows.keys().copied().collect();
    let names: BTreeMap<usize, String> = vault
        .rows
        .iter()
        .map(|(slot, row)| (*slot, row.text.to_lowercase()))
        .collect();
    for (slot, row) in &mut vault.rows {
        // An op for everything a row has would leave none that was never edited.
        if block_type(*slot) == "content" && slot % 4 == 0 {
            *row = Row {
                todo: None,
                priority: None,
                due: None,
                scheduled: None,
                tags: Vec::new(),
                inline_tags: Vec::new(),
                links: Vec::new(),
                props: BTreeMap::new(),
                ..row.clone()
            };
        }
        // The engine keeps a block's tags by name, and no command makes two alike.
        let mut tagged = BTreeSet::new();
        row.tags
            .retain(|tag| left.contains(tag) && tagged.insert(&names[tag]));
        row.links.retain(|link| left.contains(link));
        if let Some(Value::List(items)) = row.props.get_mut("people") {
            items.retain(
                |item| matches!(item, Item::Text(one) if left.iter().any(|slot| id(*slot) == *one)),
            );
        }
        row.props.values_mut().for_each(at_ten_utc);
        row.props.retain(|key, value| {
            fits(key, value)
                && match value {
                    Value::Ref(target) => left.contains(target),
                    Value::List(items) => !items.is_empty(),
                    _ => true,
                }
        });
        row.edited = Edited::Unknown;
    }
    let edited: BTreeSet<String> = ops(&vault)
        .iter()
        .filter_map(|op| op["args"]["blockId"].as_str().map(str::to_owned))
        .collect();
    for (slot, row) in &mut vault.rows {
        if edited.contains(&id(*slot)) {
            row.edited = Edited::HoursAgo(0);
        }
    }
    vault
}

/// A stored moment at 10:00 UTC, so that its day is the same on every machine
/// from UTC-10 to New Zealand: the answers are written down on one of them.
fn at_ten_utc(value: &mut Value) {
    let at_ten = |held: &mut String| {
        if let Some((day, _)) = held.split_once('T').filter(|_| held.ends_with('Z')) {
            *held = format!("{day}T10:00Z");
        }
    };
    match value {
        Value::Date(held) => at_ten(held),
        Value::List(items) => items.iter_mut().for_each(|item| {
            if let Item::Text(held) = item {
                at_ten(held);
            }
        }),
        _ => {}
    }
}

fn seed(vault: &Vault) -> Json {
    // Both seeders want siblings numbered from 1 with no gap.
    let mut siblings: BTreeMap<Option<usize>, u32> = BTreeMap::new();
    let blocks: Vec<Json> = vault
        .rows
        .iter()
        .map(|(slot, row)| {
            let position = siblings.entry(row.parent).or_default();
            *position += 1;
            json!({
                "id": id(*slot),
                "block_type": block_type(*slot),
                "content": row.text,
                "parent_id": row.parent.map(id),
                "position": position,
            })
        })
        .collect();
    json!({ "blocks": blocks, "properties": [], "tags": [] })
}

fn ops(vault: &Vault) -> Vec<Json> {
    let mut ops: Vec<Json> = DEFINITIONS
        .into_iter()
        .filter(|(space, ..)| *space == 0)
        .map(|(_, key, value_type, multiple)| {
            json!({
                "name": format!("declare_{key}"),
                "command": "create_property_def",
                "via": "command",
                "args": {
                    "spaceId": SPACES[0], "key": key, "valueType": value_type,
                    "multiple": multiple,
                    "options": (value_type == "select").then(|| json!(OPTIONS).to_string()),
                },
            })
        })
        .collect();
    let mut op = |command: &str, args: Json| ops.push(json!({ "command": command, "args": args }));
    for (slot, row) in vault.rows.iter() {
        let block = id(*slot);
        // Seeded text is not read for its links and tags; an edit's is.
        if row.content() != row.text {
            op(
                "edit_block",
                json!({ "blockId": block, "toText": row.content() }),
            );
        }
        if let Some(state) = &row.todo {
            op(
                "set_todo_state",
                json!({ "blockId": block, "state": state }),
            );
        }
        if let Some(level) = &row.priority {
            op("set_priority", json!({ "blockId": block, "level": level }));
        }
        if let Some(date) = &row.due {
            op("set_due_date", json!({ "blockId": block, "date": date }));
        }
        if let Some(date) = &row.scheduled {
            op(
                "set_scheduled_date",
                json!({ "blockId": block, "date": date }),
            );
        }
        for tag in &row.tags {
            op("add_tag", json!({ "blockId": block, "tagId": id(*tag) }));
        }
        for (key, value) in &row.props {
            op(
                "set_property",
                json!({ "blockId": block, "key": key, "value": stored(value) }),
            );
        }
    }
    // A block takes the blocks under it along.
    let trashed = |row: &Row| row.trashed && !row.parent.is_some_and(|p| vault.rows[&p].trashed);
    for (slot, _) in vault.rows.iter().filter(|(_, row)| trashed(row)) {
        op("delete_block", json!({ "blockId": id(*slot) }));
    }
    ops
}

/// The backend applies these below its commands, which refuse a value of
/// another type, as the mock does.
fn fits(key: &str, value: &Value) -> bool {
    let held = DEFINITIONS
        .into_iter()
        .find(|(space, name, _, _)| *space == 0 && *name == key);
    match (held, value) {
        // A date or a block under an undeclared key is stored as text.
        (None, value) => !matches!(value, Value::Date(_) | Value::Ref(_)),
        (Some((_, _, _, multiple)), Value::List(_)) => multiple,
        (Some((.., true)), _) => false,
        (Some((_, _, "number", _)), value) => matches!(value, Value::Num(_)),
        (Some((_, _, "date", _)), value) => matches!(value, Value::Date(_)),
        // A text is what the key held before it was a datetime.
        (Some((_, _, "datetime", _)), value) => matches!(value, Value::Date(_) | Value::Text(_)),
        (Some((_, _, "ref", _)), value) => matches!(value, Value::Ref(_)),
        (Some((_, _, "boolean", _)), value) => matches!(value, Value::Bool(_)),
        (Some((_, _, "select", _)), value) => {
            matches!(value, Value::Text(option) if OPTIONS.contains(&option.as_str()))
        }
        (Some(_), value) => matches!(value, Value::Text(_)),
    }
}

fn stored(value: &Value) -> Json {
    match value {
        Value::Text(text) => json!({ "value_text": text }),
        Value::Num(number) => json!({ "value_num": number }),
        Value::Date(date) => json!({ "value_date": date }),
        Value::Ref(slot) => json!({ "value_ref": id(*slot) }),
        Value::Bool(yes) => json!({ "value_bool": yes }),
        Value::List(items) => {
            let items: Vec<Json> = items
                .iter()
                .map(|item| match item {
                    Item::Text(text) => json!(text),
                    Item::Num(number) => json!(number),
                })
                .collect();
            json!({ "value_list": items })
        }
    }
}
