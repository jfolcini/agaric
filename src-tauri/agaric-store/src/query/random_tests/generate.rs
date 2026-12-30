//! proptest strategies for a [`Vault`] and for the [`FilterExpr`]s run over it.
//!
//! Both draw from the same small pools, so that a filter usually has
//! something to match and something just beside it.

use std::collections::{BTreeMap, BTreeSet};

use proptest::option;
use proptest::prelude::*;
use proptest::sample::select;

use super::super::{
    AggOp, AggregateColumn, AggregateSpec, AggregateTarget, DateBucketUnit, DateField, GroupKey,
    SortColumn, SortKey, SortSource,
};
use super::model::{
    Edited, Item, Kind, OPTIONS, PAGES, Row, SLOTS, SPACES, TAGS, Value, Vault, created_ms, id,
    kind,
};
use crate::filters::FilterExpr;
use crate::filters::primitive::{
    DatePredicate, FilterPrimitive, LastEditedSpec, PropertyPredicate, PropertyValue, Relation,
};

const STATES: [&str; 4] = ["TODO", "DOING", "DONE", "CANCELLED"];
const PRIORITIES: [&str; 3] = ["1", "2", "3"];
const DATES: [&str; 6] = [
    "2025-12-31",
    "2026-01-05",
    "2026-02-28",
    "2026-03-01",
    "2026-03-02",
    "2026-10-01",
];
/// Names that nest in one another, or only look as if they did.
const TAG_NAMES: [&str; 10] = [
    "work",
    "Work/web",
    "work/web/css",
    "workshop",
    "a_b",
    "a_b/c",
    "axb/c",
    "École",
    "École/x",
    "école/y",
];
/// `Café` and `cafe` sort the same.
const TITLES: [&str; 8] = [
    "Projects/Alpha",
    "projects/beta",
    "2026-03-01",
    "Café",
    "cafe",
    "CAFÉ noir",
    "Old projects",
    "a_b%",
];
const GLOBS: [&str; 15] = [
    "Projects/*",
    "*PROJECTS*",
    "alpha",
    "Nowhere, 2026-03-01",
    "{projects,a_b}*",
    "2026-??-01",
    "[a-c]*",
    "*[é]*",
    "caf?",
    "*",
    "Projects/Alpha",
    "?_b%",
    "old*s",
    " , ",
    "alpha,",
];
const WORDS: [&str; 5] = ["apple", "Banana bread", "cherry", "apple cherry", ""];
const TEXTS: [&str; 11] = [
    "open", "Open", "Shut", "Ann", "ann", "Bob", "50%", "a_b", "3", "École", "école",
];
const NUMBERS: [f64; 6] = [-1.0, 0.0, 0.1, 3.0, 3.5, 10.0];
/// Stored moments; `MOMENT_OPERANDS` holds one of them from another zone.
const MOMENTS: [&str; 4] = [
    "2026-03-01T00:00Z",
    "2026-03-01T23:59Z",
    "2026-03-02T00:00Z",
    "2026-03-02T08:30Z",
];
const MOMENT_OPERANDS: [&str; 3] = [
    "2026-03-02T09:30+01:00",
    "2026-03-01T23:59+00:00",
    "2026-03-01T12:00+00:00",
];
/// The keys a row may hold and a filter may name.
const KEYS: [&str; 15] = [
    "rating",
    "status",
    "author",
    "finished",
    "done",
    "starts",
    "site",
    "note",
    "mark",
    "names",
    "scores",
    "days",
    "people",
    "slots",
    "repeat-count",
];
/// The keys that live on the block itself.
const BLOCK_KEYS: [&str; 5] = [
    "todo_state",
    "priority",
    "due_date",
    "scheduled_date",
    "space",
];

fn string(pool: &'static [&'static str]) -> impl Strategy<Value = String> {
    select(pool).prop_map(str::to_owned)
}

fn tag_slot() -> impl Strategy<Value = usize> {
    PAGES..PAGES + TAGS
}

// ── The vault ───────────────────────────────────────────────────────────

