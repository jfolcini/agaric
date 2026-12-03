//! List and task markers, Org priorities, planning lines and timestamps, Obsidian Tasks signifiers
//! and their recurrence words.

use super::*;

/// The `block_properties` key under which a block's list style is stored
/// (#4552). Mirrors `LIST_STYLE_KEY` in `src/lib/list-style.ts`.
///
/// Deliberately NOT a member of `FRONTMATTER_RESERVED_KEYS`: the exporter
/// suppresses the `listStyle:: …` property LINE (because the emitted `- ` /
/// `N. ` marker already carries it), but a hand-written or pasted
/// `listStyle:: bullet` line must still import as an ordinary property. See
/// the asymmetry comment on the exporter's two `key NOT IN (…)` lists in
/// `agaric_lib::commands::pages::markdown::export_page_markdown_inner`.
pub const LIST_STYLE_KEY: &str = "listStyle";

/// The `listStyle` value a `- ` marker implies (mirrors `STORED_LIST_STYLES`
/// in `src/lib/list-style.ts`).
pub const LIST_STYLE_BULLET: &str = "bullet";

/// The `listStyle` value an `N. ` marker implies.
pub const LIST_STYLE_ORDERED: &str = "ordered";

/// #4552 slice 4 — split a leading markdown list marker off a block's text,
/// returning the [`LIST_STYLE_BULLET`] / [`LIST_STYLE_ORDERED`] value it
/// implies and the remaining text.
///
/// The grammar is exactly what Agaric's old outline export wrote after its
/// outline bullet: `-` / `- text` for a bullet, and `<digits>.` /
/// `<digits>. text` for an ordered item. The literal
/// ORDINAL is discarded — numbering is positional on export and re-derived
/// from sibling order, never stored (`docs/architecture/list-ergonomics.md`),
/// so `3.` and `1.` both import as plain `ordered`.
///
/// Returns `None` when `text` opens no marker.
pub(super) fn split_list_marker(text: &str) -> Option<(&'static str, &str)> {
    if text == "-" {
        return Some((LIST_STYLE_BULLET, ""));
    }
    if let Some(rest) = text.strip_prefix("- ") {
        return Some((LIST_STYLE_BULLET, rest));
    }
    let after = text.trim_start_matches(|c: char| c.is_ascii_digit());
    if after.len() == text.len() {
        return None;
    }
    if after == "." {
        return Some((LIST_STYLE_ORDERED, ""));
    }
    if let Some(rest) = after.strip_prefix(". ") {
        return Some((LIST_STYLE_ORDERED, rest));
    }
    None
}

/// #4552 slice 4 — `true` when a writer must backslash-escape `text` (a
/// block's FIRST line) so it does not read back as a list marker.
///
/// A `listStyle: none` block whose content literally begins with `- ` or
/// `1. ` is indistinguishable, once written after the outline bullet, from a
/// styled block — `- - foo` would mean both "plain block whose text is `- foo`"
/// and "bullet block whose text is `foo`". Agaric's old Logseq-style export
/// therefore wrote `- \- foo`, and [`split_block_list_marker`] reverses it on
/// the outline reading.
///
/// The predicate looks PAST a leading run of backslashes so the escape is
/// injective: `\- foo` (a literal backslash-dash the user typed) is itself
/// escaped, to `\\- foo`, and one backslash is removed on the way back in.
/// Without that, `- foo` and `\- foo` would both export as `- \- foo`.
pub fn needs_list_marker_escape(text: &str) -> bool {
    split_list_marker(text.trim_start_matches('\\')).is_some()
}

