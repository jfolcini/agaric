//! "Empty the Trash" on one device while another, offline, still writes on the page.
//!   purge <hard|mark> <devices> <histories> [first seed]
//! hard: the page's node is deleted in the tree, as today without `keep.rs`.
//! mark: `purged[page]` holds the version the purging device had seen. A page is
//!       gone when no operation outside that version touches it: a pure function of
//!       the document. The node is deleted for real once every device has the mark.
use loro::{ContainerID, ContainerTrait, IdSpan, LoroValue, TreeID, ValueOrContainer, VersionVector, ID};
use onedoc::*;
use std::collections::{BTreeMap, BTreeSet};

struct Dev { d: Doc, known: Vec<VersionVector>, saw: BTreeSet<usize> }

fn purged(d: &Doc) -> BTreeMap<String, (VersionVector, BTreeSet<String>)> {
    let m = d.d.get_map("purged");
    m.keys().filter_map(|k| match m.get(&k) {
        Some(ValueOrContainer::Value(LoroValue::Map(v))) => {
            let vv = match &v["seen"] { LoroValue::Binary(b) => VersionVector::decode(b).unwrap(), _ => panic!() };
            let ids = match &v["blocks"] { LoroValue::List(l) => l.iter().map(|x| x.as_string().unwrap().to_string()).collect(), _ => panic!() };
            Some((k.to_string(), (vv, ids)))
        }
        _ => None,
    }).collect()
}
fn touched_since(d: &Doc, vv: &VersionVector) -> std::collections::HashSet<ContainerID> {
    let mut out = std::collections::HashSet::new();
    for (peer, end) in d.vv().iter() {
        let start = vv.get(peer).copied().unwrap_or(0);
        if *end > start {
            out.extend(d.d.get_changed_containers_in(ID::new(*peer, start), (*end - start) as usize));
        }
    }
    let _ = IdSpan::new(0, 0, 0);
    out
}
/// Is the page under `n` gone for good?
fn gone(d: &Doc, n: TreeID, mark: &(VersionVector, BTreeSet<String>)) -> bool {
    let t = touched_since(d, &mark.0);
    let name: BTreeMap<TreeID, String> = d.walk().into_iter().map(|(n, b, _)| (n, b)).collect();
    d.subtree(n).iter().all(|c| {
        mark.1.contains(&name[c]) && !t.contains(&d.text_cid(*c)) && !t.contains(&d.meta(*c).id())
    })
}
/// What the device shows or has in its Trash.
fn shown(d: &Doc, mark: bool) -> Vec<Row> {
    let mut hidden = BTreeSet::new();
    if mark {
        for (page, m) in purged(d) {
            if let Some(n) = d.node(&page) && gone(d, n, &m) {
                let name: BTreeMap<TreeID, String> = d.walk().into_iter().map(|(n, b, _)| (n, b)).collect();
                hidden.extend(d.subtree(n).iter().map(|c| name[c].clone()));
            }
        }
    }
    d.rows(None).into_iter().filter(|r| !hidden.contains(&r.id)).collect()
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (mark, devices, n) = (a[1] == "mark", a[2].parse::<usize>().unwrap(), a[3].parse::<u64>().unwrap());
    let first: u64 = a.get(4).map_or(1, |x| x.parse().unwrap());
    // With MOVES=1 blocks are dragged between the pages as well.
    let moves = std::env::var_os("MOVES").is_some();
    let (mut lost, mut back, mut stays, mut differ, mut left, mut purges) = (0, 0, 0, 0, 0, 0);
    for seed in first..first + n {
        let mut rng = Rng(seed);
        let mut devs: Vec<Dev> = (0..devices).map(|i| Dev { d: Doc::new(100 + i as u64), known: vec![VersionVector::default(); devices], saw: BTreeSet::new() }).collect();
        for p in 0..2 {
            let d = &devs[0].d;
            let page = d.create(&format!("p{p}"), None);
            for c in 0..2 { d.create(&format!("p{p}b{c}"), Some(page)); }
        }
        devs[0].d.d.commit();
        let sync = |devs: &mut Vec<Dev>, to: usize, from: usize| {
            let (l, r) = if to < from { let (l, r) = devs.split_at_mut(from); (&mut l[to], &r[0]) } else { let (l, r) = devs.split_at_mut(to); (&mut r[0], &l[from]) };
            l.d.pull_from(&r.d);
            l.known[from] = r.d.vv();
            // What the other knows of a third device is known too.
            for i in 0..l.known.len() { let k = r.known[i].clone(); l.known[i].merge(&k); }
            l.saw.extend(r.saw.iter().copied());
        };
        for i in 1..devices { sync(&mut devs, i, 0); }
        // (block, token, purges the writer had not seen)
        let mut toks: Vec<(String, BTreeSet<usize>)> = vec![];
        let mut done: Vec<(usize, String)> = vec![];
        for step in 0..4 + rng.below(12) {
            let i = rng.below(devices);
            let rows = shown(&devs[i].d, mark);
            let live: Vec<&Row> = rows.iter().filter(|r| {
                let mut c = Some(*r); let mut ok = true;
                while let Some(x) = c { ok &= !x.trash.as_deref().is_some_and(|t| t == "T"); c = x.parent.as_ref().and_then(|p| rows.iter().find(|q| &q.id == p)); }
                ok
            }).collect();
            match rng.below(if moves { 10 } else { 8 }) {
                0..=2 if !live.is_empty() => {
                    let r = live[rng.below(live.len())];
                    let tok = format!("t{step}");
                    devs[i].d.insert_tok(devs[i].d.node(&r.id).unwrap(), &tok, 0);
                    toks.push((tok, devs[i].saw.clone()));
                }
                3 if !live.is_empty() => {
                    let r = live[rng.below(live.len())];
                    let d = &devs[i].d;
                    let new = d.create(&format!("n{step}"), d.node(&r.id));
                    let tok = format!("t{step}");
                    d.insert_tok(new, &tok, 0);
                    toks.push((tok, devs[i].saw.clone()));
                }
                4 => if let Some(p) = live.iter().find(|r| r.parent.is_none()) {
                    let d = &devs[i].d; d.meta(d.node(&p.id).unwrap()).insert("trash", "T").unwrap();
                },
                5 => if let Some(p) = rows.iter().find(|r| r.parent.is_none() && r.trash.as_deref() == Some("T")) {
                    let id = p.id.clone();
                    let d = &devs[i].d;
                    d.d.commit();
                    let node = d.node(&id).unwrap();
                    if mark {
                        let vv = d.vv();
                        let name: BTreeMap<TreeID, String> = d.walk().into_iter().map(|(n, b, _)| (n, b)).collect();
                        let blocks: Vec<LoroValue> = d.subtree(node).iter().map(|c| name[c].as_str().into()).collect();
                        let v: std::collections::HashMap<String, LoroValue> = [("seen".to_string(), LoroValue::Binary(vv.encode().into())), ("blocks".to_string(), blocks.into())].into();
                        d.d.get_map("purged").insert(&id, v).unwrap();
                    } else {
                        d.tree().delete(node).unwrap();
                    }
                    purges += 1;
                    devs[i].saw.insert(done.len());
                    // What this device had on the page goes with it, knowingly.
                    let on_page = |r: &&Row| { let mut c = Some(*r); while let Some(x) = c { if x.id == id { return true; } c = x.parent.as_ref().and_then(|p| rows.iter().find(|q| &q.id == p)); } false };
                    done.push((i, rows.iter().filter(on_page).map(|r| r.text.clone()).collect::<Vec<_>>().join(" ")));
                },
                8 | 9 => {
                    let pages: Vec<&&Row> = live.iter().filter(|r| r.parent.is_none()).collect();
                    let blocks: Vec<&&Row> = live.iter().filter(|r| r.parent.is_some()).collect();
                    if !pages.is_empty() && !blocks.is_empty() {
                        let (b, p) = (blocks[rng.below(blocks.len())], pages[rng.below(pages.len())]);
                        let d = &devs[i].d;
                        d.tree().mov(d.node(&b.id).unwrap(), d.node(&p.id).unwrap()).unwrap();
                    }
                }
                _ => {}
            }
            devs[i].d.d.commit();
            if rng.chance(1, 3) { let from = (i + 1 + rng.below(devices - 1)) % devices; sync(&mut devs, i, from); }
            // Delete for real what is gone and every device has the mark of.
            if mark {
                let d = &devs[i].d;
                for (page, m) in purged(d) {
                    let Some(node) = d.node(&page) else { continue };
                    let me = d.vv();
                    let mut want = m.0.clone();
                    // The mark itself: every device must hold more than the version it was made at.
                    let holds = |k: &VersionVector| k.iter().any(|(p, c)| *c > want.get(p).copied().unwrap_or(0)) && want.iter().all(|(p, c)| k.get(p).copied().unwrap_or(0) >= *c);
                    let all = (0..devices).all(|j| j == i || holds(&devs[i].known[j])) && gone(d, node, &m);
                    let _ = me;
                    want.clear();
                    let _ = all; // physical deletion is not simulated further: it changes nothing on screen
                }
            }
        }
        for _ in 0..3 { for to in 0..devices { for from in 0..devices { if to != from { sync(&mut devs, to, from); } } } }
        if mark {
            for (page, m) in purged(&devs[0].d) {
                if let Some(n) = devs[0].d.node(&page) { if gone(&devs[0].d, n, &m) { stays += 1; } else { back += 1; } }
            }
        }
        let v: Vec<Vec<Row>> = devs.iter().map(|d| { let mut v = shown(&d.d, mark); v.sort(); v }).collect();
        if v.windows(2).any(|w| w[0] != w[1]) { differ += 1; }
        let text = v[0].iter().map(|r| r.text.clone()).collect::<Vec<_>>().join(" ");
        let all: BTreeSet<&str> = text.split_whitespace().collect();
        let mut l = false;
        for (t, _) in &toks {
            let knowingly = done.iter().any(|(_, x)| x.split_whitespace().any(|y| y == t));
            if !knowingly && !all.contains(t.as_str()) { l = true; }
        }
        if l { lost += 1; }
        if !toks.is_empty() && all.is_empty() { left += 1; }
    }
    println!("{} devices={devices} histories={n} purges={purges}: histories that lost text nobody had thrown away={lost}, devices differ={differ}, everything gone={left}; pages that stay gone={stays}, pages kept because another device had written on them={back}", a[1]);
}
