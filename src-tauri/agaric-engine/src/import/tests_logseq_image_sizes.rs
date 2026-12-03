use super::rewrite_logseq_image_sizes;

#[test]
fn a_width_map_becomes_the_alt_size() {
    for (logseq, agaric) in [
        ("![a](x.png){:width 300}", "![a|300](x.png)"),
        ("![](x.png){:height 53, :width 42}", "![|42x53](x.png)"),
        (
            "![a](x.png){:width 312.5, :align \"center\"}",
            "![a|312](x.png)",
        ),
        (
            r#"![](<my x.png> "t"){:width 3} ok"#,
            r#"![|3](<my x.png> "t") ok"#,
        ),
        (
            "![a](x.png){:width 1} ![b](y.png){:width 2}",
            "![a|1](x.png) ![b|2](y.png)",
        ),
        (
            "é ![日本](ü.png){:width 3} 😀 ![ö](x.png){:width 4}ß",
            "é ![日本|3](ü.png) 😀 ![ö|4](x.png)ß",
        ),
    ] {
        assert_eq!(rewrite_logseq_image_sizes(logseq), agaric, "{logseq:?}");
    }
}

/// No width, no image, code, an escape or a space before the map: text.
#[test]
fn anything_else_stays_as_written() {
    for text in [
        "![a](x.png){:height 3}",
        "![a](x.png){:max-width 3}",
        "![a](x.png) {:width 3}",
        "[a](x.pdf){:width 3}",
        "`![a](x.png){:width 3}`",
        r"\![a](x.png){:width 3}",
    ] {
        assert_eq!(rewrite_logseq_image_sizes(text), text, "{text:?}");
    }
}