/// #4552 slice 4 — classify a block line's text (already stripped of the
/// outline `- ` bullet) into its [`LIST_STYLE_KEY`] value and its bare text.
///
/// Reverses [`needs_list_marker_escape`]'s escape first: a leading `\` whose
/// payload would otherwise read as a marker is an EXPORTER escape and is
/// removed, yielding a style-less block whose text keeps its literal marker.
/// Only then is a real marker consumed. An ordinary line beginning with `\`
/// (a LaTeX command, say) is left verbatim, exactly as the continuation-line
/// un-escape (#2716) does.
pub fn split_block_list_marker(text: &str) -> (Option<&'static str>, &str) {
    if let Some(rest) = text.strip_prefix('\\')
        && needs_list_marker_escape(rest)
    {
        return (None, rest);
    }
    match split_list_marker(text) {
        Some((style, rest)) => (Some(style), rest),
        None => (None, text),
    }
}

/// The `todo_state` each checkbox stands for (#5140, #5160 D6), on every
/// surface. The alphabet is the frontend's (`TASK_MARKER_TO_STATE` in
/// `src/lib/task-states.ts`); the first character listed for a state is the
/// one the renderer writes.
const TASK_MARKERS: [(char, &str); 5] = [
    (' ', "TODO"),
    ('x', "DONE"),
    ('X', "DONE"),
    ('/', "DOING"),
    ('-', "CANCELLED"),
];

/// The checkbox character the renderers write for `todo_state`, or `None` for
/// a state outside the alphabet, which stays a `todo_state::` property line.
pub fn task_marker_for(todo_state: &str) -> Option<char> {
    TASK_MARKERS
        .iter()
        .find(|(_, state)| *state == todo_state)
        .map(|(marker, _)| *marker)
}

/// Split a leading `[c] ` checkbox, or a bare `[c]` that is the whole text, off
/// `text`, returning the `todo_state` it stands for and the rest.
pub(super) fn split_task_marker(text: &str) -> Option<(&'static str, &str)> {
    let mut chars = text.strip_prefix('[')?.chars();
    let marker = chars.next()?;
    let after = chars.as_str().strip_prefix(']')?;
    let &(_, state) = TASK_MARKERS.iter().find(|(c, _)| *c == marker)?;
    if after.is_empty() {
        return Some((state, after));
    }
    after.strip_prefix(' ').map(|rest| (state, rest))
}

/// `true` when a renderer must backslash-escape `text`, the first line of a
/// block that writes no checkbox, so it does not read back as one. It looks
/// past a leading run of backslashes, as [`needs_list_marker_escape`] does, so
/// the escape is injective.
pub fn needs_task_marker_escape(text: &str) -> bool {
    split_task_marker(text.trim_start_matches('\\')).is_some()
}

/// The checkbox counterpart of [`split_block_list_marker`], applied to the
/// text after the list marker: the `todo_state` a checkbox stands for, and the
/// text with the checkbox, or one escape, removed.
pub(super) fn split_block_task_marker(text: &str) -> (Option<&'static str>, &str) {
    if let Some(rest) = text.strip_prefix('\\')
        && needs_task_marker_escape(rest)
    {
        return (None, rest);
    }
    match split_task_marker(text) {
        Some((state, rest)) => (Some(state), rest),
        None => (None, text),
    }
}

/// The Logseq and Org task keywords an import reads at the start of a bullet's
/// text (#5160 D7), and the `todo_state` each stands for. Typing, paste and
/// Edit as Markdown keep them as words.
const TASK_KEYWORDS: [(&str, &str); 12] = [
    ("TODO", "TODO"),
    ("LATER", "TODO"),
    ("WAITING", "TODO"),
    ("WAIT", "TODO"),
    ("DOING", "DOING"),
    ("NOW", "DOING"),
    ("IN-PROGRESS", "DOING"),
    ("STARTED", "DOING"),
    ("DONE", "DONE"),
    ("CANCELLED", "CANCELLED"),
    ("CANCELED", "CANCELLED"),
    ("CANCEL", "CANCELLED"),
];

/// The Org priority cookies an import reads (D7) and the `priority` each is
/// stored as: the letter, which the import command maps to the first, second
/// or third option of the `priority` definition.
const ORG_PRIORITIES: [(&str, &str); 3] = [("[#A]", "A"), ("[#B]", "B"), ("[#C]", "C")];