/// Any stored value but a list.
fn scalar() -> BoxedStrategy<Value> {
    prop_oneof![
        string(&TEXTS).prop_map(Value::Text),
        string(&DATES).prop_map(Value::Text),
        select(&NUMBERS[..]).prop_map(Value::Num),
        string(&DATES).prop_map(Value::Date),
        string(&MOMENTS).prop_map(Value::Date),
        (0..SLOTS).prop_map(Value::Ref),
        any::<bool>().prop_map(Value::Bool),
    ]
    .boxed()
}

/// What a page property or a link names: more often than not a page.
fn target() -> impl Strategy<Value = usize> {
    prop_oneof![3 => 0..PAGES, 1 => 0..SLOTS]
}

fn list(item: impl Strategy<Value = Item> + 'static) -> BoxedStrategy<Value> {
    prop::collection::vec(item, 1..4)
        .prop_map(Value::List)
        .boxed()
}

/// A value of the type `key` is declared with.
fn fitting(key: &str) -> BoxedStrategy<Value> {
    let text = |pool: &'static [&'static str]| string(pool).prop_map(Item::Text);
    match key {
        "rating" | "repeat-count" => select(&NUMBERS[..]).prop_map(Value::Num).boxed(),
        "author" => target().prop_map(Value::Ref).boxed(),
        "status" => prop_oneof![3 => string(&OPTIONS), 1 => string(&TEXTS)]
            .prop_map(Value::Text)
            .boxed(),
        "finished" => string(&DATES).prop_map(Value::Date).boxed(),
        "done" => any::<bool>().prop_map(Value::Bool).boxed(),
        "starts" => string(&MOMENTS).prop_map(Value::Date).boxed(),
        "names" => list(text(&TEXTS)),
        "scores" => list(select(&NUMBERS[..]).prop_map(Item::Num)),
        "days" => list(text(&DATES)),
        "people" => list(target().prop_map(|slot| Item::Text(id(slot)))),
        "slots" => list(text(&MOMENTS)),
        _ => prop_oneof![string(&TEXTS), string(&DATES)]
            .prop_map(Value::Text)
            .boxed(),
    }
}

/// Mostly what the key is declared as; now and then what a type change left.
fn property() -> impl Strategy<Value = (String, Value)> {
    // A filter on the page a property names has few rows to find it on.
    let key = prop_oneof![4 => select(&KEYS[..]), 1 => select(&["author", "people"][..])];
    key.prop_flat_map(|key| {
        // Of what may not fit, a text that reads as a number is the one a
        // summary could take for the key's own.
        let number_as_text = Just(Value::Text("3".to_owned()));
        prop_oneof![3 => fitting(key), 1 => scalar(), 1 => number_as_text]
            .prop_map(move |v| (key.to_owned(), v))
    })
}

/// The markers that hide a page from a query, on few pages.
fn marker() -> impl Strategy<Value = Option<(String, Value)>> {
    let marked = |key: &str, value: &str| Some((key.to_owned(), Value::Text(value.to_owned())));
    prop_oneof![
        12 => Just(None),
        2 => Just(marked("template", "true")),
        1 => Just(marked("template", "Daily")),
        2 => Just(marked("journal-template", "true")),
        1 => Just(marked("saved_view", "{}")),
    ]
}

fn edited() -> impl Strategy<Value = Edited> {
    prop_oneof![
        Just(Edited::Unknown),
        select(&[2_i64, 72, 480, 1440][..]).prop_map(Edited::HoursAgo),
        (
            select(&DATES[..]),
            select(&[0_i64, 43_200_000, 86_399_999][..])
        )
            .prop_map(|(day, time)| Edited::At(super::evaluate::day_start_ms(day) + time)),
    ]
}

