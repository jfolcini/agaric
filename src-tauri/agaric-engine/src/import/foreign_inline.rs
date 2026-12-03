//! Other tools' inline syntax read into Agaric's: Obsidian and Logseq embeds, math, Org blocks,
//! callouts and comments.

use super::*;

/// Whether an Obsidian embed's `name` (its target before any `#anchor`)
/// names a note rather than a file: the last segment of its path has no file
/// extension, a run of ASCII letters and digits holding a letter after its
/// last `.`. `Note`, `2024.01.05` and `v1.2 notes` are notes; `img.png`,
/// `talk.mp3` and `paper.pdf` are files, which the attachment pass reads.
pub fn embed_names_note(name: &str) -> bool {
    let segment = name.rsplit('/').next().unwrap_or(name);
    segment.rsplit_once('.').is_none_or(|(_, ext)| {
        !(ext.chars().all(|c| c.is_ascii_alphanumeric())
            && ext.chars().any(|c| c.is_ascii_alphabetic()))
    })
}

/// `content` with each Obsidian note embed outside inline code written in
/// Agaric's form (<https://obsidian.md/help/embeds>): a block that is one
/// embed becomes the embed block `{{embed [[target]]}}`, its `|label`
/// dropped, and an embed among other text the link `[[target|label]]`
/// ([`link_obsidian_note_embeds`]), since an Agaric embed is a whole block.
/// The name pass then links the target, a `#heading` or `#^id` anchor to the
/// block it names. `names_note` tells a note's name from a file's
/// ([`embed_names_note`]); a file embed is left to the attachment pass, and an
/// escaped one is text.
pub fn rewrite_obsidian_note_embeds(content: &str, names_note: impl Fn(&str) -> bool) -> String {
    if let Some(caps) = OBSIDIAN_EMBED_RE.captures(content)
        && &caps[0] == content.trim()
        && names_note(embed_target_name(&caps))
    {
        return format!("{{{{embed [[{}]]}}}}", caps[1].trim());
    }
    link_obsidian_note_embeds(content, names_note)
}

/// `content` with each Obsidian note embed outside inline code written as the
/// link `[[target|label]]`, as an embed among other text reads, even one that
/// is the whole of `content`: a paste joins its first and last block to the
/// text around the cursor. `names_note` and what stays text are as in
/// [`rewrite_obsidian_note_embeds`].
pub fn link_obsidian_note_embeds(content: &str, names_note: impl Fn(&str) -> bool) -> String {
    if !content.contains("![[") {
        return content.to_string();
    }
    let code_spans = inline_code_spans(content);
    OBSIDIAN_EMBED_RE
        .replace_all(content, |caps: &regex::Captures<'_>| {
            let whole = &caps[0];
            let start = caps.get(0).expect("group 0 always present").start();
            if !code_spans.iter().any(|&(s, e)| start >= s && start < e)
                && !is_escaped(content, start)
                && names_note(embed_target_name(caps))
            {
                whole.strip_prefix('!').unwrap_or(whole).to_string()
            } else {
                whole.to_string()
            }
        })
        .into_owned()
}

/// The attribute map Logseq writes right after an image,
/// `{:height 53, :width 42}`: group 1 its keys and values.
static LOGSEQ_IMAGE_ATTRS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\{(:[^{}\n]*)\}").expect("invalid logseq-attrs regex"));

/// A `:width` or `:height` of that map: group 1 the key, group 2 its whole
/// pixels. A size dragged in Logseq can carry a fraction, which is dropped.
static LOGSEQ_IMAGE_SIZE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r":(width|height)[^\S\n]+([1-9]\d*)(?:\.\d+)?(?:[,\s]|$)")
        .expect("invalid logseq-size regex")
});

