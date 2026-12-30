//! The reference answer: what a [`FilterExpr`] matches over the rows of a
//! [`Vault`], one plain function per primitive.
//!
//! Written from `docs/architecture/filters.md`, never from the SQL: it names
//! no table, no column and no compiler function, so that the two can only
//! agree by both being right. When they disagree, the document decides, and
//! when the document is silent, it gains the sentence.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::mem::discriminant;

use agaric_core::title_sort::title_sort_key;

use super::super::{
    AggOp, AggregateColumn, AggregateSpec, AggregateTarget, DateBucketUnit, DateField, GroupKey,
    SortColumn, SortKey, SortSource,
};
use super::model::{
    DEFINITIONS, Item, Kind, OPTIONS, Row, SPACES, Value, Vault, created_ms, id, kind,
};
use crate::filters::FilterExpr;
use crate::filters::primitive::{
    DatePredicate, FilterPrimitive, LastEditedSpec, PropertyPredicate, PropertyValue, Relation,
};

const DAY_MS: i64 = 86_400_000;

impl Vault {
    /// The slots a query with `filter` and nothing else returns, in slot order.
    pub(super) fn answer(&self, filter: &FilterExpr) -> Vec<usize> {
        let wants_templates = asks_for_templates(filter, true);
        self.rows
            .iter()
            .filter(|(slot, row)| {
                row.space == 0
                    && !row.trashed
                    && !row.props.contains_key("saved_view")
                    && (wants_templates || !self.is_placeholder(**slot))
                    && self.matches(filter, **slot)
            })
            .map(|(slot, _)| *slot)
            .collect()
    }

    /// Whether `slot` belongs to a template page, or is a task of the journal
    /// template: text waiting to be copied, not notes.
    fn is_placeholder(&self, slot: usize) -> bool {
        let page_is = |key: &str| {
            self.page_of(slot).is_some_and(|page| {
                self.rows[&page].props.get(key) == Some(&Value::Text("true".to_owned()))
            })
        };
        page_is("template") || (self.rows[&slot].todo.is_some() && page_is("journal-template"))
    }

    pub(super) fn matches(&self, filter: &FilterExpr, slot: usize) -> bool {
        match filter {
            FilterExpr::Leaf { primitive } => self.matches_leaf(primitive, slot),
            FilterExpr::And { children } => children.iter().all(|c| self.matches(c, slot)),
            FilterExpr::Or { children } => children.iter().any(|c| self.matches(c, slot)),
            FilterExpr::Not { child } => !self.matches(child, slot),
        }
    }