/// Everything about a row that `settle` need not correct.
fn row(slot: usize) -> impl Strategy<Value = Row> {
    let text = match kind(slot) {
        Kind::Page => string(&TITLES).boxed(),
        Kind::Tag => string(&TAG_NAMES).boxed(),
        Kind::Content => string(&WORDS).boxed(),
    };
    let parents = (0..PAGES).chain(PAGES + TAGS..slot).collect::<Vec<_>>();
    let columns = (
        option::of(string(&STATES)),
        option::of(string(&PRIORITIES)),
        option::of(string(&DATES)),
        option::of(string(&DATES)),
        option::weighted(0.8, 1..4_i64),
    );
    let uses = (
        prop::collection::vec(tag_slot(), 0..3),
        prop::collection::vec(tag_slot(), 0..2),
        prop::collection::vec(target(), 0..3),
    );
    (
        (text, prop::bool::weighted(0.15), prop::bool::weighted(0.12)),
        option::weighted(0.9, select(parents)),
        prop::bool::weighted(0.2),
        columns,
        uses,
        (prop::collection::vec(property(), 0..5), marker()),
        edited(),
    )
        .prop_map(
            |((text, is_query, trashed), parent, elsewhere, columns, uses, props, edited)| {
                let (todo, priority, due, scheduled, position) = columns;
                let (tags, inline_tags, links) = uses;
                Row {
                    text,
                    is_query,
                    parent,
                    space: usize::from(elsewhere),
                    position,
                    trashed,
                    todo,
                    priority,
                    due,
                    scheduled,
                    tags,
                    inline_tags,
                    links,
                    props: props.0.into_iter().chain(props.1).collect(),
                    edited,
                }
            },
        )
}

pub(super) fn vault() -> impl Strategy<Value = Vault> {
    (0..SLOTS)
        .map(|slot| option::weighted(0.9, row(slot)))
        .collect::<Vec<_>>()
        .prop_map(|rows| {
            settle(
                rows.into_iter()
                    .enumerate()
                    .filter_map(|(s, r)| Some((s, r?))),
            )
        })
}

/// Make the rows a vault the app could hold: a block is in its page's space
/// and in the Trash with what it sits under, only content has a parent or
/// text to write tags in, only it and the first page link, and no tag, link
/// or single reference names a missing row, nor a tag another space's. A link does, as
/// one to a page since moved.
fn settle(drawn: impl Iterator<Item = (usize, Row)>) -> Vault {
    let drawn: BTreeMap<usize, Row> = drawn.collect();
    let mut rows: BTreeMap<usize, Row> = BTreeMap::new();
    for (slot, mut row) in drawn {
        let content = kind(slot) == Kind::Content;
        row.is_query &= content;
        row.parent = row.parent.filter(|p| content && rows.contains_key(p));
        if let Some(parent) = row.parent {
            row.space = rows[&parent].space;
            row.trashed |= rows[&parent].trashed;
        }
        if kind(slot) != Kind::Page {
            for marker in ["template", "journal-template", "saved_view"] {
                row.props.remove(marker);
            }
        }
        if kind(slot) == Kind::Tag {
            row.tags.clear();
        }
        if !content {
            row.inline_tags.clear();
        }
        if !content && slot != 0 {
            row.links.clear();
        }
        rows.insert(slot, row);
    }
    let spaces: BTreeMap<usize, usize> = rows.iter().map(|(s, r)| (*s, r.space)).collect();
    for row in rows.values_mut() {
        let space = row.space;
        row.links.retain(|other| spaces.contains_key(other));
        for uses in [&mut row.tags, &mut row.inline_tags, &mut row.links] {
            uses.retain(|other| kind(*other) != Kind::Tag || spaces.get(other) == Some(&space));
            *uses = std::mem::take(uses)
                .into_iter()
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
        }
        row.props
            .retain(|_, value| !matches!(value, Value::Ref(to) if !spaces.contains_key(to)));
    }
    Vault {
        rows,
        now_ms: crate::db::now_ms(),
    }
}

// ── Filters ─────────────────────────────────────────────────────────────

fn date() -> impl Strategy<Value = String> {
    string(&DATES)
}

fn date_predicate() -> impl Strategy<Value = DatePredicate> {
    prop_oneof![
        Just(DatePredicate::IsNull),
        date().prop_map(|date| DatePredicate::Before { date }),
        date().prop_map(|date| DatePredicate::After { date }),
        date().prop_map(|date| DatePredicate::OnOrBefore { date }),
        date().prop_map(|date| DatePredicate::OnOrAfter { date }),
        date().prop_map(|date| DatePredicate::On { date }),
        (date(), date()).prop_map(|(a, b)| DatePredicate::Between {
            from: a.clone().min(b.clone()),
            to: a.max(b),
        }),
    ]
}

