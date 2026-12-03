use super::rewrite_org_blocks;

/// Each Logseq admonition is a callout of its kind, in Org's lowercase too.
#[test]
fn an_admonition_is_a_callout_of_its_kind() {
    for kind in ["NOTE", "TIP", "IMPORTANT", "CAUTION", "WARNING", "PINNED"] {
        let block = format!("#+BEGIN_{kind}\nfirst\nsecond\n#+END_{kind}");
        let callout = format!("> [!{kind}]\n> first\n> second");
        assert_eq!(rewrite_org_blocks(&block), callout, "{block:?}");
    }
    assert_eq!(
        rewrite_org_blocks("#+begin_tip\nx\n#+end_tip"),
        "> [!TIP]\n> x"
    );
}

/// A quote is a plain quote; the text around it stays as it was.
#[test]
fn a_quote_block_is_a_quote() {
    assert_eq!(
        rewrite_org_blocks("said:\n#+BEGIN_QUOTE\nTo be\n\nor not\n#+END_QUOTE\nafter"),
        "said:\n> To be\n>\n> or not\nafter"
    );
}

/// Any other kind, code included, a block left open, and one inside a code
/// fence stay as written; one after the fence closes is read.
#[test]
fn other_blocks_stay_as_written() {
    for block in [
        "#+BEGIN_FOO\nx\n#+END_FOO",
        "#+BEGIN_SRC rust\nlet x = 1;\n#+END_SRC",
        "#+BEGIN_EXAMPLE\nx\n#+END_EXAMPLE",
        "#+BEGIN_NOTE\nnever closed",
        "#+BEGIN_NOTE\nx\n#+END_TIP",
        "```\n#+BEGIN_NOTE\nx\n#+END_NOTE\n```",
        "#+BEGIN_NOTEX\nx\n#+END_NOTEX",
    ] {
        assert_eq!(rewrite_org_blocks(block), block, "{block:?}");
    }
    assert_eq!(
        rewrite_org_blocks("```\ncode\n```\n#+BEGIN_NOTE\nx\n#+END_NOTE"),
        "```\ncode\n```\n> [!NOTE]\n> x"
    );
}
