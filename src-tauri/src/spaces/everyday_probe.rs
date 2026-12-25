//! Hand-over: a scratch probe, to be made into the project's random test. Not to be merged as it is.
//!
//! Random histories in which every device may write, and (by mode) move pages
//! between spaces. After a settle, every slot must show the value of a write
//! that no later write had seen: the usual definition of "nothing was lost".
//! A failing history is replayed with fewer and fewer steps until none can go.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::shared_rows;
use super::two_device_move_tests::Device;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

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
    slot: &'static str,
    value: String,
    /// The earlier writes on this slot that the writer had seen.
    over: HashSet<usize>,
}

const IDS: [&str; 3] = ["device-A", "device-B", "device-C"];
const KEYS: [&str; 2] = ["kind", "stage"];

struct World {
    devs: Vec<Device>,
    spaces: Vec<String>,
    tag: BlockId,
    pages: Vec<BlockId>,
    /// `None` where the step that adds the block was left out.
    blocks: Vec<Option<BlockId>>,
    writes: Vec<Write>,
    seen: Vec<HashSet<usize>>,
    toks: HashMap<String, BTreeSet<char>>,
    erased: BTreeSet<char>,
    /// Blocks some device deleted for good, and what it saw of them.
    purged: HashSet<String>,
    thrown: BTreeSet<char>,
    thrown_values: HashSet<(String, &'static str, String)>,
    /// Tokens an undo brought back: two devices can each decide otherwise.
    either: BTreeSet<char>,
    /// Per device, the op numbers of each step it can take back.
    did: Vec<Vec<(i64, i64)>>,
    done_to: Vec<i64>,
    /// Blocks some trash ever took, by itself or with a parent.
    covered: HashSet<String>,
    /// A shortened history that converts before every device has the moves:
    /// outside what the conversion promises.
    void: bool,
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
        order: Vec<usize>,
        cut: bool,
    },
    Restart {
        d: usize,
        save: bool,
    },
    /// Every device joins its documents into one, without hearing of the others.
    Convert,
    /// The device takes back what it did last.
    Undo {
        d: usize,
    },
    /// What was deleted last is deleted for good.
    Purge {
        d: usize,
    },
}
#[derive(Clone, Copy, Debug)]
enum Target {
    Page(usize),
    Block(usize),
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
        let row: Option<(
            Option<String>,
            String,
            Option<String>,
            Option<i64>,
            Option<String>,
        )> = sqlx::query_as(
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
    async fn choose(&mut self, i: usize, mode: &str, rng: &mut Rng) -> Option<Step> {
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
        self.n += 1;
        let n = self.n;
        let tok = char::from_u32(0x4E00 + n as u32).unwrap();
        let b = blocks[rng.below(blocks.len())];
        let row = &rows[self.blocks[b].as_ref().unwrap().as_str()];
        let page = pages[rng.below(pages.len())];
        let only_moves = mode.starts_with("one") && i == 0;
        let kinds = if mode.starts_with("all") { 19 } else { 15 };
        Some(match if only_moves { 15 } else { rng.below(kinds) } {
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
            10 if mode.contains("pages") && rng.below(3) == 0 => Step::Trash {
                d: i,
                what: Target::Page(page),
            },
            10 => Step::Trash {
                d: i,
                what: Target::Block(b),
            },
            11 | 12 if mode.contains("purge") && rng.below(2) == 0 => Step::Purge { d: i },
            11 | 12 => Step::Restore {
                d: i,
                nth: rng.below(3) / 2,
            },
            13 | 14 => Step::Drag {
                d: i,
                b,
                page,
                slot: rng.below(3) as i64,
            },
            _ => Step::Move {
                d: i,
                page,
                space: rng.below(self.spaces.len()),
            },
        })
    }

    /// Run `step` where it applies. `false` when it did nothing.
    async fn run(&mut self, step: &Step) -> bool {
        let d = match step {
            Step::Pull {
                to,
                from,
                order,
                cut,
            } => {
                let order: Vec<String> = order.iter().map(|s| self.spaces[*s].clone()).collect();
                for s in &order {
                    import(&self.devs[*to], &self.devs[*from], s).await;
                }
                if !*cut {
                    self.devs[*to].end_session().await;
                }
                // One document arrives whole or not at all.
                if !*cut || agaric_engine::loro::one_doc::one_doc() {
                    let news = self.seen[*from].clone();
                    self.seen[*to].extend(news);
                }
                return true;
            }
            Step::Restart { d, save } => {
                restart(&mut self.devs[*d], *save).await;
                return true;
            }
            Step::Convert => {
                let moves: HashSet<usize> = (0..self.writes.len())
                    .filter(|w| self.writes[*w].slot == "space")
                    .collect();
                self.void |= self.seen.iter().any(|seen| !moves.is_subset(seen));
                let shown: Vec<_> = {
                    let mut v = Vec::new();
                    for d in 0..self.devs.len() {
                        v.push(shared_rows(&self.devs[d].pool).await);
                    }
                    v
                };
                for d in 0..self.devs.len() {
                    agaric_engine::loro::one_doc::set_one_doc(false);
                    let j = convert(&mut self.devs[d], 7000 + d as u64).await;
                    WRITTEN_OVER.fetch_add(j.written_over, std::sync::atomic::Ordering::Relaxed);
                    JOINED_BLOCKS.fetch_add(j.blocks, std::sync::atomic::Ordering::Relaxed);
                    assert_eq!(
                        shared_rows(&self.devs[d].pool).await,
                        shown[d],
                        "the conversion changed the rows"
                    );
                    rank_roots(&self.devs[d]).await;
                }
                return true;
            }
            Step::Undo { d } => return self.undo(*d).await,
            Step::Purge { d } => return self.purge(*d).await,
            Step::Insert { d, .. }
            | Step::Erase { d, .. }
            | Step::Set { d, .. }
            | Step::Unset { d, .. }
            | Step::Todo { d, .. }
            | Step::Tag { d, .. }
            | Step::Add { d, .. }
            | Step::Trash { d, .. }
            | Step::Restore { d, .. }
            | Step::Drag { d, .. }
            | Step::Move { d, .. } => *d,
        };
        // The block or page the step is about, live on this device.
        let target = match step {
            Step::Insert { b, .. }
            | Step::Erase { b, .. }
            | Step::Set { b, .. }
            | Step::Unset { b, .. }
            | Step::Todo { b, .. }
            | Step::Tag { b, .. }
            | Step::Drag { b, .. } => Target::Block(*b),
            Step::Add { under, .. } => *under,
            Step::Trash { what, .. } => *what,
            Step::Move { page, .. } => Target::Page(*page),
            _ => Target::Page(0),
        };
        if let Step::Add { new, .. } = step {
            while self.blocks.len() <= *new {
                self.blocks.push(None);
            }
        }
        let Some(id) = self.target(target) else {
            return false;
        };
        let restore = matches!(step, Step::Restore { .. });
        let row = self.row(d, id.as_str()).await;
        if !restore && row.as_ref().is_none_or(|r| r.trashed.is_some()) {
            return false;
        }
        let me = self.devs[d].id;
        let pool = self.devs[d].pool.clone();
        let block = id.to_string();
        let done: Result<(), AppError> = match step {
            Step::Insert { at, tok, .. } => {
                let mut text: Vec<char> = row.unwrap().text.chars().collect();
                text.insert((*at).min(text.len()), *tok);
                let r = crate::commands::edit_block_inner(
                    &pool,
                    me,
                    &self.devs[d].mat,
                    id,
                    text.into_iter().collect(),
                )
                .await;
                if r.is_ok() {
                    self.toks.entry(block).or_default().insert(*tok);
                }
                r.map(|_| ())
            }
            Step::Erase { tok, .. } => {
                let text = row.unwrap().text;
                if !text.contains(*tok) {
                    return false;
                }
                let r = crate::commands::edit_block_inner(
                    &pool,
                    me,
                    &self.devs[d].mat,
                    id,
                    text.replace(*tok, ""),
                )
                .await;
                if r.is_ok() {
                    self.erased.insert(*tok);
                }
                r.map(|_| ())
            }
            Step::Set { key, v, .. } => {
                self.devs[d].set(&id, KEYS[*key], v).await;
                self.wrote(d, &block, KEYS[*key], v.clone());
                Ok(())
            }
            Step::Unset { key, .. } => {
                if !row.unwrap().props.contains_key(KEYS[*key]) {
                    return false;
                }
                self.devs[d].unset(&id, KEYS[*key]).await;
                self.wrote(d, &block, KEYS[*key], String::new());
                Ok(())
            }
            Step::Todo { state, .. } => {
                self.devs[d].task(&id, state).await;
                self.wrote(d, &block, "todo", (*state).into());
                Ok(())
            }
            Step::Tag { .. } => {
                let row = row.unwrap();
                if row.tag {
                    self.devs[d].untag(&id, &self.tag).await;
                    self.wrote(d, &block, "tag", "false".into());
                } else if row.space.as_deref() == Some(SPACE_PERSONAL_ULID) {
                    self.devs[d].add_tag(&id, &self.tag).await;
                    self.wrote(d, &block, "tag", "true".into());
                } else {
                    return false;
                }
                Ok(())
            }
            Step::Add { new, tok, .. } => {
                let made = self.devs[d].block(&id, &tok.to_string()).await;
                self.toks.entry(made.to_string()).or_default().insert(*tok);
                self.wrote(d, made.as_str(), "parent", block);
                self.blocks[*new] = Some(made);
                Ok(())
            }
            Step::Trash { .. } => {
                let rows = self.rows(d).await;
                self.devs[d].trash(&id).await;
                let mut took = vec![block.clone()];
                let mut at = 0;
                while at < took.len() {
                    let below: Vec<String> = rows
                        .iter()
                        .filter(|(_, r)| r.parent.as_deref() == Some(took[at].as_str()))
                        .map(|x| x.0.clone())
                        .collect();
                    took.extend(below);
                    at += 1;
                }
                self.covered.extend(took);
                self.wrote(d, &block, "trash", "trashed".into());
                Ok(())
            }
            Step::Restore { nth, .. } => {
                let rows = self.rows(d).await;
                let mut listed: Vec<(i64, &String)> = rows
                    .iter()
                    .filter_map(|(b, r)| {
                        let above = r
                            .parent
                            .as_ref()
                            .and_then(|p| rows.get(p))
                            .and_then(|p| p.trashed);
                        r.trashed.filter(|at| above != Some(*at)).map(|at| (at, b))
                    })
                    .collect();
                listed.sort_unstable();
                if listed.is_empty() {
                    return false;
                }
                let (at, b) = listed[listed.len() - 1 - (*nth).min(listed.len() - 1)];
                self.devs[d].restore(&BlockId::from_trusted(b), at).await;
                let after = self.rows(d).await;
                for (b, r) in &rows {
                    if r.trashed.is_some() && after.get(b).is_some_and(|r| r.trashed.is_none()) {
                        self.wrote(d, b, "trash", "live".into());
                    }
                }
                Ok(())
            }
            Step::Drag { page, slot, .. } => {
                let row = row.unwrap();
                let to = self.pages[*page].clone();
                let there = self.row(d, to.as_str()).await;
                if there.is_none_or(|t| t.trashed.is_some() || t.space != row.space)
                    || row.parent.as_deref() == Some(to.as_str())
                {
                    return false;
                }
                let r = crate::commands::move_block_inner(
                    &pool,
                    me,
                    &self.devs[d].mat,
                    id,
                    Some(to.clone()),
                    *slot,
                )
                .await;
                if r.is_ok() {
                    self.wrote(d, &block, "parent", to.to_string());
                }
                r.map(|_| ())
            }
            Step::Move { space, .. } => {
                let to = self.spaces[*space].clone();
                if row.unwrap().space.as_ref() == Some(&to) {
                    return false;
                }
                self.devs[d].move_page(&id, &to).await;
                self.wrote(d, &block, "space", to);
                Ok(())
            }
            Step::Pull { .. }
            | Step::Convert
            | Step::Restart { .. }
            | Step::Undo { .. }
            | Step::Purge { .. } => unreachable!(),
        };
        if let Err(e) = &done {
            assert!(refused(e), "{me}: {e}");
        }
        self.devs[d].mat.flush_background().await.unwrap();
        let last = self.last_op(d).await;
        if done.is_ok() && last > self.done_to[d] {
            self.did[d].push((self.done_to[d] + 1, last));
        }
        self.done_to[d] = last;
        done.is_ok()
    }

    async fn last_op(&self, d: usize) -> i64 {
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
            .bind(self.devs[d].id)
            .fetch_one(&self.devs[d].pool)
            .await
            .unwrap()
    }

    /// Delete for good what is in the Trash since last. What the device shows
    /// of it goes knowingly; what another device wrote on it unseen does not.
    async fn purge(&mut self, d: usize) -> bool {
        let before = self.rows(d).await;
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
        self.done_to[d] = self.last_op(d).await;
        let after = self.rows(d).await;
        for (b, r) in before.iter().filter(|(b, _)| !after.contains_key(*b)) {
            self.purged.insert(b.clone());
            self.thrown.extend(r.text.chars());
            let mut shown = vec![
                ("parent", r.parent.clone().unwrap_or_default()),
                ("todo", r.todo.clone().unwrap_or_default()),
                ("tag", r.tag.to_string()),
            ];
            shown.extend(KEYS.map(|k| (k, r.props.get(k).cloned().unwrap_or_default())));
            self.thrown_values
                .extend(shown.into_iter().map(|(s, v)| (b.clone(), s, v)));
        }
        true
    }

    /// Take back this device's last step. What changes on its screen is what it
    /// wrote, knowing what it saw.
    async fn undo(&mut self, d: usize) -> bool {
        let Some((from, to)) = self.did[d].pop() else {
            return false;
        };
        let before = self.rows(d).await;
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
        self.done_to[d] = self.last_op(d).await;
        let after = self.rows(d).await;
        for (b, new) in &after {
            let Some(old) = before.get(b) else { continue };
            for t in old.text.chars().filter(|t| !new.text.contains(*t)) {
                self.erased.insert(t);
            }
            for t in new.text.chars().filter(|t| !old.text.contains(*t)) {
                self.either.insert(t);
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
                (Some(_), None) => self.wrote(d, b, "trash", "live".into()),
                (None, Some(_)) => {
                    self.covered.insert(b.clone());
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
    async fn verdict(&self) -> BTreeMap<String, String> {
        let mut bad = BTreeMap::new();
        let rows = self.rows(0).await;
        let mine = shared_rows(&self.devs[0].pool).await;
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
            for s in &self.spaces {
                if d.engine_view(s) != self.devs[0].engine_view(s) {
                    bad.insert("documents differ".into(), self.name(s));
                }
            }
        }
        for b in self.pages.iter().chain(self.blocks.iter().flatten()) {
            if !rows.contains_key(b.as_str()) && self.purged.contains(b.as_str()) {
                if !self.devs[0].holders(b).is_empty() {
                    bad.insert("purged in the rows only".into(), self.name(b.as_str()));
                }
                continue;
            }
            if !rows.contains_key(b.as_str()) {
                bad.insert("block lost".into(), self.name(b.as_str()));
            }
            if self.devs[0].holders(b).len() != 1 {
                bad.insert("not in exactly one document".into(), self.name(b.as_str()));
            }
        }
        for (b, toks) in &self.toks {
            let Some(r) = rows.get(b) else {
                let kept = |t: &&char| {
                    !self.erased.contains(t) && !self.either.contains(t) && !self.thrown.contains(t)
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
                if self.either.contains(t) || self.thrown.contains(t) {
                    continue;
                }
                match (
                    self.erased.contains(t),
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
        for ((b, slot), ok) in top {
            let Some(r) = rows.get(b) else {
                let unseen = ok.iter().any(|v| {
                    !self
                        .thrown_values
                        .contains(&(b.to_owned(), slot, (*v).to_owned()))
                });
                if unseen && !matches!(slot, "trash" | "space") {
                    bad.insert(
                        format!("{slot} lost to a purge"),
                        format!("{}: {ok:?}", self.name(b)),
                    );
                }
                continue;
            };
            // What a purge would have taken is kept under a page of its own in the Trash.
            if slot == "parent"
                && (self.purged.contains(b) || ok.iter().any(|v| self.purged.contains(*v)))
            {
                continue;
            }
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
                // A page no device made by hand is the one a purge leaves for what it had not seen.
                let made_by_a_purge = !self.purged.is_empty()
                    && !self
                        .pages
                        .iter()
                        .chain(self.blocks.iter().flatten())
                        .any(|k| k.as_str() == x);
                touched |= self.covered.contains(&x) || made_by_a_purge;
                up = rows.get(&x).and_then(|r| r.parent.clone());
            }
            if r.trashed.is_some() && !touched {
                bad.insert("live block in the Trash".into(), self.name(b));
            }
        }
        bad
    }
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
    let msg = prepare_outgoing_for_pool(&from.pool, theirs, &space, from.id, vv.as_deref())
        .await
        .unwrap()
        .expect("the export is not refused");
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
/// `save` writes the documents first, as the periodic save does. The app's orderly
/// exit also moves the apply cursor (`advance_cursor_once_drained`), which this does
/// not: for the start that follows, both kinds are a kill.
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

/// The first start of a version with one document: the saved documents of all
/// spaces are joined, saved as one, and the app starts from that.
async fn convert(dev: &mut Device, epoch: u64) -> agaric_engine::loro::one_doc::Joined {
    use agaric_engine::loro::one_doc::{join, set_one_doc};
    let (one, joined) = {
        set_one_doc(false);
        let (one, joined) = join(&dev.mat.loro_state().registry, dev.id, epoch).unwrap();
        (one.export_snapshot().unwrap(), joined)
    };
    let seq: i64 =
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
            .bind(dev.id)
            .fetch_one(&dev.pool)
            .await
            .unwrap();
    for sql in ["DELETE FROM loro_doc_state", "DELETE FROM loro_doc_delta"] {
        sqlx::query(sql).execute(&dev.pool).await.unwrap();
    }
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count, applied_through_seq) \
         VALUES (?, ?, 1, 0, ?)",
    )
    .bind(SPACE_PERSONAL_ULID)
    .bind(one)
    .bind(seq)
    .execute(&dev.pool)
    .await
    .unwrap();
    sqlx::query("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('loro.peer_id_epoch', ?, 1)")
        .bind(epoch.to_string())
        .execute(&dev.pool)
        .await
        .unwrap();
    set_one_doc(true);
    restart(dev, false).await;
    joined
}

/// Pages of all spaces are siblings in the one document: write their rank there.
async fn rank_roots(dev: &Device) {
    let doc = agaric_store::space::SpaceId::from_trusted(SPACE_PERSONAL_ULID);
    let ranks: Vec<(String, i64)> = dev
        .mat
        .loro_state()
        .registry
        .with_engine(&doc, dev.id, |e| {
            e.live_blocks_preorder()
                .into_iter()
                .filter(|id| e.read_parent(id.as_str()).unwrap().is_none())
                .map(|id| {
                    let at = e.read_position(id.as_str()).unwrap();
                    (id.into_string(), at)
                })
                .collect()
        })
        .unwrap();
    for (id, at) in ranks {
        sqlx::query("UPDATE blocks SET position = ? WHERE id = ?")
            .bind(at)
            .bind(id)
            .execute(&dev.pool)
            .await
            .unwrap();
    }
}

static LOST_BEFORE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static WRITTEN_OVER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static JOINED_BLOCKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

async fn world(devices: usize) -> World {
    if std::env::var_os("ONE_DOC").is_none() {
        agaric_engine::loro::one_doc::set_one_doc(false);
    }
    let mut devs = Vec::new();
    for id in &IDS[..devices] {
        let mut dev = Device::new(id).await;
        // The first start marks the vault as one that starts from its saved rows.
        restart(&mut dev, false).await;
        devs.push(dev);
    }
    let third = devs[0].space("Third").await;
    let tag = devs[0].tag_block("tag", SPACE_PERSONAL_ULID).await;
    let mut w = World {
        devs,
        spaces: vec![
            SPACE_PERSONAL_ULID.into(),
            SPACE_WORK_ULID.into(),
            third.to_string(),
        ],
        tag,
        pages: vec![],
        blocks: vec![],
        writes: vec![],
        seen: vec![HashSet::new(); devices],
        toks: HashMap::new(),
        erased: BTreeSet::new(),
        either: BTreeSet::new(),
        purged: HashSet::new(),
        thrown: BTreeSet::new(),
        thrown_values: HashSet::new(),
        did: vec![vec![]; devices],
        done_to: vec![0; devices],
        covered: HashSet::new(),
        void: false,
        n: 0,
    };
    for p in 0..2 {
        let page = w.devs[0]
            .page(&format!("Page {p}"), SPACE_PERSONAL_ULID)
            .await;
        w.pages.push(page.clone());
        w.wrote(0, page.as_str(), "space", SPACE_PERSONAL_ULID.into());
        for _ in 0..2 {
            w.n += 1;
            let tok = char::from_u32(0x4E00 + w.n as u32).unwrap();
            let b = w.devs[0].block(&page, &tok.to_string()).await;
            w.toks.entry(b.to_string()).or_default().insert(tok);
            w.blocks.push(Some(b.clone()));
            w.wrote(0, b.as_str(), "parent", page.to_string());
        }
    }
    for i in 0..devices {
        w.done_to[i] = w.last_op(i).await;
    }
    for i in 1..devices {
        for (to, from) in [(i, 0), (0, i)] {
            w.run(&Step::Pull {
                to,
                from,
                order: vec![0, 1, 2],
                cut: false,
            })
            .await;
        }
    }
    w
}

async fn finish(mut w: World) -> BTreeMap<String, String> {
    if w.void {
        for d in &w.devs {
            d.mat.shutdown();
        }
        return BTreeMap::new();
    }
    let devices = w.devs.len();
    for _ in 0..4 {
        for to in 0..devices {
            for from in (0..devices).filter(|f| *f != to) {
                w.run(&Step::Pull {
                    to,
                    from,
                    order: vec![0, 1, 2],
                    cut: false,
                })
                .await;
            }
        }
    }
    let mut bad = w.verdict().await;
    // Top-level pages are ranked within their space. In one document they are all
    // siblings, so the app's own check compares too many: compare per space here.
    if agaric_engine::loro::one_doc::one_doc() {
        let doc = agaric_store::space::SpaceId::from_trusted(SPACE_PERSONAL_ULID);
        for d in &w.devs {
            let rows: Vec<(String, Option<String>)> = sqlx::query_as(
                "SELECT id, space_id FROM blocks WHERE parent_id IS NULL ORDER BY position, id",
            )
            .fetch_all(&d.pool)
            .await
            .unwrap();
            let held = d
                .mat
                .loro_state()
                .registry
                .with_engine(&doc, d.id, |e| e.children_ordered_block_ids(None).unwrap())
                .unwrap();
            let space_of: HashMap<&str, Option<&str>> = rows
                .iter()
                .map(|(id, s)| (id.as_str(), s.as_deref()))
                .collect();
            for space in w.spaces.iter().map(|s| Some(s.as_str())).chain([None]) {
                let a: Vec<&str> = rows
                    .iter()
                    .filter(|r| r.1.as_deref() == space)
                    .map(|r| r.0.as_str())
                    .collect();
                let b: Vec<&str> = held
                    .iter()
                    .map(|id| -> &str { id })
                    .filter(|id| space_of.get(id).is_some_and(|s| *s == space))
                    .collect();
                if a != b {
                    let told =
                        |x: &[&str]| x.iter().map(|id| w.name(id)).collect::<Vec<_>>().join(" ");
                    bad.insert(
                        "check: engine.order of a space's pages".into(),
                        format!("{}: rows {} document {}", d.id, told(&a), told(&b)),
                    );
                }
            }
        }
    }
    let today = chrono::Local::now().date_naive();
    for d in &w.devs {
        let report = crate::commands::reconciliation::settled_reconciliation_report(
            &d.pool, &d.mat, None, today,
        )
        .await
        .unwrap();
        for s in report.samples.unwrap_or_default() {
            if s.artefact == "pages_cache.last_edited_ms" {
                continue;
            }
            if s.artefact == "engine.blocks.position" && agaric_engine::loro::one_doc::one_doc() {
                let id = s.key.rsplit(" / ").next().unwrap_or_default();
                if w.devs[0].holders(&BlockId::from_trusted(id)).is_empty()
                    || sqlx::query_scalar::<_, i64>(
                        "SELECT 1 FROM blocks WHERE id = ? AND parent_id IS NULL",
                    )
                    .bind(id)
                    .fetch_optional(&d.pool)
                    .await
                    .unwrap()
                    .is_some()
                {
                    continue;
                }
            }
            let what = format!(
                "{} on {}: {} is {}, not {}",
                s.artefact,
                d.id,
                w.name(&s.key),
                s.actual,
                s.expected
            );
            bad.insert(format!("check: {}", s.artefact), what);
        }
    }
    for d in &w.devs {
        d.mat.shutdown();
    }
    bad
}

/// `<before>-convert` runs a life under the old design, all devices level
/// at its end, then writes without a sync, converts each device alone, and goes
/// on under the new design.
async fn history(seed: u64, devices: usize, mode: &str) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut rng = Rng(seed);
    let mut w = world(devices).await;
    let mut steps = Vec::new();
    if mode.contains("convert") {
        some(
            &mut w,
            &mut steps,
            &mut rng,
            devices,
            &format!("{}-whole", mode.replace("-convert", "")),
        )
        .await;
        for _ in 0..2 {
            for to in 0..devices {
                for from in (0..devices).filter(|f| *f != to) {
                    let step = Step::Pull {
                        to,
                        from,
                        order: vec![0, 1, 2],
                        cut: false,
                    };
                    w.run(&step).await;
                    steps.push(step);
                }
            }
        }
        if !w.verdict().await.is_empty() {
            LOST_BEFORE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            for d in &w.devs {
                d.mat.shutdown();
            }
            return (BTreeMap::new(), steps);
        }
        for i in 0..devices {
            for _ in 0..rng.below(4) {
                if let Some(step) = w.choose(i, "none", &mut rng).await
                    && w.run(&step).await
                {
                    steps.push(step);
                }
            }
        }
        w.run(&Step::Convert).await;
        steps.push(Step::Convert);
    }
    some(&mut w, &mut steps, &mut rng, devices, mode).await;
    (finish(w).await, steps)
}

async fn some(w: &mut World, steps: &mut Vec<Step>, rng: &mut Rng, devices: usize, mode: &str) {
    let mut rng = rng;
    for _ in 0..1 + rng.below(4) {
        for i in 0..devices {
            for _ in 0..rng.below(4) {
                if let Some(step) = w.choose(i, mode, &mut rng).await
                    && w.run(&step).await
                {
                    steps.push(step);
                }
                if mode.contains("restart") && rng.below(6) == 0 {
                    let step = Step::Restart {
                        d: i,
                        save: rng.below(2) == 0,
                    };
                    w.run(&step).await;
                    steps.push(step);
                }
                if mode.contains("undo") && rng.below(4) == 0 {
                    let step = Step::Undo { d: i };
                    if w.run(&step).await {
                        steps.push(step);
                    }
                }
            }
        }
        for _ in 0..rng.below(3) {
            let to = rng.below(devices);
            let from = (to + 1 + rng.below(devices - 1)) % devices;
            let mut order: Vec<usize> = (0..w.spaces.len()).collect();
            for k in (1..order.len()).rev() {
                order.swap(k, rng.below(k + 1));
            }
            let cut = !mode.contains("whole") && rng.below(3) == 0;
            if cut {
                order.truncate(1 + rng.below(w.spaces.len() - 1));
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
}

async fn replay(devices: usize, steps: &[Step]) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut w = world(devices).await;
    let mut ran = Vec::new();
    for s in steps {
        if w.run(s).await {
            ran.push(s.clone());
        }
    }
    (finish(w).await, ran)
}

fn block_on<T>(f: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}
/// Losses of `f`, with a panic as one kind of its own.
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

/// 0: something is lost, or devices, rows and document differ. 1: a derived
/// table is out of date. 2: a value on a block another device deleted for good,
/// which today's rule gives up knowingly.
fn class(kind: &str) -> usize {
    if kind.starts_with("check: engine.") {
        0
    } else if kind.starts_with("check: ") {
        1
    } else if kind.ends_with("lost to a purge")
        && !kind.starts_with("text")
        && !kind.starts_with("tag")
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
    let t = |t: &Target| match t {
        Target::Page(p) => format!("page{p}"),
        Target::Block(b) => format!("block{b}"),
    };
    steps
        .iter()
        .map(|s| match s {
            Step::Insert { d, b, tok, .. } => format!("{} types {tok} in block{b}", dev(d)),
            Step::Erase { d, b, tok } => format!("{} erases {tok} in block{b}", dev(d)),
            Step::Set { d, b, key, v } => format!("{} sets {}={v} on block{b}", dev(d), KEYS[*key]),
            Step::Unset { d, b, key } => format!("{} removes {} from block{b}", dev(d), KEYS[*key]),
            Step::Todo { d, b, state } => format!("{} marks block{b} {state}", dev(d)),
            Step::Tag { d, b } => format!("{} toggles the tag on block{b}", dev(d)),
            Step::Add { d, under, new, .. } => {
                format!("{} adds block{new} under {}", dev(d), t(under))
            }
            Step::Trash { d, what } => format!("{} deletes {}", dev(d), t(what)),
            Step::Restore { d, nth: 0 } => format!("{} restores the last deleted", dev(d)),
            Step::Restore { d, .. } => {
                format!("{} restores the one deleted before the last", dev(d))
            }
            Step::Drag { d, b, page, .. } => format!("{} drags block{b} to page{page}", dev(d)),
            Step::Move { d, page, space } => format!("{} moves page{page} to space{space}", dev(d)),
            Step::Pull {
                to,
                from,
                order,
                cut,
            } if *cut => format!(
                "{} syncs from {} but only spaces {order:?} arrive",
                dev(to),
                dev(from)
            ),
            Step::Pull { to, from, .. } => format!("{} syncs from {}", dev(to), dev(from)),
            Step::Restart { d, save } => format!(
                "{} is {}",
                dev(d),
                if *save {
                    "saved and restarted"
                } else {
                    "killed and started again"
                }
            ),
            Step::Convert => "ALL DEVICES CONVERT".into(),
            Step::Undo { d } => format!("{} undoes its last step", dev(d)),
            Step::Purge { d } => format!("{} deletes the last deleted for good", dev(d)),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// Leave out steps while the history still loses something.
fn shrink(devices: usize, mut steps: Vec<Step>) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut last = caught(|| block_on(replay(devices, &steps))).0;
    if last.is_empty() {
        return (last, steps);
    }
    // Keep to the fault found, or the shortening wanders to another one.
    let level = worst(&last);
    let kinds: BTreeSet<String> = last.keys().filter(|k| class(k) == level).cloned().collect();
    loop {
        let before = steps.len();
        let mut i = steps.len();
        while i > 0 {
            i -= 1;
            let mut fewer = steps.clone();
            fewer.remove(i);
            let bad = caught(|| block_on(replay(devices, &fewer))).0;
            if bad.keys().any(|k| kinds.contains(k)) {
                (last, steps) = (bad, fewer);
            }
        }
        if steps.len() == before {
            return (last, steps);
        }
    }
}

/// PROBE="<devices> <mode> <histories> <first seed>"; mode: none | one | all,
/// with `-whole` (no pull is cut off), `-pages` (pages go to the Trash too) and
/// `-restart`. PROBE_SHRINK=n shrinks the first n failures.
#[test]
#[ignore = "scratch probe"]
fn everyday_probe() {
    let cfg = std::env::var("PROBE").unwrap();
    let a: Vec<&str> = cfg.split(' ').collect();
    let (devices, mode, n, first): (usize, &str, u64, u64) = (
        a[0].parse().unwrap(),
        a[1],
        a[2].parse().unwrap(),
        a[3].parse().unwrap(),
    );
    let to_shrink: usize = std::env::var("PROBE_SHRINK").map_or(0, |x| x.parse().unwrap());
    crate::db::distinct_now_ms();
    let (mut kinds, mut seeds) = (BTreeMap::<String, usize>::new(), Vec::new());
    let mut classes = [0_usize; 4];
    let only: usize = std::env::var("PROBE_CLASS").map_or(2, |x| x.parse().unwrap());
    let t = std::time::Instant::now();
    for seed in first..first + n {
        let (bad, steps) = caught(|| block_on(history(seed, devices, mode)));
        classes[worst(&bad)] += 1;
        if bad.is_empty() {
            continue;
        }
        let level = worst(&bad);
        println!(
            "SEED {seed} class {level}: {:?}",
            bad.iter()
                .filter(|(k, _)| class(k) == level)
                .collect::<Vec<_>>()
        );
        if level > only {
            continue;
        }
        seeds.push(seed);
        for k in bad.keys() {
            *kinds.entry(k.clone()).or_default() += 1;
        }
        if seeds.len() <= to_shrink {
            let (bad, steps) = shrink(devices, steps);
            println!(
                "SHRUNK seed {seed} to {} steps: {}. => {bad:?}",
                steps.len(),
                told(&steps)
            );
        }
    }
    let docs = if agaric_engine::loro::one_doc::one_doc() {
        "one document"
    } else {
        "a document per space"
    };
    let docs = std::env::var("PROBE_LABEL").unwrap_or_else(|_| docs.to_owned());
    println!(
        "PROBE {docs}, devices={devices} mode={mode} histories={n} from={first}: something lost or unequal {} ({:.1}%), only a derived table stale {}, only a value on a purged block {}, {:.0}s",
        classes[0],
        classes[0] as f64 * 100.0 / n as f64,
        classes[1],
        classes[2],
        t.elapsed().as_secs_f64()
    );
    let get = |x: &std::sync::atomic::AtomicUsize| x.load(std::sync::atomic::Ordering::Relaxed);
    if get(&JOINED_BLOCKS) > 0 {
        println!(
            "   blocks joined {} blocks that read otherwise after the join {}; left out, had lost something before: {}",
            get(&JOINED_BLOCKS),
            get(&WRITTEN_OVER),
            get(&LOST_BEFORE)
        );
    }
    for (k, v) in kinds {
        println!("   {k}: {v}");
    }
    println!("   failing seeds: {:?}", &seeds[..seeds.len().min(40)]);
}

/// Single stories, told step by step.
#[test]
#[ignore = "scratch probe"]
fn everyday_story() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .try_init();
    async fn told(w: &World, when: &str) {
        for d in 0..w.devs.len() {
            println!("STORY {when} on {}:", w.devs[d].id);
            let rows: Vec<(
                String,
                Option<String>,
                Option<String>,
                Option<i64>,
                Option<String>,
            )> = sqlx::query_as(
                "SELECT id, content, parent_id, deleted_at, space_id FROM blocks ORDER BY id",
            )
            .fetch_all(&w.devs[d].pool)
            .await
            .unwrap();
            for (id, text, parent, gone, space) in rows {
                let known = w
                    .pages
                    .iter()
                    .chain(w.blocks.iter().flatten())
                    .any(|b| b.as_str() == id);
                if !known && gone.is_none() {
                    continue;
                }
                let found: i64 =
                    sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks WHERE block_id = ?")
                        .bind(&id)
                        .fetch_one(&w.devs[d].pool)
                        .await
                        .unwrap();
                println!(
                    "STORY    {} {text:?} under {} {} space {} documents {} search {found}",
                    w.name(&id),
                    parent.map(|p| w.name(&p)).unwrap_or_default(),
                    if gone.is_some() { "TRASHED" } else { "live" },
                    space.map(|p| w.name(&p)).unwrap_or_else(|| "-".into()),
                    w.devs[d].holders(&BlockId::from_trusted(&id)).len()
                );
            }
        }
    }
    let all = |to, from| Step::Pull {
        to,
        from,
        order: vec![0, 1, 2],
        cut: false,
    };
    let stories: Vec<(&str, Vec<Step>)> = vec![
        (
            "tag against purge",
            vec![
                Step::Tag { d: 0, b: 3 },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                all(0, 1),
                Step::Purge { d: 1 },
            ],
        ),
        (
            "text against purge",
            vec![
                Step::Insert {
                    d: 0,
                    b: 3,
                    at: 0,
                    tok: 'X',
                },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                all(0, 1),
                Step::Purge { d: 1 },
            ],
        ),
        (
            "text on two blocks against purge",
            vec![
                Step::Insert {
                    d: 0,
                    b: 2,
                    at: 0,
                    tok: 'X',
                },
                Step::Insert {
                    d: 0,
                    b: 3,
                    at: 0,
                    tok: 'Y',
                },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                all(0, 1),
                Step::Purge { d: 1 },
            ],
        ),
        (
            "block added against purge",
            vec![
                Step::Add {
                    d: 0,
                    under: Target::Page(1),
                    new: 4,
                    tok: 'X',
                },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                all(0, 1),
                Step::Purge { d: 1 },
            ],
        ),
        (
            "text on one trashed block against purge",
            vec![
                Step::Insert {
                    d: 0,
                    b: 3,
                    at: 0,
                    tok: 'X',
                },
                Step::Trash {
                    d: 1,
                    what: Target::Block(3),
                },
                all(0, 1),
                Step::Purge { d: 1 },
            ],
        ),
        (
            "dragged out of a deleted page",
            vec![
                Step::Drag {
                    d: 0,
                    b: 3,
                    page: 0,
                    slot: 0,
                },
                Step::Trash {
                    d: 1,
                    what: Target::Page(0),
                },
                all(1, 0),
                Step::Drag {
                    d: 0,
                    b: 3,
                    page: 1,
                    slot: 0,
                },
            ],
        ),
        (
            "added block undone after its page was deleted",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                Step::Add {
                    d: 0,
                    under: Target::Page(1),
                    new: 4,
                    tok: 'X',
                },
                all(0, 1),
                Step::Undo { d: 0 },
            ],
        ),
        (
            "tag, then page deleted, against purge of the block",
            vec![
                Step::Tag { d: 0, b: 0 },
                Step::Trash {
                    d: 1,
                    what: Target::Block(0),
                },
                Step::Purge { d: 1 },
                Step::Trash {
                    d: 0,
                    what: Target::Page(0),
                },
            ],
        ),
        (
            "drag onto a purged page",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                Step::Purge { d: 1 },
                Step::Drag {
                    d: 0,
                    b: 1,
                    page: 1,
                    slot: 0,
                },
            ],
        ),
        (
            "drag onto a purged page undone",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                Step::Drag {
                    d: 0,
                    b: 1,
                    page: 1,
                    slot: 0,
                },
                Step::Purge { d: 1 },
                all(0, 1),
                Step::Undo { d: 0 },
            ],
        ),
        (
            "then restored and written on",
            vec![
                Step::Tag { d: 0, b: 3 },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                all(0, 1),
                Step::Purge { d: 1 },
                all(0, 1),
                Step::Restart { d: 0, save: true },
                Step::Restore { d: 0, nth: 0 },
                Step::Insert {
                    d: 0,
                    b: 3,
                    at: 0,
                    tok: 'X',
                },
                Step::Restart { d: 0, save: true },
            ],
        ),
        (
            "restored on the other device",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(0),
                },
                all(0, 1),
                Step::Restore { d: 0, nth: 0 },
                all(1, 0),
                Step::Restart { d: 1, save: false },
            ],
        ),
        (
            "new: drag undone",
            vec![
                Step::Drag {
                    d: 0,
                    b: 1,
                    page: 1,
                    slot: 0,
                },
                Step::Undo { d: 0 },
            ],
        ),
        (
            "new: block added to a deleted page",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
                Step::Add {
                    d: 0,
                    under: Target::Page(1),
                    new: 4,
                    tok: 'X',
                },
            ],
        ),
        (
            "new: block added below a tagged one on a deleted page",
            vec![
                Step::Tag { d: 0, b: 3 },
                Step::Add {
                    d: 0,
                    under: Target::Block(3),
                    new: 4,
                    tok: 'X',
                },
                Step::Trash {
                    d: 1,
                    what: Target::Page(1),
                },
            ],
        ),
        (
            "new: page deleted, restored, app killed",
            vec![
                Step::Trash {
                    d: 0,
                    what: Target::Page(0),
                },
                Step::Restore { d: 0, nth: 0 },
                Step::Restart { d: 0, save: false },
            ],
        ),
        (
            "new: page deleted, restored, documents saved, app killed",
            vec![
                Step::Trash {
                    d: 0,
                    what: Target::Page(0),
                },
                Step::Restore { d: 0, nth: 0 },
                Step::Restart { d: 0, save: true },
            ],
        ),
        (
            "new: two deletions, restore the older, documents saved, app killed",
            vec![
                Step::Trash {
                    d: 0,
                    what: Target::Block(0),
                },
                Step::Trash {
                    d: 0,
                    what: Target::Page(0),
                },
                Step::Restore { d: 0, nth: 1 },
                Step::Restart { d: 0, save: true },
            ],
        ),
        (
            "new: restored on the other device, documents saved, app killed",
            vec![
                Step::Trash {
                    d: 1,
                    what: Target::Page(0),
                },
                all(0, 1),
                Step::Restore { d: 0, nth: 0 },
                all(1, 0),
                Step::Restart { d: 1, save: true },
            ],
        ),
        (
            "two deletions, restore the older",
            vec![
                Step::Trash {
                    d: 0,
                    what: Target::Block(0),
                },
                Step::Trash {
                    d: 0,
                    what: Target::Page(0),
                },
                Step::Restore { d: 0, nth: 1 },
                Step::Restart { d: 0, save: false },
            ],
        ),
        (
            "restored elsewhere",
            vec![
                Step::Trash {
                    d: 0,
                    what: Target::Block(1),
                },
                Step::Undo { d: 0 },
                Step::Trash {
                    d: 1,
                    what: Target::Block(1),
                },
                all(1, 0),
                Step::Restart { d: 1, save: false },
            ],
        ),
    ];
    let which = std::env::var("STORY").unwrap_or_default();
    crate::db::distinct_now_ms();
    block_on(async {
        for (name, steps) in stories.into_iter().filter(|s| s.0.contains(&which)) {
            println!("STORY ==== {name}: {}", super::everyday_probe::told(&steps));
            let mut w = world(2).await;
            told(&w, "start").await;
            for s in &steps {
                if !w.run(s).await {
                    println!("STORY    nothing done");
                }
                told(
                    &w,
                    &format!(
                        "after {}",
                        super::everyday_probe::told(std::slice::from_ref(s))
                    ),
                )
                .await;
            }
            for (to, from) in [(0, 1), (1, 0), (0, 1), (1, 0)] {
                w.run(&all(to, from)).await;
                told(&w, &format!("{} synced from {}", IDS[to], IDS[from])).await;
            }
            println!("STORY verdict {:#?}", finish(w).await);
        }
    });
}