    /// A new primitive stops this from compiling: say here what it means,
    /// then add it to `generate::primitive`.
    fn matches_leaf(&self, leaf: &FilterPrimitive, slot: usize) -> bool {
        let row = &self.rows[&slot];
        match leaf {
            FilterPrimitive::Tag { tag } => self
                .tag_and_nested(tag)
                .iter()
                .any(|t| self.carries(row, *t)),
            FilterPrimitive::TagOrRef { tag } => self
                .slot_of(tag)
                .is_some_and(|tag| row.tags.contains(&tag) || self.names(row, tag)),
            FilterPrimitive::TagUnder { tag } => self
                .tag_and_nested(tag)
                .iter()
                .any(|t| self.carries(row, *t) || self.inherits(slot, *t)),
            FilterPrimitive::ChildOf { parent } => row.parent.map(id).as_ref() == Some(parent),
            FilterPrimitive::PathGlob { pattern, exclude } => {
                let patterns = either(&pattern.to_ascii_lowercase());
                let title = self.page_of(slot).map(|page| self.rows[&page].content());
                patterns.is_empty()
                    || title.is_some_and(|title| title_matches(&patterns, &title)) != *exclude
            }
            FilterPrimitive::HasProperty { key, predicate } => {
                matches_property(row, key, predicate)
            }
            FilterPrimitive::LastEdited { spec } => {
                self.matches_last_edited(spec, self.last_edited_ms(slot))
            }
            FilterPrimitive::Space { space_id } => SPACES[row.space] == space_id,
            FilterPrimitive::Priority {
                values,
                is_null,
                exclude,
            } => membership(row.priority.as_ref(), values, *is_null, *exclude),
            FilterPrimitive::State {
                values,
                is_null,
                exclude,
            } => membership(row.todo.as_ref(), values, *is_null, *exclude),
            FilterPrimitive::BlockType { values, exclude } => {
                values.iter().any(|v| v == block_type(slot)) != *exclude
            }
            FilterPrimitive::DueDate { predicate } => matches_date(row.due.as_deref(), predicate),
            FilterPrimitive::Scheduled { predicate } => {
                matches_date(row.scheduled.as_deref(), predicate)
            }
            FilterPrimitive::Created { after, before } => {
                let created = created_ms(slot);
                after
                    .as_ref()
                    .is_none_or(|day| created >= day_start_ms(day))
                    && before
                        .as_ref()
                        .is_none_or(|day| created < day_start_ms(day))
            }
            FilterPrimitive::LinksTo { target } => {
                !row.is_query && row.links.iter().any(|l| id(*l) == *target)
            }
            FilterPrimitive::LinkedFrom { source } => self.rows.iter().any(|(other, r)| {
                !r.trashed
                    && !r.is_query
                    && self.page_of(*other).map(id).as_ref() == Some(source)
                    && r.links.contains(&slot)
            }),
            FilterPrimitive::HasParentMatching { matcher } => row
                .parent
                .is_some_and(|parent| self.matches(matcher, parent)),
            FilterPrimitive::Related { by, matcher } => {
                self.related(slot, by).into_iter().any(|other| {
                    let page = &self.rows[&other];
                    page.space == row.space && !page.trashed && self.matches(matcher, other)
                })
            }
            FilterPrimitive::Orphan
            | FilterPrimitive::Stub
            | FilterPrimitive::HasNoInboundLinks
            | FilterPrimitive::Regex { .. }
            | FilterPrimitive::CaseSensitive { .. }
            | FilterPrimitive::WholeWord { .. }
            | FilterPrimitive::Snippet { .. } => {
                panic!("an advanced query refuses {leaf:?}, so it has no answer")
            }
        }
    }

    /// The rows `by` leads to from `slot`.
    fn related(&self, slot: usize, by: &Relation) -> Vec<usize> {
        let row = &self.rows[&slot];
        let pages = |slots: &[usize]| -> Vec<usize> {
            slots
                .iter()
                .copied()
                .filter(|s| kind(*s) == Kind::Page)
                .collect()
        };
        match by {
            Relation::Page => self.page_of(slot).into_iter().collect(),
            Relation::LinksTo if row.is_query => Vec::new(),
            Relation::LinksTo => pages(&row.links),
            Relation::LinkedFrom => self
                .rows
                .iter()
                .filter(|(_, r)| !r.trashed && !r.is_query && r.links.contains(&slot))
                .filter_map(|(other, _)| self.page_of(*other))
                .collect(),
            Relation::Below => self
                .rows
                .keys()
                .copied()
                .filter(|other| self.is_under(*other, slot))
                .collect(),
            Relation::Property { key } => match row.props.get(key) {
                Some(Value::Ref(held)) => pages(&[*held]),
                Some(Value::List(items)) => pages(
                    &items
                        .iter()
                        .filter_map(|item| match item {
                            Item::Text(text) => self.slot_of(text),
                            Item::Num(_) => None,
                        })
                        .collect::<Vec<_>>(),
                ),
                _ => Vec::new(),
            },
        }
    }

    fn is_under(&self, slot: usize, above: usize) -> bool {
        self.rows[&slot]
            .parent
            .is_some_and(|parent| parent == above || self.is_under(parent, above))
    }

    /// Attached, or written in the text of anything but a query block: a query
    /// names a tag to look for it.
    fn carries(&self, row: &Row, tag: usize) -> bool {
        row.tags.contains(&tag) || (!row.is_query && self.names(row, tag))
    }

    /// Written in the text, and not in the Trash.
    fn names(&self, row: &Row, tag: usize) -> bool {
        row.inline_tags.contains(&tag) && self.rows.get(&tag).is_some_and(|tag| !tag.trashed)
    }

    fn slot_of(&self, wanted: &str) -> Option<usize> {
        self.rows.keys().copied().find(|slot| id(*slot) == wanted)
    }

