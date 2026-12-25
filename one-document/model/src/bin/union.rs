//! Can each device turn its per-space documents into one document on its own,
//! with no coordination, and still be in the same history as the others?
//!
//! The one document is the union of the operations of all space documents,
//! after the writer ids are rewritten as f(writer, space): the same function
//! on every device, so the same operations.
//!   union <histories> [first seed] [unsynced: 0|1]
use loro::VersionVector;
use onedoc::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};

fn new_peer(old: u64, space: usize) -> u64 {
    let mut b = old.to_le_bytes().to_vec();
    b.extend(SPACES[space].as_bytes());
    xxhash_rust::xxh3::xxh3_64(&b)
}

struct Stats { fixed: usize }

/// The name of `id` in the joined document: the maps of each old document
/// get names of their own, so that nothing written in one can meet the other.
fn renamed(id: &loro::ContainerID, space: usize) -> loro::ContainerID {
    let loro::ContainerID::Root { name, container_type } = id else { return id.clone() };
    let mut name = name.to_string();
    for base in ["block_properties", "block_tags"] {
        let own = format!("{base}@{}", SPACES[space]);
        if name == base { name = own; }
        else if let Some(rest) = name.strip_prefix(&format!("\u{1F91D}:${base}>")) { name = format!("\u{1F91D}:${own}>{rest}"); }
    }
    loro::ContainerID::Root { name: name.into(), container_type: *container_type }
}

/// The same union without a single new write.
fn convert_by_names(ps: &PerSpace, dev: usize) -> One {
    let mut one = Doc::new(new_peer(100 + dev as u64, 0) ^ 0x1D0C);
    for (i, d) in ps.docs.iter().enumerate() {
        let vv = d.vv();
        let mut json = d.d.export_json_updates(&VersionVector::default(), &vv).unwrap();
        for p in json.peers.as_mut().unwrap() {
            *p = new_peer(*p, i);
            one.home.insert(*p, SPACES[i].to_owned());
        }
        for op in json.changes.iter_mut().flat_map(|c| &mut c.ops) {
            let new = renamed(&op.container, i);
            if let loro::JsonOpContent::Map(loro::JsonMapOp::Insert { key, value }) = &mut op.content
                && let Some(kind) = loro_common::parse_mergeable_marker(&op.container, key, value)
            {
                *value = loro_common::mergeable_marker(&new, key, kind);
            }
            op.container = new;
        }
        let s = one.d.import_json_updates(json).unwrap();
        assert!(s.pending.is_none(), "pending {:?}", s.pending);
    }
    One { d: one }
}

fn convert(ps: &PerSpace, dev: usize, st: &mut Stats) -> One {
    let one = Doc::new(new_peer(100 + dev as u64, 0) ^ 0x1D0C);
    for (i, d) in ps.docs.iter().enumerate() {
        let vv = d.vv();
        let mut json = d.d.export_json_updates(&VersionVector::default(), &vv).unwrap();
        for p in json.peers.as_mut().unwrap() {
            *p = new_peer(*p, i);
        }
        let s = one.d.import_json_updates(json).unwrap();
        assert!(s.pending.is_none(), "pending {:?}", s.pending);
    }
    // The registers of one block now hold the writes of every document it was
    // in. Where an old document's write wins by its clock, write today's value.
    for d in &ps.docs {
        for r in d.rows(None) {
            let now = one.props(&r.id);
            if now != r.props {
                st.fixed += 1;
                for (k, v) in &r.props { if now.get(k) != Some(v) { one.set_prop(&r.id, k, v); } }
                for k in now.keys().filter(|k| !r.props.contains_key(*k)) {
                    one.d.get_map("block_properties").ensure_mergeable_map(&r.id).unwrap().delete(k).unwrap();
                }
            }
            let tags = one.tags(&r.id);
            if tags != r.tags {
                st.fixed += 1;
                for g in r.tags.difference(&tags) { one.tag(&r.id, g, true); }
                for g in tags.difference(&r.tags) { one.tag(&r.id, g, false); }
            }
        }
    }
    one.d.commit();
    One { d: one }
}

fn sorted(mut v: Vec<Row>) -> Vec<Row> { v.sort(); v }

