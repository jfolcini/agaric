//! Hand-over: the everyday probe with more of what a person does. Not to be merged as it is.
//!
//! Every step runs the command the app runs and is judged by what it changed on
//! that device's screen: each difference is a write that knew what the device
//! showed. After a settle every slot must show a write no later write had seen.
// Pushed to be read and run, not merged as it is: its steps move into
// `everyday_history_tests.rs` one by one, under the project's lints there.
#![allow(clippy::all, clippy::pedantic, clippy::restriction)]

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::shared_rows;
use super::two_device_move_tests::Device;
use crate::commands as c;
use agaric_core::error::AppError;
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_store::op::OpRef;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Row {
    kind: String,
    parent: Option<String>,
    text: String,
    space: Option<String>,
    trashed: Option<i64>,
    position: i64,
    /// Everything else a person can write on it, by name.
    slots: BTreeMap<String, String>,
}
type Rows = BTreeMap<String, Row>;

struct Write {
    block: String,
    slot: String,
    value: String,
    over: HashSet<usize>,
}

/// A step that can be taken back: its ops, and the screen before and after.
struct Done {
    ops: (i64, i64),
    before: Rows,
    after: Rows,
}
/// An undo that can be redone: the undo's ops, oldest original first.
struct Undone {
    refs: Vec<OpRef>,
    before: Rows,
    after: Rows,
}

const IDS: [&str; 3] = ["device-A", "device-B", "device-C"];
const KEYS: [&str; 3] = ["kind", "stage", "sort"];
const TITLES: [&str; 3] = ["Foo", "Bar", "Tag/red"];
const TAGS: [&str; 3] = ["red", "blue", "green"];
/// How many indices a step that makes blocks, pages or tags takes.
const NEW: usize = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[rustfmt::skip]
enum Kind {
    // What the first probe does.
    Type, Erase, Set, Unset, Todo, Tag, Add, Trash, TrashPage, Restore, Drag, Purge, Undo, Restart,
    // nest
    Indent, Outdent, DragUnder, Reorder, Split, Join,
    // batch
    EditMany, TrashMany, MoveMany, TodoMany, TagMany, SetMany, Paste, PasteInto, Duplicate, AddMany, AddTree,
    // files
    Attach, RenameFile, DropFile, CollectFiles,
    // names
    Alias, Unalias, Rename, NewPage, Link,
    // source
    SourceType, SourceAdd, SourceDrop, SourceSwap, SourceLate,
    // defs
    Define, SetTyped, Options, RenameOption, RenameKey, MergeKey, ChangeType, DropDef, Describe,
    // tags
    NewTag, RenameTag, TagWith, Untag, TagRef, TrashTag, TagPage,
    // days
    Day, Capture, QuickCapture,
    // tasks
    Repeat, Due, Schedule, Priority, Finish,
    // space
    NewSpace, TrashSpace,
    // history
    Redo, RestoreTo, RestoreAll, EmptyTrash, RestoreMany, PurgeMany,
    // import
    Import, Append,
    // late
    TypeLate, SplitLate, JoinLate,
    // rest
    Draft, DraftLate, Revert, OnTagged, MoveUnfit, ConvertUnfit, DropUnfit, Canvas, Card, Connect,
}
use Kind as K;

/// The steps each word of the mode adds.
#[rustfmt::skip]
const GROUPS: [(&str, &[Kind]); 14] = [
    ("nest", &[K::Indent, K::Outdent, K::DragUnder, K::Reorder, K::Split, K::Join]),
    ("batch", &[K::EditMany, K::TrashMany, K::MoveMany, K::TodoMany, K::TagMany, K::SetMany, K::Paste, K::PasteInto, K::Duplicate, K::AddMany, K::AddTree]),
    ("files", &[K::Attach, K::Attach, K::RenameFile, K::DropFile, K::CollectFiles]),
    ("names", &[K::Alias, K::Unalias, K::Rename, K::NewPage, K::Link]),
    ("source", &[K::SourceType, K::SourceAdd, K::SourceDrop, K::SourceSwap, K::SourceLate]),
    ("defs", &[K::Define, K::Define, K::SetTyped, K::SetTyped, K::Options, K::RenameOption, K::RenameKey, K::MergeKey, K::ChangeType, K::DropDef, K::Describe]),
    ("tags", &[K::NewTag, K::RenameTag, K::TagWith, K::TagWith, K::Untag, K::TagRef, K::TrashTag, K::TagPage]),
    ("days", &[K::Day, K::Day, K::Capture, K::QuickCapture]),
    ("tasks", &[K::Repeat, K::Due, K::Schedule, K::Priority, K::Finish, K::Finish]),
    ("space", &[K::NewSpace, K::TrashSpace]),
    ("history", &[K::Redo, K::Redo, K::RestoreTo, K::RestoreAll, K::EmptyTrash, K::RestoreMany, K::PurgeMany]),
    ("import", &[K::Import, K::Append]),
    ("late", &[K::TypeLate, K::TypeLate, K::SplitLate, K::JoinLate]),
    ("rest", &[K::Draft, K::DraftLate, K::Revert, K::Revert, K::OnTagged, K::MoveUnfit, K::ConvertUnfit, K::DropUnfit, K::Canvas, K::Card, K::Connect]),
];

/// One step, by index, so that a history can be replayed with steps left out.
#[derive(Clone, Debug)]
enum Step {
    Do {
        d: usize,
        k: Kind,
        b: usize,
        b2: usize,
        page: usize,
        n: usize,
        tok: char,
        /// The first index a block, page or tag it makes gets.
        new: usize,
    },
    Pull {
        to: usize,
        from: usize,
        order: Vec<usize>,
        cut: bool,
    },
}

struct World {
    devs: Vec<Device>,
    spaces: Vec<Option<String>>,
    /// Blocks, pages and tags by the step that made them: `None` where it was left out.
    blocks: Vec<Option<BlockId>>,
    pages: Vec<Option<BlockId>>,
    tags: Vec<Option<BlockId>>,
    known: HashSet<String>,
    writes: Vec<Write>,
    seen: Vec<HashSet<usize>>,
    toks: BTreeMap<(String, String), ()>,
    erased: BTreeSet<(String, String)>,
    either: BTreeSet<(String, String)>,
    purged: HashSet<String>,
    thrown: BTreeSet<(String, String)>,
    thrown_values: HashSet<(String, String, String)>,
    did: Vec<Vec<Done>>,
    undone: Vec<Vec<Undone>>,
    done_to: Vec<i64>,
    covered: HashSet<String>,
    /// What the app itself put in the Trash after a sync: a merged day or tag.
    tidied: HashSet<String>,
    /// What each device showed before its last pull: an editor open since then.
    stale: Vec<Rows>,
    stale_source: Vec<HashMap<String, c::PageBuffer>>,
    bytes: HashMap<String, Vec<u8>>,
    /// Wrong at once, on the device that took the step.
    local: BTreeMap<String, String>,
    n: usize,
    trace: bool,
}

fn refused(e: &AppError) -> bool {
    matches!(
        e,
        AppError::Validation { .. }
            | AppError::InvalidOperation(_)
            | AppError::NotFound(_)
            | AppError::NonReversible { .. }
    )
}

/// The units of a text that are followed: each typed sign, and each link, tag or ref.
fn units(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(ch) = rest.chars().next() {
        let close = if rest.starts_with("[[") {
            Some("]]")
        } else if rest.starts_with("#[") {
            Some("]")
        } else {
            None
        };
        if let Some(at) = close.and_then(|close| rest.find(close).map(|at| at + close.len())) {
            out.push(rest[..at].to_owned());
            rest = &rest[at..];
            continue;
        }
        if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
            out.push(ch.to_string());
        }
        rest = &rest[ch.len_utf8()..];
    }
    out
}

/// Where a cut never splits a link: the byte offsets between units.
fn cuts(text: &str) -> Vec<usize> {
    let mut out = vec![0];
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let step = if rest.starts_with("[[") {
            rest.find("]]").map(|x| x + 2)
        } else if rest.starts_with("#[") {
            rest.find(']').map(|x| x + 1)
        } else {
            None
        };
        at += step.unwrap_or_else(|| rest.chars().next().unwrap().len_utf8());
        out.push(at);
    }
    out
}

fn slot<'a>(rows: &'a Rows, id: &str, slot: &str) -> &'a str {
    rows.get(id)
        .and_then(|r| r.slots.get(slot))
        .map_or("", |s| s.as_str())
}

/// The live children of `parent`, in order.
fn children(rows: &Rows, parent: &str) -> Vec<String> {
    let mut out: Vec<(i64, &String)> = rows
        .iter()
        .filter(|(_, r)| r.trashed.is_none() && r.parent.as_deref() == Some(parent))
        .map(|(id, r)| (r.position, id))
        .collect();
    out.sort_unstable();
    out.into_iter().map(|x| x.1.clone()).collect()
}

/// The live screen, without what no person sees: ranks as an order, no Trash.
fn screen(rows: &Rows) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (id, r) in rows.iter().filter(|(_, r)| r.trashed.is_none()) {
        let slots: Vec<_> = r.slots.iter().filter(|(_, v)| !v.is_empty()).collect();
        let kids = children(rows, id);
        out.insert(
            id.clone(),
            format!("{:?} {:?} {slots:?} over {kids:?}", r.parent, r.text),
        );
    }
    out
}

async fn active(d: &Device, id: &BlockId) -> Result<ActiveBlockId, AppError> {
    crate::ulid::verify_active(&d.pool, id).await
}

