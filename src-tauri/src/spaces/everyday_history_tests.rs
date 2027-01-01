//! Two or three devices take random everyday steps, syncs break off and the
//! app is killed. Nothing the user wrote is lost, however the steps interleave.
//!
//! Every step is one a person could take on what that device shows. After the
//! devices have pulled from each other until nothing is new:
//!
//! - every value shown (text, parent, property, task state, tag) comes from a
//!   write that no later write had seen, so no write went without its writer
//!   or somebody after it deciding so;
//! - the devices' rows and documents are equal;
//! - a restart would load the documents the device runs with;
//! - the rows and derived tables equal a rebuild
//!   ([`settled_reconciliation_report`]).
//!
//! A history is a list of steps, each naming what it acts on, so it can be run
//! again with steps left out. A failure is shortened that way until every step
//! left is needed, and told as a story: "B deletes page1; A syncs from B; ...".
//!
//! The pull request CI runs a few fixed seeds, in which pages move between
//! spaces too; the weekly `random-histories` lane searches thousands of new
//! ones. To search:
//!
//! ```sh
//! EVERYDAY_HISTORIES=1000 EVERYDAY_FIRST_SEED=1 EVERYDAY_DEVICES=3 \
//!   cargo nextest run -p agaric --run-ignored only --no-capture \
//!   -E 'test(search_random_histories)'
//! ```
//!
//! `EVERYDAY_MOVES=1` moves pages between spaces in the search as well, and
//! `EVERYDAY_FAILED_WRITES=1` has a sync fail to write its rows now and then.
//! `EVERYDAY_AT_ONCE=1` has steps follow a sync before its rebuilds have run.
//!
//! Not reached: clocks that disagree, a command killed half way, the order of
//! blocks, and files, links, aliases and templates.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::shared_rows;
use super::two_device_move_tests::{Arrived, Device};
use crate::commands::reconciliation::settled_reconciliation_report;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::test_support::Part;

/// splitmix64.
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
        usize::try_from(self.next() % n as u64).unwrap()
    }
}

#[derive(Clone, Debug)]
struct Row {
    parent: Option<String>,
    text: String,
    space: Option<String>,
    trashed: Option<i64>,
    todo: Option<String>,
    props: BTreeMap<String, String>,
    tag: bool,
}

struct Write {
    block: String,
    /// A property key, or one of "parent", "space", "todo", "tag", "trash" (deleted by
    /// itself), "in trash" (deleted, by itself or with a block above it) and "put back" (a
    /// character an undo brought back).
    slot: &'static str,
    value: String,
    /// The earlier writes on this slot that the writer had seen.
    over: HashSet<usize>,
}

/// What is wrong at the end: the kind of fault, and where.
type Faults = BTreeMap<String, String>;

/// Marks a fault of a table that a rebuild puts right.
const STALE: &str = "stale: ";

const IDS: [&str; 3] = ["device-A", "device-B", "device-C"];
const KEYS: [&str; 2] = ["kind", "stage"];

struct World {
    devs: Vec<Device>,
    /// Per device, what came whose rebuilds have not run.
    arrived: Vec<Vec<Arrived>>,
    spaces: Vec<String>,
    tag: BlockId,
    pages: Vec<BlockId>,
    /// `None` where the step that adds the block was left out.
    blocks: Vec<Option<BlockId>>,
    writes: Vec<Write>,
    /// Per device, the writes that have reached it.
    seen: Vec<HashSet<usize>>,
    /// Per block, the characters somebody typed into it, each typed once.
    typed: HashMap<String, BTreeSet<char>>,
    /// Per character, the device and the number of the op that typed it.
    typed_by: HashMap<char, (usize, i64)>,
    /// Per character, the devices that erased it.
    erased: BTreeMap<char, BTreeSet<usize>>,
    /// Blocks some device deleted for good, and what it saw of them.
    purged: HashSet<String>,
    purged_chars: BTreeSet<char>,
    purged_tagged: HashSet<String>,
    /// What a device that deleted something for good saw of every other block.
    on_screen: HashMap<String, (BTreeSet<char>, bool)>,
    /// Characters an undo put back that another device erased too, before it or not knowing of it.
    brought_back: BTreeSet<char>,
    /// Per device, the op numbers of each step it can take back.
    undoable: Vec<Vec<(i64, i64)>>,
    /// Per device, the number of its last op.
    last_seq: Vec<i64>,
    /// Characters and values given out.
    n: usize,
}

/// One step of a history, by index, so that a history can be replayed with
/// steps left out: a step that no longer applies is skipped.
#[derive(Clone, Debug)]
enum Step {
    Insert {
        d: usize,
        b: usize,
        at: usize,
        tok: char,
    },
    Erase {
        d: usize,
        b: usize,
        tok: char,
    },
    Set {
        d: usize,
        b: usize,
        key: usize,
        v: String,
    },
    Unset {
        d: usize,
        b: usize,
        key: usize,
    },
    Todo {
        d: usize,
        b: usize,
        state: &'static str,
    },
    Tag {
        d: usize,
        b: usize,
    },
    /// `new` is the index the block gets.
    Add {
        d: usize,
        under: Target,
        new: usize,
        tok: char,
    },
    Trash {
        d: usize,
        what: Target,
    },
    /// The `nth` latest of what the Trash lists: the root of each deletion.
    Restore {
        d: usize,
        nth: usize,
    },
    Drag {
        d: usize,
        b: usize,
        page: usize,
        slot: i64,
    },
    Move {
        d: usize,
        page: usize,
        space: usize,
    },
    Pull {
        to: usize,
        from: usize,
        killed: bool,
    },
    /// The device goes on before the rebuilds a sync leaves have run. They run
    /// with its next whole sync, or after a restart.
    PullAndGoOn {
        to: usize,
        from: usize,
    },
    /// The document takes what came, the write of its rows fails, and the app
    /// goes on.
    Unwritten {
        to: usize,
        from: usize,
    },
    Restart {
        d: usize,
        save: bool,
    },
    /// The device takes back what it did last.
    Undo {
        d: usize,
    },
    /// What was deleted last, for good.
    Purge {
        d: usize,
    },
}
#[derive(Clone, Copy, Debug)]
enum Target {
    Page(usize),
    Block(usize),
}

impl std::fmt::Display for Target {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Target::Page(p) => write!(f, "page{p}"),
            Target::Block(b) => write!(f, "block{b}"),
        }
    }
}