/// A day some row was created on, or the day before or after.
fn created_day() -> impl Strategy<Value = String> {
    (0..SLOTS, -1..2_i64).prop_map(|(slot, days)| {
        chrono::DateTime::from_timestamp_millis(created_ms(slot) + days * 86_400_000)
            .unwrap()
            .format("%Y-%m-%d")
            .to_string()
    })
}

fn last_edited() -> impl Strategy<Value = LastEditedSpec> {
    let days = || select(&[0_u32, 1, 7, 30, 90][..]);
    let bound = || {
        prop_oneof![
            date(),
            created_day(),
            date().prop_map(|day| format!("{day}T12:00:00Z")),
            date().prop_map(|day| format!("{day}T02:00:00+02:00")),
        ]
    };
    prop_oneof![
        days().prop_map(|days| LastEditedSpec::Rolling { days }),
        days().prop_map(|days| LastEditedSpec::OlderThan { days }),
        (bound(), bound()).prop_map(|(start, end)| LastEditedSpec::Range { start, end }),
    ]
}

/// `text` with the case of its letters swapped.
fn other_case(text: &str) -> String {
    text.chars()
        .flat_map(|c| {
            if c.is_lowercase() {
                c.to_uppercase().collect::<Vec<_>>()
            } else {
                c.to_lowercase().collect()
            }
        })
        .collect()
}

/// The operands a stored value is asked about with: itself, in the other
/// case, a part of it, and what its item would be.
fn operands(value: Value) -> Vec<PropertyValue> {
    let texts = |value: String| {
        let head = value.chars().take(2).collect::<String>().to_uppercase();
        let tail = value.chars().skip(1).collect::<String>();
        [other_case(&value), value, head, tail]
            .into_iter()
            .map(|value| PropertyValue::Text { value })
    };
    match value {
        Value::Text(v) => texts(v).collect(),
        Value::Num(value) => vec![PropertyValue::Num { value }],
        Value::Date(value) => vec![PropertyValue::Date { value }],
        Value::Ref(slot) => vec![PropertyValue::Ref { value: id(slot) }],
        Value::Bool(value) => vec![PropertyValue::Text {
            value: value.to_string(),
        }],
        Value::List(items) => items
            .into_iter()
            .flat_map(|item| match item {
                Item::Num(value) => vec![PropertyValue::Num { value }],
                Item::Text(value) => vec![
                    PropertyValue::Text {
                        value: value.clone(),
                    },
                    PropertyValue::Text {
                        value: other_case(&value),
                    },
                    PropertyValue::Ref {
                        value: value.clone(),
                    },
                    PropertyValue::Date { value },
                ],
            })
            .collect(),
    }
}

fn operand(key: &'static str) -> BoxedStrategy<PropertyValue> {
    let near = |value: BoxedStrategy<Value>| value.prop_flat_map(|v| select(operands(v))).boxed();
    match key {
        "todo_state" => near(string(&STATES).prop_map(Value::Text).boxed()),
        "priority" => prop_oneof![
            near(string(&PRIORITIES).prop_map(Value::Text).boxed()),
            select(&[1.0, 2.0, 2.5][..]).prop_map(|value| PropertyValue::Num { value }),
        ]
        .boxed(),
        "due_date" | "scheduled_date" => date()
            .prop_map(|value| PropertyValue::Date { value })
            .boxed(),
        "space" => string(&SPACES)
            .prop_map(|value| PropertyValue::Ref { value })
            .boxed(),
        "starts" | "slots" => prop_oneof![
            (any::<bool>(), prop_oneof![date(), string(&MOMENT_OPERANDS)]).prop_map(
                |(typed, value)| if typed {
                    PropertyValue::Date { value }
                } else {
                    PropertyValue::Text { value }
                }
            ),
            near(fitting(key)),
        ]
        .boxed(),
        _ => prop_oneof![4 => near(fitting(key)), 1 => near(scalar())].boxed(),
    }
}

