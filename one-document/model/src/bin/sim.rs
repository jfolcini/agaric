//! Random histories on 2 or 3 devices, checked for convergence and for loss.
//!   sim <model> <devices> <histories> <moves:0|1> [first seed]
use onedoc::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// One write to one slot; `base` is the value the writer had on screen.
struct Write { value: String, base: Option<String> }

#[derive(Default)]
struct Ledger {
    slots: HashMap<(String, String), Vec<Write>>, // (block, slot)
    toks: HashMap<String, BTreeSet<String>>,      // block -> inserted
    erased: BTreeSet<String>,
    blocks: BTreeSet<String>,
}
impl Ledger {
    fn write(&mut self, block: &str, slot: &str, value: String, base: Option<String>) {
        self.slots.entry((block.into(), slot.into())).or_default().push(Write { value, base });
    }
    /// The values no later write saw and replaced.
    fn leaves(w: &[Write]) -> BTreeSet<&str> {
        let over: BTreeSet<&str> = w.iter().filter_map(|x| x.base.as_deref()).collect();
        let l: BTreeSet<&str> = w.iter().map(|x| x.value.as_str()).filter(|v| !over.contains(v)).collect();
        // Non-unique values (A -> B -> A) can supersede each other; then any written value counts.
        if l.is_empty() { w.iter().map(|x| x.value.as_str()).collect() } else { l }
    }
    fn check(&self, rows: &[Row], bad: &mut BTreeSet<&'static str>) {
        let mut by: BTreeMap<&str, Vec<&Row>> = BTreeMap::new();
        for r in rows { by.entry(&r.id).or_default().push(r); }
        for b in &self.blocks {
            match by.get(b.as_str()).map_or(0, |v| v.len()) {
                0 => { bad.insert("block lost"); }
                1 => {}
                _ => { bad.insert("block doubled"); }
            }
        }
        for (b, toks) in &self.toks {
            for t in toks {
                let n: usize = by.get(b.as_str()).map_or(0, |v| {
                    v.iter().map(|r| r.text.split(' ').filter(|x| x == t).count()).sum()
                });
                match (self.erased.contains(t), n) {
                    (false, 0) => { bad.insert("text lost"); }
                    (false, n) if n > 1 => { bad.insert("text doubled"); }
                    (true, n) if n > 0 => { bad.insert("deleted text back"); }
                    _ => {}
                }
            }
        }
        for ((b, slot), w) in &self.slots {
            let Some(rs) = by.get(b.as_str()) else { continue };
            let now: BTreeSet<String> = rs.iter().map(|r| slot_of(r, slot)).collect();
            let ok = Self::leaves(w);
            if now.iter().any(|v| !ok.contains(v.as_str())) {
                bad.insert(match slot.as_str() {
                    "space" => "space wrong",
                    "parent" => "place lost",
                    "trash" => "trash state lost",
                    s if s.starts_with("tag") => "tag lost",
                    _ => "property lost",
                });
            }
        }
    }
}
fn slot_of(r: &Row, slot: &str) -> String {
    match slot {
        "space" => r.space.clone(),
        "parent" => format!("{}#{}", r.parent.clone().unwrap_or_default(), r.at),
        "trash" => r.trash.clone().unwrap_or_default(),
        s if s.starts_with("tag:") => r.tags.contains(&s[4..]).to_string(),
        s => r.props.get(s).cloned().unwrap_or_default(),
    }
}

struct Run<V> { dev: Vec<V>, led: Ledger, n: usize, moves: bool }

impl<V: Vault> Run<V> {
    fn uniq(&mut self, p: &str) -> String { self.n += 1; format!("{p}{}", self.n) }