impl std::fmt::Display for Step {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let dev = |d: &usize| ["A", "B", "C"][*d];
        match self {
            Step::Insert { d, b, tok, .. } => write!(f, "{} types {tok} in block{b}", dev(d)),
            Step::Erase { d, b, tok } => write!(f, "{} erases {tok} in block{b}", dev(d)),
            Step::Set { d, b, key, v } => {
                write!(f, "{} sets {}={v} on block{b}", dev(d), KEYS[*key])
            }
            Step::Unset { d, b, key } => {
                write!(f, "{} removes {} from block{b}", dev(d), KEYS[*key])
            }
            Step::Todo { d, b, state } => write!(f, "{} marks block{b} {state}", dev(d)),
            Step::Tag { d, b } => write!(f, "{} toggles the tag on block{b}", dev(d)),
            Step::Add { d, under, new, .. } => {
                write!(f, "{} adds block{new} under {under}", dev(d))
            }
            Step::Trash { d, what } => write!(f, "{} deletes {what}", dev(d)),
            Step::Restore { d, nth: 0 } => write!(f, "{} restores the last deleted", dev(d)),
            Step::Restore { d, .. } => {
                write!(f, "{} restores the one deleted before the last", dev(d))
            }
            Step::Drag { d, b, page, .. } => write!(f, "{} drags block{b} to page{page}", dev(d)),
            Step::Move { d, page, space } => {
                write!(f, "{} moves page{page} to space{space}", dev(d))
            }
            Step::Pull {
                to,
                from,
                killed: true,
            } => write!(
                f,
                "{} syncs from {} and is killed before it has saved what came",
                dev(to),
                dev(from)
            ),
            Step::Pull { to, from, .. } => write!(f, "{} syncs from {}", dev(to), dev(from)),
            Step::PullAndGoOn { to, from } => {
                write!(
                    f,
                    "{} syncs from {} and goes on at once",
                    dev(to),
                    dev(from)
                )
            }
            Step::Unwritten { to, from } => write!(
                f,
                "{} syncs from {} and cannot write what came",
                dev(to),
                dev(from)
            ),
            Step::Restart { d, save: true } => write!(f, "{} is saved and restarted", dev(d)),
            Step::Restart { d, .. } => write!(f, "{} is killed and started again", dev(d)),
            Step::Undo { d } => write!(f, "{} undoes its last step", dev(d)),
            Step::Purge { d } => write!(f, "{} deletes the last deleted for good", dev(d)),
        }
    }
}

fn refused(e: &AppError) -> bool {
    matches!(
        e,
        AppError::Validation { .. } | AppError::InvalidOperation(_) | AppError::NotFound(_)
    )
}