impl World {
    async fn rows(&self, i: usize) -> Rows {
        let pool = &self.devs[i].pool;
        let mut out = Rows::new();
        type B = (
            String,
            String,
            Option<String>,
            String,
            Option<String>,
            Option<i64>,
            Option<i64>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        // dynamic-sql: a test read, not on the app's path
        let blocks: Vec<B> = sqlx::query_as(
            "SELECT id, block_type, parent_id, content, space_id, deleted_at, position, \
             todo_state, priority, due_date, scheduled_date FROM blocks",
        )
        .fetch_all(pool)
        .await
        .unwrap();
        for (id, kind, parent, text, space, trashed, position, todo, prio, due, sched) in blocks {
            let mut slots = BTreeMap::new();
            for (k, v) in [
                ("todo", todo),
                ("priority", prio),
                ("due", due),
                ("sched", sched),
            ] {
                if let Some(v) = v {
                    slots.insert(k.to_owned(), v);
                }
            }
            out.insert(
                id,
                Row {
                    kind,
                    parent,
                    text,
                    space,
                    trashed,
                    position: position.unwrap_or(0),
                    slots,
                },
            );
        }
        type P = (
            String,
            String,
            Option<String>,
            Option<f64>,
            Option<String>,
            Option<String>,
            Option<i64>,
            Option<String>,
        );
        // dynamic-sql: a test read, not on the app's path
        let props: Vec<P> = sqlx::query_as(
            "SELECT block_id, key, value_text, value_num, value_date, value_ref, \
             CAST(value_bool AS INTEGER), CAST(value_list AS TEXT) FROM block_properties",
        )
        .fetch_all(pool)
        .await
        .unwrap();
        for (id, key, text, num, date, r, yes, list) in props {
            let v = text
                .map(|t| t.parse::<f64>().map_or(t, |n| n.to_string()))
                .or(num.map(|n| n.to_string()))
                .or(date)
                .or(r)
                .or(yes.map(|b| (b != 0).to_string()))
                .or(list)
                .unwrap_or_default();
            if let Some(row) = out.get_mut(&id) {
                row.slots.insert(key, v);
            }
        }
        for (sql, name) in [
            ("SELECT block_id, tag_id, 'on' FROM block_tags", "tag:"),
            ("SELECT block_id, id, filename FROM attachments", "file:"),
            (
                "SELECT page_id, lower(alias), alias FROM page_aliases",
                "alias:",
            ),
        ] {
            let held: Vec<(String, String, String)> =
                // dynamic-sql: a test read, not on the app's path
                sqlx::query_as(sql).fetch_all(pool).await.unwrap();
            for (id, what, v) in held {
                if let Some(row) = out.get_mut(&id) {
                    row.slots.insert(format!("{name}{what}"), v);
                }
            }
        }
        // The definitions of a space are slots of its block.
        type D = (String, String, String, Option<String>, i64, Option<String>);
        // dynamic-sql: a test read, not on the app's path
        let defs: Vec<D> = sqlx::query_as(
            "SELECT space_id, key, value_type, options, CAST(multiple AS INTEGER), description \
             FROM property_definitions WHERE space_id IS NOT NULL",
        )
        .fetch_all(pool)
        .await
        .unwrap();
        for (space, key, ty, options, multiple, told) in defs {
            if let Some(row) = out.get_mut(&space) {
                row.slots.insert(
                    format!("def:{key}"),
                    format!("{ty} {options:?} {multiple} {told:?}"),
                );
            }
        }
        out
    }

    fn wrote(&mut self, i: usize, block: &str, slot: &str, value: String) {
        let over = self.seen[i]
            .iter()
            .copied()
            .filter(|w| self.writes[*w].block == block && self.writes[*w].slot == slot)
            .collect();
        self.seen[i].insert(self.writes.len());
        self.writes.push(Write {
            block: block.into(),
            slot: slot.into(),
            value,
            over,
        });
    }

    /// What a step wrote over the same value is a write too: a drag to where the
    /// block is, a task state it had.
    async fn restated(&mut self, d: usize, after: &Rows) {
        // dynamic-sql: a test read, not on the app's path
        let ops: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT DISTINCT block_id, op_type, json_extract(payload, '$.key') FROM op_log \
             WHERE device_id = ? AND seq > ? AND is_replicated = 0 AND block_id IS NOT NULL \
             AND op_type IN ('move_block', 'set_property', 'delete_property')",
        )
        .bind(self.devs[d].id)
        .bind(self.done_to[d])
        .fetch_all(&self.devs[d].pool)
        .await
        .unwrap();
        for (block, op, key) in ops {
            let Some(row) = after.get(&block) else {
                continue;
            };
            let (slot, value) = match key.as_deref().unwrap_or_default() {
                _ if op == "move_block" => ("parent", row.parent.clone().unwrap_or_default()),
                "space" => continue,
                k => {
                    let slot = match k {
                        "todo_state" => "todo",
                        "due_date" => "due",
                        "scheduled_date" => "sched",
                        k => k,
                    };
                    (slot, row.slots.get(slot).cloned().unwrap_or_default())
                }
            };
            self.wrote(d, &block, slot, value);
        }
    }

    fn name(&self, id: &str) -> String {
        let find = |list: &[Option<BlockId>], what: &str| {
            list.iter()
                .position(|p| p.as_ref().is_some_and(|p| p.as_str() == id))
                .map(|n| format!("{what}{n}"))
        };
        find(&self.pages, "page")
            .or_else(|| find(&self.blocks, "block"))
            .or_else(|| find(&self.tags, "tag"))
            .or_else(|| {
                self.spaces
                    .iter()
                    .position(|p| p.as_deref() == Some(id))
                    .map(|n| format!("space{n}"))
            })
            .unwrap_or_else(|| id.to_owned())
    }

    /// Names in place of the ids in `text`.
    fn named(&self, text: &str) -> String {
        let mut text = text.to_owned();
        for id in &self.known {
            if text.contains(id.as_str()) {
                text = text.replace(id.as_str(), &self.name(id));
            }
        }
        text
    }

    /// What device `d`'s step changed on its screen is what it wrote.
    fn saw(&mut self, d: usize, before: &Rows, after: &Rows, by_app: bool) {
        for (id, new) in after {
            let old = before.get(id);
            self.known.insert(id.clone());
            let was = old.map(|o| units(&o.text)).unwrap_or_default();
            let is = units(&new.text);
            for t in &was {
                if !is.contains(t) {
                    self.erased.insert((id.clone(), t.clone()));
                }
            }
            for t in &is {
                let at = (id.clone(), t.clone());
                if !was.contains(t) {
                    if self.toks.insert(at.clone(), ()).is_some() || self.erased.contains(&at) {
                        self.either.insert(at.clone());
                    }
                }
                if is.iter().filter(|x| *x == t).count() > 1 {
                    self.either.insert(at);
                }
            }
            if old.is_none_or(|o| o.parent != new.parent) {
                self.wrote(d, id, "parent", new.parent.clone().unwrap_or_default());
            }
            let keys: BTreeSet<&String> = old
                .into_iter()
                .flat_map(|o| o.slots.keys())
                .chain(new.slots.keys())
                .collect();
            for key in keys {
                let (o, n) = (slot(before, id, key), slot(after, id, key));
                if o != n {
                    self.wrote(d, id, key, n.to_owned());
                }
            }
            match (old.and_then(|o| o.trashed), new.trashed) {
                (Some(_), None) => self.wrote(d, id, "trash", "live".into()),
                (None, Some(_)) => {
                    if by_app {
                        self.tidied.insert(id.clone());
                    } else {
                        self.covered.insert(id.clone());
                    }
                    let above = new
                        .parent
                        .as_ref()
                        .and_then(|p| Some((before.get(p)?, after.get(p)?)));
                    if above.is_none_or(|(o, n)| !(o.trashed.is_none() && n.trashed.is_some())) {
                        self.wrote(d, id, "trash", "trashed".into());
                    }
                }
                _ => {}
            }
        }
        for (id, r) in before.iter().filter(|(id, _)| !after.contains_key(*id)) {
            self.purged.insert(id.clone());
            for t in units(&r.text) {
                self.thrown.insert((id.clone(), t));
            }
            let mut shown: Vec<(String, String)> = r.slots.clone().into_iter().collect();
            shown.push(("parent".into(), r.parent.clone().unwrap_or_default()));
            // What it did not hold is thrown too, as empty.
            for w in &self.writes {
                if &w.block == id && !r.slots.contains_key(&w.slot) && w.slot != "parent" {
                    shown.push((w.slot.clone(), String::new()));
                }
            }
            for (s, v) in shown {
                self.thrown_values.insert((id.clone(), s, v));
            }
        }
    }

    /// Give what a step made its indices, in the order it stands on the screen.
    fn register(&mut self, before: &Rows, after: &Rows, new: usize) {
        for list in [&mut self.blocks, &mut self.pages, &mut self.tags] {
            while list.len() < new + NEW {
                list.push(None);
            }
        }
        let mut made: Vec<(&str, String, i64, &String)> = after
            .iter()
            .filter(|(id, _)| !before.contains_key(*id))
            .map(|(id, r)| (r.kind.as_str(), r.text.clone(), r.position, id))
            .collect();
        made.sort();
        for (kind, list) in [
            ("content", &mut self.blocks),
            ("page", &mut self.pages),
            ("tag", &mut self.tags),
        ] {
            for (at, m) in made.iter().filter(|m| m.0 == kind).take(NEW).enumerate() {
                if self.spaces.iter().flatten().any(|s| s == m.3) {
                    continue;
                }
                list[new + at] = Some(BlockId::from_trusted(m.3));
            }
        }
    }

    /// A step a person could take on what device `i` shows.
    async fn choose(&mut self, i: usize, mode: &str, rng: &mut Rng) -> Option<Step> {
        let rows = self.rows(i).await;
        let live = |list: &[Option<BlockId>]| -> Vec<usize> {
            (0..list.len())
                .filter(|p| {
                    list[*p].as_ref().is_some_and(|id| {
                        rows.get(id.as_str()).is_some_and(|r| r.trashed.is_none())
                    })
                })
                .collect()
        };
        let (pages, blocks) = (live(&self.pages), live(&self.blocks));
        if pages.is_empty() || blocks.is_empty() {
            return None;
        }
        self.n += 1;
        let tok = char::from_u32(0x4E00 + self.n as u32).unwrap();
        let more: Vec<Kind> = GROUPS
            .iter()
            .filter(|(word, _)| mode.split('-').any(|m| m == *word || m == "all"))
            .flat_map(|(_, kinds)| kinds.iter().copied())
            .collect();
        let k = if !more.is_empty() && rng.below(5) < 3 {
            more[rng.below(more.len())]
        } else {
            match rng.below(15) {
                0..=2 => K::Type,
                3 => K::Erase,
                4 => K::Set,
                5 => K::Set,
                6 => K::Unset,
                7 => K::Todo,
                8 => K::Tag,
                9 => K::Add,
                10 if mode.contains("pages") && rng.below(3) == 0 => K::TrashPage,
                10 => K::Trash,
                11 | 12 if mode.contains("purge") && rng.below(2) == 0 => K::Purge,
                11 | 12 => K::Restore,
                _ => K::Drag,
            }
        };
        // Two steps on one block find each other: half of them are on the first few.
        let pick = |rng: &mut Rng, from: &[usize]| {
            let few = if rng.below(2) == 0 {
                from.len().min(3)
            } else {
                from.len()
            };
            from[rng.below(few)]
        };
        Some(Step::Do {
            d: i,
            k,
            b: pick(rng, &blocks),
            b2: pick(rng, &blocks),
            page: pick(rng, &pages),
            n: rng.below(60),
            tok,
            new: self.blocks.len().max(self.pages.len()).max(self.tags.len()),
        })
    }

    async fn last_op(&self, d: usize) -> i64 {
        // dynamic-sql: a test read, not on the app's path
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
            .bind(self.devs[d].id)
            .fetch_one(&self.devs[d].pool)
            .await
            .unwrap()
    }

    /// The rows that changed since they were last told.
    async fn tell(&self, shown: &mut [BTreeMap<String, String>]) {
        for (d, shown) in shown.iter_mut().enumerate() {
            for (id, r) in self
                .rows(d)
                .await
                .iter()
                .filter(|(id, _)| self.known.contains(*id))
            {
                let slots: BTreeMap<&String, &String> = r
                    .slots
                    .iter()
                    .filter(|(k, _)| {
                        !["def:assignee", "def:effort", "def:location", "def:status"]
                            .contains(&k.as_str())
                    })
                    .collect();
                let line = format!(
                    "{} {:?} under {} at {} in {} {}",
                    if r.trashed.is_some() {
                        "TRASHED"
                    } else {
                        "live"
                    },
                    self.named(&r.text),
                    r.parent.as_ref().map_or("-".into(), |p| self.name(p)),
                    r.position,
                    r.space.as_ref().map_or("NO SPACE".into(), |p| self.name(p)),
                    self.named(&format!("{slots:?}"))
                );
                if shown
                    .insert(id.clone(), line.clone())
                    .is_none_or(|l| l != line)
                {
                    println!("      {} {}: {line}", ["A", "B", "C"][d], self.name(id));
                }
            }
        }
    }

    fn wrong(&mut self, kind: &str, told: String) {
        self.local.entry(format!("at once: {kind}")).or_insert(told);
    }