/// `content` with each Logseq image size in Agaric's form, the alt's `|W` or
/// `|WxH` suffix (`parseImageAlt` in `src/lib/image-alt-size.ts`):
/// `![a](x.png){:width 300}` becomes `![a|300](x.png)`, the map dropped. A
/// map with no width, and an image in inline code or escaped, are left as
/// written.
pub fn rewrite_logseq_image_sizes(content: &str) -> String {
    if !content.contains("){:") {
        return content.to_string();
    }
    let code_spans = inline_code_spans(content);
    let mut out = String::with_capacity(content.len());
    let (mut copied, mut tail) = (0, content);
    for token in markdown_link_tokens(content) {
        if !token.is_image
            || code_spans
                .iter()
                .any(|&(s, e)| token.start >= s && token.start < e)
            || is_escaped(content, token.start)
        {
            continue;
        }
        let Some(after) = content.get(token.end..) else {
            continue;
        };
        let Some(attrs) = LOGSEQ_IMAGE_ATTRS_RE.captures(after) else {
            continue;
        };
        let (mut width, mut height) = (None, None);
        for size in LOGSEQ_IMAGE_SIZE_RE.captures_iter(&attrs[1]) {
            let px = size.get(2).expect("group 2 present").as_str();
            if &size[1] == "width" {
                width = Some(px);
            } else {
                height = Some(px);
            }
        }
        let Some(width) = width else {
            continue;
        };
        let alt_end = token.start + "![".len() + token.text.len();
        let (Some(before), Some(destination), Some(rest)) = (
            content.get(copied..alt_end),
            content.get(alt_end..token.end),
            after.get(attrs[0].len()..),
        ) else {
            continue;
        };
        out.push_str(before);
        out.push('|');
        out.push_str(width);
        if let Some(height) = height {
            out.push('x');
            out.push_str(height);
        }
        out.push_str(destination);
        (copied, tail) = (token.end + attrs[0].len(), rest);
    }
    out.push_str(tail);
    out
}

/// An Obsidian embed's target name: its text before any `#anchor` or `|label`.
fn embed_target_name<'h>(caps: &regex::Captures<'h>) -> &'h str {
    let target = caps.get(1).map_or("", |m| m.as_str());
    target.split('#').next().unwrap_or_default().trim()
}

/// `content` with the foreign forms of highlight and math written in Agaric's
/// own (#6033 S4): Logseq's `^^x^^` as `==x==`, `\(x\)` as `$x$`, a ```` ```math ````
/// fence as a `$$` block, and `\[x\]` as a `$$` block when it is the whole
/// content, else as `$x$`. A pair of `^^` reads as a `==` pair would: an
/// opener before a non-space, a closer after one, each closing the nearest
/// opener left of it on its line. Math mid-text stays on one line; math holds
/// no `$`, backtick, `^^` or nested `\(` / `\[`, and a `\[` is math only when
/// its text holds a LaTeX command, an unescaped `\` before a letter. A closed
/// span that may not be math is kept whole. Code spans, other fences and `$$`
/// blocks (in a quote too), a `[[…]]` link's title or label and escaped forms
/// are left as written.
///
/// Agaric's own text never holds these forms: its writer escapes a `^^` that
/// could pair, doubles a literal `\` and writes the text `[x]` as `\[x\]`,
/// whose text holds no command. The one `\)` it writes is an unbalanced paren
/// in a link's destination, so a `\(` before it is cut off by that link's
/// `](`, which math may not hold.
pub fn normalize_foreign_inline(content: &str) -> Cow<'_, str> {
    if !["^^", "\\(", "\\[", "math"]
        .iter()
        .any(|form| content.contains(form))
    {
        return Cow::Borrowed(content);
    }
    if let Some(block) = display_math(content) {
        return Cow::Owned(block);
    }
    let (lines, mut changed) = math_fences_as_blocks(content);
    let mut out: Vec<Cow<'_, str>> = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        if let Some((end, _)) = literal_block(&lines, i) {
            out.extend(lines[i..=end].iter().map(|l| Cow::Borrowed(*l)));
            i = end + 1;
        } else {
            let line = normalize_inline_line(lines[i]);
            changed |= matches!(line, Cow::Owned(_));
            out.push(line);
            i += 1;
        }
    }
    if changed {
        Cow::Owned(out.join("\n"))
    } else {
        Cow::Borrowed(content)
    }
}

/// The lines of `content`, each closed ```` ```math ```` fence's opening and
/// closing lines written `$$`, and whether there was one. One inside another
/// fence or a `$$` block, or holding a line that opens a fence or is `$$`
/// (past any `>`, as [`literal_block`] closes a `$$` block), is left as
/// written: LaTeX holds neither, and either would pair with the `$$` lines
/// when the text is read again. Run before the inline pass, so the `$$` lines
/// it writes pair as they will then.
fn math_fences_as_blocks(content: &str) -> (Vec<&str>, bool) {
    let lines: Vec<&str> = content.split('\n').collect();
    let mut out = Vec::with_capacity(lines.len());
    let mut changed = false;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        match literal_block(&lines, i) {
            Some((end, Some(run)))
                if fence_run(line) == Some(run)
                    && line.trim_start_matches(char::from(run.ch)).trim() == "math"
                    && lines[i + 1..end]
                        .iter()
                        .all(|l| fence_opener(l).is_none() && unquoted(l).trim() != "$$") =>
            {
                changed = true;
                out.push("$$");
                out.extend(&lines[i + 1..end]);
                out.push("$$");
                i = end + 1;
            }
            Some((end, _)) => {
                out.extend(&lines[i..=end]);
                i = end + 1;
            }
            None => {
                out.push(line);
                i += 1;
            }
        }
    }
    (out, changed)
}