impl World {
    async fn row(&self, i: usize, id: &str) -> Option<Row> {
        let pool = &self.devs[i].pool;
        type Columns = (
            Option<String>,
            String,
            Option<String>,
            Option<i64>,
            Option<String>,
        );
        let row: Option<Columns> = sqlx::query_as(
            "SELECT parent_id, content, space_id, deleted_at, todo_state FROM blocks WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(pool)
        .await
        .unwrap();
        let (parent, text, space, trashed, todo) = row?;
        let props: Vec<(String, String)> = sqlx::query_as(
            "SELECT key, value_text FROM block_properties WHERE block_id = ? AND value_text IS NOT NULL",
        )
        .bind(id)
        .fetch_all(pool)
        .await
        .unwrap();
        let tag: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?)",
        )
        .bind(id)
        .bind(self.tag.as_str())
        .fetch_one(pool)
        .await
        .unwrap();
        let props = props.into_iter().collect();
        Some(Row {
            parent,
            text,
            space,
            trashed,
            todo,
            props,
            tag,
        })
    }

    async fn rows(&self, i: usize) -> BTreeMap<String, Row> {
        let mut out = BTreeMap::new();
        for id in self.pages.iter().chain(self.blocks.iter().flatten()) {
            if let Some(row) = self.row(i, id.as_str()).await {
                out.insert(id.to_string(), row);
            }
        }
        out
    }

    /// The rows a command of device `i` starts from: it writes what a sync
    /// owed before its own, as [`Self::run`] does before a step.
    async fn rows_for_a_command(&self, i: usize) -> BTreeMap<String, Row> {
        agaric_sync::recovery::owed_rows::write_before_a_command(&self.devs[i].pool).await;
        self.rows(i).await
    }

    fn wrote(&mut self, i: usize, block: &str, slot: &'static str, value: String) {
        let over = self.seen[i]
            .iter()
            .copied()
            .filter(|w| self.writes[*w].block == block && self.writes[*w].slot == slot)
            .collect();
        self.seen[i].insert(self.writes.len());
        self.writes.push(Write {
            block: block.into(),
            slot,
            value,
            over,
        });
    }

    /// Whether device `d` has both the tag another device put on `b` and a removal made
    /// without knowing of it, of which either may win.
    fn tag_lost_fairly(&self, d: usize, b: &str) -> bool {
        let here: Vec<&Write> = self.seen[d].iter().map(|n| &self.writes[*n]).collect();
        let over: HashSet<usize> = here.iter().flat_map(|w| w.over.iter().copied()).collect();
        let stands = |value: &str| {
            self.seen[d].iter().any(|n| {
                let w = &self.writes[*n];
                w.block == b && w.slot == "tag" && w.value == value && !over.contains(n)
            })
        };
        stands("true") && stands("false")
    }

    /// Device `d` takes `t` away, which somebody may have put back without it knowing.
    fn erase(&mut self, d: usize, t: char) {
        self.erased.entry(t).or_default().insert(d);
        let unseen = |(n, w): (usize, &Write)| {
            w.slot == "put back" && w.value.starts_with(t) && !self.seen[d].contains(&n)
        };
        if self.writes.iter().enumerate().any(unseen) {
            self.brought_back.insert(t);
        }
    }

    fn name(&self, id: &str) -> String {
        if let Some(n) = self.pages.iter().position(|p| p.as_str() == id) {
            return format!("page{n}");
        }
        if let Some(n) = self
            .blocks
            .iter()
            .position(|p| p.as_ref().is_some_and(|p| p.as_str() == id))
        {
            return format!("block{n}");
        }
        self.spaces
            .iter()
            .position(|p| p == id)
            .map_or_else(|| id.to_owned(), |n| format!("space{n}"))
    }

    fn target(&self, t: Target) -> Option<BlockId> {
        match t {
            Target::Page(p) => Some(self.pages[p].clone()),
            Target::Block(b) => self.blocks.get(b).cloned().flatten(),
        }
    }

    /// A step a person could take on what device `i` shows.
    async fn choose(&mut self, i: usize, moves: bool, rng: &mut Rng) -> Option<Step> {
        let rows = self.rows(i).await;
        let live = |id: &BlockId| rows.get(id.as_str()).is_some_and(|r| r.trashed.is_none());
        let pages: Vec<usize> = (0..self.pages.len())
            .filter(|p| live(&self.pages[*p]))
            .collect();
        let blocks: Vec<usize> = (0..self.blocks.len())
            .filter(|b| self.blocks[*b].as_ref().is_some_and(live))
            .collect();
        if pages.is_empty() || blocks.is_empty() {
            return None;
        }
        let tok = nth_char(self.n);
        self.n += 1;
        let n = self.n;
        let b = blocks[rng.below(blocks.len())];
        let row = &rows[self.blocks[b].as_ref().unwrap().as_str()];
        let page = pages[rng.below(pages.len())];
        Some(match rng.below(if moves { 19 } else { 15 }) {
            0..=2 => Step::Insert {
                d: i,
                b,
                at: rng.below(row.text.chars().count() + 1),
                tok,
            },
            3 => {
                let text: Vec<char> = row.text.chars().collect();
                if text.len() < 2 {
                    return None;
                }
                Step::Erase {
                    d: i,
                    b,
                    tok: text[rng.below(text.len())],
                }
            }
            4 | 5 => Step::Set {
                d: i,
                b,
                key: rng.below(2),
                v: format!("v{n}"),
            },
            6 => Step::Unset {
                d: i,
                b,
                key: rng.below(2),
            },
            7 => Step::Todo {
                d: i,
                b,
                state: ["TODO", "DONE", "DOING"][rng.below(3)],
            },
            8 => Step::Tag { d: i, b },
            9 => {
                let under = if rng.below(2) == 0 {
                    Target::Page(page)
                } else {
                    Target::Block(b)
                };
                Step::Add {
                    d: i,
                    under,
                    new: self.blocks.len(),
                    tok,
                }
            }
            10 if rng.below(3) == 0 => Step::Trash {
                d: i,
                what: Target::Page(page),
            },
            10 => Step::Trash {
                d: i,
                what: Target::Block(b),
            },
            11 | 12 if rng.below(2) == 0 => Step::Purge { d: i },
            11 | 12 => Step::Restore {
                d: i,
                nth: rng.below(3) / 2,
            },
            13 | 14 => Step::Drag {
                d: i,
                b,
                page,
                slot: i64::try_from(rng.below(3)).unwrap(),
            },
            _ => Step::Move {
                d: i,
                page,
                space: rng.below(self.spaces.len()),
            },
        })
    }

    /// Run `step`, and keep it in `steps` when it did something.
    async fn take(&mut self, step: Step, steps: &mut Vec<Step>) {
        steps.push(step.clone());
        if !self.run(&step).await {
            steps.pop();
        }
    }

    /// Run `step` where it applies. `false` when it did nothing.
    async fn run(&mut self, step: &Step) -> bool {
        let (d, target) = match step {
            Step::Pull { to, from, killed } => {
                let arrived = std::mem::take(&mut self.arrived[*to]);
                if *killed {
                    pull_and_die(&mut self.devs, *to, *from).await;
                } else {
                    for arrived in &arrived {
                        self.devs[*to].owe_rebuilds(arrived).await;
                    }
                    let held = self.devs[*to]
                        .registry()
                        .loro_vv(&agaric_engine::loro::doc_key::DocKey::vault());
                    self.devs[*to].pull_news(&self.devs[*from]).await.unwrap();
                    self.devs[*to].tell(&self.devs[*from], held).await;
                }
                let news = self.seen[*from].clone();
                self.seen[*to].extend(news);
                return true;
            }
            Step::PullAndGoOn { to, from } => {
                let held = self.devs[*to]
                    .registry()
                    .loro_vv(&agaric_engine::loro::doc_key::DocKey::vault());
                let arrived = self.devs[*to].pull_and_go_on(&self.devs[*from]).await;
                self.arrived[*to].push(arrived);
                self.devs[*to].tell(&self.devs[*from], held).await;
                let news = self.seen[*from].clone();
                self.seen[*to].extend(news);
                return true;
            }
            Step::Unwritten { to, from } => {
                // What came is on no screen yet: `seen` waits for the pull
                // that shows it.
                pull_unwritten(&self.devs[*to], &self.devs[*from]).await;
                return true;
            }
            Step::Restart { d, save } => {
                self.arrived[*d].clear();
                restart(&mut self.devs[*d], *save).await;
                return true;
            }
            Step::Undo { d } => return self.undo(*d).await,
            Step::Purge { d } => return self.purge(*d).await,
            Step::Restore { d, nth } => return self.restore(*d, *nth).await,
            Step::Insert { d, b, .. }
            | Step::Erase { d, b, .. }
            | Step::Set { d, b, .. }
            | Step::Unset { d, b, .. }
            | Step::Todo { d, b, .. }
            | Step::Tag { d, b }
            | Step::Drag { d, b, .. } => (*d, Target::Block(*b)),
            Step::Add { d, under, .. } => (*d, *under),
            Step::Trash { d, what } => (*d, *what),
            Step::Move { d, page, .. } => (*d, Target::Page(*page)),
        };
        if let Step::Add { new, .. } = step {
            self.blocks.resize(self.blocks.len().max(new + 1), None);
        }
        let Some(id) = self.target(target) else {
            return false;
        };
        let Some(mut row) = self.row(d, id.as_str()).await else {
            return false;
        };
        if row.trashed.is_some() {
            return false;
        }
        // After a sync whose rows were not written, the first command writes
        // them before its own, and refuses a step on a block they take away.
        // Typing is still made on the text the screen showed. Every other step
        // is chosen from the rows the command reads, as the backend checks it.
        let pool = &self.devs[d].pool;
        if agaric_sync::recovery::owed_rows::due_before_a_command(pool) {
            agaric_sync::recovery::owed_rows::write_before_a_command(pool).await;
            let Some(now) = (self.row(d, id.as_str()).await).filter(|r| r.trashed.is_none()) else {
                return false;
            };
            row = Row {
                text: row.text,
                ..now
            };
        }
        let block = id.to_string();
        match step {
            Step::Insert { at, tok, .. } => {
                let mut text: Vec<char> = row.text.chars().collect();
                text.insert((*at).min(text.len()), *tok);
                let text: String = text.into_iter().collect();
                self.devs[d].type_in(&id, &row.text, &text).await;
                self.typed.entry(block).or_default().insert(*tok);
                self.typed_by.insert(*tok, (d, self.last_op(d).await));
            }
            Step::Erase { tok, .. } => {
                if !row.text.contains(*tok) {
                    return false;
                }
                let text = row.text.replace(*tok, "");
                self.devs[d].type_in(&id, &row.text, &text).await;
                self.erase(d, *tok);
            }
            Step::Set { key, v, .. } => {
                self.devs[d].set(&id, KEYS[*key], v).await;
                self.wrote(d, &block, KEYS[*key], v.clone());
            }
            Step::Unset { key, .. } => {
                if !row.props.contains_key(KEYS[*key]) {
                    return false;
                }
                self.devs[d].unset(&id, KEYS[*key]).await;
                self.wrote(d, &block, KEYS[*key], String::new());
            }
            Step::Todo { state, .. } => {
                self.devs[d].task(&id, state).await;
                self.wrote(d, &block, "todo", (*state).into());
            }
            Step::Tag { .. } => {
                if row.tag {
                    self.devs[d].untag(&id, &self.tag).await;
                } else if row.space.as_deref() == Some(SPACE_PERSONAL_ULID) {
                    self.devs[d].add_tag(&id, &self.tag).await;
                } else {
                    return false;
                }
                self.wrote(d, &block, "tag", (!row.tag).to_string());
            }
            Step::Add { new, tok, .. } => {
                let made = self.devs[d].block(&id, &tok.to_string()).await;
                self.typed.entry(made.to_string()).or_default().insert(*tok);
                self.wrote(d, made.as_str(), "parent", block);
                self.blocks[*new] = Some(made);
            }
            Step::Trash { .. } => {
                let rows = self.rows(d).await;
                self.devs[d].trash(&id).await;
                let mut took = vec![block.clone()];
                while let Some(above) = took.pop() {
                    let below = rows
                        .iter()
                        .filter(|(_, r)| r.parent.as_ref() == Some(&above));
                    took.extend(below.map(|(b, _)| b.clone()));
                    self.wrote(d, &above, "in trash", "trashed".into());
                }
                self.wrote(d, &block, "trash", "trashed".into());
            }
            Step::Drag { page, slot, .. } => {
                let to = self.pages[*page].clone();
                let there = self.row(d, to.as_str()).await;
                if there.is_none_or(|t| t.trashed.is_some() || t.space != row.space)
                    || row.parent.as_deref() == Some(to.as_str())
                {
                    return false;
                }
                self.devs[d].drag(&id, &to, *slot).await;
                self.wrote(d, &block, "parent", to.to_string());
            }
            Step::Move { space, .. } => {
                let to = self.spaces[*space].clone();
                if row.space.as_ref() == Some(&to) {
                    return false;
                }
                self.devs[d].move_page(&id, &to).await;
                self.wrote(d, &block, "space", to);
            }
            Step::Pull { .. }
            | Step::PullAndGoOn { .. }
            | Step::Unwritten { .. }
            | Step::Restart { .. }
            | Step::Undo { .. }
            | Step::Purge { .. }
            | Step::Restore { .. } => unreachable!("returned above"),
        }
        self.can_undo(d).await;
        true
    }

    /// The ops since the last step are a step device `d` can take back.
    async fn can_undo(&mut self, d: usize) {
        let last = self.last_op(d).await;
        if last > self.last_seq[d] {
            self.undoable[d].push((self.last_seq[d] + 1, last));
        }
        self.last_seq[d] = last;
    }

    /// Restore the `nth` latest of what the Trash lists: the root of each deletion.
    async fn restore(&mut self, d: usize, nth: usize) -> bool {
        let rows = self.rows_for_a_command(d).await;
        let mut listed: Vec<(i64, &String)> = rows
            .iter()
            .filter_map(|(b, r)| {
                let above = r.parent.as_ref().and_then(|p| rows.get(p)?.trashed);
                r.trashed.filter(|at| above != Some(*at)).map(|at| (at, b))
            })
            .collect();
        listed.sort_unstable();
        let Some((at, b)) = listed.iter().rev().nth(nth) else {
            return false;
        };
        self.devs[d].restore(&BlockId::from_trusted(b), *at).await;
        let after = self.rows(d).await;
        for (b, r) in &rows {
            if r.trashed.is_some() && after.get(b).is_some_and(|r| r.trashed.is_none()) {
                self.wrote(d, b, "trash", "live".into());
                self.wrote(d, b, "in trash", "live".into());
            }
        }
        self.can_undo(d).await;
        true
    }

    async fn last_op(&self, d: usize) -> i64 {
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
            .bind(self.devs[d].id)
            .fetch_one(&self.devs[d].pool)
            .await
            .unwrap()
    }

    /// Delete for good what is in the Trash since last. What the device holds
    /// of it goes knowingly, also what a sync brought and could not write; what
    /// another device wrote on it unseen does not.
    async fn purge(&mut self, d: usize) -> bool {
        let before = self.rows_for_a_command(d).await;
        let root = before
            .iter()
            .filter(|(_, r)| {
                let above = r.parent.as_ref().and_then(|p| before.get(p));
                r.trashed.is_some() && above.is_none_or(|a| a.trashed.is_none())
            })
            .max_by_key(|(_, r)| r.trashed)
            .map(|x| x.0.clone());
        let Some(root) = root else { return false };
        let me = self.devs[d].id;
        let pool = self.devs[d].pool.clone();
        let id = BlockId::from_trusted(&root);
        let r = crate::commands::purge_block_inner(&pool, me, &self.devs[d].mat, id).await;
        if let Err(e) = r {
            assert!(refused(&e), "{me}: purge: {e}");
            return false;
        }
        self.devs[d].mat.flush_background().await.unwrap();
        self.last_seq[d] = self.last_op(d).await;
        let after = self.rows(d).await;
        let goes = |b: &String| {
            let mut above = std::iter::successors(Some(b), |b| before.get(*b)?.parent.as_ref());
            above.any(|b| *b == root)
        };
        for (b, r) in before.iter().filter(|(b, _)| !after.contains_key(*b)) {
            if !goes(b) {
                continue;
            }
            self.purged.insert(b.clone());
            self.purged_chars.extend(r.text.chars());
            if r.tag || self.tag_lost_fairly(d, b) {
                self.purged_tagged.insert(b.clone());
            }
        }
        for (b, r) in &after {
            let known = self.on_screen.entry(b.clone()).or_default();
            known.0.extend(r.text.chars());
            known.1 |= r.tag;
        }
        true
    }

    /// Take back this device's last step. What changes on its screen is what it
    /// wrote, knowing what it saw.
    async fn undo(&mut self, d: usize) -> bool {
        let Some((from, to)) = self.undoable[d].pop() else {
            return false;
        };
        let before = self.rows_for_a_command(d).await;
        let me = self.devs[d].id;
        let ops = (from..=to)
            .map(|seq| agaric_store::op::OpRef {
                device_id: me.into(),
                seq,
            })
            .collect();
        let pool = self.devs[d].pool.clone();
        let r = crate::commands::undo_ops_inner(&pool, me, &self.devs[d].mat, ops).await;
        if let Err(e) = r {
            assert!(
                refused(&e) || matches!(e, AppError::NonReversible { .. }),
                "{me}: undo: {e}"
            );
            return false;
        }
        self.devs[d].mat.flush_background().await.unwrap();
        self.last_seq[d] = self.last_op(d).await;
        let after = self.rows(d).await;
        for (b, new) in &after {
            let Some(old) = before.get(b) else { continue };
            for t in old.text.chars().filter(|t| !new.text.contains(*t)) {
                // What another step or device typed is not this step's to take.
                let typed = self.typed_by.get(&t);
                if typed.is_some_and(|(by, seq)| *by == d && (from..=to).contains(seq)) {
                    self.erase(d, t);
                }
            }
            for t in new.text.chars().filter(|t| !old.text.contains(*t)) {
                if let Some(by) = self.erased.get_mut(&t) {
                    by.remove(&d);
                    if by.is_empty() {
                        self.erased.remove(&t);
                    } else {
                        self.brought_back.insert(t);
                    }
                    self.wrote(d, b, "put back", t.into());
                }
            }
            if old.parent != new.parent {
                self.wrote(d, b, "parent", new.parent.clone().unwrap_or_default());
            }
            if old.space != new.space && self.pages.iter().any(|p| p.as_str() == b) {
                self.wrote(d, b, "space", new.space.clone().unwrap_or_default());
            }
            if old.todo != new.todo {
                self.wrote(d, b, "todo", new.todo.clone().unwrap_or_default());
            }
            if old.tag != new.tag {
                self.wrote(d, b, "tag", new.tag.to_string());
            }
            for key in KEYS {
                let (o, n) = (old.props.get(key), new.props.get(key));
                if o != n {
                    self.wrote(d, b, key, n.cloned().unwrap_or_default());
                }
            }
            match (old.trashed, new.trashed) {
                (Some(_), None) => {
                    self.wrote(d, b, "trash", "live".into());
                    self.wrote(d, b, "in trash", "live".into());
                }
                (None, Some(_)) => {
                    self.wrote(d, b, "in trash", "trashed".into());
                    let above = new
                        .parent
                        .as_ref()
                        .and_then(|p| Some((before.get(p)?, after.get(p)?)));
                    if above.is_none_or(|(o, n)| !(o.trashed.is_none() && n.trashed.is_some())) {
                        self.wrote(d, b, "trash", "trashed".into());
                    }
                }
                _ => {}
            }
        }
        true
    }

    /// What was lost, and for each loss what is shown instead.
    async fn verdict(&self) -> Faults {
        let mut bad = Faults::new();
        let rows = self.rows(0).await;
        let mine = shared_rows(&self.devs[0].pool).await;
        for i in 1..self.devs.len() {
            let theirs = self.rows(i).await;
            for (b, r) in &rows {
                let values = |r: &Row| (r.props.clone(), r.todo.clone(), r.tag);
                if theirs.get(b).is_some_and(|t| values(t) != values(r)) {
                    bad.insert("devices differ in values".into(), self.name(b));
                }
            }
        }
        for d in &self.devs[1..] {
            let theirs = shared_rows(&d.pool).await;
            if theirs != mine {
                let (x, y) = (format!("{mine:#?}"), format!("{theirs:#?}"));
                let first = x
                    .lines()
                    .zip(y.lines())
                    .position(|(a, b)| a != b)
                    .unwrap_or(0);
                let near = |t: &str| {
                    t.lines()
                        .skip(first.saturating_sub(4))
                        .take(9)
                        .map(str::trim)
                        .collect::<Vec<_>>()
                        .join(" ")
                };
                bad.insert(
                    "devices differ".into(),
                    format!("A: {} || {}: {}", near(&x), d.id, near(&y)),
                );
            }
            if d.engine_view() != self.devs[0].engine_view() {
                bad.insert("documents differ".into(), d.id.into());
            }
        }
        // The writes nobody replaced knowingly, per slot.
        let over: HashSet<usize> = self
            .writes
            .iter()
            .flat_map(|w| w.over.iter().copied())
            .collect();
        let mut top: BTreeMap<(&str, &'static str), BTreeSet<&str>> = BTreeMap::new();
        for (n, w) in self.writes.iter().enumerate() {
            if !over.contains(&n) {
                top.entry((&w.block, w.slot)).or_default().insert(&w.value);
            }
        }
        let purged: HashSet<&str> = self.purged.iter().map(String::as_str).collect();
        let tag_known = |b: &str| {
            self.purged_tagged.contains(b)
                || !self.purged.contains(b) && self.on_screen.get(b).is_some_and(|known| known.1)
        };
        for b in self.pages.iter().chain(self.blocks.iter().flatten()) {
            if !rows.contains_key(b.as_str()) && purged.contains(b.as_str()) {
                if self.devs[0].space_of(b).is_some() {
                    bad.insert("purged in the rows only".into(), self.name(b.as_str()));
                }
                continue;
            }
            if !rows.contains_key(b.as_str()) {
                bad.insert("block lost".into(), self.name(b.as_str()));
            }
            if self.devs[0].space_of(b).is_none() {
                bad.insert("not in the document".into(), self.name(b.as_str()));
            }
        }
        for (b, toks) in &self.typed {
            let Some(r) = rows.get(b) else {
                let kept = |t: &&char| {
                    !self.erased.contains_key(t)
                        && !self.brought_back.contains(t)
                        && !self.purged_chars.contains(t)
                        && !(purged.contains(b.as_str())
                            && self
                                .on_screen
                                .get(b)
                                .is_some_and(|known| known.0.contains(t)))
                };
                if let Some(t) = toks.iter().find(kept) {
                    bad.insert(
                        "text lost to a purge".into(),
                        format!("{t} of {}", self.name(b)),
                    );
                }
                continue;
            };
            let shows = format!("{} reads {:?}", self.name(b), r.text);
            for t in toks {
                if self.brought_back.contains(t) || self.purged_chars.contains(t) {
                    continue;
                }
                match (
                    self.erased.contains_key(t),
                    r.text.chars().filter(|c| c == t).count(),
                ) {
                    (false, 0) => {
                        bad.insert("text lost".into(), format!("{t} is gone: {shows}"));
                    }
                    (false, n) if n > 1 => {
                        bad.insert("text doubled".into(), format!("{t}: {shows}"));
                    }
                    (true, n) if n > 0 => {
                        bad.insert("deleted text back".into(), format!("{t}: {shows}"));
                    }
                    _ => {}
                }
            }
        }
        for (&(b, slot), ok) in &top {
            // Of what is gone, only a tag is known not to have been seen by the
            // device that deleted it for good. What is kept has every value.
            let kept_by = slot == "tag" && ok.contains("true") && !tag_known(b);
            if purged.contains(b) && !rows.contains_key(b) && !kept_by {
                continue;
            }
            let Some(r) = rows.get(b) else {
                bad.insert(format!("{slot} lost to a purge"), self.name(b));
                continue;
            };
            let now = match slot {
                "parent" => r.parent.clone().unwrap_or_default(),
                "space" => r.space.clone().unwrap_or_default(),
                "todo" => r.todo.clone().unwrap_or_default(),
                "tag" => r.tag.to_string(),
                "trash" => {
                    if ok.len() == 1 && ok.contains("trashed") && r.trashed.is_none() {
                        bad.insert("deleted block back".into(), self.name(b));
                    }
                    continue;
                }
                "in trash" | "put back" => continue,
                key => r.props.get(key).cloned().unwrap_or_default(),
            };
            if !ok.contains(now.as_str()) {
                let want: Vec<String> = ok.iter().map(|v| self.name(v)).collect();
                bad.insert(
                    format!("{slot} lost"),
                    format!("{}: {:?}, not {want:?}", self.name(b), self.name(&now)),
                );
            }
        }
        for (b, r) in &rows {
            let mut up = Some(b.clone());
            let mut touched = false;
            while let Some(x) = up {
                let deleted = top
                    .get(&(x.as_str(), "in trash"))
                    .is_some_and(|ok| ok.contains("trashed"));
                touched |= deleted;
                up = rows.get(&x).and_then(|r| r.parent.clone());
            }
            if r.trashed.is_some() && !touched {
                bad.insert("live block in the Trash".into(), self.name(b));
            }
        }
        bad
    }
}