    /// Run `step` where it applies. `false` when it did nothing.
    async fn run(&mut self, step: &Step) -> bool {
        match step {
            Step::Pull {
                to,
                from,
                order,
                cut,
            } => {
                self.pull(*to, *from, order, *cut).await;
                true
            }
            Step::Do {
                d,
                k,
                b,
                b2,
                page,
                n,
                tok,
                new,
            } => {
                let at = At {
                    d: *d,
                    b: *b,
                    b2: *b2,
                    page: *page,
                    n: *n,
                    tok: *tok,
                    new: *new,
                };
                let before = self.rows(*d).await;
                match k {
                    K::Undo => return self.undo(*d, before).await,
                    K::Redo => return self.redo(*d, before).await,
                    K::Restart => {
                        restart(&mut self.devs[*d], n % 2 == 0).await;
                        let after = self.rows(*d).await;
                        self.same("restart", &before, &after);
                        self.saw(*d, &before, &after, true);
                        self.done_to[*d] = self.last_op(*d).await;
                        return true;
                    }
                    _ => {}
                }
                let done = Box::pin(self.act(*k, at, &before)).await;
                self.devs[*d].mat.flush_background().await.unwrap();
                let after = self.rows(*d).await;
                self.register(&before, &after, *new);
                let Some(done) = done else { return false };
                if let Err(e) = &done {
                    assert!(refused(e), "{} {k:?}: {e}", self.devs[*d].id);
                    if self.trace {
                        println!("    refused: {e}");
                    }
                    if before != after {
                        self.wrong(&format!("a refused {k:?} changed something"), String::new());
                    }
                    return false;
                }
                if !matches!(
                    k,
                    K::Erase
                        | K::Revert
                        | K::TypeLate
                        | K::DraftLate
                        | K::SourceLate
                        | K::SourceDrop
                        | K::RestoreTo
                ) && !matches!(k, K::Purge | K::EmptyTrash | K::PurgeMany)
                {
                    self.keeps(*k, &before, &after);
                }
                self.saw(*d, &before, &after, false);
                self.restated(*d, &after).await;
                let last = self.last_op(*d).await;
                if last > self.done_to[*d] {
                    // Undo does not take back a new space, a restore to an earlier point or a
                    // revert from History.
                    if !matches!(
                        k,
                        K::Purge
                            | K::EmptyTrash
                            | K::PurgeMany
                            | K::NewSpace
                            | K::RestoreTo
                            | K::Revert
                    ) && !brought_its_page(&before, &after)
                    {
                        self.did[*d].push(Done {
                            ops: (self.done_to[*d] + 1, last),
                            before,
                            after,
                        });
                    }
                    self.undone[*d].clear();
                }
                self.done_to[*d] = last;
                true
            }
        }
    }

    /// Nothing typed goes away by a step that erases nothing: it is on some block still.
    fn keeps(&mut self, k: Kind, before: &Rows, after: &Rows) {
        let all = |rows: &Rows| -> BTreeSet<String> {
            rows.values().flat_map(|r| units(&r.text)).collect()
        };
        let gone: Vec<String> = all(before).difference(&all(after)).cloned().collect();
        // A new title replaces the old one, and a wholly rewritten block its text.
        if !gone.is_empty() && !matches!(k, K::Rename | K::RenameTag) {
            let told = self.named(&gone.join(" "));
            self.wrong(&format!("{k:?} dropped text"), told);
        }
    }

    fn same(&mut self, what: &str, want: &Rows, is: &Rows) {
        let (a, b) = (screen(want), screen(is));
        if a == b {
            return;
        }
        let ids: BTreeSet<&String> = a.keys().chain(b.keys()).collect();
        let told: Vec<String> = ids
            .into_iter()
            .filter(|id| a.get(*id) != b.get(*id))
            .take(2)
            .map(|id| {
                let r = |x: &BTreeMap<String, String>| {
                    x.get(id).map_or("gone".into(), |t| self.named(t))
                };
                format!("{}: {} NOT {}", self.name(id), r(&b), r(&a))
            })
            .collect();
        self.wrong(&format!("{what} shows something else"), told.join("; "));
    }

    /// Taking back the step that turned `step.0` into `step.1` turned `now.0`
    /// into `now.1`: no text went but what the step wrote, unless the step
    /// took text away itself.
    fn only_its_own(&mut self, what: &str, step: (&Rows, &Rows), now: (&Rows, &Rows)) {
        let of = |rows: &Rows, id: &String| -> BTreeSet<String> {
            rows.get(id)
                .into_iter()
                .flat_map(|r| units(&r.text))
                .collect()
        };
        for id in now.0.keys().filter(|id| now.1.contains_key(*id)) {
            let (was, wrote) = (of(step.0, id), of(step.1, id));
            if !was.is_subset(&wrote) {
                continue;
            }
            let kept = of(now.1, id);
            let gone: Vec<String> = of(now.0, id)
                .into_iter()
                .filter(|t| !kept.contains(t) && !(wrote.contains(t) && !was.contains(t)))
                .collect();
            if !gone.is_empty() {
                let told = format!("{} of {}", self.named(&gone.join(" ")), self.name(id));
                self.wrong(&format!("{what} took more than its step wrote"), told);
            }
        }
    }

    async fn undo(&mut self, d: usize, before: Rows) -> bool {
        let Some(done) = self.did[d].pop() else {
            return false;
        };
        let me = self.devs[d].id;
        let ops: Vec<OpRef> = (done.ops.0..=done.ops.1)
            .rev()
            .map(|seq| OpRef {
                device_id: me.into(),
                seq,
            })
            .collect();
        let dev = &self.devs[d];
        let r = if ops.len() == 1 {
            c::undo_op_inner(&dev.pool, me, &dev.mat, ops[0].clone())
                .await
                .map(|r| vec![r])
        } else {
            c::undo_ops_inner(&dev.pool, me, &dev.mat, ops).await
        };
        dev.mat.flush_background().await.unwrap();
        let after = self.rows(d).await;
        let results = match r {
            Ok(r) => r,
            Err(e) => {
                assert!(refused(&e), "{me}: undo: {e}");
                if self.trace {
                    println!("    undo refused: {e}");
                }
                if before == done.after {
                    self.wrong("undo of the step just taken is refused", e.to_string());
                }
                return false;
            }
        };
        if before == done.after {
            self.same("undo", &done.before, &after);
        }
        self.only_its_own("undo", (&done.before, &done.after), (&before, &after));
        self.saw(d, &before, &after, false);
        self.restated(d, &after).await;
        self.undone[d].push(Undone {
            refs: results.into_iter().map(|r| r.new_op_ref).rev().collect(),
            before,
            after,
        });
        self.done_to[d] = self.last_op(d).await;
        true
    }

    async fn redo(&mut self, d: usize, before: Rows) -> bool {
        let Some(undone) = self.undone[d].pop() else {
            return false;
        };
        let me = self.devs[d].id;
        let from = self.last_op(d).await + 1;
        let level = before == undone.after;
        let mut some = false;
        for r in undone.refs {
            let dev = &self.devs[d];
            match c::redo_page_op_inner(&dev.pool, me, &dev.mat, r.device_id, r.seq).await {
                Ok(_) => some = true,
                Err(e) => {
                    assert!(refused(&e), "{me}: redo: {e}");
                    if self.trace {
                        println!("    redo refused: {e}");
                    }
                    if level {
                        self.wrong("redo of the step just undone is refused", e.to_string());
                    }
                }
            }
        }
        self.devs[d].mat.flush_background().await.unwrap();
        let after = self.rows(d).await;
        if level {
            self.same("redo", &undone.before, &after);
        }
        self.only_its_own("redo", (&undone.before, &undone.after), (&before, &after));
        self.saw(d, &before, &after, false);
        self.restated(d, &after).await;
        let last = self.last_op(d).await;
        if last >= from {
            self.did[d].push(Done {
                ops: (from, last),
                before,
                after,
            });
        }
        self.done_to[d] = last;
        some
    }

    async fn pull(&mut self, to: usize, from: usize, order: &[usize], cut: bool) {
        let before = self.rows(to).await;
        self.stale_source[to].clear();
        for p in self.pages.iter().flatten() {
            if let Ok(b) = c::get_page_buffer_inner(&self.devs[to].pool, p.as_str()).await {
                self.stale_source[to].insert(p.to_string(), b);
            }
        }
        let mut spaces: Vec<String> = order
            .iter()
            .filter_map(|s| self.spaces[*s].clone())
            .collect();
        // Spaces made since are asked for last, as they come after the ones both know.
        if !cut {
            spaces.extend(self.spaces.iter().skip(3).flatten().cloned());
        }
        for s in &spaces {
            import(&self.devs[to], &self.devs[from], s).await;
        }
        if !cut {
            self.bring_op_log(to, from).await;
            self.devs[to].end_session().await;
            let news = self.seen[from].clone();
            self.seen[to].extend(news);
        }
        self.bring_bytes(to, from).await;
        let level = self.rows(to).await;
        // What the app does by itself after a session that changed something.
        let dev = &self.devs[to];
        super::bootstrap::place_space_less_blocks(&dev.pool, &dev.pool, dev.id, &dev.mat)
            .await
            .unwrap();
        crate::repair::repair_after_sync(&dev.pool, &dev.pool, dev.id, &dev.mat).await;
        dev.mat.flush_background().await.unwrap();
        dev.mat.flush_inbound_rebuilds().await.unwrap();
        let after = self.rows(to).await;
        if level != after {
            self.saw(to, &level, &after, true);
            let units_of = |rows: &Rows| -> BTreeSet<String> {
                rows.values()
                    .filter(|r| r.trashed.is_none())
                    .flat_map(|r| units(&r.text))
                    .filter(|u| !u.starts_with('#'))
                    .collect()
            };
            let gone: Vec<String> = units_of(&level)
                .difference(&units_of(&after))
                .cloned()
                .collect();
            if !gone.is_empty() {
                let told = self.named(&gone.join(" "));
                self.wrong("tidying up after a sync dropped live text", told);
            }
        }
        self.done_to[to] = self.last_op(to).await;
        self.stale[to] = before;
    }

    /// Every op `from` holds and `to` lacks, stored as a session stores them.
    async fn bring_op_log(&self, to: usize, from: usize) {
        type Op = (String, i64, Option<String>, String, String, String, i64);
        // dynamic-sql: a test read, not on the app's path
        let ops: Vec<(Op, Option<String>, String)> = sqlx::query_as::<
            _,
            (
                String,
                i64,
                Option<String>,
                String,
                String,
                String,
                i64,
                Option<String>,
                String,
            ),
        >(
            "SELECT device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, \
             origin FROM op_log WHERE device_id <> ? ORDER BY device_id, seq",
        )
        .bind(self.devs[to].id)
        .fetch_all(&self.devs[from].pool)
        .await
        .unwrap()
        .into_iter()
        .map(|r| ((r.0, r.1, r.2, r.3, r.4, r.5, r.6), r.7, r.8))
        .collect();
        // dynamic-sql: a test read, not on the app's path
        let held: Vec<(String, i64)> =
            sqlx::query_as("SELECT device_id, MAX(seq) FROM op_log GROUP BY device_id")
                .fetch_all(&self.devs[to].pool)
                .await
                .unwrap();
        for ((device_id, seq, parent_seqs, hash, op_type, payload, created_at), block_id, origin) in
            ops
        {
            if held.iter().any(|(d, s)| *d == device_id && *s >= seq) {
                continue;
            }
            let record = agaric_store::op_log::OpRecord {
                device_id,
                seq,
                parent_seqs,
                hash,
                op_type,
                payload,
                created_at,
                block_id,
            };
            agaric_engine::dag::ingest_replicated_record(&self.devs[to].pool, &record, &origin)
                .await
                .unwrap();
        }
    }

    /// The file phase: `to` asks `from` for the bytes it lacks.
    async fn bring_bytes(&self, to: usize, from: usize) {
        let sql = "SELECT id, fs_path FROM attachments";
        // dynamic-sql: a test read, not on the app's path
        let mine: Vec<(String, String)> = sqlx::query_as(sql)
            .fetch_all(&self.devs[to].pool)
            .await
            .unwrap();
        // dynamic-sql: a test read, not on the app's path
        let theirs: HashMap<String, String> = sqlx::query_as(sql)
            .fetch_all(&self.devs[from].pool)
            .await
            .unwrap()
            .into_iter()
            .collect::<HashMap<String, String>>();
        for (id, path) in mine {
            let there = self.devs[to].dir().join(&path);
            if there.exists() {
                continue;
            }
            if let Some(p) = theirs.get(&id)
                && let Ok(bytes) = std::fs::read(self.devs[from].dir().join(p))
            {
                std::fs::create_dir_all(there.parent().unwrap()).unwrap();
                std::fs::write(there, bytes).unwrap();
            }
        }
    }

