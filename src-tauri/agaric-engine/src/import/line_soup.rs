use proptest::prelude::*;

/// Prose, with tabs and NBSP.
const TEXT: &str = "[a-zA-Z0-9 \t\u{a0}#:\\[\\]()^-]{0,40}";

/// Indentation of spaces, tabs and NBSP, and now and then past the import
/// depth limit, where an import and a paste flatten the block.
fn arb_indent() -> impl Strategy<Value = String> {
    prop_oneof![3 => "[ \t\u{a0}]{0,12}", 1 => " {40,48}"]
}

/// A plain key, or a name beyond a to z, typed after a backslash or not.
fn arb_key() -> impl Strategy<Value = String> {
    const WIDE: [&str; 4] = ["Größe", "Länge", "\\Größe", "\\Länge"];
    prop_oneof![
        3 => "[a-z-]{1,10}",
        1 => proptest::sample::select(&WIDE[..]).prop_map(str::to_owned),
    ]
}

fn arb_line() -> impl Strategy<Value = String> {
    const MARKERS: [&str; 14] = [
        "- ", "-", "* ", "+ ", "1. ", "2. ", "42. ", "1) ", "- 1. ", "- [ ] ", "- [x] ", "-\t",
        "## ", "> ",
    ];
    const FENCES: [&str; 6] = ["```", "```sh", "````", "````md", "~~~", "~~~yaml"];
    let word = prop_oneof!["[A-Za-z0-9-]{1,12}", "[0-7][0-9A-HJKMNP-TV-Z]{25}"];
    prop_oneof![
        (arb_indent(), proptest::sample::select(&MARKERS[..]), TEXT)
            .prop_map(|(indent, marker, text)| format!("{indent}{marker}{text}")),
        (arb_indent(), arb_key(), "[a-zA-Z0-9 ]{0,20}")
            .prop_map(|(indent, key, value)| format!("{indent}{key}:: {value}")),
        (arb_indent(), "[a-zA-Z0-9 ]{0,30}", word)
            .prop_map(|(indent, text, word)| format!("{indent}{text} ^{word}")),
        (arb_indent(), TEXT).prop_map(|(indent, text)| format!("{indent}{text}")),
        (arb_indent(), proptest::sample::select(&FENCES[..]))
            .prop_map(|(indent, fence)| format!("{indent}{fence}")),
    ]
    .prop_filter("front matter has its own tests", |line| {
        !line.trim_start().starts_with("---")
    })
}

/// Up to 25 lines, each ended by `\n`, `\r\n` or `\r`.
pub fn arb_document() -> impl Strategy<Value = String> {
    let ending = proptest::sample::select(&["\n", "\r\n", "\r"][..]);
    proptest::collection::vec((arb_line(), ending), 0..25).prop_map(|lines| {
        lines
            .into_iter()
            .map(|(line, ending)| line + ending)
            .collect()
    })
}