/// The text after `word` when `text` opens with it as a whole word: followed by
/// one space, or the whole text.
fn split_word<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let rest = text.strip_prefix(word)?;
    if rest.is_empty() {
        return Some(rest);
    }
    rest.strip_prefix(' ')
}

/// The `todo_state` of a task keyword opening `text`, and the text after it.
fn split_task_keyword(text: &str) -> Option<(&'static str, &str)> {
    TASK_KEYWORDS
        .iter()
        .find_map(|&(keyword, state)| split_word(text, keyword).map(|rest| (state, rest)))
}

/// The `priority` letter of an Org cookie opening `text`, and the text after it.
fn split_org_priority(text: &str) -> Option<(&'static str, &str)> {
    ORG_PRIORITIES
        .iter()
        .find_map(|&(cookie, letter)| split_word(text, cookie).map(|rest| (letter, rest)))
}

/// `true` when `text`, a block's first line after its markers, reads as a
/// task keyword or a priority cookie under the outline reading (D7), which
/// removes the backslash Agaric's old Logseq-style export wrote before one
/// (decision 3, #6277: no writer writes it now). It looks past a leading run
/// of backslashes, as [`needs_task_marker_escape`] does, so the escape is
/// injective. The Document reading reads no keyword.
pub(super) fn needs_task_syntax_escape(text: &str) -> bool {
    let body = text.trim_start_matches('\\');
    split_task_keyword(body).is_some() || split_org_priority(body).is_some()
}

/// An import's reading of the task keyword and priority cookie opening `text`,
/// the checkbox already split off: a keyword only where no checkbox was
/// written (after one, `TODO` is the task's text), a cookie after either, and
/// neither after the old export's escape, which is removed.
pub(super) fn split_task_syntax<'a>(
    text: &'a str,
    checkbox: Option<&'static str>,
) -> (Option<&'static str>, Option<&'static str>, &'a str) {
    if let Some(rest) = text.strip_prefix('\\')
        && needs_task_syntax_escape(rest)
    {
        return (checkbox, None, rest);
    }
    let (todo_state, text) = match checkbox {
        Some(state) => (Some(state), text),
        None => split_task_keyword(text).map_or((None, text), |(state, rest)| (Some(state), rest)),
    };
    let (priority, text) =
        split_org_priority(text).map_or((None, text), |(letter, rest)| (Some(letter), rest));
    (todo_state, priority, text)
}

/// A Logseq/Org planning line: `SCHEDULED:` or `DEADLINE:` and a `<`
/// timestamp first. Prose such as `DEADLINE: when we're ready` is not one.
pub(super) fn is_planning_line(trimmed: &str) -> bool {
    ["SCHEDULED:", "DEADLINE:"].iter().any(|keyword| {
        trimmed
            .strip_prefix(keyword)
            .is_some_and(|rest| rest.trim_start().starts_with('<'))
    })
}

/// The properties a planning line writes (D7): `scheduled_date` for
/// `SCHEDULED:` and `due_date` for `DEADLINE:`, each from a `<YYYY-MM-DD …>`
/// timestamp, and `repeat` for a repeater the timestamps carry. `None` when
/// any part of the line is something else, so the line stays text. Each
/// warning period or delay dropped is counted into `dropped`.
pub(super) fn parse_planning_line(
    line: &str,
    dropped: &mut usize,
) -> Option<Vec<(String, String)>> {
    let mut properties = Vec::new();
    let mut repeat: Option<String> = None;
    let mut rest = line.trim();
    while !rest.is_empty() {
        let (key, after) = match rest.strip_prefix("SCHEDULED:") {
            Some(after) => ("scheduled_date", after),
            None => ("due_date", rest.strip_prefix("DEADLINE:")?),
        };
        let (stamp, after) = after.trim_start().strip_prefix('<')?.split_once('>')?;
        let (date, repeater) = parse_org_timestamp(stamp, dropped)?;
        properties.push((key.to_string(), date));
        if let Some(rule) = repeater {
            // Two repeaters are one rule or none: a block repeats one way.
            if repeat.as_ref().is_some_and(|known| *known != rule) {
                return None;
            }
            repeat = Some(rule);
        }
        rest = after.trim_start();
    }
    properties.extend(repeat.map(|rule| ("repeat".to_string(), rule)));
    Some(properties)
}