    /// The page a row is on: the nearest page above it, itself included.
    pub(super) fn page_of(&self, slot: usize) -> Option<usize> {
        if kind(slot) == Kind::Page {
            return Some(slot);
        }
        self.page_of(self.rows[&slot].parent?)
    }

    /// `tag` and every live tag of its space whose name is under its name.
    fn tag_and_nested(&self, tag: &str) -> Vec<usize> {
        let Some(root) = self.slot_of(tag) else {
            return Vec::new();
        };
        let prefix = format!("{}/", self.rows[&root].text).to_ascii_lowercase();
        let nested = self.rows.iter().filter(|(slot, row)| {
            kind(**slot) == Kind::Tag
                && !row.trashed
                && row.space == self.rows[&root].space
                && row.text.to_ascii_lowercase().starts_with(&prefix)
        });
        std::iter::once(root)
            .chain(nested.map(|(slot, _)| *slot))
            .collect()
    }

    /// Whether a row above `slot` has `tag` attached. A tag written in text
    /// is not inherited.
    fn inherits(&self, slot: usize, tag: usize) -> bool {
        self.rows[&slot].parent.is_some_and(|parent| {
            self.rows[&parent].tags.contains(&tag) || self.inherits(parent, tag)
        })
    }

    pub(super) fn last_edited_ms(&self, slot: usize) -> i64 {
        self.rows[&slot]
            .edited
            .op_ms(self.now_ms)
            .unwrap_or_else(|| created_ms(slot))
    }

    fn matches_last_edited(&self, spec: &LastEditedSpec, edited: i64) -> bool {
        match spec {
            LastEditedSpec::Rolling { days } => edited >= self.now_ms - i64::from(*days) * DAY_MS,
            LastEditedSpec::OlderThan { days } => edited < self.now_ms - i64::from(*days) * DAY_MS,
            LastEditedSpec::Range { start, end } => {
                let last_ms = |day: &str| {
                    let day: chrono::NaiveDate = day.parse().unwrap();
                    day_start_ms(&day.succ_opt().unwrap().to_string()) - 1
                };
                let bound = |text: &str, day: &dyn Fn(&str) -> i64| {
                    if text.contains('T') {
                        chrono::DateTime::parse_from_rfc3339(text)
                            .unwrap()
                            .timestamp_millis()
                    } else {
                        day(text)
                    }
                };
                (bound(start, &day_start_ms)..=bound(end, &last_ms)).contains(&edited)
            }
        }
    }
}

// ── Order ───────────────────────────────────────────────────────────────

/// What a sort key reads off a row.
#[derive(PartialEq, PartialOrd)]
enum SortValue {
    Number(f64),
    Text(String),
}

impl SortValue {
    /// Text compares without regard to case or accents.
    fn text(text: &str) -> Self {
        Self::Text(title_sort_key(text))
    }

    /// The place of `held` in `options`, or `held` itself when it is none of
    /// them. Numbers come before text, so the options do.
    fn option(options: &[&str], held: &str) -> Self {
        options.iter().position(|o| *o == held).map_or_else(
            || Self::text(held),
            |place| Self::Number(f64::from(u32::try_from(place).unwrap())),
        )
    }
}

impl Vault {
    /// `slots` in the order of `sort`: key by key, a row without a key's value
    /// after those with one whichever way the key runs, pages whose titles sort
    /// the same newest first, and rows still tied newest first.
    pub(super) fn sorted(&self, mut slots: Vec<usize>, sort: &[SortKey]) -> Vec<usize> {
        slots.sort_by(|a, b| {
            sort.iter()
                .map(|key| match key.source {
                    SortSource::Column {
                        name: SortColumn::Title,
                    } => self
                        .compare_by(key, *a, *b)
                        .then_with(|| self.page_of(*b).map(id).cmp(&self.page_of(*a).map(id))),
                    _ => self.compare_by(key, *a, *b),
                })
                .find(|order| order.is_ne())
                .unwrap_or_else(|| id(*b).cmp(&id(*a)))
        });
        slots
    }

