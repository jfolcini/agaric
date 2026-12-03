use super::{ParsedBlock, parse_document_outline};

fn property<'a>(block: &'a ParsedBlock, key: &str) -> Option<&'a str> {
    block
        .properties
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

#[test]
fn a_document_reads_each_marker_as_its_list_kind() {
    let md = "- a\n* b\n+ c\n1. d\n1) e\n- [ ] f\n* [x] g\n+ [/] h\n1. [-] i\n";
    let blocks = parse_document_outline(md).blocks;
    let read: Vec<(&str, Option<&str>, Option<&str>)> = blocks
        .iter()
        .map(|b| {
            let style = property(b, "listStyle");
            (b.content.as_str(), style, property(b, "todo_state"))
        })
        .collect();
    assert_eq!(
        read,
        [
            ("a", Some("bullet"), None),
            ("b", Some("bullet"), None),
            ("c", None, None),
            ("d", Some("ordered"), None),
            ("e", Some("ordered"), None),
            ("f", None, Some("TODO")),
            ("g", None, Some("DONE")),
            ("h", None, Some("DOING")),
            ("i", None, Some("CANCELLED")),
        ]
    );
}
