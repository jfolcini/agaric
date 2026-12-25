//! Scratch models for the sync-architecture report. Not app code.
//!
//! One document type with the schema of `agaric-engine/src/loro/engine/mod.rs`
//! (tree `blocks_tree`, root maps keyed by block id for properties and tags),
//! and three ways to hold a vault that has several spaces:
//!   * `PerSpace` : one document per space, a move = delete + copy (same block ids)
//!   * `One`      : one document, the space is a register on the page's node
//!   * `CopyNew`  : one document per space, a move = copy under new ids, the
//!                  original goes to the Trash
use loro::{
    ContainerTrait, ExportMode, LoroDoc, LoroMap, LoroText, LoroTree, LoroValue, TreeID,
    TreeParentId, ValueOrContainer, VersionVector,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    pub fn chance(&mut self, num: u64, den: u64) -> bool {
        self.next() % den < num
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Row {
    pub id: String,
    pub parent: Option<String>,
    pub space: String,
    pub text: String,
    pub props: BTreeMap<String, String>,
    pub tags: BTreeSet<String>,
    pub trash: Option<String>,
    /// Stamp of the last drag, so that every place a block had is a unique value.
    pub at: String,
}

pub struct Doc {
    pub d: LoroDoc,
    /// Writer id to the old document it wrote in, for a joined document. The
    /// maps of a block made there keep a name of their own.
    pub home: HashMap<u64, String>,
}

fn s(v: &LoroValue) -> Option<String> {
    match v {
        LoroValue::String(x) => Some(x.to_string()),
        _ => None,
    }
}
fn val(m: &LoroMap, k: &str) -> Option<String> {
    match m.get(k) {
        Some(ValueOrContainer::Value(v)) => s(&v),
        _ => None,
    }
}

impl Doc {
    pub fn new(peer: u64) -> Self {
        let d = LoroDoc::new();
        d.set_peer_id(peer).unwrap();
        d.get_tree("blocks_tree").enable_fractional_index(0);
        Doc { d, home: HashMap::new() }
    }
    pub fn tree(&self) -> LoroTree {
        self.d.get_tree("blocks_tree")
    }
    /// Live nodes with their block id, in tree order.
    pub fn walk(&self) -> Vec<(TreeID, String, Option<TreeID>)> {
        let t = self.tree();
        let mut out = vec![];
        let mut stack: Vec<(TreeID, Option<TreeID>)> =
            t.roots().into_iter().rev().map(|n| (n, None)).collect();
        while let Some((n, p)) = stack.pop() {
            let id = val(&t.get_meta(n).unwrap(), "block_id").unwrap_or_default();
            out.push((n, id, p));
            for c in t.children(n).unwrap_or_default().into_iter().rev() {
                stack.push((c, Some(n)));
            }
        }
        out
    }
    pub fn node(&self, block: &str) -> Option<TreeID> {
        self.walk().into_iter().find(|(_, b, _)| b == block).map(|x| x.0)
    }
    pub fn create(&self, id: &str, parent: Option<TreeID>) -> TreeID {
        let t = self.tree();
        let n = t.create(parent.map_or(TreeParentId::Root, TreeParentId::Node)).unwrap();
        let m = t.get_meta(n).unwrap();
        m.insert("block_id", id).unwrap();
        m.insert_container("content", LoroText::new()).unwrap();
        n
    }
    pub fn text(&self, n: TreeID) -> LoroText {
        match self.tree().get_meta(n).unwrap().get("content") {
            Some(ValueOrContainer::Container(c)) => c.into_text().unwrap(),
            _ => panic!("no text"),
        }
    }
    /// Insert `tok` (with a trailing blank) at a token boundary.
    pub fn insert_tok(&self, n: TreeID, tok: &str, r: usize) {
        let t = self.text(n);
        let cur = t.to_string();
        let mut at = vec![0usize];
        for (i, c) in cur.chars().enumerate() {
            if c == ' ' {
                at.push(i + 1);
            }
        }
        t.insert(at[r % at.len()], &format!("{tok} ")).unwrap();
    }
    pub fn erase_tok(&self, n: TreeID, tok: &str) {
        let t = self.text(n);
        let cur = t.to_string();
        if let Some(b) = cur.find(&format!("{tok} ")) {
            let pos = cur[..b].chars().count();
            t.delete(pos, tok.chars().count() + 1).unwrap();
        }
    }
    /// The root map that holds `base` of `block`.
    pub fn root(&self, base: &str, block: &str) -> LoroMap {
        let home = if self.home.is_empty() { None } else { self.node(block).and_then(|n| self.home.get(&n.peer)) };
        self.d.get_map(home.map_or_else(|| base.to_owned(), |h| format!("{base}@{h}")))
    }
    pub fn props(&self, block: &str) -> BTreeMap<String, String> {
        match self.root("block_properties", block).get(block) {
            Some(ValueOrContainer::Container(c)) => {
                let m = c.into_map().unwrap();
                m.keys().filter_map(|k| val(&m, &k).map(|v| (k.to_string(), v))).collect()
            }
            _ => BTreeMap::new(),
        }
    }
    pub fn set_prop(&self, block: &str, k: &str, v: &str) {
        self.root("block_properties", block).ensure_mergeable_map(block).unwrap().insert(k, v).unwrap();
    }
    pub fn tags(&self, block: &str) -> BTreeSet<String> {
        match self.root("block_tags", block).get(block) {
            Some(ValueOrContainer::Container(c)) => {
                c.into_map().unwrap().keys().map(|k| k.to_string()).collect()
            }
            _ => BTreeSet::new(),
        }
    }
    pub fn tag(&self, block: &str, tag: &str, on: bool) {
        let m = self.root("block_tags", block).ensure_mergeable_map(block).unwrap();
        if on { m.insert(tag, true).unwrap() } else { m.delete(tag).unwrap() }
    }
    pub fn meta(&self, n: TreeID) -> LoroMap {
        self.tree().get_meta(n).unwrap()
    }
    pub fn rows(&self, space: Option<&str>) -> Vec<Row> {
        let w = self.walk();
        let name: HashMap<TreeID, String> = w.iter().map(|(n, b, _)| (*n, b.clone())).collect();
        let mut sp: HashMap<TreeID, String> = HashMap::new();
        w.iter()
            .map(|(n, b, p)| {
                let m = self.meta(*n);
                // The register carries `S2#17`: the space and a unique stamp of the move.
                let sp_now = match p {
                    None => val(&m, "space").unwrap_or_default(),
                    Some(p) => sp[p].clone(),
                };
                if let Some(x) = space {
                    assert!(sp_now.starts_with(x), "{x} holds a page of {sp_now}");
                }
                let space = sp_now;
                sp.insert(*n, space.clone());
                Row {
                    id: b.clone(),
                    parent: p.map(|p| name[&p].clone()),
                    space,
                    text: self.text(*n).to_string(),
                    props: self.props(b),
                    tags: self.tags(b),
                    trash: val(&m, "trash"),
                    at: val(&m, "at").unwrap_or_default(),
                }
            })
            .collect()
    }
    pub fn subtree(&self, n: TreeID) -> Vec<TreeID> {
        let t = self.tree();
        let mut out = vec![n];
        let mut i = 0;
        while i < out.len() {
            out.extend(t.children(out[i]).unwrap_or_default());
            i += 1;
        }
        out
    }
    /// Copy the page under `n` into `to`; `rename` gives the id of each copy.
    pub fn copy_into(&self, n: TreeID, to: &Doc, rename: &mut dyn FnMut(&str) -> String) {
        let t = self.tree();
        let mut stack = vec![(n, None)];
        while let Some((n, parent)) = stack.pop() {
            let m = t.get_meta(n).unwrap();
            let old = val(&m, "block_id").unwrap();
            let id = rename(&old);
            let new = to.create(&id, parent);
            to.text(new).insert(0, &self.text(n).to_string()).unwrap();
            for (k, v) in self.props(&old) {
                to.set_prop(&id, &k, &v);
            }
            for g in self.tags(&old) {
                to.tag(&id, &g, true);
            }
            for k in ["trash", "at"] {
                if let Some(v) = val(&m, k) {
                    to.meta(new).insert(k, v).unwrap();
                }
            }
            for c in t.children(n).unwrap_or_default().into_iter().rev() {
                stack.push((c, Some(new)));
            }
        }
    }
    pub fn pull_from(&self, other: &Doc) {
        let vv = self.d.oplog_vv();
        let bytes = other.d.export(ExportMode::updates(&vv)).unwrap();
        self.d.import(&bytes).unwrap();
    }
    pub fn vv(&self) -> VersionVector {
        self.d.oplog_vv()
    }
    pub fn text_cid(&self, n: TreeID) -> loro::ContainerID {
        self.text(n).id()
    }
}

pub const SPACES: [&str; 3] = ["S1", "S2", "S3"];

#[derive(Clone, Debug)]
pub enum Op {
    NewPage { id: String, space: usize },
    NewBlock { id: String, parent: String },
    Insert { block: String, tok: String, r: usize },
    Erase { block: String, tok: String },
    Set { block: String, key: String, val: String },
    Tag { block: String, tag: String, on: bool },
    Trash { block: String, val: String },
    Restore { block: String, val: String },
    Drag { block: String, page: String, val: String },
    Space { page: String, space: usize, val: String },
}

/// A way to hold the vault on one device.
pub trait Vault {
    fn new(dev: usize) -> Self;
    fn apply(&mut self, op: &Op);
    /// `cut`: how many documents arrive before the connection breaks.
    fn pull(&mut self, other: &Self, order: usize, cut: usize) -> bool;
    fn rows(&self) -> Vec<Row>;
}

fn apply_common(d: &Doc, op: &Op) -> bool {
    match op {
        Op::NewBlock { id, parent } => {
            let Some(p) = d.node(parent) else { return false };
            d.create(id, Some(p));
        }
        Op::Insert { block, tok, r } => {
            let Some(n) = d.node(block) else { return false };
            d.insert_tok(n, tok, *r);
        }
        Op::Erase { block, tok } => {
            let Some(n) = d.node(block) else { return false };
            d.erase_tok(n, tok);
        }
        Op::Set { block, key, val } => {
            if d.node(block).is_none() { return false }
            d.set_prop(block, key, val);
        }
        Op::Tag { block, tag, on } => {
            if d.node(block).is_none() { return false }
            d.tag(block, tag, *on);
        }
        Op::Trash { block, val } | Op::Restore { block, val } => {
            let Some(n) = d.node(block) else { return false };
            d.meta(n).insert("trash", val.as_str()).unwrap();
        }
        _ => return false,
    }
    d.d.commit();
    true
}

pub struct One {
    pub d: Doc,
}
impl Vault for One {
    fn new(dev: usize) -> Self {
        One { d: Doc::new(100 + dev as u64) }
    }
    fn apply(&mut self, op: &Op) {
        match op {
            Op::NewPage { id, space } => {
                let n = self.d.create(id, None);
                self.d.meta(n).insert("space", format!("{}#", SPACES[*space])).unwrap();
            }
            Op::Drag { block, page, val } => {
                let (n, p) = (self.d.node(block).unwrap(), self.d.node(page).unwrap());
                self.d.tree().mov(n, TreeParentId::Node(p)).unwrap();
                self.d.meta(n).insert("at", val.as_str()).unwrap();
            }
            Op::Space { page, val, .. } => {
                let n = self.d.node(page).unwrap();
                self.d.meta(n).insert("space", val.as_str()).unwrap();
            }
            op => assert!(apply_common(&self.d, op)),
        }
        self.d.d.commit();
    }
    fn pull(&mut self, other: &Self, _order: usize, cut: usize) -> bool {
        // One document arrives whole or not at all.
        if cut == 0 { return false }
        let before = self.d.vv();
        self.d.pull_from(&other.d);
        self.d.vv() != before
    }
    fn rows(&self) -> Vec<Row> {
        self.d.rows(None)
    }
}

pub struct PerSpace {
    pub docs: Vec<Doc>,
}
impl PerSpace {
    fn holds(&self, block: &str) -> usize {
        (0..self.docs.len()).find(|i| self.docs[*i].node(block).is_some()).expect("block held")
    }
}
impl Vault for PerSpace {
    fn new(dev: usize) -> Self {
        PerSpace { docs: SPACES.iter().map(|_| Doc::new(100 + dev as u64)).collect() }
    }
    fn apply(&mut self, op: &Op) {
        match op {
            Op::NewPage { id, space } => {
                let n = self.docs[*space].create(id, None);
                self.docs[*space].meta(n).insert("space", format!("{}#", SPACES[*space])).unwrap();
                self.docs[*space].d.commit();
            }
            Op::Drag { block, page, val } => {
                let (from, to) = (self.holds(block), self.holds(page));
                if from == to {
                    let d = &self.docs[from];
                    let (n, p) = (d.node(block).unwrap(), d.node(page).unwrap());
                    d.tree().mov(n, TreeParentId::Node(p)).unwrap();
                    d.meta(n).insert("at", val.as_str()).unwrap();
                    d.d.commit();
                }
            }
            Op::Space { page, space, val } => {
                let from = self.holds(page);
                if from != *space {
                    let n = self.docs[from].node(page).unwrap();
                    self.docs[from].copy_into(n, &self.docs[*space], &mut |id| id.to_string());
                    // A twin made by another device is another node: name the new one by walking last.
                    let new = self.docs[*space].walk().into_iter().filter(|(_, b, p)| b == page && p.is_none()).map(|x| x.0).max_by_key(|n| (n.peer == self.docs[*space].d.peer_id(), n.counter)).unwrap();
                    self.docs[*space].meta(new).insert("space", val.as_str()).unwrap();
                    self.docs[from].tree().delete(n).unwrap();
                    self.docs[from].d.commit();
                    self.docs[*space].d.commit();
                }
            }
            op => {
                let b = match op {
                    Op::NewBlock { parent, .. } => parent,
                    Op::Insert { block, .. } | Op::Erase { block, .. } | Op::Set { block, .. }
                    | Op::Tag { block, .. } | Op::Trash { block, .. } | Op::Restore { block, .. } => block,
                    _ => unreachable!(),
                };
                assert!(apply_common(&self.docs[self.holds(b)], op));
            }
        }
    }
    fn pull(&mut self, other: &Self, order: usize, cut: usize) -> bool {
        let mut ch = false;
        for i in 0..SPACES.len().min(cut) {
            let i = (i + order) % SPACES.len();
            let before = self.docs[i].vv();
            self.docs[i].pull_from(&other.docs[i]);
            ch |= self.docs[i].vv() != before;
        }
        ch
    }
    fn rows(&self) -> Vec<Row> {
        SPACES.iter().zip(&self.docs).flat_map(|(s, d)| d.rows(Some(s))).collect()
    }
}