    fn compare_by(&self, key: &SortKey, a: usize, b: usize) -> Ordering {
        let value = |slot| match &key.source {
            SortSource::Column { name } => self.sort_value(*name, slot),
            SortSource::Property { key } => self.property_sort_value(key, slot),
            SortSource::Relevance => {
                panic!("relevance is a score of the full-text index, not of a row")
            }
        };
        match (value(a), value(b)) {
            (Some(a), Some(b)) => {
                let order = a.partial_cmp(&b).unwrap();
                if key.desc { order.reverse() } else { order }
            }
            (a, b) => a.is_none().cmp(&b.is_none()),
        }
    }

    /// A new sort column stops this from compiling: say here what it reads,
    /// then add it to `generate::SORT_COLUMNS`.
    fn sort_value(&self, column: SortColumn, slot: usize) -> Option<SortValue> {
        let row = &self.rows[&slot];
        #[allow(
            clippy::cast_precision_loss,
            reason = "a moment in ms is far below 2^53"
        )]
        let whole = |n: i64| SortValue::Number(n as f64);
        match column {
            SortColumn::Created => Some(SortValue::Text(id(slot))),
            SortColumn::LastEdited => Some(whole(self.last_edited_ms(slot))),
            SortColumn::Position => row.position.map(whole),
            SortColumn::Priority => row.priority.clone().map(SortValue::Text),
            SortColumn::Title => self
                .page_of(slot)
                .map(|page| SortValue::text(&self.rows[&page].content())),
            SortColumn::Content => Some(row.content())
                .filter(|text| !text.is_empty())
                .map(|text| SortValue::text(&text)),
            SortColumn::DueDate => row.due.clone().map(SortValue::Text),
            SortColumn::ScheduledDate => row.scheduled.clone().map(SortValue::Text),
            SortColumn::TaskState => row
                .todo
                .as_deref()
                .map(|state| SortValue::option(&["TODO", "DOING", "DONE", "CANCELLED"], state)),
        }
    }

    /// A property in the order of its type: a checkbox as 0 or 1, a select by
    /// its option's place, a page by its text, a list by its first item. A page
    /// with no text is no value.
    fn property_sort_value(&self, key: &str, slot: usize) -> Option<SortValue> {
        let declared = DEFINITIONS
            .iter()
            .find(|(space, name, ..)| *space == 0 && *name == key)
            .map(|(_, _, value_type, _)| *value_type);
        let text = |held: &str| match declared {
            Some("select") => SortValue::option(&OPTIONS, held),
            _ => SortValue::text(held),
        };
        let page = |slot: usize| {
            let title = self.rows[&slot].content();
            (!title.is_empty()).then(|| text(&title))
        };
        Some(match self.rows[&slot].props.get(key)? {
            Value::Text(held) | Value::Date(held) => text(held),
            Value::Num(held) => SortValue::Number(*held),
            Value::Bool(held) => SortValue::Number(f64::from(u8::from(*held))),
            Value::Ref(target) => page(*target)?,
            Value::List(items) => match items.first()? {
                Item::Num(held) => SortValue::Number(*held),
                Item::Text(held) => match self.slot_of(held) {
                    Some(target) if declared == Some("ref") => page(target)?,
                    _ => text(held),
                },
            },
        })
    }
}

// ── Groups and summaries ────────────────────────────────────────────────

/// A group: its label, and every row in it.
pub(super) type Group = (String, Vec<usize>);

impl Vault {
    /// `slots` by `key`, the largest group first, then by label, and `none`
    /// last. A row sits once in the group of each value it has, and in `none`
    /// when it has none:
    /// but a row with no tag is in no group of a grouping by tag.
    pub(super) fn grouped(&self, slots: &[usize], key: &GroupKey) -> Vec<Group> {
        let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for slot in slots {
            let labels = self.labels(*slot, key);
            if labels.is_empty() && !matches!(key, GroupKey::Tag) {
                groups.entry("none".to_owned()).or_default().push(*slot);
            }
            for label in labels {
                groups.entry(label).or_default().push(*slot);
            }
        }
        let mut groups: Vec<Group> = groups.into_iter().collect();
        groups.sort_by_key(|(label, slots)| (label == "none", std::cmp::Reverse(slots.len())));
        groups
    }