/// The process is killed and started again: only what is on disk is left.
/// `save` writes the documents first, as the periodic save does. The app's orderly
/// exit also moves the apply cursor, which this does not: for the start that
/// follows, both kinds are a kill.
pub(super) async fn restart(dev: &mut Device, save: bool) {
    use agaric_engine::loro::{
        delta::boots_from_saved_rows, peer_epoch::load_peer_epoch, snapshot,
    };
    if save {
        // The daily job, which carries out the purges every device has.
        crate::maintenance::op_log_compact(&dev.pool, &dev.mat)
            .await
            .unwrap();
        snapshot::save_all_engines(&dev.pool, &dev.mat.loro_state().registry).await;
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
    // What the inbox brought owes, a moment after the start.
    mat.flush_inbound_rebuilds().await.unwrap();
    // The sweeper's first tick, which runs the rebuilds a kill left owed. Its
    // recount comes first: over a count of 0 no row whose work is done is
    // deleted, and the lease it keeps holds back the next start's.
    let owed = sqlx::query_scalar("SELECT COUNT(*) FROM materializer_retry_queue")
        .fetch_one(&dev.pool)
        .await
        .unwrap();
    mat.metrics().seed_pending_retry_rows(owed);
    crate::materializer::retry_queue::sweep_once(&dev.pool, &dev.pool, &mat)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    assert!(
        boots_from_saved_rows(&dev.pool).await.unwrap(),
        "the next start is a replay"
    );
    dev.host = std::sync::Arc::new(mat.clone());
    dev.mat = mat;
}

/// `to` pulls from `from` and is killed after the document took what came and
/// before its rows were written: the start that follows finds it in the inbox.
async fn pull_and_die(devs: &mut [Device], to: usize, from: usize) {
    sqlx::query(
        "CREATE TRIGGER killed BEFORE DELETE ON loro_sync_inbox \
         BEGIN SELECT RAISE(ABORT, 'killed'); END",
    )
    .execute(&devs[to].pool)
    .await
    .unwrap();
    devs[to]
        .pull_news(&devs[from])
        .await
        .expect_err("the import dies before its rows are written");
    sqlx::query("DROP TRIGGER killed")
        .execute(&devs[to].pool)
        .await
        .unwrap();
    restart(&mut devs[to], false).await;
}

/// `to` pulls from `from`, and the write of the rows fails after the document
/// took what came. The app goes on.
async fn pull_unwritten(to: &Device, from: &Device) {
    // `IF NOT EXISTS`: a connection that has not looked since another dropped
    // the trigger still lists it.
    sqlx::query(
        "CREATE TRIGGER IF NOT EXISTS unwritten BEFORE DELETE ON loro_sync_inbox \
         BEGIN SELECT RAISE(ABORT, 'the rows are not written'); END",
    )
    .execute(&to.pool)
    .await
    .unwrap();
    to.pull_news(from)
        .await
        .expect_err("the import's rows are not written");
    sqlx::query("DROP TRIGGER unwritten")
        .execute(&to.pool)
        .await
        .unwrap();
}

/// The vaults every history starts from, built once: two pages of two blocks
/// each, a tag and a third space, on every device.
struct Start {
    dir: tempfile::TempDir,
    devices: usize,
    spaces: Vec<String>,
    tag: BlockId,
    pages: Vec<BlockId>,
    blocks: Vec<BlockId>,
}

const BLOCKS_A_PAGE: usize = 2;

async fn start(devices: usize) -> Start {
    let mut devs = Vec::new();
    for id in &IDS[..devices] {
        devs.push(Device::new(id).await);
    }
    let a = &devs[0];
    let third = a.space("Third").await.to_string();
    let spaces = vec![SPACE_PERSONAL_ULID.into(), SPACE_WORK_ULID.into(), third];
    let tag = a.tag_block("tag", SPACE_PERSONAL_ULID).await;
    let (mut pages, mut blocks) = (Vec::new(), Vec::new());
    for p in 0..2 {
        let page = a.page(&format!("Page {p}"), SPACE_PERSONAL_ULID).await;
        for _ in 0..BLOCKS_A_PAGE {
            let text = nth_char(blocks.len()).to_string();
            blocks.push(a.block(&page, &text).await);
        }
        pages.push(page);
    }
    for d in &devs[1..] {
        super::two_device_move_tests::met(a, d).await;
    }
    for one in &devs {
        for other in devs.iter().filter(|other| other.id != one.id) {
            agaric_store::peer_refs::upsert_peer_ref(&one.pool, other.id)
                .await
                .unwrap();
        }
    }
    let dir = tempfile::TempDir::new().unwrap();
    for d in &mut devs {
        // A start marks the vault as one that starts from its saved rows.
        restart(d, true).await;
        d.mat.shutdown();
        sqlx::query("VACUUM INTO ?")
            .bind(dir.path().join(d.id).to_str().unwrap())
            .execute(&d.pool)
            .await
            .unwrap();
    }
    Start {
        dir,
        devices,
        spaces,
        tag,
        pages,
        blocks,
    }
}

async fn world(start: &Start) -> World {
    let devices = start.devices;
    let mut devs = Vec::new();
    for id in &IDS[..devices] {
        let mut dev = Device::on_a_copy_of(id, &start.dir.path().join(id)).await;
        restart(&mut dev, false).await;
        devs.push(dev);
    }
    let mut w = World {
        devs,
        arrived: (0..devices).map(|_| vec![]).collect(),
        spaces: start.spaces.clone(),
        tag: start.tag.clone(),
        pages: start.pages.clone(),
        blocks: start.blocks.iter().cloned().map(Some).collect(),
        writes: vec![],
        seen: vec![HashSet::new(); devices],
        typed: HashMap::new(),
        typed_by: HashMap::new(),
        erased: BTreeMap::new(),
        brought_back: BTreeSet::new(),
        purged: HashSet::new(),
        purged_chars: BTreeSet::new(),
        purged_tagged: HashSet::new(),
        on_screen: HashMap::new(),
        undoable: vec![vec![]; devices],
        last_seq: vec![0; devices],
        n: start.blocks.len(),
    };
    for page in &start.pages {
        w.wrote(0, page.as_str(), "space", SPACE_PERSONAL_ULID.into());
    }
    for (n, block) in start.blocks.iter().enumerate() {
        let page = &start.pages[n / BLOCKS_A_PAGE];
        w.wrote(0, block.as_str(), "parent", page.to_string());
        w.typed.insert(block.to_string(), [nth_char(n)].into());
    }
    w.seen = vec![w.seen[0].clone(); devices];
    for d in 0..devices {
        w.last_seq[d] = w.last_op(d).await;
    }
    w
}

/// A character of its own for everything typed, so that each can be followed.
fn nth_char(n: usize) -> char {
    char::from_u32(0x4E01 + u32::try_from(n).unwrap()).unwrap()
}

fn whole_pull(to: usize, from: usize) -> Step {
    Step::Pull {
        to,
        from,
        killed: false,
    }
}

/// Let the devices pull until nothing is new, and judge what they show.
async fn finish(mut w: World) -> Faults {
    let devices = w.devs.len();
    for _ in 0..4 {
        for to in 0..devices {
            for from in (0..devices).filter(|f| *f != to) {
                w.run(&whole_pull(to, from)).await;
            }
        }
    }
    let mut bad = w.verdict().await;
    let today = chrono::Local::now().date_naive();
    for d in &w.devs {
        let report = settled_reconciliation_report(&d.pool, &d.mat, None, today)
            .await
            .unwrap();
        for s in report.samples.unwrap_or_default() {
            let what = format!(
                "{}: {} is {}, not {}",
                d.id,
                w.name(&s.key),
                s.actual,
                s.expected
            );
            bad.insert(format!("{STALE}{}", s.artefact), what);
        }
        d.mat.assert_saved_engines_match_live().await;
        d.mat.shutdown();
    }
    bad
}

/// What a search adds to the everyday steps.
#[derive(Clone, Copy, Default)]
struct Also {
    /// Pages move between spaces.
    moves: bool,
    /// A sync fails to write its rows now and then.
    failed_writes: bool,
    /// Steps follow a sync before its rebuilds have run.
    at_once: bool,
}

/// Run a random history. What ran is in `steps`, also when it panics.
async fn history(start: &Start, seed: u64, also: Also, steps: &mut Vec<Step>) -> Faults {
    let mut rng = Rng(seed);
    let mut w = world(start).await;
    let devices = start.devices;
    for _ in 0..=rng.below(4) {
        for d in 0..devices {
            for _ in 0..rng.below(4) {
                if let Some(step) = w.choose(d, also.moves, &mut rng).await {
                    w.take(step, steps).await;
                }
                if rng.below(6) == 0 {
                    let save = rng.below(2) == 0;
                    w.take(Step::Restart { d, save }, steps).await;
                }
                if rng.below(4) == 0 {
                    w.take(Step::Undo { d }, steps).await;
                }
            }
        }
        for _ in 0..rng.below(3) {
            let to = rng.below(devices);
            let from = (to + 1 + rng.below(devices - 1)) % devices;
            let killed = rng.below(3) == 0;
            let step = if also.failed_writes && !killed && rng.below(3) == 0 {
                Step::Unwritten { to, from }
            } else if also.at_once && !killed && rng.below(2) == 0 {
                Step::PullAndGoOn { to, from }
            } else {
                Step::Pull { to, from, killed }
            };
            // Left to chance, a purge before the rebuilds hardly comes up.
            let purge = matches!(step, Step::PullAndGoOn { .. }) && rng.below(2) == 0;
            w.take(step, steps).await;
            if purge {
                w.take(Step::Purge { d: to }, steps).await;
            }
        }
    }
    finish(w).await
}

async fn replay(start: &Start, steps: &[Step]) -> Faults {
    let mut w = world(start).await;
    for s in steps {
        w.run(s).await;
    }
    finish(w).await
}

fn block_on<T>(f: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}

/// The faults of the history `f` runs; a panic is a fault of its own.
fn caught(f: impl Future<Output = Faults>) -> Faults {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| block_on(f))).unwrap_or_else(|e| {
        let msg = e
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| (*s).to_owned()))
            .unwrap_or_default();
        let kind = format!("panic: {}", msg.lines().next().unwrap_or_default());
        Faults::from([(kind, msg)])
    })
}