/// The block starting at line `i` of `lines` that holds no Markdown: a fence,
/// through its closing line or to the end, or a `$$` block, in a quote too
/// (`> ```sh`). Its last line, and the fence's run when it is a closed fence.
fn literal_block(lines: &[&str], i: usize) -> Option<(usize, Option<FenceRun>)> {
    let closing = |closes: &dyn Fn(&str) -> bool| {
        lines[i + 1..]
            .iter()
            .position(|l| closes(unquoted(l)))
            .map(|at| i + 1 + at)
    };
    let first = unquoted(lines[i]);
    if let Some(run) = fence_opener(first) {
        return Some(match closing(&|l| closes_fence(l, run)) {
            Some(end) => (end, Some(run)),
            None => (lines.len() - 1, None),
        });
    }
    if first.trim() != "$$" {
        return None;
    }
    closing(&|l| l.trim() == "$$").map(|end| (end, None))
}

/// `line` past the `>` markers of the quote it is in and a callout's `[!type]`
/// label, which shares the line of the callout's first block: the editor
/// writes a code block in a quote with a `> ` before each line.
fn unquoted(line: &str) -> &str {
    let mut rest = line.trim_start();
    let mut quoted = false;
    while let Some(after) = rest.strip_prefix('>') {
        rest = after.trim_start();
        quoted = true;
    }
    match rest
        .strip_prefix("[!")
        .and_then(|label| label.split_once(']'))
    {
        Some((_, after)) if quoted => after.trim_start(),
        _ => rest,
    }
}

/// The `$$` block `content` is when the whole of it is one `\[…\]` holding a
/// LaTeX command, as [`normalize_foreign_inline`] reads one.
fn display_math(content: &str) -> Option<String> {
    let rest = content.trim().strip_prefix("\\[")?;
    let end = math_close(rest, b']')?;
    let (body, close) = rest.split_at_checked(end)?;
    let latex = math_latex(body, true)?;
    (close == "\\]").then(|| format!("$$\n{latex}\n$$"))
}

/// One line of [`normalize_foreign_inline`], outside any fence or `$$` block.
fn normalize_inline_line(line: &str) -> Cow<'_, str> {
    if !["^^", "\\(", "\\["].iter().any(|form| line.contains(form)) {
        return Cow::Borrowed(line);
    }
    let mut out = String::with_capacity(line.len());
    // Where in `out` each `^^` that may open a highlight was written.
    let mut openers: Vec<usize> = Vec::new();
    let mut rest = line;
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        let after_c = chars.as_str();
        rest = match c {
            '`' => {
                // A code span, closed by a run of as many backticks; with
                // none, the rest of the line is text, as the editor reads it.
                let (span, after) = code_span_end(rest.as_bytes(), 0)
                    .and_then(|end| rest.split_at_checked(end))
                    .unwrap_or((rest, ""));
                out.push_str(span);
                after
            }
            '[' => match after_c
                .strip_prefix('[')
                .and_then(|inner| inner.split_once("]]"))
            {
                // A page link's or a tag's `[[…]]` holds a title or a label,
                // which is text, not Markdown.
                Some((title, after)) => {
                    out.push_str("[[");
                    out.push_str(title);
                    out.push_str("]]");
                    after
                }
                None => {
                    out.push('[');
                    after_c
                }
            },
            '\\' => match inline_math(rest) {
                Some((math, after)) => {
                    out.push_str(&math);
                    after
                }
                None => {
                    // An escape: the `\` and the character it makes text.
                    out.push('\\');
                    let mut escaped = after_c.chars();
                    out.extend(escaped.next());
                    escaped.as_str()
                }
            },
            '^' => push_caret_run(rest, &mut out, &mut openers),
            _ => {
                let (text, after) = rest
                    .find(['\\', '^', '`', '['])
                    .and_then(|at| rest.split_at_checked(at))
                    .unwrap_or((rest, ""));
                out.push_str(text);
                after
            }
        };
        chars = rest.chars();
    }
    if out == line {
        Cow::Borrowed(line)
    } else {
        Cow::Owned(out)
    }
}