    /// A new group key stops this from compiling: say here what it reads,
    /// then add it to `generate::group_key`.
    fn labels(&self, slot: usize, key: &GroupKey) -> BTreeSet<String> {
        let row = &self.rows[&slot];
        match key {
            GroupKey::Tag => row.tags.iter().map(|tag| id(*tag)).collect(),
            GroupKey::Page => self.page_of(slot).map(id).into_iter().collect(),
            GroupKey::State => row.todo.iter().cloned().collect(),
            GroupKey::BlockType => BTreeSet::from([block_type(slot).to_owned()]),
            GroupKey::Priority => row.priority.iter().cloned().collect(),
            GroupKey::Property { key } => row.props.get(key).map(value_labels).unwrap_or_default(),
            GroupKey::DateBucket { source, unit } => {
                let day = match source {
                    DateField::Due => row.due.clone(),
                    DateField::Scheduled => row.scheduled.clone(),
                    DateField::Created => Some(local_day(created_ms(slot))),
                    DateField::LastEdited => Some(local_day(self.last_edited_ms(slot))),
                };
                day.map(|day| {
                    let day: chrono::NaiveDate = day.parse().unwrap();
                    match unit {
                        DateBucketUnit::Day => day.to_string(),
                        DateBucketUnit::Week => {
                            day.week(chrono::Weekday::Mon).first_day().to_string()
                        }
                        DateBucketUnit::Month => day.format("%Y-%m").to_string(),
                    }
                })
                .into_iter()
                .collect()
            }
        }
    }

    /// A summary over `slots`: a count, or a value that is `None` when no row
    /// has a number to take in.
    pub(super) fn summary(&self, slots: &[usize], spec: &AggregateSpec) -> Option<f64> {
        let Some(target) = &spec.target else {
            return (spec.op == AggOp::Count).then(|| count(slots.len()));
        };
        let numbers: Vec<f64> = slots
            .iter()
            .filter_map(|s| self.number(*s, target))
            .collect();
        let sum = numbers.iter().sum::<f64>();
        match spec.op {
            AggOp::Count => Some(count(numbers.len())),
            _ if numbers.is_empty() => None,
            AggOp::Sum => Some(sum),
            AggOp::Avg => Some(sum / count(numbers.len())),
            AggOp::Min => numbers.into_iter().reduce(f64::min),
            AggOp::Max => numbers.into_iter().reduce(f64::max),
        }
    }

    /// The number a row has to summarise: one stored as such, or a text that
    /// is one, unless the key is declared to hold something else.
    fn number(&self, slot: usize, target: &AggregateTarget) -> Option<f64> {
        let row = &self.rows[&slot];
        match target {
            AggregateTarget::Column { name } => match name {
                AggregateColumn::Priority => row.priority.as_ref()?.parse().ok(),
                #[allow(clippy::cast_precision_loss, reason = "positions are small")]
                AggregateColumn::Position => row.position.map(|p| p as f64),
            },
            AggregateTarget::Property { key } => match row.props.get(key)? {
                Value::Num(number) => Some(*number),
                Value::Text(text) => {
                    // A number to the app itself, whatever the space says.
                    let built_in = key == "repeat-count";
                    let texts = DEFINITIONS
                        .iter()
                        .find(|(space, declared, ..)| *space == 0 && declared == key)
                        .is_none_or(|(_, _, kind, _)| matches!(*kind, "text" | "select" | "url"));
                    (texts && !built_in).then(|| text.parse().ok()).flatten()
                }
                _ => None,
            },
        }
    }
}

fn count(rows: usize) -> f64 {
    f64::from(u32::try_from(rows).unwrap())
}

fn local_day(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap()
        .with_timezone(&chrono::Local)
        .format("%Y-%m-%d")
        .to_string()
}

/// A value as a group shows it.
fn value_labels(value: &Value) -> BTreeSet<String> {
    let one = match value {
        Value::Text(text) | Value::Date(text) => text.clone(),
        Value::Num(number) => number.to_string(),
        Value::Ref(slot) => id(*slot),
        Value::Bool(yes) => yes.to_string(),
        Value::List(items) => {
            return items
                .iter()
                .map(|item| match item {
                    Item::Text(text) => text.clone(),
                    Item::Num(number) => number.to_string(),
                })
                .collect();
        }
    };
    BTreeSet::from([one])
}