/// Leave out steps while the history still shows one of the faults it was
/// found with. Something lost is not traded for a stale table.
fn shortened(start: &Start, mut steps: Vec<Step>, mut bad: Faults) -> (Faults, Vec<Step>) {
    let only_stale = bad.keys().all(|k| k.starts_with(STALE));
    let kinds: BTreeSet<String> = bad
        .keys()
        .filter(|k| only_stale || !k.starts_with(STALE))
        .cloned()
        .collect();
    loop {
        let before = steps.len();
        for i in (0..steps.len()).rev() {
            let mut fewer = steps.clone();
            fewer.remove(i);
            let left = caught(replay(start, &fewer));
            if left.keys().any(|k| kinds.contains(k)) {
                (bad, steps) = (left, fewer);
            }
        }
        if steps.len() == before {
            return (bad, steps);
        }
    }
}

/// The vaults every history of `devices` devices starts from.
fn started(devices: usize) -> Start {
    crate::db::distinct_now_ms();
    block_on(start(devices))
}

/// Run the history of each of `seeds` from `start`, and panic with each that
/// fails: its seed, its shortest form and its faults. Only the first few are
/// shortened.
fn check(start: &Start, seeds: impl IntoIterator<Item = u64>, also: Also) {
    const SHORTENED: usize = 5;
    let devices = start.devices;
    let (mut ran, mut failed) = (0, Vec::new());
    for seed in seeds {
        ran += 1;
        let mut steps = Vec::new();
        let mut bad = caught(history(start, seed, also, &mut steps));
        if bad.is_empty() {
            continue;
        }
        if failed.len() < SHORTENED {
            (bad, steps) = shortened(start, steps, bad);
        }
        let story: Vec<String> = steps.iter().map(ToString::to_string).collect();
        let told = format!("seed {seed}: {}\n    {bad:#?}", story.join("; "));
        // A long search is read while it runs.
        println!("{told}");
        failed.push(told);
    }
    assert!(
        failed.is_empty(),
        "{} of {ran} histories of {devices} devices fail:\n{}",
        failed.len(),
        failed.join("\n")
    );
}