/// The inside of an Org timestamp, `2026-10-01 Thu 10:00 +1w`: its date, and
/// its repeater when Agaric's repeat rule can express it. A token with no
/// digit, the day name in any language (`Thu`, `jeu.`, `周四`), and a time are
/// dropped; a warning period or delay (`-3d`, `--3d`) is dropped too and
/// counted into `dropped`. Anything else, such as a repeater the rule cannot
/// express, makes the stamp unreadable.
fn parse_org_timestamp(stamp: &str, dropped: &mut usize) -> Option<(String, Option<String>)> {
    let mut tokens = stamp.split_whitespace();
    let date = tokens.next()?;
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let mut repeat = None;
    for token in tokens {
        if !token.chars().any(|c| c.is_ascii_digit()) || is_org_time(token) {
            continue;
        }
        if is_org_warning_period(token) {
            *dropped += 1;
            continue;
        }
        let repeater = (token.starts_with('+') || token.starts_with(".+"))
            && repeat.is_none()
            && agaric_store::recurrence_math::validate_repeat_rule_shape(token).is_ok();
        if !repeater {
            return None;
        }
        repeat = Some(token.to_string());
    }
    Some((date.to_string(), repeat))
}

/// An Org warning period or delay: `-` or `--`, a count and a unit, `-3d`.
fn is_org_warning_period(token: &str) -> bool {
    token
        .strip_prefix("--")
        .or_else(|| token.strip_prefix('-'))
        .and_then(|rest| rest.strip_suffix(['h', 'd', 'w', 'm', 'y']))
        .is_some_and(|count| count.chars().all(|c| c.is_ascii_digit()))
}

/// An Org time, `10:00`, or time range, `10:00-11:30`.
fn is_org_time(token: &str) -> bool {
    token
        .split('-')
        .all(|time| chrono::NaiveTime::parse_from_str(time, "%H:%M").is_ok())
}

/// The signifiers of the Obsidian Tasks plugin (#6277 D2). Each starts a
/// field of a task line; [`task_field`] reads some of them, and the rest
/// (`🛫`, `➕`, `❌`, `🆔`, `⛔`, `🏁`) stay text.
const TASK_SIGNIFIERS: [char; 15] = [
    '📅', '⏳', '✅', '🔁', '🔺', '⏫', '🔼', '🔽', '⏬', '🛫', '➕', '❌', '🆔', '⛔', '🏁',
];

/// A task line's first line with its Tasks fields read out of it.
pub(super) struct TaskFields {
    pub(super) text: String,
    pub(super) fields: Vec<(String, String)>,
    /// The signifiers kept in `text`, read as no field.
    pub(super) unread: usize,
}