/// Whether the filter asks for rows carrying a template property, as opposed
/// to asking to leave them out.
pub(super) fn asks_for_templates(filter: &FilterExpr, wanted: bool) -> bool {
    match filter {
        FilterExpr::Leaf { primitive } => match primitive {
            FilterPrimitive::HasProperty { key, predicate } => {
                let leaves_out = matches!(
                    predicate,
                    PropertyPredicate::NotExists | PropertyPredicate::Ne { .. }
                );
                (key == "template" || key == "journal-template") && leaves_out != wanted
            }
            _ => primitive
                .matcher()
                .is_some_and(|matcher| asks_for_templates(matcher, wanted)),
        },
        FilterExpr::And { children } | FilterExpr::Or { children } => {
            children.iter().any(|c| asks_for_templates(c, wanted))
        }
        FilterExpr::Not { child } => asks_for_templates(child, !wanted),
    }
}

pub(super) fn block_type(slot: usize) -> &'static str {
    match kind(slot) {
        Kind::Page => "page",
        Kind::Tag => "tag",
        Kind::Content => "content",
    }
}

/// A filter that names no value and not the lack of one asks for nothing, so
/// it leaves nothing out either way.
fn membership(held: Option<&String>, values: &[String], or_none: bool, exclude: bool) -> bool {
    (values.is_empty() && !or_none) || held.map_or(or_none, |held| values.contains(held)) != exclude
}

/// Dates compare as text; a row with no date matches only `IsNull`.
fn matches_date(held: Option<&str>, predicate: &DatePredicate) -> bool {
    let Some(held) = held else {
        return matches!(predicate, DatePredicate::IsNull);
    };
    match predicate {
        DatePredicate::IsNull => false,
        DatePredicate::Before { date } => held < date.as_str(),
        DatePredicate::After { date } => held > date.as_str(),
        DatePredicate::OnOrBefore { date } => held <= date.as_str(),
        DatePredicate::OnOrAfter { date } => held >= date.as_str(),
        DatePredicate::On { date } => held == date,
        DatePredicate::Between { from, to } => (from.as_str()..=to.as_str()).contains(&held),
    }
}

pub(super) fn day_start_ms(day: &str) -> i64 {
    day.parse::<chrono::NaiveDate>()
        .unwrap()
        .and_time(chrono::NaiveTime::MIN)
        .and_local_timezone(chrono::Local)
        .earliest()
        .unwrap()
        .timestamp_millis()
}

// ── Properties ──────────────────────────────────────────────────────────

/// What a property comparison asks of a value.
#[derive(Clone, Copy)]
enum Test {
    Order(fn(Ordering) -> bool),
    Contains,
    StartsWith,
}

fn matches_property(row: &Row, key: &str, predicate: &PropertyPredicate) -> bool {
    let (test, operand) = match predicate {
        PropertyPredicate::Exists => return holds_key(row, key),
        PropertyPredicate::NotExists => return !holds_key(row, key),
        // Every row that is not equal, those without the key included.
        PropertyPredicate::Ne { value } => {
            let eq = PropertyPredicate::Eq {
                value: value.clone(),
            };
            return !matches_property(row, key, &eq);
        }
        // One value has to be in the range: two items of a list, one past each
        // end of it, are not.
        PropertyPredicate::Between { from, to } => {
            // Ends of two types span nothing, save where both read as moments
            // or a key of the block compares them as text.
            if discriminant(from) != discriminant(to)
                && !matches!(key, "starts" | "slots")
                && column(row, key).is_none()
            {
                return false;
            }
            let ends = [
                PropertyPredicate::Gte {
                    value: from.clone(),
                },
                PropertyPredicate::Lte { value: to.clone() },
            ];
            return one_value_each(row, key)
                .iter()
                .any(|row| ends.iter().all(|end| matches_property(row, key, end)));
        }
        PropertyPredicate::Eq { value } => (Test::Order(Ordering::is_eq), value),
        PropertyPredicate::Lt { value } => (Test::Order(Ordering::is_lt), value),
        PropertyPredicate::Gt { value } => (Test::Order(Ordering::is_gt), value),
        PropertyPredicate::Lte { value } => (Test::Order(Ordering::is_le), value),
        PropertyPredicate::Gte { value } => (Test::Order(Ordering::is_ge), value),
        PropertyPredicate::Contains { value } => (Test::Contains, value),
        PropertyPredicate::StartsWith { value } => (Test::StartsWith, value),
    };
    if let Some(column) = column(row, key) {
        // A key of the block itself: everything compares as text.
        let operand = match operand {
            PropertyValue::Num { value } => value.to_string(),
            PropertyValue::Text { value }
            | PropertyValue::Ref { value }
            | PropertyValue::Date { value } => value.clone(),
            PropertyValue::DatetimeDay(_) => unreachable!("no request holds one"),
        };
        return column.is_some_and(|held| test_text(&held, test, &operand));
    }
    let Some(held) = row.props.get(key) else {
        return false;
    };
    let equality = matches!(predicate, PropertyPredicate::Eq { .. });
    matches_value(key, held, test, equality, operand)
}