/// A range on a datetime key is from one day or moment to another.
fn range_end(key: &'static str) -> BoxedStrategy<PropertyValue> {
    match key {
        "starts" | "slots" => prop_oneof![date(), string(&MOMENT_OPERANDS)]
            .prop_map(|value| PropertyValue::Text { value })
            .boxed(),
        _ => operand(key),
    }
}

fn property_filter() -> impl Strategy<Value = FilterPrimitive> {
    let key = prop_oneof![
        5 => select(&KEYS[..]),
        2 => select(&BLOCK_KEYS[..]),
        1 => select(&["template", "journal-template", "nowhere"][..]),
    ];
    key.prop_flat_map(|key| {
        let compare: [fn(PropertyValue) -> PropertyPredicate; 8] = [
            |value| PropertyPredicate::Eq { value },
            |value| PropertyPredicate::Ne { value },
            |value| PropertyPredicate::Lt { value },
            |value| PropertyPredicate::Gt { value },
            |value| PropertyPredicate::Lte { value },
            |value| PropertyPredicate::Gte { value },
            |value| PropertyPredicate::Contains { value },
            |value| PropertyPredicate::StartsWith { value },
        ];
        prop_oneof![
            1 => Just(PropertyPredicate::Exists),
            1 => Just(PropertyPredicate::NotExists),
            8 => (select(compare.to_vec()), operand(key)).prop_map(|(op, value)| op(value)),
            2 => (range_end(key), range_end(key))
                .prop_map(|(from, to)| PropertyPredicate::Between { from, to }),
        ]
        .prop_map(move |predicate| FilterPrimitive::HasProperty {
            key: key.to_owned(),
            predicate,
        })
    })
}

fn some_of(pool: &'static [&'static str]) -> impl Strategy<Value = Vec<String>> {
    prop::collection::vec(string(pool), 0..3)
}

/// Every primitive an advanced query takes but the one that holds a filter,
/// which `filter` adds. `every_allowed_primitive_is_generated` fails for one
/// that is missing.
pub(super) fn primitive() -> impl Strategy<Value = FilterPrimitive> {
    let slot = || (0..SLOTS).prop_map(id);
    let tag = || tag_slot().prop_map(id);
    let page = || (0..PAGES).prop_map(id);
    let day = || option::of(created_day());
    prop_oneof![
        3 => tag().prop_map(|tag| FilterPrimitive::Tag { tag }),
        1 => tag().prop_map(|tag| FilterPrimitive::TagOrRef { tag }),
        2 => tag().prop_map(|tag| FilterPrimitive::TagUnder { tag }),
        1 => slot().prop_map(|parent| FilterPrimitive::ChildOf { parent }),
        2 => (string(&GLOBS), any::<bool>())
            .prop_map(|(pattern, exclude)| FilterPrimitive::PathGlob { pattern, exclude }),
        8 => property_filter(),
        2 => last_edited().prop_map(|spec| FilterPrimitive::LastEdited { spec }),
        1 => string(&SPACES).prop_map(|space_id| FilterPrimitive::Space { space_id }),
        1 => (some_of(&PRIORITIES), any::<bool>(), any::<bool>()).prop_map(
            |(values, is_null, exclude)| FilterPrimitive::Priority { values, is_null, exclude }
        ),
        1 => (some_of(&STATES), any::<bool>(), any::<bool>()).prop_map(
            |(values, is_null, exclude)| FilterPrimitive::State { values, is_null, exclude }
        ),
        1 => (some_of(&["page", "tag", "content"]), any::<bool>())
            .prop_map(|(values, exclude)| FilterPrimitive::BlockType { values, exclude }),
        1 => date_predicate().prop_map(|predicate| FilterPrimitive::DueDate { predicate }),
        1 => date_predicate().prop_map(|predicate| FilterPrimitive::Scheduled { predicate }),
        1 => (day(), day())
            .prop_map(|(after, before)| FilterPrimitive::Created { after, before }),
        1 => slot().prop_map(|target| FilterPrimitive::LinksTo { target }),
        1 => page().prop_map(|source| FilterPrimitive::LinkedFrom { source }),
    ]
}