    /// The step itself; `None` where it does not apply to what the device shows.
    #[allow(clippy::too_many_lines, reason = "scratch")]
    async fn act(&mut self, k: Kind, at: At, rows: &Rows) -> Option<Result<(), AppError>> {
        let At { d, n, tok, new, .. } = at;
        let live = |id: &BlockId| rows.get(id.as_str()).is_some_and(|r| r.trashed.is_none());
        let pick = |list: &[Option<BlockId>], i: usize| list.get(i).cloned().flatten().filter(live);
        let page = pick(&self.pages, at.page);
        let block = pick(&self.blocks, at.b);
        let other = pick(&self.blocks, at.b2);
        let pool = self.devs[d].pool.clone();
        let me = self.devs[d].id;
        let mat = self.devs[d].mat.clone();
        let mat = &mat;
        let text = |id: &BlockId| rows[id.as_str()].text.clone();
        let space_of = |id: &BlockId| rows[id.as_str()].space.clone();
        let live_tags: Vec<BlockId> = self
            .tags
            .iter()
            .flatten()
            .filter(|t| live(t))
            .cloned()
            .collect();
        let many = || -> Vec<BlockId> {
            let all: Vec<BlockId> = self
                .blocks
                .iter()
                .flatten()
                .filter(|b| live(b))
                .cloned()
                .collect();
            let mut out = vec![];
            for x in [at.b, at.b2, at.b + 1] {
                if let Some(b) = self
                    .blocks
                    .get(x)
                    .cloned()
                    .flatten()
                    .filter(|b| all.contains(b))
                    && !out.contains(&b)
                {
                    out.push(b);
                }
            }
            out
        };
        let insert = |t: &str, what: &str| {
            let cuts = cuts(t);
            let at = cuts[n % cuts.len()];
            format!("{}{what}{}", &t[..at], &t[at..])
        };
        // The roots the Trash lists, latest first. It lists no space.
        let listed = || {
            let mut l: Vec<(i64, String)> = rows
                .iter()
                .filter_map(|(b, r)| {
                    let above = r
                        .parent
                        .as_ref()
                        .and_then(|p| rows.get(p))
                        .and_then(|p| p.trashed);
                    r.trashed
                        .filter(|at| above != Some(*at) && !r.slots.contains_key("is_space"))
                        .map(|at| (at, b.clone()))
                })
                .collect();
            l.sort_unstable();
            l.reverse();
            l
        };
        let ids = |l: Vec<(i64, String)>| -> Vec<BlockId> {
            l.into_iter()
                .take(3)
                .map(|x| BlockId::from_trusted(&x.1))
                .collect()
        };
        let all_ids = |l: Vec<(i64, String)>| -> Vec<BlockId> {
            l.into_iter().map(|x| BlockId::from_trusted(&x.1)).collect()
        };
        let personal = SPACE_PERSONAL_ULID;
        let r: Result<(), AppError> = match k {
            K::Undo | K::Redo | K::Restart => unreachable!(),
            K::Type => {
                let id = block?;
                let to = insert(&text(&id), &tok.to_string());
                let base = Some(text(&id));
                c::edit_block_inner_with_base(&pool, me, mat, id, to, base)
                    .await
                    .map(drop)
            }
            K::Erase => {
                let id = block?;
                let u = units(&text(&id));
                if u.len() < 2 {
                    return None;
                }
                let to = text(&id).replacen(&u[n % u.len()], "", 1);
                let base = Some(text(&id));
                c::edit_block_inner_with_base(&pool, me, mat, id, to, base)
                    .await
                    .map(drop)
            }
            K::Set => {
                let id = active(&self.devs[d], &block?).await.unwrap();
                let key = KEYS[n % 3].to_owned();
                c::set_property_inner(
                    &pool,
                    me,
                    mat,
                    id,
                    key,
                    Some(format!("v{tok}")),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .map(drop)
            }
            K::Unset => {
                let id = block?;
                let key = KEYS[n % 3];
                rows[id.as_str()].slots.get(key)?;
                let id = active(&self.devs[d], &id).await.unwrap();
                c::delete_property_inner(&pool, me, mat, id, key.into())
                    .await
                    .map(drop)
            }
            K::Todo => {
                let id = active(&self.devs[d], &block?).await.unwrap();
                let state = [Some("TODO"), Some("DONE"), Some("DOING"), None][n % 4];
                c::set_todo_state_inner(&pool, me, mat, id, state.map(Into::into))
                    .await
                    .map(drop)
            }
            K::Tag | K::TagWith => {
                let id = if n % 5 == 0 { page? } else { block? };
                let tag = if k == K::Tag {
                    self.tags[0].clone().filter(live)?
                } else {
                    live_tags.get(n % live_tags.len().max(1))?.clone()
                };
                if slot(rows, id.as_str(), &format!("tag:{}", tag.as_str())).is_empty() {
                    c::add_tag_inner(&pool, me, mat, id, tag).await.map(drop)
                } else {
                    c::remove_tag_inner(&pool, me, mat, id, tag).await.map(drop)
                }
            }
            K::Untag => {
                let id = block?;
                let tag = live_tags
                    .iter()
                    .find(|t| !slot(rows, id.as_str(), &format!("tag:{}", t.as_str())).is_empty())?
                    .clone();
                c::remove_tag_inner(&pool, me, mat, id, tag).await.map(drop)
            }
            K::Add => {
                let under = if n % 2 == 0 { page? } else { block? };
                let count = children(rows, under.as_str()).len();
                let index = if n % 3 == 0 {
                    None
                } else {
                    Some((n % (count + 1)) as i64)
                };
                c::create_block_inner(
                    &pool,
                    me,
                    mat,
                    "content".into(),
                    tok.to_string(),
                    Some(under),
                    index,
                )
                .await
                .map(drop)
            }
            K::Trash => c::delete_block_inner(&pool, me, mat, block?)
                .await
                .map(drop),
            K::TrashPage => c::delete_block_inner(&pool, me, mat, page?).await.map(drop),
            K::Restore => {
                let l = listed();
                let (at, b) = l.get((n % 3) / 2).or(l.first())?.clone();
                c::restore_block_inner(&pool, me, mat, BlockId::from_trusted(&b), at)
                    .await
                    .map(drop)
            }
            K::Purge => {
                let b = listed().into_iter().next()?.1;
                c::purge_block_inner(&pool, me, mat, BlockId::from_trusted(&b))
                    .await
                    .map(drop)
            }
            K::Drag | K::DragUnder => {
                let id = block?;
                let to = if k == K::Drag { page? } else { other? };
                if id == to || space_of(&id) != space_of(&to) {
                    return None;
                }
                let slot = (n % (children(rows, to.as_str()).len() + 1)) as i64;
                c::move_block_inner(&pool, me, mat, id, Some(to), slot)
                    .await
                    .map(drop)
            }
            K::Reorder | K::Indent | K::Outdent => {
                let id = block?;
                let parent = rows[id.as_str()].parent.clone()?;
                let kids = children(rows, &parent);
                let here = kids.iter().position(|x| x == id.as_str())?;
                let (to, slot) = match k {
                    K::Reorder => (parent, n % kids.len()),
                    K::Indent => {
                        let above = kids.get(here.checked_sub(1)?)?.clone();
                        let slot = children(rows, &above).len();
                        (above, slot)
                    }
                    _ => {
                        if rows[&parent].kind != "content" {
                            return None;
                        }
                        let up = rows[&parent].parent.clone()?;
                        let at = children(rows, &up).iter().position(|x| *x == parent)?;
                        (up, at + 1)
                    }
                };
                c::move_block_inner(
                    &pool,
                    me,
                    mat,
                    id,
                    Some(BlockId::from_trusted(&to)),
                    slot as i64,
                )
                .await
                .map(drop)
            }
            K::Split | K::SplitLate => {
                let id = block?;
                let t = if k == K::Split {
                    text(&id)
                } else {
                    self.stale[d].get(id.as_str())?.text.clone()
                };
                let cuts = cuts(&t);
                let at = cuts[n % cuts.len()];
                let request = c::SplitBlockRequest {
                    block_id: id,
                    before: t[..at].to_owned(),
                    after: t[at..].to_owned(),
                    new_block_id: BlockId::new(),
                    base_text: Some(t.clone()),
                };
                c::split_block_inner(&pool, me, mat, request)
                    .await
                    .map(drop)
            }
            K::Join | K::JoinLate => {
                let id = block?;
                let into = other?;
                if into == id || space_of(&id) != space_of(&into) {
                    return None;
                }
                let of = |id: &BlockId| {
                    if k == K::Join {
                        Some(text(id))
                    } else {
                        self.stale[d].get(id.as_str()).map(|r| r.text.clone())
                    }
                };
                let request = c::MergeBlocksRequest {
                    merged_text: format!("{}{}", of(&into)?, of(&id)?),
                    base_text: of(&into),
                    block_id: id,
                    into_id: into,
                };
                c::merge_blocks_inner(&pool, me, mat, request)
                    .await
                    .map(drop)
            }
            K::EditMany => {
                let edits = many()
                    .into_iter()
                    .map(|b| c::BlockEdit {
                        expected: text(&b),
                        to_text: insert(&text(&b), &tok.to_string()),
                        block_id: b,
                    })
                    .collect();
                c::edit_blocks_batch_inner(&pool, me, mat, edits)
                    .await
                    .map(drop)
            }
            K::TrashMany => c::delete_blocks_by_ids_inner(&pool, me, mat, many())
                .await
                .map(drop),
            K::MoveMany => {
                let to = if n % 2 == 0 { page? } else { other? };
                let ids: Vec<BlockId> = many()
                    .into_iter()
                    .filter(|b| space_of(b) == space_of(&to))
                    .collect();
                let slot = (n % (children(rows, to.as_str()).len() + 1)) as i64;
                c::move_blocks_batch_inner(&pool, me, mat, ids, Some(to), slot)
                    .await
                    .map(drop)
            }
            K::TodoMany => {
                let state = [Some("TODO"), Some("DONE"), None][n % 3];
                c::set_todo_state_batch_inner(&pool, me, mat, many(), state.map(Into::into))
                    .await
                    .map(drop)
            }
            K::TagMany => {
                let tag = live_tags.get(n % live_tags.len().max(1))?.clone();
                c::add_tags_by_ids_inner(&pool, me, mat, many(), tag)
                    .await
                    .map(drop)
            }
            K::SetMany => {
                let v = if n % 4 == 0 {
                    None
                } else {
                    Some(format!("v{tok}"))
                };
                c::set_property_batch_inner(&pool, me, mat, many(), KEYS[n % 3].into(), v)
                    .await
                    .map(drop)
            }
            K::Paste | K::PasteInto => {
                let id = block?;
                let t = text(&id);
                let extra = char::from_u32(tok as u32 + 0x2000).unwrap();
                let splice = (k == K::PasteInto).then(|| {
                    let cuts = cuts(&t);
                    let at = cuts[n % cuts.len()];
                    c::PasteSplice {
                        before: t[..at].to_owned(),
                        after: t[at..].to_owned(),
                    }
                });
                let input = c::PasteInput::Text {
                    text: format!("- {tok}\n  - {extra}\n"),
                };
                c::paste_blocks_inner(&pool, me, mat, id, input, splice)
                    .await
                    .map(drop)
            }
            K::Duplicate => c::duplicate_block_inner(&pool, me, mat, block?)
                .await
                .map(drop),
            K::AddMany | K::AddTree => {
                let under = page?;
                let extra = char::from_u32(tok as u32 + 0x2000).unwrap();
                let spec = |content: char, tree: bool| c::CreateBlockSpec {
                    block_type: "content".into(),
                    content: content.to_string(),
                    parent_id: (!tree).then(|| under.clone()),
                    parent_index: tree.then_some(0),
                    block_id: None,
                    position: None,
                    properties: [
                        ("todo_state".to_owned(), "TODO".to_owned()),
                        ("kind".to_owned(), "t".to_owned()),
                    ]
                    .into(),
                    typed_properties: HashMap::new(),
                };
                c::create_blocks_batch_inner(
                    &pool,
                    me,
                    mat,
                    vec![spec(tok, false), spec(extra, k == K::AddTree)],
                )
                .await
                .map(drop)
            }
            K::Attach => {
                let id = if n % 4 == 0 { page? } else { block? };
                // Some files are the same bytes twice.
                let bytes = if n % 3 == 0 {
                    b"same bytes".to_vec()
                } else {
                    format!("bytes {tok}").into_bytes()
                };
                let r = c::add_attachment_with_bytes_inner(
                    &pool,
                    me,
                    mat,
                    self.devs[d].dir(),
                    id,
                    format!("{tok}.txt"),
                    "text/plain".into(),
                    bytes.clone(),
                )
                .await;
                r.map(|row| {
                    self.bytes.insert(row.id.to_string(), bytes);
                })
            }
            K::RenameFile | K::DropFile => {
                let held: Vec<String> = rows
                    .values()
                    .filter(|r| r.trashed.is_none())
                    .flat_map(|r| r.slots.keys())
                    .filter_map(|s| s.strip_prefix("file:"))
                    .map(str::to_owned)
                    .collect();
                let file = held.get(n % held.len().max(1))?;
                let file = BlockId::from_trusted(file);
                if k == K::DropFile {
                    c::delete_attachment_inner(&pool, me, mat, self.devs[d].dir(), file).await
                } else {
                    c::rename_attachment_inner(&pool, me, mat, file, format!("renamed {tok}.txt"))
                        .await
                }
            }
            K::CollectFiles => {
                let root = self.devs[d].dir().join("attachments");
                let old = std::time::SystemTime::now() - std::time::Duration::from_hours(24 * 400);
                for f in walk(&root) {
                    std::fs::File::options()
                        .append(true)
                        .open(f)
                        .unwrap()
                        .set_modified(old)
                        .unwrap();
                }
                agaric_engine::materializer::cleanup_orphaned_attachments(
                    &pool,
                    None,
                    self.devs[d].dir(),
                )
                .await
            }
            K::Alias | K::Unalias => {
                let id = page?;
                let mut names: Vec<String> = rows[id.as_str()]
                    .slots
                    .iter()
                    .filter(|(s, _)| s.starts_with("alias:"))
                    .map(|(_, v)| v.clone())
                    .collect();
                if k == K::Alias {
                    names.push(if n % 3 == 0 {
                        "Same".into()
                    } else {
                        format!("alias {tok}")
                    });
                } else {
                    names.pop()?;
                }
                c::set_page_aliases_inner(&pool, me, mat, id.as_str(), names)
                    .await
                    .map(drop)
            }
            K::Rename => {
                let id = page?;
                let to = match n % 3 {
                    0 => TITLES[n % 2].to_owned(),
                    1 => format!("{} {tok}", text(&id)),
                    _ => format!("Page {tok}"),
                };
                c::edit_block_inner_with_base(&pool, me, mat, id, to, None)
                    .await
                    .map(drop)
            }
            K::NewPage => {
                let title = if n % 3 == 0 {
                    format!("Page {tok}")
                } else {
                    TITLES[n % 3 - 1].to_owned()
                };
                c::create_page_in_space_inner(&pool, me, mat, None, title, personal.into())
                    .await
                    .map(drop)
            }
            K::Link => {
                let (id, page) = (block?, page?);
                let link = format!("[[{}]]", page.as_str());
                if space_of(&id) != space_of(&page)
                    || self.toks.contains_key(&(id.to_string(), link.clone()))
                {
                    return None;
                }
                let base = Some(text(&id));
                let to = insert(&text(&id), &link);
                c::edit_block_inner_with_base(&pool, me, mat, id, to, base)
                    .await
                    .map(drop)
            }
            K::SourceType | K::SourceAdd | K::SourceDrop | K::SourceSwap | K::SourceLate => {
                let id = page?;
                let buffer = if k == K::SourceLate {
                    self.stale_source[d].get(id.as_str())?.clone()
                } else {
                    c::get_page_buffer_inner(&pool, id.as_str()).await.unwrap()
                };
                let mut lines: Vec<(String, Option<String>)> = buffer
                    .text
                    .split('\n')
                    .map(str::to_owned)
                    .zip(
                        buffer
                            .line_ids
                            .iter()
                            .cloned()
                            .chain(std::iter::repeat(None)),
                    )
                    .collect();
                let held: Vec<usize> = (0..lines.len()).filter(|i| lines[*i].1.is_some()).collect();
                let l = *held.get(n % held.len().max(1))?;
                match k {
                    // Not right behind a `#tag`, which it would rename.
                    K::SourceType => lines[l].0.extend([' ', tok]),
                    K::SourceAdd | K::SourceLate => {
                        let dash = lines[l].0.find('-')?;
                        // Two spaces deeper is a child of the line above.
                        let deep = dash + if n % 2 == 0 { 2 } else { 0 };
                        lines.insert(l + 1, (format!("{}- {tok}", " ".repeat(deep)), None));
                    }
                    K::SourceDrop => {
                        lines.remove(l);
                    }
                    _ => {
                        let m = held[(n / 7) % held.len()];
                        lines.swap(l, m);
                    }
                }
                let line_ids = lines.iter().map(|l| l.1.clone()).collect();
                let source = lines
                    .into_iter()
                    .map(|l| l.0)
                    .collect::<Vec<_>>()
                    .join("\n");
                let flags = c::SourceSaveFlags {
                    merge: k == K::SourceLate,
                    line_ids,
                };
                c::apply_page_source_inner(
                    &pool,
                    me,
                    mat,
                    id.as_str(),
                    source,
                    buffer.source,
                    flags,
                )
                .await
                .map(drop)
            }
            K::Define => {
                let ty = ["text", "number", "select", "date", "boolean"][n % 5];
                let options = (ty == "select").then(|| r#"["one","two"]"#.to_owned());
                c::create_property_def_inner(
                    &pool,
                    me,
                    mat,
                    personal,
                    KEYS[n % 3].into(),
                    ty.into(),
                    options,
                )
                .await
                .map(drop)
            }
            K::SetTyped => {
                let id = active(&self.devs[d], &block?).await.unwrap();
                let key = KEYS[n % 3];
                let def = slot(rows, personal, &format!("def:{key}")).to_owned();
                let (mut t, mut num, mut date, mut yes) = (None, None, None, None);
                match def.split(' ').next().unwrap_or_default() {
                    "number" => num = Some(f64::from(tok as u32)),
                    "date" => date = Some(format!("2027-01-{:02}", 1 + n % 28)),
                    "boolean" => yes = Some(n % 2 == 0),
                    "select" => {
                        t = Some(
                            if def.contains("three") {
                                "three"
                            } else {
                                "two"
                            }
                            .to_owned(),
                        )
                    }
                    _ => t = Some(["1", "true", "2027-02-02", "one"][n % 4].to_owned()),
                }
                c::set_property_inner(
                    &pool,
                    me,
                    mat,
                    id,
                    key.into(),
                    t,
                    num,
                    date,
                    None,
                    yes,
                    None,
                )
                .await
                .map(drop)
            }
            K::Options => c::update_property_def_options_inner(
                &pool,
                me,
                mat,
                personal,
                KEYS[n % 3].into(),
                format!(r#"["one","two","three","{tok}"]"#),
            )
            .await
            .map(drop),
            K::RenameOption => c::rename_property_option_inner(
                &pool,
                me,
                mat,
                personal,
                KEYS[n % 3].into(),
                "two".into(),
                format!("{tok}"),
            )
            .await
            .map(drop),
            K::Describe => c::set_property_def_description_inner(
                &pool,
                me,
                mat,
                personal,
                KEYS[n % 3].into(),
                Some(format!("told {tok}")),
            )
            .await
            .map(drop),
            K::DropDef => {
                c::delete_property_def_inner(&pool, me, mat, personal, KEYS[n % 3].into())
                    .await
                    .map(drop)
            }
            K::RenameKey => c::rename_property_key_inner(
                &pool,
                me,
                mat,
                personal,
                KEYS[n % 3].into(),
                KEYS[(n / 3) % 3].into(),
            )
            .await
            .map(drop),
            K::MergeKey => {
                let (from, into) = (KEYS[n % 3].to_owned(), KEYS[(n + 1) % 3].to_owned());
                let counts = match c::preview_property_merge_inner(
                    &pool,
                    personal,
                    from.clone(),
                    into.clone(),
                )
                .await
                {
                    Ok(x) => x,
                    Err(e) => return Some(Err(e)),
                };
                c::merge_property_key_inner(&pool, me, mat, personal, from, into, counts)
                    .await
                    .map(drop)
            }
            K::ChangeType => {
                let ty = ["text", "number", "select", "date", "boolean"][(n / 3) % 5];
                let target = c::PropertyTypeTarget {
                    key: KEYS[n % 3].into(),
                    value_type: ty.into(),
                    options: (ty == "select").then(|| r#"["one","two"]"#.to_owned()),
                    multiple: None,
                    separator: None,
                };
                let counts =
                    match c::preview_property_type_change_inner(&pool, personal, target.clone())
                        .await
                    {
                        Ok(x) => x,
                        Err(e) => return Some(Err(e)),
                    };
                c::change_property_type_inner(&pool, me, mat, personal, target, counts)
                    .await
                    .map(drop)
            }
            K::NewTag => c::create_block_inner_with_space(
                &pool,
                me,
                mat,
                "tag".into(),
                TAGS[n % 3].into(),
                None,
                None,
                &agaric_store::space::SpaceScope::Active(
                    agaric_store::space::SpaceId::from_trusted(personal),
                ),
                None,
            )
            .await
            .map(drop),
            K::RenameTag => {
                let tag = live_tags.get(n % live_tags.len().max(1))?.clone();
                let to = if n % 3 == 0 {
                    TAGS[(n / 3) % 3].to_owned()
                } else {
                    format!("t{tok}")
                };
                c::edit_block_inner_with_base(&pool, me, mat, tag, to, None)
                    .await
                    .map(drop)
            }
            K::TagRef => {
                let id = block?;
                let tag = live_tags.get(n % live_tags.len().max(1))?.clone();
                let link = format!("#[{}]", tag.as_str());
                if self.toks.contains_key(&(id.to_string(), link.clone())) {
                    return None;
                }
                let base = Some(text(&id));
                let to = insert(&text(&id), &link);
                c::edit_block_inner_with_base(&pool, me, mat, id, to, base)
                    .await
                    .map(drop)
            }
            K::TrashTag => c::delete_block_inner(
                &pool,
                me,
                mat,
                live_tags.get(n % live_tags.len().max(1))?.clone(),
            )
            .await
            .map(drop),
            K::TagPage => c::create_tag_page_inner(
                &pool,
                me,
                mat,
                live_tags.get(n % live_tags.len().max(1))?.clone(),
            )
            .await
            .map(drop),
            K::Day => {
                let date = chrono::NaiveDate::from_ymd_opt(2027, 3, 1 + (n % 2) as u32).unwrap();
                // The journal makes the day when the first block is written.
                let day = match c::journal_for_date_inner(&pool, me, mat, date, personal).await {
                    Ok(day) => day,
                    Err(e) => return Some(Err(e)),
                };
                c::create_block_inner(
                    &pool,
                    me,
                    mat,
                    "content".into(),
                    tok.to_string(),
                    Some(day.id),
                    None,
                )
                .await
                .map(drop)
            }
            K::Capture => {
                let date = chrono::NaiveDate::from_ymd_opt(2027, 3, 1 + (n % 2) as u32).unwrap();
                c::capture_to_journal_inner(&pool, me, mat, personal, date, &tok.to_string())
                    .await
                    .map(drop)
            }
            K::QuickCapture => {
                c::quick_capture_block_inner(&pool, me, mat, tok.to_string(), personal)
                    .await
                    .map(drop)
            }
            K::Repeat => {
                let id = active(&self.devs[d], &block?).await.unwrap();
                let rule = ["daily", "weekly", ".+daily"][n % 3];
                let r = c::set_property_inner(
                    &pool,
                    me,
                    mat,
                    id.clone(),
                    "repeat".into(),
                    Some(rule.into()),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .await;
                if r.is_err() {
                    return Some(r.map(drop));
                }
                c::set_due_date_inner(&pool, me, mat, id, Some("2027-01-01".into()))
                    .await
                    .map(drop)
            }
            K::Finish => {
                // Mostly a repeating one.
                let id = self
                    .blocks
                    .iter()
                    .flatten()
                    .filter(|b| live(b))
                    .find(|b| {
                        !slot(rows, b.as_str(), "repeat").is_empty()
                            && slot(rows, b.as_str(), "todo") != "DONE"
                    })
                    .cloned()
                    .or(block)?;
                let id = active(&self.devs[d], &id).await.unwrap();
                c::set_todo_state_inner(&pool, me, mat, id, Some("DONE".into()))
                    .await
                    .map(drop)
            }
            K::Due | K::Schedule | K::Priority => {
                let id = active(&self.devs[d], &block?).await.unwrap();
                let date = (n % 5 != 0).then(|| format!("2027-02-{:02}", 1 + n % 28));
                match k {
                    K::Due => c::set_due_date_inner(&pool, me, mat, id, date)
                        .await
                        .map(drop),
                    K::Schedule => c::set_scheduled_date_inner(&pool, me, mat, id, date)
                        .await
                        .map(drop),
                    _ => c::set_priority_inner(
                        &pool,
                        me,
                        mat,
                        id,
                        [Some("1".into()), Some("2".into()), None][n % 3].clone(),
                    )
                    .await
                    .map(drop),
                }
            }
            K::NewSpace => {
                if self.spaces.len() > 5 {
                    return None;
                }
                let space =
                    match c::create_space_inner(&pool, me, mat, format!("Space {tok}"), None).await
                    {
                        Ok(s) => s,
                        Err(e) => return Some(Err(e)),
                    };
                self.spaces.push(Some(space.to_string()));
                let page = match c::create_page_in_space_inner(
                    &pool,
                    me,
                    mat,
                    None,
                    format!("Page {tok}"),
                    space.to_string(),
                )
                .await
                {
                    Ok(s) => s,
                    Err(e) => return Some(Err(e)),
                };
                let extra = char::from_u32(tok as u32 + 0x2000).unwrap();
                c::create_block_inner(
                    &pool,
                    me,
                    mat,
                    "content".into(),
                    extra.to_string(),
                    Some(page),
                    None,
                )
                .await
                .map(drop)
            }
            K::TrashSpace => {
                let space = self
                    .spaces
                    .iter()
                    .skip(2)
                    .flatten()
                    .filter(|s| live(&BlockId::from_trusted(s)))
                    .nth(n % 3)?;
                c::delete_block_inner(&pool, me, mat, BlockId::from_trusted(space))
                    .await
                    .map(drop)
            }
            K::RestoreTo => {
                let id = page?;
                let step = self.did[d].iter().rev().nth(n % 4)?;
                c::restore_page_to_op_inner(&pool, me, mat, id.to_string(), me.into(), step.ops.1)
                    .await
                    .map(drop)
            }
            // The app sends both the ids of all it lists.
            K::RestoreAll => c::restore_blocks_by_ids_inner(&pool, me, mat, all_ids(listed()))
                .await
                .map(drop),
            K::EmptyTrash => c::purge_blocks_by_ids_inner(&pool, me, mat, all_ids(listed()))
                .await
                .map(drop),
            K::RestoreMany => c::restore_blocks_by_ids_inner(&pool, me, mat, ids(listed()))
                .await
                .map(drop),
            K::PurgeMany => c::purge_blocks_by_ids_inner(&pool, me, mat, ids(listed()))
                .await
                .map(drop),
            K::Import => {
                let extra = char::from_u32(tok as u32 + 0x2000).unwrap();
                let (title, tag) = (TITLES[n % 2], TAGS[n % 3]);
                let content = format!("- {tok} [[{title}]]\n  kind:: v{tok}\n  - {extra} #{tag}\n");
                let name = Some(if n % 4 == 0 {
                    format!("{}.md", TITLES[(n / 4) % 2])
                } else {
                    format!("Page {tok}.md")
                });
                c::import_markdown_inner(
                    &pool,
                    me,
                    mat,
                    self.devs[d].dir(),
                    content,
                    name,
                    personal.into(),
                    None,
                )
                .await
                .map(drop)
            }
            K::Append => c::append_markdown_inner(
                &pool,
                me,
                mat,
                page?,
                &format!("- {tok} [[{}]]", TITLES[n % 2]),
                None,
            )
            .await
            .map(drop),
            K::TypeLate => {
                let id = block?;
                let base = self.stale[d].get(id.as_str())?.text.clone();
                let to = insert(&base, &tok.to_string());
                c::edit_block_inner_with_base(&pool, me, mat, id, to, Some(base))
                    .await
                    .map(drop)
            }
            // The editor keeps what is typed as a draft and writes it on blur.
            K::Draft | K::DraftLate => {
                let id = block?;
                let base = if k == K::Draft {
                    text(&id)
                } else {
                    self.stale[d].get(id.as_str())?.text.clone()
                };
                let to = insert(&base, &tok.to_string());
                agaric_engine::draft::save_draft(&pool, me, id.as_str(), &to, Some(&base))
                    .await
                    .unwrap();
                c::flush_draft_inner(&pool, me, id, mat).await
            }
            // An op picked in History, this device's or another's.
            K::Revert => {
                // dynamic-sql: a test read, not on the app's path
                let ops: Vec<(String, i64)> = sqlx::query_as(
                    "SELECT device_id, seq FROM op_log WHERE origin = 'user' \
                     AND created_at > (SELECT MAX(created_at) - 60000 FROM op_log) \
                     ORDER BY created_at DESC, seq DESC LIMIT 12",
                )
                .fetch_all(&pool)
                .await
                .unwrap();
                let (device_id, seq) = ops.get(n % ops.len().max(1))?.clone();
                c::revert_ops_inner(&pool, me, mat, vec![OpRef { device_id, seq }])
                    .await
                    .map(drop)
            }
            K::OnTagged => {
                let tag = live_tags.get(n % live_tags.len().max(1))?.clone();
                let write = c::TaggedBlocksWrite {
                    tag_id: tag,
                    key: KEYS[n % 3].into(),
                    value: c::SetPropertyArgs {
                        value_text: Some(tok.to_string()),
                        ..Default::default()
                    },
                    include_nested: false,
                    overwrite: n % 2 == 0,
                };
                let counts = match c::preview_set_property_on_tagged_blocks_inner(
                    &pool,
                    write.clone(),
                )
                .await
                {
                    Ok(x) => x,
                    Err(e) => return Some(Err(e)),
                };
                c::set_property_on_tagged_blocks_inner(&pool, me, mat, write, counts)
                    .await
                    .map(drop)
            }
            K::MoveUnfit => {
                let (from, into) = (KEYS[n % 3].to_owned(), KEYS[(n + 1) % 3].to_owned());
                let counts = match c::preview_unfit_property_move_inner(
                    &pool,
                    personal,
                    from.clone(),
                    into.clone(),
                )
                .await
                {
                    Ok(x) => x,
                    Err(e) => return Some(Err(e)),
                };
                c::move_unfit_property_values_inner(&pool, me, mat, personal, from, into, counts)
                    .await
                    .map(drop)
            }
            K::ConvertUnfit | K::DropUnfit => {
                let key = KEYS[n % 3].to_owned();
                let unfit = match c::list_distinct_unfit_property_values_inner(
                    &pool,
                    personal,
                    key.clone(),
                    None,
                    None,
                )
                .await
                {
                    Ok(x) => x.items,
                    Err(e) => return Some(Err(e)),
                };
                if unfit.is_empty() {
                    return None;
                }
                if k == K::DropUnfit {
                    let counts = c::PropertyUnfitCounts {
                        unfit: unfit.iter().map(|u| u.counts.unfit).sum(),
                        unfit_in_trash: unfit.iter().map(|u| u.counts.unfit_in_trash).sum(),
                    };
                    c::remove_unfit_property_values_inner(&pool, me, mat, personal, key, counts)
                        .await
                        .map(drop)
                } else {
                    let to = ["7", "one", "2027-03-01", "true"][(n / 3) % 4];
                    let replacements = vec![c::UnfitValueReplacement {
                        value: unfit[0].value.clone(),
                        replacement: to.into(),
                        acknowledged: unfit[0].counts,
                    }];
                    c::convert_unfit_property_values_inner(
                        &pool,
                        me,
                        mat,
                        personal,
                        key,
                        replacements,
                    )
                    .await
                    .map(drop)
                }
            }
            K::Canvas | K::Card | K::Connect => {
                let (block_id, key, value) = match k {
                    K::Canvas => (page?, "canvas".to_owned(), "true".to_owned()),
                    K::Card => (
                        block?,
                        "canvas_rect".to_owned(),
                        format!("[{},{},{},{}]", n * 10, n * 5, 200 + n, 100 + n),
                    ),
                    _ => {
                        let to = other?;
                        (
                            block?,
                            format!("canvas_edge_{}", to.as_str()),
                            "arrow".to_owned(),
                        )
                    }
                };
                let value = (n % 4 != 0).then_some(value);
                let writes = vec![c::CanvasWrite {
                    block_id,
                    key,
                    value,
                }];
                c::set_canvas_properties_inner(&pool, me, mat, writes).await
            }
        };
        let _ = new;
        Some(r)
    }

    /// What was lost, and for each loss what is shown instead.
    async fn verdict(&self) -> BTreeMap<String, String> {
        let mut bad = self.local.clone();
        let rows = self.rows(0).await;
        let mine = shared_rows(&self.devs[0].pool).await;
        for (i, d) in self.devs.iter().enumerate().skip(1) {
            let theirs = shared_rows(&d.pool).await;
            if theirs != mine {
                let (x, y) = (format!("{mine:#?}"), format!("{theirs:#?}"));
                let first = x
                    .lines()
                    .zip(y.lines())
                    .position(|(a, b)| a != b)
                    .unwrap_or(0);
                let near = |t: &str| {
                    let t: Vec<&str> = t
                        .lines()
                        .skip(first.saturating_sub(4))
                        .take(9)
                        .map(str::trim)
                        .collect();
                    self.named(&t.join(" "))
                };
                bad.insert(
                    "devices differ".into(),
                    format!("A: {} || {}: {}", near(&x), d.id, near(&y)),
                );
            }
            let (a, b) = (screen(&rows), screen(&self.rows(i).await));
            if theirs == mine && a != b {
                let id = a
                    .keys()
                    .find(|k| a.get(*k) != b.get(*k))
                    .or(b.keys().next());
                let told = id.map(|id| {
                    format!(
                        "A {} || {} {}",
                        self.named(&a[id]),
                        d.id,
                        self.named(b.get(id).map_or("", |s| s))
                    )
                });
                bad.insert("screens differ".into(), told.unwrap_or_default());
            }
            for s in self.spaces.iter().flatten() {
                if d.engine_view(s) != self.devs[0].engine_view(s) {
                    bad.insert("documents differ".into(), self.name(s));
                }
            }
        }
        for b in &self.known {
            let id = BlockId::from_trusted(b);
            if !rows.contains_key(b) {
                if self.purged.contains(b) {
                    if !self.devs[0].holders(&id).is_empty() {
                        bad.insert("purged in the rows only".into(), self.name(b));
                    }
                } else {
                    bad.insert("block lost".into(), self.name(b));
                }
            } else if self.devs[0].holders(&id).len() != 1 {
                bad.insert("not in exactly one document".into(), self.name(b));
            }
        }
        for at in self.toks.keys() {
            let (b, t) = at;
            if self.either.contains(at) || self.thrown.contains(at) {
                continue;
            }
            // The tag a tidy-up merged away is written as the one kept.
            if t.starts_with("#[") && self.tidied.contains(&t[2..t.len() - 1]) {
                continue;
            }
            let erased = self.erased.contains(at);
            let Some(r) = rows.get(b) else {
                if !erased {
                    bad.insert(
                        "text lost to a purge".into(),
                        format!("{} of {}", self.named(t), self.name(b)),
                    );
                }
                continue;
            };
            let shows = format!(
                "{}: {} reads {:?}",
                self.named(t),
                self.name(b),
                self.named(&r.text)
            );
            match (erased, units(&r.text).iter().filter(|c| *c == t).count()) {
                (false, 0) => bad.insert("text lost".into(), shows),
                (false, n) if n > 1 => bad.insert("text doubled".into(), shows),
                (true, n) if n > 0 => bad.insert("deleted text back".into(), shows),
                _ => None,
            };
        }
        let over: HashSet<usize> = self
            .writes
            .iter()
            .flat_map(|w| w.over.iter().copied())
            .collect();
        let mut top: BTreeMap<(&str, &str), BTreeSet<&str>> = BTreeMap::new();
        for (n, w) in self.writes.iter().enumerate() {
            if !over.contains(&n) {
                top.entry((&w.block, &w.slot)).or_default().insert(&w.value);
            }
        }
        for ((b, s), ok) in top {
            let Some(r) = rows.get(b) else {
                let unseen = ok.iter().any(|v| {
                    !v.is_empty()
                        && !self.thrown_values.contains(&(
                            b.to_owned(),
                            s.to_owned(),
                            (*v).to_owned(),
                        ))
                });
                if unseen && s != "trash" {
                    bad.insert(
                        format!("{} lost to a purge", s.split(':').next().unwrap()),
                        format!("{} {}: {ok:?}", self.name(b), self.named(s)),
                    );
                }
                continue;
            };
            if s == "parent"
                && (self.purged.contains(b) || ok.iter().any(|v| self.purged.contains(*v)))
            {
                continue;
            }
            // Two moves that would each put one block under the other: one is dropped.
            if s == "parent"
                && ok.iter().any(|v| {
                    let mut up = Some((*v).to_owned());
                    while let Some(x) = up {
                        if x == b {
                            return true;
                        }
                        up = rows.get(&x).and_then(|r| r.parent.clone());
                    }
                    false
                })
            {
                continue;
            }
            // Two pages given one alias while apart: the page with the lower id keeps it.
            if s.starts_with("alias:")
                && rows.keys().any(|x| x != b && !slot(&rows, x, s).is_empty())
            {
                continue;
            }
            if s == "trash" {
                if ok.len() == 1 && ok.contains("trashed") && r.trashed.is_none() {
                    bad.insert("deleted block back".into(), self.name(b));
                }
                continue;
            }
            let now = if s == "parent" {
                r.parent.as_deref().unwrap_or("")
            } else {
                slot(&rows, b, s)
            };
            if !ok.contains(now) {
                let want: Vec<String> = ok.iter().map(|v| self.named(v)).collect();
                bad.insert(
                    format!("{} lost", s.split(':').next().unwrap()),
                    format!(
                        "{} {}: {:?}, not {want:?}",
                        self.name(b),
                        self.named(s),
                        self.named(now)
                    ),
                );
            }
        }
        for (b, r) in &rows {
            let mut up = Some(b.clone());
            let mut touched = false;
            let mut by_app = false;
            while let Some(x) = up {
                let made_by_a_purge = !self.purged.is_empty() && !self.known.contains(&x);
                touched |= self.covered.contains(&x) || made_by_a_purge;
                by_app |= &x != b && self.tidied.contains(&x);
                up = rows.get(&x).and_then(|r| r.parent.clone());
            }
            if r.trashed.is_some() && !touched && !self.tidied.contains(b) {
                let kind = if by_app {
                    "live block in the Trash with a merged day"
                } else {
                    "live block in the Trash"
                };
                bad.insert(kind.into(), self.name(b));
            }
            if r.trashed.is_none() {
                for s in r.slots.keys().filter_map(|s| s.strip_prefix("tag:")) {
                    if self.tidied.contains(s) && rows.get(s).is_none_or(|t| t.trashed.is_some()) {
                        bad.insert(
                            "tagged with a merged-away tag".into(),
                            format!("{} with {}", self.name(b), self.name(s)),
                        );
                    }
                }
                for t in units(&r.text).iter().filter(|t| t.starts_with("#[")) {
                    let s = &t[2..t.len() - 1];
                    if self.tidied.contains(s) && rows.get(s).is_none_or(|t| t.trashed.is_some()) {
                        bad.insert(
                            "text names a merged-away tag".into(),
                            format!("{} names {}", self.name(b), self.name(s)),
                        );
                    }
                }
            }
        }
        // Every file that is listed can still be opened somewhere, and reads as added.
        for (i, d) in self.devs.iter().enumerate() {
            let files: Vec<(String, String)> =
                // dynamic-sql: a test read, not on the app's path
                sqlx::query_as("SELECT id, fs_path FROM attachments")
                    .fetch_all(&d.pool)
                    .await
                    .unwrap();
            for (id, path) in files {
                let Some(want) = self.bytes.get(&id) else {
                    continue;
                };
                if std::fs::read(d.dir().join(&path)).ok().as_ref() != Some(want) {
                    bad.insert(
                        "file cannot be opened".into(),
                        format!("{id} on {}", IDS[i]),
                    );
                }
            }
        }
        bad
    }
}

fn walk(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return vec![];
    };
    read.flatten()
        .flat_map(|e| {
            if e.path().is_dir() {
                walk(&e.path())
            } else {
                vec![e.path()]
            }
        })
        .collect()
}

struct At {
    d: usize,
    b: usize,
    b2: usize,
    page: usize,
    n: usize,
    tok: char,
    new: usize,
}

/// Import what `from` holds of `space` and `to` lacks, as a session does.
async fn import(to: &Device, from: &Device, space: &str) {
    use agaric_sync::sync_protocol::loro_sync::{
        ApplyOutcome, apply_remote, prepare_outgoing_for_pool,
    };
    let space = agaric_store::space::SpaceId::from_trusted(space);
    let registry = &to.mat.loro_state().registry;
    let vv = registry.loro_vv(&space);
    let theirs = &from.mat.loro_state().registry;
    let Some(msg) = prepare_outgoing_for_pool(&from.pool, theirs, &space, from.id, vv.as_deref())
        .await
        .unwrap()
    else {
        return;
    };
    let outcome = apply_remote(&to.pool, registry, to.id, msg).await.unwrap();
    let ApplyOutcome::Imported { changed_blocks, .. } = outcome else {
        panic!("not imported: {outcome:?}");
    };
    to.mat
        .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
        .await
        .unwrap();
    to.mat.flush_inbound_rebuilds().await.unwrap();
}

/// The process is killed and started again: only what is on disk is left.
async fn restart(dev: &mut Device, save: bool) {
    use agaric_engine::loro::{
        delta::boots_from_saved_rows, peer_epoch::load_peer_epoch, snapshot,
    };
    if save {
        let _ = snapshot::save_all_engines(&dev.pool, &dev.mat.loro_state().registry).await;
    }
    dev.mat.shutdown();
    let mat = crate::materializer::Materializer::new(dev.pool.clone());
    let registry = &mat.loro_state().registry;
    registry.set_peer_epoch(load_peer_epoch(&dev.pool).await.unwrap());
    snapshot::rehydrate_registry(&dev.pool, registry, dev.id)
        .await
        .unwrap();
    crate::recovery::reset_recovery_guard();
    let report = crate::recovery::recover_at_boot(&dev.pool, dev.id, &mat, registry)
        .await
        .unwrap();
    assert!(
        !report.replay_failed(),
        "replay failed: {:?}",
        report.replay_errors
    );
    super::bootstrap::bootstrap_spaces(&dev.pool, dev.id, &mat)
        .await
        .unwrap();
    crate::repair::repair_unreachable_content_at_boot(&dev.pool, &dev.pool, dev.id, &mat).await;
    mat.flush_background().await.unwrap();
    assert!(
        boots_from_saved_rows(&dev.pool).await.unwrap(),
        "the next start is a replay"
    );
    dev.mat = mat;
}

async fn world(devices: usize) -> World {
    let mut devs = Vec::new();
    for id in &IDS[..devices] {
        let mut dev = Device::new(id).await;
        restart(&mut dev, false).await;
        devs.push(dev);
    }
    let third = devs[0].space("Third").await;
    let mut w = World {
        devs,
        spaces: vec![
            Some(SPACE_PERSONAL_ULID.into()),
            Some(SPACE_WORK_ULID.into()),
            Some(third.to_string()),
        ],
        blocks: vec![],
        pages: vec![],
        tags: vec![],
        known: HashSet::new(),
        writes: vec![],
        seen: vec![HashSet::new(); devices],
        toks: BTreeMap::new(),
        erased: BTreeSet::new(),
        either: BTreeSet::new(),
        purged: HashSet::new(),
        thrown: BTreeSet::new(),
        thrown_values: HashSet::new(),
        did: (0..devices).map(|_| vec![]).collect(),
        undone: (0..devices).map(|_| vec![]).collect(),
        done_to: vec![0; devices],
        covered: HashSet::new(),
        tidied: HashSet::new(),
        stale: vec![Rows::new(); devices],
        stale_source: vec![HashMap::new(); devices],
        bytes: HashMap::new(),
        local: BTreeMap::new(),
        n: 0,
        trace: false,
    };
    let before = w.rows(0).await;
    w.tags
        .push(Some(w.devs[0].tag_block("tag", SPACE_PERSONAL_ULID).await));
    for p in 0..2 {
        let page = w.devs[0]
            .page(&format!("Page {p}"), SPACE_PERSONAL_ULID)
            .await;
        w.pages.push(Some(page.clone()));
        for _ in 0..2 {
            w.n += 1;
            let tok = char::from_u32(0x4E00 + w.n as u32).unwrap();
            w.blocks
                .push(Some(w.devs[0].block(&page, &tok.to_string()).await));
        }
    }
    let after = w.rows(0).await;
    w.saw(0, &before, &after, false);
    for i in 0..devices {
        w.done_to[i] = w.last_op(i).await;
    }
    for i in 1..devices {
        for (to, from) in [(i, 0), (0, i)] {
            w.pull(to, from, &[0, 1, 2], false).await;
        }
    }
    w
}

async fn finish(mut w: World) -> BTreeMap<String, String> {
    let devices = w.devs.len();
    for _ in 0..4 {
        for to in 0..devices {
            for from in (0..devices).filter(|f| *f != to) {
                w.pull(to, from, &[0, 1, 2], false).await;
            }
        }
    }
    let mut bad = w.verdict().await;
    let today = chrono::Local::now().date_naive();
    for d in &w.devs {
        let report = c::reconciliation::settled_reconciliation_report(&d.pool, &d.mat, None, today)
            .await
            .unwrap();
        for s in report.samples.unwrap_or_default() {
            // The probe carries files by hand, and the real file phase files their blob.
            if s.artefact == "pages_cache.last_edited_ms"
                || s.artefact.starts_with("attachment_blobs")
            {
                continue;
            }
            // What the Trash holds is searched and counted by nobody.
            let block = s
                .key
                .split(" / ")
                .next()
                .unwrap_or_default()
                .split(" -> ")
                .next()
                .unwrap_or_default();
            let there: Option<i64> =
                // dynamic-sql: a test read, not on the app's path
                sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                    .bind(block)
                    .fetch_optional(&d.pool)
                    .await
                    .unwrap()
                    .flatten();
            if there.is_some()
                && ["fts_blocks.row", "block_tag_inherited.row"].contains(&s.artefact.as_ref())
            {
                continue;
            }
            let what = format!(
                "{} on {}: {} is {}, not {}",
                s.artefact,
                d.id,
                w.named(&s.key),
                w.named(&s.actual.to_string()),
                w.named(&s.expected.to_string())
            );
            bad.insert(format!("check: {}", s.artefact), what);
        }
        d.mat.shutdown();
    }
    bad
}

async fn history(seed: u64, devices: usize, mode: &str) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut rng = Rng(seed);
    let mut w = world(devices).await;
    let mut steps = Vec::new();
    for _ in 0..1 + rng.below(4) {
        for i in 0..devices {
            for _ in 0..rng.below(4) {
                if let Some(step) = w.choose(i, mode, &mut rng).await
                    && w.run(&step).await
                {
                    steps.push(step);
                }
                let plain = |k: Kind, n: usize| Step::Do {
                    d: i,
                    k,
                    b: 0,
                    b2: 0,
                    page: 0,
                    n,
                    tok: 'x',
                    new: 0,
                };
                if mode.contains("restart") && rng.below(6) == 0 {
                    let step = plain(K::Restart, rng.below(2));
                    w.run(&step).await;
                    steps.push(step);
                }
                if mode.contains("undo") && rng.below(4) == 0 {
                    let step = plain(K::Undo, 0);
                    if w.run(&step).await {
                        steps.push(step);
                        if mode.contains("history") && rng.below(2) == 0 {
                            let step = plain(K::Redo, 0);
                            if w.run(&step).await {
                                steps.push(step);
                            }
                        }
                    }
                }
            }
        }
        for _ in 0..rng.below(3) {
            let to = rng.below(devices);
            let from = (to + 1 + rng.below(devices - 1)) % devices;
            let mut order: Vec<usize> = (0..3).collect();
            for k in (1..order.len()).rev() {
                order.swap(k, rng.below(k + 1));
            }
            let cut = !mode.contains("whole") && rng.below(3) == 0;
            if cut {
                order.truncate(1 + rng.below(2));
            }
            let step = Step::Pull {
                to,
                from,
                order,
                cut,
            };
            w.run(&step).await;
            steps.push(step);
        }
    }
    (finish(w).await, steps)
}

async fn replay(devices: usize, steps: &[Step], trace: bool) -> BTreeMap<String, String> {
    let mut w = world(devices).await;
    w.trace = trace;
    let mut shown = vec![BTreeMap::<String, String>::new(); devices];
    for s in steps {
        let ran = w.run(s).await;
        if trace {
            println!(
                "  {}{}",
                told(std::slice::from_ref(s)),
                if ran { "" } else { " (nothing done)" }
            );
            w.tell(&mut shown).await;
        }
    }
    if trace {
        for (to, from) in [(0, 1), (1, 0), (0, 1), (1, 0)] {
            w.pull(to, from, &[0, 1, 2], false).await;
            println!("  then {} pulls {}", IDS[to], IDS[from]);
            w.tell(&mut shown).await;
        }
    }
    finish(w).await
}

/// The steps `told` wrote.
fn read(text: &str) -> Vec<Step> {
    let dev = |s: &str| ["A", "B", "C"].iter().position(|d| *d == s).unwrap();
    text.split("; ")
        .map(|s| {
            let w: Vec<&str> = s.trim().split(' ').collect();
            if w[1] == "pulls" {
                let only = s.split_once('[').map(|x| {
                    x.1.trim_end_matches(']')
                        .split(", ")
                        .map(|n| n.parse().unwrap())
                        .collect()
                });
                return Step::Pull {
                    to: dev(w[0]),
                    from: dev(w[2]),
                    cut: only.is_some(),
                    order: only.unwrap_or(vec![0, 1, 2]),
                };
            }
            let num = |i: usize| {
                w[i].trim_start_matches(|c: char| !c.is_ascii_digit())
                    .parse()
                    .unwrap()
            };
            let all = [
                K::Type,
                K::Erase,
                K::Set,
                K::Unset,
                K::Todo,
                K::Tag,
                K::Add,
                K::Trash,
                K::TrashPage,
                K::Restore,
                K::Drag,
                K::Purge,
                K::Undo,
                K::Restart,
            ];
            let k = all
                .into_iter()
                .chain(GROUPS.iter().flat_map(|g| g.1.iter().copied()))
                .find(|k| format!("{k:?}") == w[1])
                .unwrap();
            Step::Do {
                d: dev(w[0]),
                k,
                b: num(2),
                b2: num(3),
                page: num(4),
                n: num(5),
                tok: w[6].chars().next().unwrap(),
                new: num(7),
            }
        })
        .collect()
}

fn block_on<T>(f: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}

fn caught<T: Default>(
    f: impl FnOnce() -> (BTreeMap<String, String>, T),
) -> (BTreeMap<String, String>, T) {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|e| {
        let msg = e
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| (*s).to_owned()))
            .unwrap_or_default();
        let msg: String = msg.chars().take(110).collect();
        (
            BTreeMap::from([(format!("panic: {msg}"), String::new())]),
            T::default(),
        )
    })
}