/// `row` once per item of the list it holds under `key`, or as it is.
fn one_value_each(row: &Row, key: &str) -> Vec<Row> {
    let Some(Value::List(items)) = row.props.get(key) else {
        return vec![row.clone()];
    };
    items
        .iter()
        .map(|item| {
            let mut row = row.clone();
            row.props
                .insert(key.to_owned(), Value::List(vec![item.clone()]));
            row
        })
        .collect()
}

fn matches_value(
    key: &str,
    held: &Value,
    test: Test,
    equality: bool,
    operand: &PropertyValue,
) -> bool {
    // The two datetime keys of the space read a day or a moment as such.
    if let (
        "starts" | "slots",
        Test::Order(accepts),
        PropertyValue::Text { value } | PropertyValue::Date { value },
    ) = (key, test, operand)
        && let Some(moment) = Moment::read(value)
    {
        let accepts = |held: &str| accepts(moment.compare(held));
        return match held {
            Value::Date(v) => accepts(v),
            // A day kept as text does not fit the key, so a day misses it.
            Value::Text(v) => equality && matches!(&moment, Moment::Instant(at) if at == v),
            Value::List(items) => any_text(items, accepts),
            _ => false,
        };
    }
    match (operand, held) {
        (PropertyValue::Num { value }, held) => {
            let accepts = |held: f64| match test {
                Test::Order(accepts) => accepts(held.partial_cmp(value).unwrap()),
                Test::Contains | Test::StartsWith => false,
            };
            match held {
                Value::Num(held) => accepts(*held),
                Value::List(items) => items
                    .iter()
                    .any(|item| matches!(item, Item::Num(n) if accepts(*n))),
                _ => false,
            }
        }
        // A text is the same in another case of its letters; an option of a
        // select is not.
        (PropertyValue::Text { value }, Value::Text(held)) if equality && key != "status" => {
            same_letters(held, value)
        }
        (PropertyValue::Text { value }, Value::Text(held)) => test_text(held, test, value),
        // The words `true` and `false` name a checkbox.
        (PropertyValue::Text { value }, Value::Bool(held)) => {
            equality && *value == held.to_string()
        }
        (PropertyValue::Ref { value }, Value::Ref(held)) => test_text(&id(*held), test, value),
        (PropertyValue::Date { value }, Value::Date(held)) => test_text(held, test, value),
        // A key nobody declared keeps a day as text.
        (PropertyValue::Date { value }, Value::Text(held)) => equality && held == value,
        (PropertyValue::Text { value }, Value::List(items)) if equality => {
            any_text(items, |held| same_letters(held, value))
        }
        (
            PropertyValue::Text { value }
            | PropertyValue::Ref { value }
            | PropertyValue::Date { value },
            Value::List(items),
        ) => any_text(items, |held| test_text(held, test, value)),
        (PropertyValue::DatetimeDay(_), _) => unreachable!("no request holds one"),
        _ => false,
    }
}

fn any_text(items: &[Item], accepts: impl Fn(&str) -> bool) -> bool {
    items
        .iter()
        .any(|item| matches!(item, Item::Text(t) if accepts(t)))
}