fn two_devices_lose_nothing_in_everyday_use(part: Part) {
    let start = started(2);
    // 188, without moves, adds a block under one that is deleted for good
    // elsewhere.
    for seed in part.of((1..10).chain([188])) {
        let moves = seed != 188;
        check(
            &start,
            [seed],
            Also {
                moves,
                ..Also::default()
            },
        );
    }
}
agaric_store::in_parts! {
    two_devices_lose_nothing_in_everyday_use:
        part_0 part_1 part_2 part_3 part_4
}

fn three_devices_lose_nothing_in_everyday_use(part: Part) {
    let moves = Also {
        moves: true,
        ..Also::default()
    };
    check(&started(3), part.of(1..9), moves);
}
agaric_store::in_parts! {
    three_devices_lose_nothing_in_everyday_use:
        part_0 part_1 part_2 part_3 part_4 part_5 part_6 part_7
}

/// The histories write the rows a sync owed before each step, to know whether
/// it is refused and what it changes. So only this test shows that in the app
/// the command does it.
#[test]
fn a_command_writes_the_rows_a_sync_owed_before_its_own() {
    let start = started(2);
    block_on(async {
        let w = world(&start).await;
        let (a, b) = (&w.devs[0], &w.devs[1]);
        let [from_a, other] = [0, 1].map(|n| w.blocks[n].clone().unwrap());
        let shown = b.row(&from_a).await.unwrap().0;
        let typed = format!("{shown}{}", nth_char(90));
        a.type_in(&from_a, &shown, &typed).await;
        pull_unwritten(b, a).await;
        assert_eq!(b.row(&from_a).await.unwrap().0, shown);

        let there = b.row(&other).await.unwrap().0;
        b.type_in(&other, &there, "").await;

        assert_eq!(b.row(&from_a).await.unwrap().0, typed);
        // The next session has the views reload, once.
        let told =
            || agaric_sync::recovery::owed_rows::write_as_a_session_starts(&b.pool, &b.host, b.id);
        assert_eq!([told().await, told().await], [true, false]);
    });
}