/// The run of `^` opening `rest`, written to `out`, which holds the line before
/// it as written back, and the text after the run. A `^^` after text closes
/// the last one `openers` holds, both written `==`; one before text may open
/// a highlight, so where it was written is pushed to `openers`.
fn push_caret_run<'a>(rest: &'a str, out: &mut String, openers: &mut Vec<usize>) -> &'a str {
    let after = rest.trim_start_matches('^');
    let run = rest.len() - after.len();
    let flanked = |c: Option<char>| c.is_some_and(|c| !c.is_whitespace());
    let can_open = flanked(after.chars().next());
    // `out` ends in whitespace exactly where the text before `rest` does: no
    // rewrite turns whitespace into text or back.
    let can_close = flanked(out.chars().next_back());
    if run == 2
        && can_close
        && let Some(at) = openers.pop()
    {
        out.replace_range(at..at + 2, "==");
        out.push_str("==");
    } else {
        if run == 2 && can_open {
            openers.push(out.len());
        }
        out.extend(std::iter::repeat_n('^', run));
    }
    after
}

/// The span `\(…\)` or `\[…\]` opening `rest`, as written back, and the text
/// after it: `$…$` when it may be math, else as it stands.
/// A leading digit is grouped (`${2x}$`), as the editor writes it, since `$2`
/// reads as currency. `None` when no `\)` or `\]` closes it.
fn inline_math(rest: &str) -> Option<(Cow<'_, str>, &str)> {
    let (inner, close, command) = match rest.strip_prefix("\\(") {
        Some(inner) => (inner, b')', false),
        None => (rest.strip_prefix("\\[")?, b']', true),
    };
    let end = math_close(inner, close)?;
    let (body, _) = inner.split_at_checked(end)?;
    // The span is its `\(` or `\[`, its body and its `\)` or `\]`.
    let (span, after) = rest.split_at_checked(2 + end + 2)?;
    let Some(latex) = math_latex(body, command) else {
        return Some((Cow::Borrowed(span), after));
    };
    let math = if latex.starts_with(|c: char| c.is_ascii_digit()) {
        format!("${{{latex}}}$")
    } else {
        format!("${latex}$")
    };
    Some((Cow::Owned(math), after))
}

/// Where in `text` the `\` of the `\` + `close` that closes a math span opened
/// before it stands: the first one not escaped. `None` when a backtick, or
/// another `\(` or `\[`, comes first.
fn math_close(text: &str, close: u8) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut j = 0;
    while j < bytes.len() {
        match bytes[j] {
            b'`' => return None,
            b'\\' => match bytes.get(j + 1) {
                Some(&next) if next == close => return Some(j),
                Some(b'(' | b'[') => return None,
                _ => j += 2,
            },
            _ => j += 1,
        }
    }
    None
}

/// The LaTeX of a math span whose text is `inner`, trimmed, when it may be
/// math: not empty, no `$`, `^^` or `](`, not ending in an escaping `\`, and
/// holding a command when `command`.
fn math_latex(inner: &str, command: bool) -> Option<&str> {
    let latex = inner.trim();
    let dangling = latex.bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 1;
    let refused = latex.is_empty()
        || dangling
        || ["$", "^^", "]("].iter().any(|form| latex.contains(form))
        || (command && !holds_latex_command(latex));
    (!refused).then_some(latex)
}

/// Whether `latex` holds a command: a `\` that is not escaped, before an
/// ASCII letter.
fn holds_latex_command(latex: &str) -> bool {
    let bytes = latex.as_bytes();
    let mut j = 0;
    while j < bytes.len() {
        if bytes[j] == b'\\' {
            if bytes.get(j + 1).is_some_and(u8::is_ascii_alphabetic) {
                return true;
            }
            j += 2;
        } else {
            j += 1;
        }
    }
    false
}

/// The end of the code span whose backtick run starts at `start` of `bytes`:
/// past the next run of exactly as many backticks (CommonMark § 6.1), as the
/// editor's `scanCodeSpan` reads one. [`inline_code_spans`] pairs single
/// backticks, which cuts a span written with a longer run at a backtick inside
/// it, and so would let this pass rewrite the code.
fn code_span_end(bytes: &[u8], start: usize) -> Option<usize> {
    let run_at = |at: usize| bytes[at..].iter().take_while(|&&b| b == b'`').count();
    let open = run_at(start);
    let mut j = start + open;
    while j < bytes.len() {
        if bytes[j] == b'`' {
            let close = run_at(j);
            if close == open {
                return Some(j + close);
            }
            j += close;
        } else {
            j += 1;
        }
    }
    None
}