fn same_letters(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Text compares byte by byte; a part of it is found whatever the case of its
/// letters.
fn test_text(held: &str, test: Test, operand: &str) -> bool {
    match test {
        Test::Order(accepts) => accepts(held.cmp(operand)),
        Test::Contains => held.to_lowercase().contains(&operand.to_lowercase()),
        Test::StartsWith => held.to_lowercase().starts_with(&operand.to_lowercase()),
    }
}

/// The value of a key the block itself holds, `None` for any other key.
fn column(row: &Row, key: &str) -> Option<Option<String>> {
    match key {
        "todo_state" => Some(row.todo.clone()),
        "priority" => Some(row.priority.clone()),
        "due_date" => Some(row.due.clone()),
        "scheduled_date" => Some(row.scheduled.clone()),
        "space" => Some(Some(SPACES[row.space].to_owned())),
        _ => None,
    }
}

fn holds_key(row: &Row, key: &str) -> bool {
    column(row, key).map_or_else(|| row.props.contains_key(key), |held| held.is_some())
}

/// An operand on a datetime key.
enum Moment {
    Day(String),
    /// In the stored form, `2026-11-14T08:30Z`.
    Instant(String),
}

impl Moment {
    fn read(text: &str) -> Option<Self> {
        if text.parse::<chrono::NaiveDate>().is_ok() {
            return Some(Self::Day(text.to_owned()));
        }
        // The generator writes a moment with its zone, to the minute.
        let zoned = text.replace('Z', "+00:00");
        let instant = chrono::DateTime::parse_from_str(&zoned, "%Y-%m-%dT%H:%M%:z").ok()?;
        Some(Self::Instant(
            instant.to_utc().format("%Y-%m-%dT%H:%MZ").to_string(),
        ))
    }

    /// `held` against this moment: a stored moment against a day by the day it
    /// falls on where the device is, anything else as text.
    fn compare(&self, held: &str) -> Ordering {
        match self {
            Self::Instant(instant) => held.cmp(instant),
            Self::Day(day) => {
                let local =
                    chrono::NaiveDateTime::parse_from_str(held, "%Y-%m-%dT%H:%MZ").map(|at| {
                        let at = at.and_utc().with_timezone(&chrono::Local);
                        at.format("%Y-%m-%d").to_string()
                    });
                local.as_deref().unwrap_or(held).cmp(day)
            }
        }
    }
}

// ── Titles ──────────────────────────────────────────────────────────────

/// Whether a page's title matches one of the patterns, ignoring the case of A
/// to Z. One with no wildcard may match anywhere in the title.
fn title_matches(patterns: &[String], title: &str) -> bool {
    let title: Vec<char> = title.to_ascii_lowercase().chars().collect();
    patterns.iter().any(|pattern| {
        let pattern: Vec<char> = pattern.chars().collect();
        if pattern.iter().any(|c| "*?[".contains(*c)) {
            glob(&pattern, &title)
        } else {
            title.windows(pattern.len()).any(|part| part == pattern)
        }
    })
}

/// The patterns `typed` stands for: `a, b` is two, and so is `{a,b}*`. One
/// with nothing in it is none.
fn either(typed: &str) -> Vec<String> {
    if let Some((head, rest)) = typed.split_once('{') {
        let (inner, tail) = rest.split_once('}').expect("a closed brace");
        return inner
            .split(',')
            .map(|one| format!("{head}{one}{tail}"))
            .collect();
    }
    typed
        .split(',')
        .map(|one| one.trim().to_owned())
        .filter(|one| !one.is_empty())
        .collect()
}

fn glob(pattern: &[char], text: &[char]) -> bool {
    match pattern {
        [] => text.is_empty(),
        ['*', rest @ ..] => (0..=text.len()).any(|skip| glob(rest, &text[skip..])),
        ['?', rest @ ..] => !text.is_empty() && glob(rest, &text[1..]),
        ['[', rest @ ..] => {
            let end = rest.iter().position(|c| *c == ']').expect("a closed set");
            let (set, rest) = (&rest[..end], &rest[end + 1..]);
            text.first().is_some_and(|c| in_set(set, *c)) && glob(rest, &text[1..])
        }
        [c, rest @ ..] => text.first() == Some(c) && glob(rest, &text[1..]),
    }
}

fn in_set(set: &[char], c: char) -> bool {
    match set {
        [] => false,
        [from, '-', to, rest @ ..] => (*from..=*to).contains(&c) || in_set(rest, c),
        [one, rest @ ..] => *one == c || in_set(rest, c),
    }
}
