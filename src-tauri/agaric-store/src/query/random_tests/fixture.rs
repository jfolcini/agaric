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

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use serde_json::{Value as Json, json};

use super::evaluate::{asks_for_templates, block_type};
use super::model::{DEFINITIONS, Item, Row, SPACES, Value, Vault, id};
use super::{generate, name};
use crate::filters::FilterExpr;
use crate::filters::primitive::{FilterPrimitive, PropertyPredicate};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../conformance/fixtures/query_random_filters.json"
);
/// What `status`, the one select, offers.
const OPTIONS: [&str; 2] = ["open", "Shut"];
/// How many leaves of each kind are asked that tell rows apart.
const LEAVES: usize = 6;
/// How many more that do not: they find nothing, or everything.
const EMPTY_LEAVES: usize = 2;
/// How many filters of several parts are asked.
const TREES: usize = 30;

#[test]
#[ignore = "writes a fixture; see the module docs"]
fn write_the_conformance_fixture() {
    let mut runner = TestRunner::deterministic();
    // A fixture's edits happen when it runs, so nothing is known of their time.
    let filters: Vec<FilterExpr> = (0..5000)
        .map(|_| generate::filter().new_tree(&mut runner).unwrap().current())
        .filter(|filter| !reads_the_clock(filter))
        .collect();
    let kinds: BTreeSet<&str> = filters.iter().filter_map(leaf_kind).collect();
    // Every row is in the fixture's one space, so `Space` tells none apart.
    let to_tell = kinds.len() - 1;
    let vaults = generate::vault().prop_map(as_a_fixture_holds_it);
    let (vault, sample) = (0..2000)
        .map(|_| vaults.new_tree(&mut runner).unwrap().current())
        .filter(holds_what_is_left_out)
        .map(|vault| {
            let sample = sample(&vault, &filters);
            (vault, sample)
        })
        .find(|(vault, sample)| {
            let told: BTreeSet<&str> = sample
                .iter()
                .filter(|filter| tells_rows_apart(vault, filter))
                .filter_map(leaf_kind)
                .collect();
            told.len() == to_tell
        })
        .expect("a vault on which every kind of leaf tells rows apart");
    let queries: Vec<Json> = (1..)
        .zip(&sample)
        .map(|(n, filter)| {
            let mut step = json!({
                "name": format!("random_{n}"),
                "command": "run_advanced_query",
                "args": { "request": { "spaceId": "$SPACE", "limit": 100, "filter": filter } },
            });
            if vault.answer(filter).is_empty() {
                step["expect_empty"] = json!(true);
                step["comment"] = json!("no block matches, by the reference evaluator");
            }
            step
        })
        .collect();
    let mut fixture = json!({
        "name": "query_random_filters",
        "description": "#7855: a vault and filters drawn by the generators of agaric-store/src/query/random_tests, for the mock to answer as the backend does. Written by write_the_conformance_fixture there, never by hand.",
        "seed": seed(&vault),
        "ops": ops(&vault),
        "queries": queries,
        "expected": {},
        "expected_queries": [],
    });
    in_the_test_space(&mut fixture);
    let text = serde_json::to_string_pretty(&fixture).unwrap() + "\n";
    std::fs::write(FIXTURE, text).unwrap();
}

fn sample(vault: &Vault, filters: &[FilterExpr]) -> Vec<FilterExpr> {
    let mut taken: BTreeMap<(&str, bool), usize> = BTreeMap::new();
    let mut sample: Vec<FilterExpr> = Vec::new();
    for filter in filters {
        let (kind, wanted) = match leaf_kind(filter) {
            // Naming a template property changes which rows any part of the
            // filter is asked of.
            _ if asks_for_templates(filter, true) => (("templates", true), 2 * LEAVES),
            _ if asks_for_templates(filter, false) => (("no templates", true), 2 * LEAVES),
            Some(kind) if tells_rows_apart(vault, filter) => ((kind, true), LEAVES),
            Some(kind) => ((kind, false), EMPTY_LEAVES),
            None if vault.answer(filter).is_empty() => continue,
            None => (("tree", true), TREES),
        };
        let taken = taken.entry(kind).or_default();
        if *taken < wanted && !sample.contains(filter) {
            *taken += 1;
            sample.push(filter.clone());
        }
    }
    sample
}

/// What a filter of one leaf asks: its primitive, and for a property the
/// predicate too.
fn leaf_kind(filter: &FilterExpr) -> Option<&'static str> {
    let FilterExpr::Leaf { primitive } = filter else {
        return None;
    };
    Some(match primitive {
        FilterPrimitive::HasProperty { predicate, .. } => match predicate {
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
        },
        other => name(other),
    })
}

/// Whether the leaf finds some rows and not all, and other rows than the leaf
/// it is easily taken for.
fn tells_rows_apart(vault: &Vault, filter: &FilterExpr) -> bool {
    let found = vault.answer(filter);
    let everything = vault.answer(&FilterExpr::And { children: vec![] });
    !found.is_empty()
        && found.len() < everything.len()
        && look_alike(filter).is_none_or(|other| vault.answer(&other) != found)
}

fn look_alike(filter: &FilterExpr) -> Option<FilterExpr> {
    let FilterExpr::Leaf { primitive } = filter else {
        return None;
    };
    Some(FilterExpr::leaf(match primitive {
        // Inherited tags apart, the same.
        FilterPrimitive::TagUnder { tag } => FilterPrimitive::Tag { tag: tag.clone() },
        // Nested tags and a query block's own tags apart, the same.
        FilterPrimitive::Tag { tag } => FilterPrimitive::TagOrRef { tag: tag.clone() },
        FilterPrimitive::HasProperty {
            key,
            predicate: PropertyPredicate::StartsWith { value },
        } => FilterPrimitive::HasProperty {
            key: key.clone(),
            predicate: PropertyPredicate::Contains {
                value: value.clone(),
            },
        },
        _ => return None,
    }))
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

fn reads_the_clock(filter: &FilterExpr) -> bool {
    match filter {
        FilterExpr::Leaf { primitive } => match primitive {
            FilterPrimitive::LastEdited { .. } => true,
            FilterPrimitive::HasParentMatching { matcher } => reads_the_clock(matcher),
            _ => false,
        },
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            children.iter().any(reads_the_clock)
        }
        FilterExpr::Not { child } => reads_the_clock(child),
    }
}

/// The vault less what a fixture has no place for: the second space, a value
/// its commands would refuse or that names a block left out, and a block on no
/// page with blocks under it, which the two seeders stamp differently.
fn as_a_fixture_holds_it(mut vault: Vault) -> Vault {
    vault.rows.retain(|_, row| row.space == 0);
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
    for row in vault.rows.values_mut() {
        row.tags.retain(|tag| left.contains(tag));
        row.props.retain(|key, value| {
            fits(key, value)
                && match value {
                    Value::Ref(target) => left.contains(target),
                    Value::List(items) if key == "people" => items.iter().all(
                        |item| matches!(item, Item::Text(one) if left.iter().any(|slot| id(*slot) == *one)),
                    ),
                    _ => true,
                }
        });
    }
    vault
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
                    "spaceId": "$SPACE", "key": key, "valueType": value_type,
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

/// The first space is the fixture's; the second stays one nobody has.
fn in_the_test_space(json: &mut Json) {
    match json {
        Json::String(text) if text == SPACES[0] => "$SPACE".clone_into(text),
        Json::Array(items) => items.iter_mut().for_each(in_the_test_space),
        Json::Object(fields) => fields.values_mut().for_each(in_the_test_space),
        _ => {}
    }
}