    /// One command on what device `i` has on screen, as a person would give it.
    fn act(&mut self, i: usize, rng: &mut Rng) {
        let rows = self.dev[i].rows();
        let by: HashMap<&str, &Row> = rows.iter().map(|r| (r.id.as_str(), r)).collect();
        let hidden = |r: &Row| {
            let mut c = Some(r);
            while let Some(x) = c {
                if x.trash.as_deref().is_some_and(|t| t.starts_with('T')) { return true }
                c = x.parent.as_deref().and_then(|p| by.get(p).copied());
            }
            false
        };
        let shown: Vec<&Row> = rows.iter().filter(|r| !hidden(r)).collect();
        let pages: Vec<&&Row> = shown.iter().filter(|r| r.parent.is_none()).collect();
        let blocks: Vec<&&Row> = shown.iter().filter(|r| r.parent.is_some()).collect();
        if pages.is_empty() { return }
        let any = shown[rng.below(shown.len())];
        let kind = rng.below(if self.moves { 14 } else { 11 });
        let op = match kind {
            0 | 1 => {
                let tok = self.uniq("t");
                self.led.toks.entry(any.id.clone()).or_default().insert(tok.clone());
                Op::Insert { block: any.id.clone(), tok, r: rng.below(8) }
            }
            2 => {
                let toks: Vec<&str> = any.text.split(' ').filter(|t| !t.is_empty()).collect();
                if toks.is_empty() { return }
                let tok = toks[rng.below(toks.len())].to_string();
                self.led.erased.insert(tok.clone());
                Op::Erase { block: any.id.clone(), tok }
            }
            3 | 4 => {
                let key = format!("k{}", rng.below(2));
                let val = self.uniq("v");
                self.led.write(&any.id, &key, val.clone(), any.props.get(&key).cloned());
                Op::Set { block: any.id.clone(), key, val }
            }
            5 => {
                let tag = format!("g{}", rng.below(2));
                let on = !any.tags.contains(&tag);
                self.led.write(&any.id, &format!("tag:{tag}"), on.to_string(), Some((!on).to_string()));
                Op::Tag { block: any.id.clone(), tag, on }
            }
            6 => {
                let id = self.uniq("b");
                self.led.blocks.insert(id.clone());
                self.led.write(&id, "parent", format!("{}#", any.id), None);
                Op::NewBlock { id, parent: any.id.clone() }
            }
            7 => {
                let val = self.uniq("T");
                self.led.write(&any.id, "trash", val.clone(), any.trash.clone().or(Some(String::new())));
                Op::Trash { block: any.id.clone(), val }
            }
            8 => {
                let t: Vec<&Row> = rows.iter().filter(|r| r.trash.as_deref().is_some_and(|t| t.starts_with('T'))).collect();
                if t.is_empty() { return }
                let r = t[rng.below(t.len())];
                let val = self.uniq("R");
                self.led.write(&r.id, "trash", val.clone(), r.trash.clone());
                Op::Restore { block: r.id.clone(), val }
            }
            9 | 10 => {
                if blocks.is_empty() { return }
                let b = blocks[rng.below(blocks.len())];
                let same: Vec<&&&Row> = pages.iter().filter(|p| p.space[..2] == b.space[..2] && Some(&p.id) != b.parent.as_ref()).collect();
                if same.is_empty() { return }
                let p = same[rng.below(same.len())].id.clone();
                let val = self.uniq("a");
                self.led.write(&b.id, "parent", format!("{p}#{val}"), Some(slot_of(b, "parent")));
                Op::Drag { block: b.id.clone(), page: p, val }
            }
            _ => {
                let p = pages[rng.below(pages.len())];
                let sp = rng.below(3);
                if SPACES[sp] == &p.space[..2] { return }
                let val = format!("{}#{}", SPACES[sp], self.uniq("m"));
                self.led.write(&p.id, "space", val.clone(), Some(p.space.clone()));
                Op::Space { page: p.id.clone(), space: sp, val }
            }
        };
        self.dev[i].apply(&op);
    }
    fn pull(&mut self, to: usize, from: usize, order: usize, cut: usize) -> bool {
        let (a, b) = if to < from {
            let (l, r) = self.dev.split_at_mut(from);
            (&mut l[to], &r[0])
        } else {
            let (l, r) = self.dev.split_at_mut(to);
            (&mut r[0], &l[from])
        };
        a.pull(b, order, cut)
    }
}

fn history<V: Vault>(seed: u64, devices: usize, moves: bool) -> BTreeSet<&'static str> {
    let mut rng = Rng(seed);
    let mut r = Run { dev: (0..devices).map(V::new).collect(), led: Ledger::default(), n: 0, moves };
    for p in 0..2usize {
        let id = format!("p{p}");
        r.dev[0].apply(&Op::NewPage { id: id.clone(), space: p % 2 * (rng.below(2)) });
        r.led.blocks.insert(id.clone());
        for b in 0..2 {
            let bid = format!("p{p}b{b}");
            r.dev[0].apply(&Op::NewBlock { id: bid.clone(), parent: id.clone() });
            r.led.blocks.insert(bid.clone());
            r.led.write(&bid, "parent", format!("{id}#"), None);
            r.dev[0].apply(&Op::Insert { block: bid.clone(), tok: format!("i{p}{b}"), r: 0 });
            r.led.toks.entry(bid).or_default().insert(format!("i{p}{b}"));
        }
    }
    for i in 1..devices { r.pull(i, 0, 0, 9); }
    for _ in 0..1 + rng.below(4) {
        for i in 0..devices {
            for _ in 0..rng.below(4) { r.act(i, &mut rng); }
        }
        for _ in 0..rng.below(3) {
            let to = rng.below(devices);
            let from = (to + 1 + rng.below(devices - 1)) % devices;
            let cut = if rng.chance(1, 3) { rng.below(3) } else { 9 };
            let order = rng.below(3);
            r.pull(to, from, order, cut);
        }
    }
    let mut quiet = false;
    while !quiet {
        quiet = true;
        for to in 0..devices { for from in 0..devices {
            if to != from && r.pull(to, from, rng.below(3), 9) { quiet = false }
        } }
    }
    let mut bad = BTreeSet::new();
    let mut views: Vec<Vec<Row>> = r.dev.iter().map(|d| { let mut v = d.rows(); v.sort(); v }).collect();
    r.led.check(&views[0], &mut bad);
    views.dedup();
    if views.len() > 1 { bad.insert("devices differ"); }
    bad
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (model, devices, n, moves) = (a[1].as_str(), a[2].parse().unwrap(), a[3].parse::<u64>().unwrap(), a[4] == "1");
    let first: u64 = a.get(5).map_or(1, |x| x.parse().unwrap());
    let mut kinds: BTreeMap<&str, u64> = BTreeMap::new();
    let mut failed = 0;
    let mut first_bad = None;
    let t = std::time::Instant::now();
    for seed in first..first + n {
        let bad = match model {
            "one" => history::<One>(seed, devices, moves),
            "perspace" => history::<PerSpace>(seed, devices, moves),
            _ => panic!("model"),
        };
        if !bad.is_empty() { failed += 1; first_bad.get_or_insert(seed); }
        for k in bad { *kinds.entry(k).or_default() += 1; }
    }
    println!("{model} devices={devices} moves={moves} histories={n} failed={failed} ({:.1}%) first={first_bad:?} {:.0}s", failed as f64 * 100.0 / n as f64, t.elapsed().as_secs_f64());
    for (k, v) in kinds { println!("   {k}: {v}"); }
}
