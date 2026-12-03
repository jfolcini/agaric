use super::normalize_foreign_inline;

fn normalized(content: &str) -> String {
    normalize_foreign_inline(content).into_owned()
}

#[test]
fn each_foreign_form_is_written_in_agarics() {
    for (foreign, agaric) in [
        ("^^x^^", "==x=="),
        ("a ^^b c^^ d", "a ==b c== d"),
        ("^^a ^^b c^^ d^^", "==a ==b c== d=="),
        (r"\(x^2\)", "$x^2$"),
        (r"see \( x \) now", "see $x$ now"),
        (r"\(2x\)", "${2x}$"),
        (r"\\\(x\)", r"\\$x$"),
        (r"\[\frac{a}{b}\]", "$$\n\\frac{a}{b}\n$$"),
        ("\\[\n\\frac{a}{b}\n\\]", "$$\n\\frac{a}{b}\n$$"),
        (r"area \[\pi r^2\] here", r"area $\pi r^2$ here"),
        (r"\[\alpha\] and \[\beta\]", r"$\alpha$ and $\beta$"),
        ("^^a [[Page]] b^^", "==a [[Page]] b=="),
        ("```math\nx^2\n```", "$$\nx^2\n$$"),
        (
            "Intro ^^a^^\n```math\n\\frac{a}{b}\n```",
            "Intro ==a==\n$$\n\\frac{a}{b}\n$$",
        ),
        ("> [!TIP] ^^a^^ \\(x\\)", "> [!TIP] ==a== $x$"),
        ("> ```sh\n> x\n> ```\n^^a^^", "> ```sh\n> x\n> ```\n==a=="),
        // Multi-byte text is cut on its char boundaries.
        ("日本 ^^é^^ 😀", "日本 ==é== 😀"),
        (r"é \(α^2\) ü", "é $α^2$ ü"),
        ("`日本` ^^x^^ [[é]]", "`日本` ==x== [[é]]"),
        (r"\é ^^x^^", r"\é ==x=="),
        ("^^a [[日本]] b^^", "==a [[日本]] b=="),
        (r"\[\frac{é}{日}\]", "$$\n\\frac{é}{日}\n$$"),
        ("```math\n日本\n```", "$$\n日本\n$$"),
    ] {
        assert_eq!(normalized(foreign), agaric, "{foreign:?}");
    }
}

/// An Obsidian coloured highlight is Agaric's form too (#6759): the colour
/// emoji after the opening `==` is the highlight's colour, kept as written.
#[test]
fn a_coloured_highlight_is_left_as_written() {
    for text in ["==🔴x==", "a ==🟢agreed== b", "==🔵a== ==🟣b=="] {
        assert_eq!(normalized(text), text, "{text:?}");
    }
}

/// An escaped form is text: an odd run of backslashes before it.
#[test]
fn an_escaped_form_is_left_as_written() {
    for text in [
        r"\^^x^^",
        r"\^\^x\^\^",
        r"\\(x\\)",
        r"\(x\\)",
        r"\[\\frac{a}{b}\]",
    ] {
        assert_eq!(normalized(text), text, "{text:?}");
    }
}

/// Code, a span or a fence that is not math, and a `$$` block keep every
/// form they hold, in a quote or a callout too, where the editor writes a
/// code block with a `> ` before each line. A math fence holding a fence or
/// a `$$` line stays one: as a `$$` block, a `$$` line before it would pair
/// with it instead.
#[test]
fn code_and_math_blocks_are_left_as_written() {
    for text in [
        "`^^x^^`",
        r"`\(x\)` and `\[\alpha\]`",
        "``a ` ^^b^^``",
        "```\n^^x^^ \\(y\\)\n```",
        "```python\nx\n```",
        "> ```sh\n> sed 's/\\(a\\)/\\1/' ^^x^^ ^^y^^\n> ```",
        "> [!TIP] ```python\n> re.compile(r\"\\(\\d+\\)\")\n> ```",
        ">> ~~~\n>> \\[\\alpha\\]\n>> ~~~",
        "> ```math\n> x^2 ^^a^^\n> ```",
        "$$\n\\[\\alpha\\] ^^a^^\n$$",
        "> $$\n> \\[\\alpha\\] ^^a^^\n> $$",
        "```math\nx",
        "```math\n~~~\nx\n```",
        "```math\n$$\n```",
    ] {
        assert_eq!(normalized(text), text, "{text:?}");
    }
}

/// A math fence holding a quoted `$$` line stays a fence: written as a
/// `$$` block, its opening line would pair with that line, the fence's
/// closing `$$` with a later one, and a second pass would read the rest
/// of the text anew.
#[test]
fn a_math_fence_holding_a_quoted_dollar_line_is_left_as_written() {
    let text = "\n```math\n\n> $$\n\n```\n^^x^^ \\[\\alpha\\]\n```\n\n$$\n\n~~~math\n\n~~~\n";
    let once = normalized(text);
    assert_eq!(normalized(&once), once);
    assert_eq!(
        once,
        "\n```math\n\n> $$\n\n```\n==x== $\\alpha$\n```\n\n$$\n\n~~~math\n\n~~~\n"
    );
}

/// Q4: a `\[` is math only when its text holds a LaTeX command, so Logseq's
/// `\[x^2\]` and Agaric's own text `[x]` stay text; math is never empty,
/// holds no `$` and stays on its line.
#[test]
fn a_span_that_may_not_be_math_is_left_as_written() {
    for text in [
        r"\[x^2\]",
        r"\[x\]",
        r"see \[x\] and \[y\]",
        r"\(\)",
        r"\( \)",
        r"\(a $b\)",
        r"\(a",
        "\\(a\nb\\)",
        r"\(^^a^^\)",
        "^^ x ^^",
        "2^^3",
        "^^^x^^^",
    ] {
        assert_eq!(normalized(text), text, "{text:?}");
    }
}

/// Q3: text Agaric writes itself: a literal `((ULID))`, whose `(` it
/// escapes, two links whose destinations' unbalanced parens it escapes, and
/// a link's label and a page's or tag's name, which it writes raw.
#[test]
fn agarics_own_escapes_are_left_as_written() {
    for text in [
        r"\((01HZ00000000000000000BLOCK)) and \[x\]",
        r"[a](https://x.org/\() and [b](https://y.org/\))",
        r"[[01HZ00000000000000000BLOCK|a ^^b^^ \(c\)]]",
        r"[[Page ^^x^^]] and #[[tag \(y\)]]",
    ] {
        assert_eq!(normalized(text), text, "{text:?}");
    }
}