fn act(d: &mut PerSpace, rng: &mut Rng, n: &mut usize, moves: bool, toks: &mut BTreeSet<(String, String)>) {
    let rows = d.rows();
    let r = &rows[rng.below(rows.len())];
    *n += 1;
    let block = r.id.clone();
    let op = match rng.below(if moves { 9 } else { 7 }) {
        0 | 1 => { let tok = format!("t{n}"); toks.insert((block.clone(), tok.clone())); Op::Insert { block, tok, r: rng.below(8) } }
        2 | 3 => Op::Set { block, key: format!("k{}", rng.below(3)), val: format!("v{n}") },
        4 => { let tag = format!("g{}", rng.below(2)); let on = !r.tags.contains(&tag); Op::Tag { block, tag, on } }
        5 => Op::NewBlock { id: format!("b{n}"), parent: block },
        6 => Op::Trash { block, val: format!("T{n}") },
        _ => {
            let pages: Vec<&Row> = rows.iter().filter(|r| r.parent.is_none()).collect();
            let p = pages[rng.below(pages.len())];
            let sp = rng.below(3);
            if SPACES[sp] == &p.space[..2] { return }
            Op::Space { page: p.id.clone(), space: sp, val: format!("{}#{n}", SPACES[sp]) }
        }
    };
    d.apply(&op);
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let n: u64 = a[1].parse().unwrap();
    let first: u64 = a.get(2).map_or(1, |x| x.parse().unwrap());
    let unsynced = a.get(3).is_none_or(|x| x == "1");
    let by_names = a.get(4).is_some_and(|x| x == "names");
    let mut bad: BTreeMap<&str, u64> = BTreeMap::new();
    let mut st = Stats { fixed: 0 };
    let (mut doubled_nodes, mut moved, mut changed) = (0, 0, 0);
    for seed in first..first + n {
        let mut rng = Rng(seed);
        let (mut a, mut b) = (PerSpace::new(0), PerSpace::new(1));
        let (mut k, mut toks) = (0, BTreeSet::new());
        for p in 0..2 {
            a.apply(&Op::NewPage { id: format!("p{p}"), space: p });
            for c in 0..2 { a.apply(&Op::NewBlock { id: format!("p{p}b{c}"), parent: format!("p{p}") }); }
        }
        b.pull(&a, 0, 9);
        // A life before the update: moves included, one device at a time, synced after each turn.
        for _ in 0..rng.below(6) {
            for _ in 0..rng.below(5) { act(&mut a, &mut rng, &mut k, true, &mut toks); }
            b.pull(&a, 0, 9);
            for _ in 0..rng.below(5) { act(&mut b, &mut rng, &mut k, true, &mut toks); }
            a.pull(&b, 0, 9);
        }
        // The text of the copy made at a move has the tokens, so they count from here on.
        let base: BTreeSet<(String, String)> = toks.clone();
        let met = sorted(a.rows());
        assert_eq!(met, sorted(b.rows()));
        // What each device does before it meets the other again: no moves here.
        if unsynced {
            for _ in 0..rng.below(5) { act(&mut a, &mut rng, &mut k, false, &mut toks); }
            for _ in 0..rng.below(5) { act(&mut b, &mut rng, &mut k, false, &mut toks); }
        }
        let _ = base;
        let (before_a, before_b) = (sorted(a.rows()), sorted(b.rows()));
        let (mut oa, mut ob) = if by_names { (convert_by_names(&a, 0), convert_by_names(&b, 1)) }
            else { (convert(&a, 0, &mut st), convert(&b, 1, &mut st)) };
        // What is new in one joined document is a function of what was new in the old ones.
        if by_names {
            let peers = |d: &One| d.d.vv().iter().map(|(p, _)| *p).collect::<BTreeSet<u64>>();
            assert!(peers(&oa).iter().all(|p| oa.d.home.contains_key(p)));
            let both: HashMap<u64, String> = oa.d.home.iter().chain(&ob.d.home).map(|(k, v)| (*k, v.clone())).collect();
            oa.d.home = both.clone();
            ob.d.home = both;
        }
        if sorted(oa.rows()) != before_a || sorted(ob.rows()) != before_b { *bad.entry("the conversion changed what a device shows").or_default() += 1; }
        if a.docs.iter().map(|d| d.walk().len()).sum::<usize>() != oa.d.walk().len() { doubled_nodes += 1; }
        if before_a.iter().any(|r| r.space.len() > 3) { moved += 1; }
        for _ in 0..3 { oa.pull(&ob, 0, 9); ob.pull(&oa, 0, 9); }
        let (ra, rb) = (sorted(oa.rows()), sorted(ob.rows()));
        if ra != rb { *bad.entry("devices differ").or_default() += 1; }
        let ids: BTreeSet<&str> = ra.iter().map(|r| r.id.as_str()).collect();
        if ids.len() != ra.len() { *bad.entry("block doubled").or_default() += 1; }
        for r in before_a.iter().chain(&before_b) { if !ids.contains(r.id.as_str()) { *bad.entry("block lost").or_default() += 1; } }
        for (b, t) in &toks {
            let c = ra.iter().filter(|r| &r.id == b).flat_map(|r| r.text.split(' ')).filter(|x| x == t).count();
            if c != 1 { *bad.entry(if c == 0 { "text lost" } else { "text doubled" }).or_default() += 1; }
        }
        // What only one device changed since they last met keeps that change.
        for r in &ra {
            let of = |v: &[Row]| v.iter().find(|q| q.id == r.id).cloned();
            let (Some(m), Some(x), Some(y)) = (of(&met), of(&before_a), of(&before_b)) else { continue };
            let keys: BTreeSet<&String> = m.props.keys().chain(x.props.keys()).chain(y.props.keys()).collect();
            for k in keys {
                let (m, x, y, now) = (m.props.get(k), x.props.get(k), y.props.get(k), r.props.get(k));
                let want: Vec<_> = if x == m { vec![y] } else if y == m { vec![x] } else { vec![x, y] };
                changed += usize::from(x != m || y != m);
                if !want.contains(&now) { *bad.entry("a property one device changed is not kept").or_default() += 1; }
            }
            for g in m.tags.iter().chain(&x.tags).chain(&y.tags) {
                let (m, x, y, now) = (m.tags.contains(g), x.tags.contains(g), y.tags.contains(g), r.tags.contains(g));
                let want = if x == m { y } else { x };
                if now != want { *bad.entry("a tag one device changed is not kept").or_default() += 1; }
            }
            if (x.trash.clone(), y.trash.clone()) != (m.trash.clone(), m.trash.clone()) && r.trash == m.trash { *bad.entry("a delete is not kept").or_default() += 1; }
        }
        for r in &ra {
            let (x, y) = (before_a.iter().find(|q| q.id == r.id), before_b.iter().find(|q| q.id == r.id));
            for (key, v) in &r.props {
                let from: BTreeSet<Option<&String>> = [x, y].into_iter().flatten().map(|q| q.props.get(key)).collect();
                if !from.contains(&Some(v)) { *bad.entry("property from nowhere").or_default() += 1; }
            }
        }
    }
    println!("histories={n} with a page moved earlier={moved} blocks whose old writes had to be written over={} node count changed={doubled_nodes} properties changed while apart={changed}", st.fixed);
    println!("faults: {bad:?}");
}