/// The Tasks fields at the end of a task's first line (#6277 D2), before an
/// optional ` ^anchor`: each signifier and the text up to the next one is a
/// field. One [`task_field`] reads leaves the text, with the one space before
/// the first; any other stays, counted. A signifier after a `\` is text, the
/// escape [`write_task_fields`] writes, which is removed (D3). With none
/// read, the line is kept as written, less those escapes.
pub(super) fn split_task_fields(line: &str, done: bool) -> TaskFields {
    let anchor_at = OBSIDIAN_BLOCK_ANCHOR_RE
        .find(line)
        .map_or(line.len(), |anchor| anchor.start());
    let (head, anchor) = line.split_at(anchor_at);
    // `head` cut before each signifier no `\` escapes, from the end.
    let mut description = head;
    let mut segments = Vec::new();
    for (at, _) in head.rmatch_indices(TASK_SIGNIFIERS) {
        let Some((before, segment)) = description.split_at_checked(at) else {
            continue;
        };
        if !before.ends_with('\\') {
            segments.push(segment);
            description = before;
        }
    }
    let mut kept = vec![
        description
            .strip_suffix(char::is_whitespace)
            .unwrap_or(description),
    ];
    let mut fields = Vec::new();
    for segment in segments.into_iter().rev() {
        let mut chars = segment.chars();
        let signifier = chars.next().expect("a segment starts with its signifier");
        match task_field(signifier, chars.as_str().trim(), done) {
            Some((key, value)) => fields.push((key.to_string(), value)),
            None => kept.push(segment.trim_end()),
        }
    }
    let unread = kept.len() - 1;
    let text = if fields.is_empty() {
        unescape_task_signifiers(line)
    } else {
        kept.retain(|part| !part.is_empty());
        format!("{}{anchor}", unescape_task_signifiers(&kept.join(" ")))
    };
    TaskFields {
        text,
        fields,
        unread,
    }
}