// The shortest history the search found for each thing a sync cost whose rows
// were not written, by the command that came after it.

fn b_types_in_block0() -> Step {
    Step::Insert {
        d: 1,
        b: 0,
        at: 1,
        tok: nth_char(90),
    }
}

#[test]
fn an_undo_after_a_sync_whose_rows_were_not_written_costs_nothing() {
    let start = started(2);
    let undone_with_what_came = [
        Step::Insert {
            d: 0,
            b: 0,
            at: 1,
            tok: nth_char(90),
        },
        Step::Unwritten { to: 1, from: 0 },
        Step::Insert {
            d: 1,
            b: 0,
            at: 1,
            tok: nth_char(91),
        },
        Step::Undo { d: 1 },
    ];
    assert_eq!(
        caught(replay(&start, &undone_with_what_came)),
        Faults::new()
    );

    // What B wrote keeps what A deleted for good in the Trash, and the undo of
    // its delete takes it from there, as after a sync that wrote its rows.
    for what in [Target::Page(0), Target::Block(0)] {
        let undone_out_of_the_trash = [
            Step::Trash { d: 0, what },
            Step::Purge { d: 0 },
            b_types_in_block0(),
            Step::Unwritten { to: 0, from: 1 },
            Step::Undo { d: 0 },
        ];
        assert_eq!(
            caught(replay(&start, &undone_out_of_the_trash)),
            Faults::new(),
            "{what}"
        );
    }
}