/// The Logseq admonitions (`#+BEGIN_NOTE` … `#+END_NOTE`) an import reads as
/// callouts of their kind.
const ORG_ADMONITIONS: [&str; 6] = ["NOTE", "TIP", "IMPORTANT", "CAUTION", "WARNING", "PINNED"];

/// `content`, a block's text, with each Logseq/Org `#+BEGIN_X` … `#+END_X`
/// block outside a code fence in Agaric's form: an admonition
/// (`ORG_ADMONITIONS`) as a `> [!X]` callout and `QUOTE` as a `>` quote,
/// each line of its body quoted. The keyword and the kind are read ignoring
/// case, as Org reads them. Any other kind, source and example blocks
/// included, and a block with no `#+END_X` stay as written.
pub fn rewrite_org_blocks(content: &str) -> String {
    if !content.contains("#+") {
        return content.to_string();
    }
    let lines: Vec<&str> = content.split('\n').collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut fence: Option<FenceRun> = None;
    let mut at = 0;
    while at < lines.len() {
        let line = lines[at];
        at += 1;
        if let Some(run) = fence {
            if closes_fence(line, run) {
                fence = None;
            }
        } else if let Some(run) = fence_run(line.trim_start()) {
            fence = Some(run);
        } else if let Some((kind, marker)) = org_block_kind(line) {
            let end = format!("#+END_{kind}");
            let close = lines[at..]
                .iter()
                .position(|l| l.trim().eq_ignore_ascii_case(&end));
            if let Some(close) = close {
                out.extend(marker);
                let body = &lines[at..at + close];
                out.extend(body.iter().map(|l| {
                    if l.is_empty() {
                        ">".to_string()
                    } else {
                        format!("> {l}")
                    }
                }));
                at += close + 1;
                continue;
            }
        }
        out.push(line.to_string());
    }
    out.join("\n")
}

/// The kind of the `#+BEGIN_X` line `line` is, as written, when an import
/// reads it, and the callout marker line it opens with, if any.
fn org_block_kind(line: &str) -> Option<(&str, Option<String>)> {
    let trimmed = line.trim();
    let kind = trimmed
        .split_at_checked("#+BEGIN_".len())
        .filter(|(begin, _)| begin.eq_ignore_ascii_case("#+BEGIN_"))
        .map(|(_, kind)| kind)?;
    let upper = kind.to_ascii_uppercase();
    if upper == "QUOTE" {
        return Some((kind, None));
    }
    ORG_ADMONITIONS
        .contains(&upper.as_str())
        .then(|| (kind, Some(format!("> [!{upper}]"))))
}

/// The callout type an Obsidian `%%…%%` comment reads as (#6751).
pub const COMMENT_CALLOUT: &str = "comment";

/// `content`, a block's text, as a `> [!comment]` callout of its text when the
/// whole block is one Obsidian comment, `%%` … `%%` on one line or across
/// lines (#6751). A block holding anything else, a second `%%` included, or
/// only the markers, is not one.
pub fn comment_as_callout(content: &str) -> Option<String> {
    let inner = content.trim().strip_prefix("%%")?.strip_suffix("%%")?;
    let text = inner.trim();
    if text.is_empty() || inner.contains("%%") {
        return None;
    }
    let mut callout = format!("> [!{COMMENT_CALLOUT}]");
    for line in text.split('\n') {
        callout.push_str(if line.is_empty() { "\n>" } else { "\n> " });
        callout.push_str(line);
    }
    Some(callout)
}

/// The comment [`comment_as_callout`] read `content` from, written back as
/// `%%…%%`, for a pasted block joined to text, where a callout cannot stand.
pub fn callout_as_comment(content: &str) -> Option<String> {
    let mut lines = content.split('\n');
    if lines.next()? != format!("> [!{COMMENT_CALLOUT}]") {
        return None;
    }
    let text: Option<Vec<&str>> = lines
        .map(|line| {
            line.strip_prefix("> ")
                .or_else(|| (line == ">").then_some(""))
        })
        .collect();
    Some(format!("%%{}%%", text?.join("\n")))
}

/// How many `%%…%%` comments `content` holds inside its text, outside its
/// code spans: those [`comment_as_callout`] leaves as written.
pub fn inline_comment_count(content: &str) -> usize {
    let code = inline_code_spans(content);
    let markers = content
        .match_indices("%%")
        .filter(|(at, _)| !code.iter().any(|&(start, end)| (start..end).contains(at)))
        .count();
    markers / 2
}