pub(super) fn relation() -> impl Strategy<Value = Relation> {
    prop_oneof![
        Just(Relation::Page),
        Just(Relation::LinksTo),
        Just(Relation::LinkedFrom),
        Just(Relation::Below),
        prop::sample::select(vec!["author", "people", "note", "names", "nobody"]).prop_map(|key| {
            Relation::Property {
                key: key.to_owned(),
            }
        }),
    ]
}

/// A tree of up to four levels over every primitive.
pub(super) fn filter() -> impl Strategy<Value = FilterExpr> {
    primitive()
        .prop_map(FilterExpr::leaf)
        .prop_recursive(4, 16, 3, |inner| {
            let children = || prop::collection::vec(inner.clone(), 0..4);
            prop_oneof![
                2 => children().prop_map(|children| FilterExpr::And { children }),
                2 => children().prop_map(|children| FilterExpr::Or { children }),
                2 => inner.clone().prop_map(|child| FilterExpr::Not { child: Box::new(child) }),
                1 => inner.clone().prop_map(|matcher| {
                    FilterExpr::leaf(FilterPrimitive::HasParentMatching {
                        matcher: Box::new(matcher),
                    })
                }),
                1 => (relation(), inner.clone()).prop_map(|(by, matcher)| {
                    FilterExpr::leaf(FilterPrimitive::Related { by, matcher: Box::new(matcher) })
                }),
            ]
        })
}

// ── Sorts ───────────────────────────────────────────────────────────────

/// Every column a query sorts by; `Vault::sort_value` says what each reads.
const SORT_COLUMNS: [SortColumn; 9] = [
    SortColumn::Created,
    SortColumn::LastEdited,
    SortColumn::Position,
    SortColumn::Priority,
    SortColumn::Title,
    SortColumn::Content,
    SortColumn::DueDate,
    SortColumn::ScheduledDate,
    SortColumn::TaskState,
];

/// Up to three keys, now and then the same one twice.
pub(super) fn sort() -> impl Strategy<Value = Vec<SortKey>> {
    let source = prop_oneof![
        select(&SORT_COLUMNS[..]).prop_map(|name| SortSource::Column { name }),
        string(&KEYS).prop_map(|key| SortSource::Property { key }),
    ];
    let key = (source, any::<bool>()).prop_map(|(source, desc)| SortKey { source, desc });
    prop::collection::vec(key, 0..4)
}

// ── Groups and summaries ────────────────────────────────────────────────

pub(super) fn group_key() -> impl Strategy<Value = GroupKey> {
    use DateBucketUnit::{Day, Month, Week};
    use DateField::{Created, Due, LastEdited, Scheduled};
    prop_oneof![
        1 => Just(GroupKey::Tag),
        1 => Just(GroupKey::Page),
        1 => Just(GroupKey::State),
        1 => Just(GroupKey::BlockType),
        1 => Just(GroupKey::Priority),
        // State, Priority and the dates have keys of their own.
        4 => string(&KEYS).prop_map(|key| GroupKey::Property { key }),
        3 => (
            select(vec![Due, Scheduled, Created, LastEdited]),
            select(vec![Day, Week, Month]),
        )
            .prop_map(|(source, unit)| GroupKey::DateBucket { source, unit }),
    ]
}

pub(super) fn summaries() -> impl Strategy<Value = Vec<AggregateSpec>> {
    use AggOp::{Avg, Count, Max, Min, Sum};
    let column = select(vec![AggregateColumn::Priority, AggregateColumn::Position]);
    let target = prop_oneof![
        1 => column.prop_map(|name| AggregateTarget::Column { name }),
        3 => string(&KEYS).prop_map(|key| AggregateTarget::Property { key }),
    ];
    let spec = (
        select(vec![Count, Sum, Avg, Min, Max]),
        option::weighted(0.9, target),
    )
        .prop_map(|(op, target)| AggregateSpec { op, target });
    prop::collection::vec(spec, 0..4)
}