/// Whether a restore also took a block above it out of the Trash, one deleted
/// apart from it. An undo puts back the block alone and leaves that one.
fn brought_its_page(before: &Rows, after: &Rows) -> bool {
    let back: BTreeSet<i64> = before
        .iter()
        .filter(|(b, _)| after.get(*b).is_some_and(|r| r.trashed.is_none()))
        .filter_map(|(_, r)| r.trashed)
        .collect();
    back.len() > 1
}

/// 0: something is lost, or devices, rows and document differ. 1: a derived
/// table is out of date. 2: a value on a block another device deleted for good.
fn class(kind: &str) -> usize {
    if kind.starts_with("check: engine.") {
        0
    } else if kind.starts_with("check: ") {
        1
    } else if kind.ends_with("lost to a purge")
        && !["text", "tag", "file"].iter().any(|k| kind.starts_with(k))
    {
        2
    } else {
        0
    }
}
fn worst(bad: &BTreeMap<String, String>) -> usize {
    bad.keys().map(|k| class(k)).min().unwrap_or(3)
}

fn told(steps: &[Step]) -> String {
    let dev = |d: &usize| ["A", "B", "C"][*d];
    steps
        .iter()
        .map(|s| match s {
            Step::Do {
                d,
                k,
                b,
                b2,
                page,
                n,
                tok,
                new,
            } => format!("{} {k:?} b{b} b{b2} p{page} n{n} {tok} new{new}", dev(d)),
            Step::Pull {
                to,
                from,
                order,
                cut,
            } => format!(
                "{} pulls {}{}",
                dev(to),
                dev(from),
                if *cut {
                    format!(" only {order:?}")
                } else {
                    String::new()
                }
            ),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// Leave out steps while the history still loses the same thing.
fn shrink(devices: usize, mut steps: Vec<Step>) -> (BTreeMap<String, String>, Vec<Step>) {
    let go = |steps: &[Step]| caught(|| (block_on(replay(devices, steps, false)), ())).0;
    let mut last = go(&steps);
    if last.is_empty() {
        return (last, steps);
    }
    let level = worst(&last);
    let kinds: BTreeSet<String> = last.keys().filter(|k| class(k) == level).cloned().collect();
    loop {
        let before = steps.len();
        let mut i = steps.len();
        while i > 0 {
            i -= 1;
            let mut fewer = steps.clone();
            fewer.remove(i);
            let bad = go(&fewer);
            if bad.keys().any(|k| kinds.contains(k)) {
                (last, steps) = (bad, fewer);
            }
        }
        if steps.len() == before {
            return (last, steps);
        }
    }
}

/// PROBE="<devices> <mode> <histories> <first seed>"; the mode is words joined by
/// `-`: `none`, `whole`, `pages`, `purge`, `restart`, `undo`, the groups of
/// `GROUPS`, or `all` of these. PROBE_SHRINK=n shortens the first n failures and
/// PROBE_TRACE=1 tells the shortened ones step by step.
#[test]
#[ignore = "scratch probe"]
fn everyday_wider() {
    let cfg = std::env::var("PROBE").unwrap();
    let a: Vec<&str> = cfg.split(' ').collect();
    let (devices, mode, n, first): (usize, &str, u64, u64) = (
        a[0].parse().unwrap(),
        a[1],
        a[2].parse().unwrap(),
        a[3].parse().unwrap(),
    );
    let trace = std::env::var_os("PROBE_TRACE").is_some();
    if let Ok(steps) = std::env::var("PROBE_STEPS") {
        for steps in steps.split('|').map(read) {
            println!("STORY {}", told(&steps));
            let bad = caught(|| (block_on(replay(devices, &steps, trace)), ())).0;
            println!("=> {bad:#?}");
        }
        return;
    }
    let mut to_shrink: usize = std::env::var("PROBE_SHRINK").map_or(0, |x| x.parse().unwrap());
    crate::db::distinct_now_ms();
    let mut kinds = BTreeMap::<String, Vec<u64>>::new();
    let mut classes = [0_usize; 4];
    let only: usize = std::env::var("PROBE_CLASS").map_or(2, |x| x.parse().unwrap());
    let t = std::time::Instant::now();
    for seed in first..first + n {
        let (bad, steps) = caught(|| block_on(history(seed, devices, mode)));
        classes[worst(&bad)] += 1;
        let level = worst(&bad);
        if bad.is_empty() || level > only {
            continue;
        }
        let mut fresh = false;
        for (k, v) in bad.iter().filter(|(k, _)| class(k) == level) {
            let seeds = kinds.entry(k.clone()).or_default();
            fresh |= seeds.len() < 2;
            seeds.push(seed);
            println!("SEED {seed} class {level}: {k}: {v}");
        }
        // Two of each kind say more than ten of one.
        if fresh && to_shrink > 0 {
            to_shrink -= 1;
            let (bad, steps) = shrink(devices, steps);
            println!(
                "SHRUNK seed {seed} to {} steps: {}. => {bad:?}",
                steps.len(),
                told(&steps)
            );
            if trace {
                block_on(replay(devices, &steps, true));
            }
        }
    }
    println!(
        "PROBE devices={devices} mode={mode} histories={n} from={first}: lost or unequal {}, only a derived table stale {}, only a value on a purged block {}, {:.0}s",
        classes[0],
        classes[1],
        classes[2],
        t.elapsed().as_secs_f64()
    );
    for (k, v) in kinds {
        println!("   {k}: {} {:?}", v.len(), &v[..v.len().min(12)]);
    }
}
