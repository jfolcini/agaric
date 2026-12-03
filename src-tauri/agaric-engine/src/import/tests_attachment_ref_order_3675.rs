use super::detect_attachment_refs;

/// The issue's own fixture: the markdown image is FIRST in the source and
/// still comes back second.
#[test]
fn embed_precedes_image_even_when_the_image_comes_first_in_source() {
    let refs = detect_attachment_refs("![](images/a.png)\n![[b.png]]", &[]);
    let got: Vec<&str> = refs.iter().map(|r| r.original_ref.as_str()).collect();
    assert_eq!(
        got,
        vec!["b.png", "images/a.png"],
        "embeds are collected before images; this is NOT source order (#3675)"
    );
}

/// Within each scan the order *is* source order — the grouping is the only
/// departure, which is what the docstring now says.
#[test]
fn each_scan_is_internally_in_source_order() {
    let refs = detect_attachment_refs("![](i1.png) ![[e1.png]] ![](i2.png) ![[e2.png]]", &[]);
    let got: Vec<&str> = refs.iter().map(|r| r.original_ref.as_str()).collect();
    assert_eq!(
        got,
        vec!["e1.png", "e2.png", "i1.png", "i2.png"],
        "both embeds (in source order) then both images (in source order)"
    );
}