#[test]
fn a_purge_around_a_sync_whose_rows_were_not_written_costs_nothing() {
    let start = started(2);
    let kept_after_its_purge = [
        Step::Trash {
            d: 1,
            what: Target::Block(2),
        },
        whole_pull(0, 1),
        Step::Purge { d: 0 },
        Step::Unwritten { to: 1, from: 0 },
    ];
    assert_eq!(caught(replay(&start, &kept_after_its_purge)), Faults::new());

    // The command that writes the rows owed reads what follows from them: here
    // the page of the block that left the page it deletes for good.
    let refused_on_a_stale_page = [
        Step::Trash {
            d: 0,
            what: Target::Page(0),
        },
        Step::Move {
            d: 1,
            page: 1,
            space: 1,
        },
        Step::Move {
            d: 1,
            page: 0,
            space: 1,
        },
        Step::Drag {
            d: 1,
            b: 1,
            page: 1,
            slot: 0,
        },
        Step::Unwritten { to: 0, from: 1 },
        Step::Purge { d: 0 },
    ];
    assert_eq!(
        caught(replay(&start, &refused_on_a_stale_page)),
        Faults::new()
    );

    let purged_with_what_came = [
        Step::Trash {
            d: 0,
            what: Target::Page(0),
        },
        b_types_in_block0(),
        Step::Unwritten { to: 0, from: 1 },
        Step::Purge { d: 0 },
    ];
    assert_eq!(
        caught(replay(&start, &purged_with_what_came)),
        Faults::new()
    );
}

#[test]
fn a_restore_after_a_sync_whose_rows_were_not_written_costs_nothing() {
    let start = started(2);
    let restored_after_it_was_deleted_again = [
        Step::Trash {
            d: 0,
            what: Target::Block(2),
        },
        whole_pull(1, 0),
        Step::Restore { d: 1, nth: 0 },
        Step::Trash {
            d: 1,
            what: Target::Block(2),
        },
        Step::Unwritten { to: 0, from: 1 },
        Step::Restore { d: 0, nth: 0 },
    ];
    assert_eq!(
        caught(replay(&start, &restored_after_it_was_deleted_again)),
        Faults::new()
    );
}

#[test]
#[ignore = "a search of any length; the environment says how long"]
fn search_random_histories() {
    let number = |name: &str, default: u64| {
        std::env::var(name).map_or(default, |v| {
            v.parse()
                .unwrap_or_else(|_| panic!("{name}={v} is no number"))
        })
    };
    let first = number("EVERYDAY_FIRST_SEED", 1000);
    check(
        &started(usize::try_from(number("EVERYDAY_DEVICES", 2)).unwrap()),
        first..first + number("EVERYDAY_HISTORIES", 20),
        Also {
            moves: number("EVERYDAY_MOVES", 0) != 0,
            failed_writes: number("EVERYDAY_FAILED_WRITES", 0) != 0,
            at_once: number("EVERYDAY_AT_ONCE", 0) != 0,
        },
    );
}