/// `text` with a `\` before each Tasks signifier, which [`split_task_fields`]
/// reads as text and removes.
fn escape_task_signifiers(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if TASK_SIGNIFIERS.contains(&c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// `text` less the `\` [`escape_task_signifiers`] writes before a signifier.
fn unescape_task_signifiers(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut unescaped = String::with_capacity(text.len());
    while let Some(c) = chars.next() {
        if c != '\\'
            || !chars
                .peek()
                .is_some_and(|next| TASK_SIGNIFIERS.contains(next))
        {
            unescaped.push(c);
        }
    }
    unescaped
}

/// The Tasks signifier a task's `key` and `value` are written as (#6277 D3),
/// in [`TASK_SIGNIFIER_KEYS`]' order, or `None` when it would not read back
/// as that value (`task_field`), which keeps its `key::` line.
pub fn task_signifier(key: &str, value: &str, done: bool) -> Option<String> {
    let written = match key {
        "priority" => {
            let at = agaric_store::op::PRIORITY_LEVELS
                .iter()
                .position(|level| *level == value)?;
            ["⏫", "🔼", "🔽"][at].to_string()
        }
        "repeat" => format!("🔁 {}", tasks_recurrence_words(value)?),
        "scheduled_date" => format!("⏳ {value}"),
        "due_date" => format!("📅 {value}"),
        "completed_at" => format!("✅ {value}"),
        _ => return None,
    };
    let read = split_task_fields(&written, done).fields;
    (read == [(key.to_string(), value.to_string())]).then_some(written)
}

/// The keys a task writes as signifiers, in the order the Tasks plugin
/// writes their fields.
pub const TASK_SIGNIFIER_KEYS: [&str; 5] = [
    "priority",
    "repeat",
    "scheduled_date",
    "due_date",
    "completed_at",
];

/// `line`, a task's first line, with `signifiers` at its end (#6277 D3). Its
/// own signifiers are escaped when it would not read back as written with
/// them, its fields as `signifiers`, and no signifier left unread.
pub fn write_task_fields(line: &str, signifiers: &[String], done: bool) -> String {
    let fields = signifiers.join(" ");
    let joined = |line: &str| match (line.is_empty(), fields.is_empty()) {
        (_, true) => line.to_string(),
        (true, false) => fields.clone(),
        (false, false) => format!("{line} {fields}"),
    };
    let plain = joined(line);
    let read = split_task_fields(&plain, done);
    if read.text == line
        && read.unread == 0
        && read.fields == split_task_fields(&fields, done).fields
    {
        return plain;
    }
    joined(&escape_task_signifiers(line))
}

/// The field a Tasks `signifier` and its `value` give (#6277 D2, #6033 Q10):
/// `📅` the due date, `⏳` the scheduled date, `✅` a done task's
/// `completed_at` (only a done task holds one), a priority signifier its
/// level and `🔁 every …` its `repeat` rule. `None` for any other.
fn task_field(signifier: char, value: &str, done: bool) -> Option<(&'static str, String)> {
    let date = |key| {
        agaric_core::date_validation::is_valid_iso_date(value).then(|| (key, value.to_string()))
    };
    let level = |at: usize| {
        let level = agaric_store::op::PRIORITY_LEVELS[at];
        value.is_empty().then(|| ("priority", level.to_string()))
    };
    match signifier {
        '📅' => date("due_date"),
        '⏳' => date("scheduled_date"),
        '✅' if done => date("completed_at"),
        '🔺' | '⏫' => level(0),
        '🔼' => level(1),
        '🔽' | '⏬' => level(2),
        '🔁' => tasks_recurrence(value).map(|rule| ("repeat", rule)),
        _ => None,
    }
}

/// The Tasks recurrence a `repeat` rule is written as: `+1d` is `every day`,
/// `+3w` `every 3 weeks`, and a `.+` rule ends `when done`. `None` for a rule
/// the reader would read back as no rule or another ([`tasks_recurrence`]).
fn tasks_recurrence_words(rule: &str) -> Option<String> {
    let (when_done, interval) = match rule.strip_prefix(".+") {
        Some(interval) => (" when done", interval),
        None => ("", rule.strip_prefix('+')?),
    };
    let (count, unit) = interval.split_at_checked(interval.len().checked_sub(1)?)?;
    let unit = match unit {
        "d" => "day",
        "w" => "week",
        "m" => "month",
        "y" => "year",
        _ => return None,
    };
    let words = if count == "1" {
        format!("every {unit}{when_done}")
    } else {
        format!("every {count} {unit}s{when_done}")
    };
    (tasks_recurrence(&words).as_deref() == Some(rule)).then_some(words)
}

/// The `repeat` rule of a Tasks recurrence: `every day` is `+1d`, `every 3
/// weeks` `+3w`, and a trailing `when done` makes it the `.+` rule, which
/// counts from completion. `None` for any rule the plugin has beyond those.
fn tasks_recurrence(value: &str) -> Option<String> {
    let mut words: Vec<&str> = value.split_whitespace().collect();
    let when_done = words.ends_with(&["when", "done"]);
    if when_done {
        words.truncate(words.len() - 2);
    }
    let (count, unit) = match words.as_slice() {
        ["every", unit] => ("1", *unit),
        ["every", count, unit] => (*count, *unit),
        _ => return None,
    };
    if !(1..=9).contains(&count.len()) || !count.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let unit = match unit.strip_suffix('s').unwrap_or(unit) {
        "day" => 'd',
        "week" => 'w',
        "month" => 'm',
        "year" => 'y',
        _ => return None,
    };
    let rule = format!("{}+{count}{unit}", if when_done { "." } else { "" });
    agaric_store::recurrence_math::validate_repeat_rule_shape(&rule)
        .is_ok()
        .then_some(rule)
}

/// A source buffer's anchor line: `^` and a ULID, alone on the line.
pub(super) static ANCHOR_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\^[0-9A-HJKMNP-TV-Z]{26}$").expect("invalid anchor-line regex"));

/// The ` ^ULID` a source buffer writes at the end of a block's bullet line.
pub(super) static TRAILING_ANCHOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\s\^[0-9A-HJKMNP-TV-Z]{26}\s*$").expect("invalid trailing-anchor regex")
});

/// `true` when a buffer must backslash-escape `line`, a code line, so it
/// does not read back as a line that ends its block's fence: the anchor line,
/// or a bullet carrying a block's anchor (#5160 D5). It looks past leading
/// whitespace and backslashes, as [`needs_list_marker_escape`] does, so the
/// escape is injective.
pub fn needs_anchor_line_escape(line: &str) -> bool {
    let body = line.trim_start_matches(|c: char| c.is_whitespace() || c == '\\');
    ANCHOR_LINE_RE.is_match(body) || (is_bullet_line(body) && TRAILING_ANCHOR_RE.is_match(body))
}
