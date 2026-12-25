//! What one document costs against several, at the size `operations.md` measures.
//!   cost build <blocks> <edits per block> <directory>   writes the snapshots, whole and split 60/30/10
//!   cost run <directory>/<100|60-30-10>                 loads and measures them in a process of its own
use loro::{ExportMode, LoroDoc, TreeParentId};
use onedoc::*;
use std::time::Instant;

fn rss_mb() -> f64 {
    let s = std::fs::read_to_string("/proc/self/statm").unwrap();
    s.split(' ').nth(1).unwrap().parse::<f64>().unwrap() * 4096.0 / 1e6
}
fn ms(t: Instant) -> f64 { t.elapsed().as_secs_f64() * 1e3 }

fn build(blocks: usize, edits: usize, first: usize) -> Doc {
    let d = Doc::new(7);
    let t = d.tree();
    let mut rng = Rng(first as u64 + 1);
    let mut nodes = Vec::with_capacity(blocks);
    let mut page = None;
    for i in 0..blocks {
        let id = format!("01HZ{:022}", first + i);
        if i % 50 == 0 {
            page = Some(d.create(&id, None));
            nodes.push(page.unwrap());
            d.meta(page.unwrap()).insert("space", "S1#").unwrap();
        } else {
            let n = t.create(TreeParentId::Node(page.unwrap())).unwrap();
            let m = t.get_meta(n).unwrap();
            m.insert("block_id", id.as_str()).unwrap();
            m.insert_container("content", loro::LoroText::new()).unwrap();
            nodes.push(n);
        }
        let text: String = (0..12).map(|_| format!("word{} ", rng.below(5000))).collect();
        d.text(nodes[i]).insert(0, &text).unwrap();
        if i % 5 == 0 { d.set_prop(&id, "kind", "value"); }
        if i % 500 == 0 { d.d.commit(); }
    }
    for _ in 0..blocks * edits {
        let n = nodes[rng.below(nodes.len())];
        d.text(n).insert(rng.below(10), "edit ").unwrap();
        d.d.commit();
    }
    d.d.commit();
    d
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a[1] == "build" {
        let (n, e): (usize, usize) = (a[2].parse().unwrap(), a[3].parse().unwrap());
        for split in [vec![100], vec![60, 30, 10]] {
            let name = split.iter().map(ToString::to_string).collect::<Vec<_>>().join("-");
            let dir = format!("{}/{name}", a[4]);
            std::fs::create_dir_all(&dir).unwrap();
            for (i, p) in split.iter().enumerate() {
                let d = build(n * p / 100, e, i * 1_000_000);
                std::fs::write(format!("{dir}/{i}"), d.d.export(ExportMode::Snapshot).unwrap()).unwrap();
            }
        }
        return;
    }
    let mut files: Vec<_> = std::fs::read_dir(&a[2]).unwrap().map(|f| f.unwrap().path()).collect();
    files.sort();
    let snaps: Vec<Vec<u8>> = files.iter().map(|f| std::fs::read(f).unwrap()).collect();
    let r0 = rss_mb();
    let t = Instant::now();
    let loaded: Vec<Doc> = snaps.iter().map(|b| { let d = Doc::new(7); d.d.import(b).unwrap(); d }).collect();
    let load = ms(t);
    let t = Instant::now();
    let idx: usize = loaded.iter().map(|d| d.walk().len()).sum();
    let index = ms(t);
    let r1 = rss_mb();
    let big = &loaded[0];
    let nodes = big.walk();
    // The other device: the same document, loaded and read once.
    let peer = Doc::new(9);
    peer.d.import(&snaps[0]).unwrap();
    peer.walk();
    let mut worst = [0f64; 5];
    for i in 0..20 {
        let node = nodes[(i * 977) % nodes.len()].0;
        let vv = big.vv();
        let before = big.d.oplog_frontiers();
        let mut took = |k: usize, t: Instant| worst[k] = worst[k].max(ms(t));
        let t = Instant::now();
        big.text(node).insert(0, "x ").unwrap();
        big.d.commit();
        took(0, t);
        let t = Instant::now();
        let up = big.d.export(ExportMode::updates(&vv)).unwrap();
        took(1, t);
        let t = Instant::now();
        peer.d.import(&up).unwrap();
        took(2, t);
        if i < 3 {
            let t = Instant::now();
            let _: LoroDoc = big.d.fork_at(&before).unwrap();
            took(3, t);
            let t = Instant::now();
            let _ = big.d.export(ExportMode::Snapshot).unwrap();
            took(4, t);
        }
    }
    // Two offline devices: 1,000 edits arrive at once.
    let vv = big.vv();
    for i in 0..1000 {
        big.text(nodes[(i * 31) % nodes.len()].0).insert(0, "y ").unwrap();
        big.d.commit();
    }
    let up = big.d.export(ExportMode::updates(&vv)).unwrap();
    let t = Instant::now();
    peer.d.import(&up).unwrap();
    let many = ms(t);
    println!("{}: {idx} nodes, {:.1} MB saved, load {load:.0} ms, first walk {index:.0} ms, memory +{:.0} MB; in the largest, slowest of 20: edit {:.2} ms, export {:.2} ms, import of one edit {:.2} ms, of 1,000 edits {many:.0} ms; fork_at {:.0} ms, full export {:.0} ms",
        a[2], snaps.iter().map(|s| s.len()).sum::<usize>() as f64 / 1e6, r1 - r0, worst[0], worst[1], worst[2], worst[3], worst[4]);
}
