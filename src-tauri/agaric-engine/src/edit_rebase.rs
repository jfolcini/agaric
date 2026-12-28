//! Rebase of an edit written against text the block no longer holds.
//!
//! An `edit_block` carries the editor's whole text. An editor that has not
//! seen a peer's edit sends text without it, and the engine's diff against
//! the current text then deletes the peer's edit (`apply_edit_via_diff_splice`).
//! Given the text the editor started from, the editor's change is replayed on
//! the current text instead.

/// The one splice that turns `old` into `new`: the bytes of `old` between its
/// longest common prefix and suffix with `new`, and what replaces them.
fn splice<'a>(old: &str, new: &'a str) -> (usize, usize, &'a str) {
    // Walk both by chars, so every cut lands on a char boundary of each:
    // first past the common prefix, then past the common suffix of the rest.
    let (mut o, mut n) = (old.chars(), new.chars());
    while o
        .clone()
        .next()
        .is_some_and(|a| n.clone().next() == Some(a))
    {
        o.next();
        n.next();
    }
    let start = old.len() - o.as_str().len();
    while o
        .clone()
        .next_back()
        .is_some_and(|a| n.clone().next_back() == Some(a))
    {
        o.next_back();
        n.next_back();
    }
    (start, start + o.as_str().len(), n.as_str())
}

/// `text` with what `other` has where they differ, that first.
#[must_use]
pub fn keep_both(text: &str, other: &str) -> String {
    let (start, end, theirs) = splice(text, other);
    let between = if theirs.is_empty() || start == end {
        ""
    } else {
        " "
    };
    let (before, own) = text.split_at(start);
    [before, theirs, between, own].concat()
}

/// `to_text` as the editor would have written it had it started from
/// `current` instead of `base`, or `None` when its change and the change
/// `base → current` touch the same text.
///
/// Each change is one splice of `base`. Two insertions at the same point both
/// survive, the one already in `current` first; an edit `current` already
/// holds is not made again (the editor's own commit, landed before an
/// earlier one sent from `base`).
#[must_use]
pub fn rebase_edit(base: &str, to_text: &str, current: &str) -> Option<String> {
    if to_text == current {
        return Some(to_text.to_owned());
    }
    let (start, end, typed) = splice(base, to_text);
    let (their_start, their_end, theirs) = splice(base, current);
    // Where the editor's range of `base` sits in `current`.
    let (start, end) = if their_end <= start {
        let shifted = |at: usize| at - their_end + their_start + theirs.len();
        (shifted(start), shifted(end))
    } else if end <= their_start {
        (start, end)
    } else {
        return None;
    };
    Some([current.get(..start)?, typed, current.get(end..)?].concat())
}

/// The text a block goes to when the edit `found → wrote` is taken back and the
/// block has come to hold `now`, or `None` when `now` no longer holds the text
/// the edit wrote. What the other device changed before that text and what it
/// changed after it are two changes, and both stay. What `now` and the text put
/// back both hold where they touch is written once: another device's own undo
/// writes a text both had erased as new text, so it is there already.
///
/// A device that wrote the whole line anew left none of the text around the
/// text taken back, and a short text is then found in its new words by chance:
/// the undo changes a word there. Putting back the whole old text instead would
/// lose that line.
#[must_use]
pub fn take_edit_back(wrote: &str, found: &str, now: &str) -> Option<String> {
    if now == found {
        return Some(now.to_owned());
    }
    let (start, end, put_back) = splice(wrote, found);
    let (their_start, their_end, _) = splice(wrote, now);
    let (ends_here, starts_here) = (their_end <= start, end <= their_start);
    let holds_it = !ends_here && !starts_here;
    let (before, rest) = wrote.split_at(start);
    let (taken, after) = rest.split_at(end - start);
    // Outside their one splice `now` is `wrote`, so the text taken back starts
    // between these two: at the last if the splice ends before it, at the first
    // if it starts after it, and anywhere if it holds that text.
    let first = their_start.min(start);
    let last = now
        .len()
        .checked_sub((wrote.len() - their_end).min(after.len()) + taken.len())?;
    (first..=last)
        .filter(|at| holds_it || (ends_here && *at == last) || (starts_here && *at == first))
        .filter_map(|at| put_back_at((before, taken, after), put_back, now, at))
        // Where they left the most of the text around it, then the shortest
        // text; of two as good, theirs first.
        .max_by_key(|(left, text)| (*left, std::cmp::Reverse(text.len())))
        .map(|(_, text)| text)
}

/// `now` with `put_back` where it holds `taken` at `at`, if it does, and how
/// much of `before` and `after` the other device left around it.
fn put_back_at(
    (before, taken, after): (&str, &str, &str),
    put_back: &str,
    now: &str,
    at: usize,
) -> Option<(usize, String)> {
    let (now_before, now_after) = (now.get(..at)?, now.get(at..)?.strip_prefix(taken)?);
    let (start, end, theirs) = splice(before, now_before);
    let left = before.len() - (end - start);
    let ends_here = if end == before.len() { theirs } else { "" };
    let (start, end, theirs) = splice(after, now_after);
    let left = left + after.len() - (end - start);
    let starts_here = if start == 0 { theirs } else { "" };
    // One text of theirs is not cut in two.
    if taken.is_empty() && !ends_here.is_empty() && !starts_here.is_empty() {
        return None;
    }
    let mut text = if put_back.contains(ends_here) {
        put_back.to_owned()
    } else {
        joined(ends_here, put_back)
    };
    if !put_back.contains(starts_here) {
        text = joined(&text, starts_here);
    }
    let kept_before = now_before.get(..now_before.len() - ends_here.len())?;
    let kept_after = now_after.get(starts_here.len()..)?;
    Some((left, [kept_before, &text, kept_after].concat()))
}

/// `before` and `after` in a row, the longest text one ends and the other
/// starts with written once.
fn joined(before: &str, after: &str) -> String {
    let own = after
        .char_indices()
        .rev()
        .filter_map(|(at, c)| after.split_at_checked(at + c.len_utf8()))
        .find(|(shared, _)| before.ends_with(shared))
        .map_or(after, |(_, own)| own);
    [before, own].concat()
}

#[cfg(test)]
mod tests {
    use super::{keep_both, rebase_edit, take_edit_back};
    use proptest::prelude::*;

    #[test]
    fn keep_both_has_what_each_has_once() {
        for (text, other, both) in [
            ("ab, mine", "ab, theirs", "ab, theirs mine"),
            ("ab", "abc", "abc"),
            ("abc", "ab", "abc"),
            ("", "x", "x"),
            ("é1", "é2", "é2 1"),
        ] {
            assert_eq!(keep_both(text, other), both);
        }
    }

    #[test]
    fn an_edit_after_the_peers_keeps_both() {
        assert_eq!(
            rebase_edit("Hello world", "Hello WORLD", "HELLO world").as_deref(),
            Some("HELLO WORLD")
        );
    }

    #[test]
    fn an_edit_before_the_peers_keeps_both() {
        assert_eq!(
            rebase_edit("Hello world", "HELLO world", "Hello WORLD").as_deref(),
            Some("HELLO WORLD")
        );
    }

    #[test]
    fn the_peers_change_of_length_shifts_the_edit() {
        assert_eq!(
            rebase_edit("Buy milk", "Buy milk today", "URGENT: Buy milk").as_deref(),
            Some("URGENT: Buy milk today")
        );
        assert_eq!(
            rebase_edit("one two three", "one two", "two three").as_deref(),
            Some("two")
        );
    }

    #[test]
    fn two_insertions_at_one_point_both_survive_the_peers_first() {
        assert_eq!(
            rebase_edit("Buy milk", "Buy milk today", "Buy milk and eggs").as_deref(),
            Some("Buy milk and eggs today")
        );
    }

    #[test]
    fn an_insertion_at_the_edge_of_the_edit_is_kept() {
        // The editor replaced "lo", the peer inserted right after it.
        assert_eq!(
            rebase_edit("Hello world", "Help world", "Hello, world").as_deref(),
            Some("Help, world")
        );
        // The editor deleted everything the peer appended to.
        assert_eq!(rebase_edit("abc", "", "abcd").as_deref(), Some("d"));
    }

    #[test]
    fn overlapping_edits_are_not_rebased() {
        assert_eq!(
            rebase_edit("Hello world", "Help world", "HELLO world"),
            None
        );
        assert_eq!(
            rebase_edit("Hello world", "Hello", "Hello brave world"),
            None
        );
    }

    #[test]
    fn multi_byte_text_is_cut_on_char_boundaries() {
        assert_eq!(
            rebase_edit("añb 日本語 x", "añb 日本語 y", "éñb 日本語 x").as_deref(),
            Some("éñb 日本語 y")
        );
        // "é" and "è" share their first byte: the splice must not start inside it.
        assert_eq!(
            rebase_edit("é 😀 fin", "è 😀 fin", "é 😀 fin!").as_deref(),
            Some("è 😀 fin!")
        );
        assert_eq!(rebase_edit("日本語", "日語", "日x語"), None);
        // "😀" and "😁" share their first UTF-16 unit: counted in units the
        // peer's deletion would reach past the insertion, and nothing merge.
        assert_eq!(rebase_edit("😀😁", "😀x😁", "😁").as_deref(), Some("x😁"));
    }

    #[test]
    fn a_base_the_block_still_holds_changes_nothing() {
        assert_eq!(
            rebase_edit("Hello world", "Hello there", "Hello world").as_deref(),
            Some("Hello there")
        );
        assert_eq!(rebase_edit("", "typed", "").as_deref(), Some("typed"));
    }

    #[test]
    fn an_editor_that_changed_nothing_takes_the_current_text() {
        assert_eq!(
            rebase_edit("Hello world", "Hello world", "HELLO world").as_deref(),
            Some("HELLO world")
        );
    }

    /// Each: what the edit wrote, what it had found, what the block holds now,
    /// and what taking the edit back gives.
    #[test]
    fn what_the_text_put_back_and_theirs_share_is_written_once() {
        for (wrote, found, now, taken_back) in [
            // Theirs is a part of the text put back: after it, before it, at its place.
            ("一丒专且四", "一二三四", "一丒专且三四", "一二三四"),
            ("buy X", "buy red wine", "buy redX", "buy red wine"),
            ("buy ", "buy red wine", "buy red", "buy red wine"),
            // Theirs goes on where the text put back ends, or ends where it starts.
            ("buy X", "buy eggs", "buy Xeggs today", "buy eggs today"),
            ("X today", "eggs today", "my eggsX today", "my eggs today"),
            ("buy", "buy eggs", "buy eggs today", "buy eggs today"),
            ("today", "eggs today", "my eggs today", "my eggs today"),
            // Shared either way round: the longer share in bytes, not in chars.
            ("z", "abq中z", "中!abz", "abq中!abz"),
            // Theirs took the place of a text of its own, which stays gone.
            ("buy Xtwo", "buy redtwo", "buy Xred", "buy red"),
            ("twoX", "twored", "redX", "red"),
            // They erased the text beside it.
            ("buy Xtwo", "buy redtwo", "buy X", "buy red"),
            // Nothing shared: both are kept, as `rebase_edit` keeps them.
            (
                "milk",
                "bread, milk",
                "milk and eggs",
                "bread, milk and eggs",
            ),
            ("buy X", "buy red", "buy X wine", "buy red wine"),
            ("X wine", "red wine", "dark X wine", "dark red wine"),
            ("buy", "buy milk", "buy and eat", "buy and eat milk"),
            // Shared, but not where they touch.
            ("X or tea", "tea or tea", "X or tea, tea", "tea or tea, tea"),
        ] {
            assert_eq!(
                take_edit_back(wrote, found, now).as_deref(),
                Some(taken_back),
                "{found} -> {wrote}, then {now}"
            );
        }
        assert_eq!(take_edit_back("a X c", "a b c", "a Y c"), None);
    }

    /// The other device changed the text on both sides of the text taken back:
    /// each change is kept, where one splice of the whole text would hold both
    /// and the text between them.
    #[test]
    fn their_changes_on_both_sides_of_the_text_taken_back_are_kept() {
        for (wrote, found, now, taken_back) in [
            // Typed, then taken back; erased, then put back.
            (
                "milk bread eggs",
                "milk eggs",
                "buy milk bread eggs today",
                "buy milk eggs today",
            ),
            (
                "milk eggs",
                "milk bread eggs",
                "buy milk eggs today",
                "buy milk bread eggs today",
            ),
            // Theirs touches it on both sides.
            ("Xa", "a", "PXQa", "PQa"),
            ("buy X", "buy red", "buy dry X wine", "buy dry red wine"),
            // They erased on both sides of the text put back, or wrote there.
            ("abcd", "abXcd", "ad", "aXd"),
            ("abcd", "abXcd", "aPbcQd", "aPbXcQd"),
            // The text taken back is there twice: it is where the text around it stayed.
            ("a X b", "a b", "X a X b X", "X a b X"),
            // Theirs and the text put back share text on one side.
            ("buy X", "buy red wine", "dry redX!", "dry red wine!"),
            // They took the same text out.
            ("buy X", "buy ", "buy ", "buy "),
            // Of two places that hold it, the one with more left before it, or after it.
            ("buy X", "buy", "go buy X or X!", "go buy or X!"),
            ("X buy", "buy", "!X buy X it", "!buy X it"),
            // One text of theirs is not cut in two by the text put back.
            ("to go", "to e go", "ee", "ee "),
            // Theirs is part of the text put back, before it or after it.
            ("X", "one two three", "two X", "one two three"),
            ("X", "one two three", "X two", "one two three"),
        ] {
            assert_eq!(
                take_edit_back(wrote, found, now).as_deref(),
                Some(taken_back),
                "{found} -> {wrote}, then {now}"
            );
        }
        // They changed the text taken back itself.
        assert_eq!(take_edit_back("one two", "one", "an one twain!"), None);
        assert_eq!(take_edit_back("aXXb", "ab", ""), None);
    }

    /// Chars that share UTF-8 lead bytes, combine with their neighbour, or
    /// repeat, so prefixes and suffixes meet inside clusters and multi-byte chars.
    fn text() -> impl Strategy<Value = String> {
        let chars = [
            'a', 'b', 'é', 'è', '日', '😀', '😁', '\u{301}', '\u{200D}', 'א',
        ];
        proptest::collection::vec(proptest::sample::select(chars.to_vec()), 0..8)
            .prop_map(|chars| chars.into_iter().collect())
    }

    /// One edit of a text of distinct chars: the range `[start, end)` and its
    /// replacement, drawn from chars the text does not hold, so each edit is
    /// the only splice that makes it.
    fn edit(len: usize, chars: &'static [char]) -> impl Strategy<Value = (usize, usize, String)> {
        (
            0..=len,
            0..=len,
            proptest::collection::vec(proptest::sample::select(chars), 0..3),
        )
            .prop_map(|(a, b, typed)| (a.min(b), a.max(b), typed.into_iter().collect()))
            .prop_filter(
                "an edit changes something",
                |(start, end, typed): &(usize, usize, String)| start < end || !typed.is_empty(),
            )
    }

    /// `rebase_edit` counted in `char`s, as the browser mock counts
    /// (`src/lib/tauri-mock/edit-rebase.ts`).
    fn rebase_by_chars(base: &str, to_text: &str, current: &str) -> Option<String> {
        fn splice(old: &[char], new: &[char]) -> (usize, usize, Vec<char>) {
            let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
            let suffix = old[prefix..]
                .iter()
                .rev()
                .zip(new[prefix..].iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            (
                prefix,
                old.len() - suffix,
                new[prefix..new.len() - suffix].to_vec(),
            )
        }
        if to_text == current {
            return Some(to_text.to_owned());
        }
        let chars = |text: &str| text.chars().collect::<Vec<_>>();
        let (base, current) = (chars(base), chars(current));
        let (start, end, typed) = splice(&base, &chars(to_text));
        let (their_start, their_end, theirs) = splice(&base, &current);
        let (start, end) = if their_end <= start {
            let grown = their_start + theirs.len();
            (start + grown - their_end, end + grown - their_end)
        } else if end <= their_start {
            (start, end)
        } else {
            return None;
        };
        Some(
            current[..start]
                .iter()
                .chain(&typed)
                .chain(&current[end..])
                .collect(),
        )
    }

    /// `base` with one range replaced, the replacement drawn from the chars
    /// `base` is made of, so an edit can extend a prefix or suffix it meets.
    fn edited(base: &str) -> impl Strategy<Value = String> + use<> {
        let base: Vec<char> = base.chars().collect();
        (0..=base.len(), 0..=base.len(), text()).prop_map(move |(a, b, typed)| {
            let (head, tail) = (&base[..a.min(b)], &base[a.max(b)..]);
            head.iter()
                .copied()
                .chain(typed.chars())
                .chain(tail.iter().copied())
                .collect()
        })
    }

    fn apply(base: &[char], (start, end, typed): &(usize, usize, String)) -> String {
        let (head, tail) = (base[..*start].iter(), base[*end..].iter());
        head.copied()
            .chain(typed.chars())
            .chain(tail.copied())
            .collect()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(4096))]

        #[test]
        fn a_base_the_block_still_holds_gives_the_text_sent(base in text(), sent in text()) {
            prop_assert_eq!(rebase_edit(&base, &sent, &base), Some(sent));
        }

        #[test]
        fn an_unchanged_editor_gives_the_current_text(base in text(), current in text()) {
            prop_assert_eq!(rebase_edit(&base, &base, &current), Some(current));
        }

        /// An edit the block already holds (its own commit, landed first) is not made twice.
        #[test]
        fn an_edit_the_block_holds_is_written_once(base in text(), sent in text()) {
            prop_assert_eq!(rebase_edit(&base, &sent, &sent), Some(sent));
        }

        /// Merging mine onto theirs gives what merging theirs onto mine gives,
        /// but for two insertions at one point, whose order says whose came first.
        #[test]
        fn the_merge_is_the_same_from_either_side(base in text(), sent in text(), current in text()) {
            let mine = super::splice(&base, &sent);
            let theirs = super::splice(&base, &current);
            let tie = mine.0 == mine.1 && (theirs.0, theirs.1) == (mine.0, mine.1) && sent != current;
            let (onto_current, onto_sent) =
                (rebase_edit(&base, &sent, &current), rebase_edit(&base, &current, &sent));
            prop_assert_eq!(onto_current.is_some(), onto_sent.is_some());
            if !tie {
                prop_assert_eq!(onto_current, onto_sent);
            }
        }

        /// Byte offsets cut where `char` offsets do: the mock, which counts
        /// code points, writes the same text.
        #[test]
        fn bytes_and_chars_give_the_same_text(
            (base, sent, current) in text().prop_flat_map(|base| {
                let (sent, current) = (edited(&base), edited(&base));
                (Just(base), sent, current)
            })
        ) {
            prop_assert_eq!(
                rebase_edit(&base, &sent, &current),
                rebase_by_chars(&base, &sent, &current)
            );
        }

        /// Two edits of a text of distinct chars: apart, both are in the
        /// result; sharing a char, or one inserting inside the other's range,
        /// nothing is merged.
        #[test]
        fn apart_edits_both_land_and_overlapping_ones_are_refused(
            (base, mine, theirs) in proptest::sample::subsequence(
                vec!['a', 'b', 'c', 'é', 'ñ', '日', '本', '😀', 'א', 'Ω'],
                0..=10,
            )
            .prop_flat_map(|base| {
                let len = base.len();
                (Just(base), edit(len, &['X', '🙂', 'ß']), edit(len, &['P', '🎉', 'ç']))
            })
        ) {
            let (sent, current) = (apply(&base, &mine), apply(&base, &theirs));
            let base_text: String = base.iter().collect();
            let theirs_first = theirs.1 <= mine.0;
            let expected = if sent == current {
                Some(sent.clone())
            } else if theirs_first || mine.1 <= theirs.0 {
                let (first, second) = if theirs_first { (&theirs, &mine) } else { (&mine, &theirs) };
                let chars = |from: usize, to: usize| base[from..to].iter().collect::<String>();
                Some(format!(
                    "{}{}{}{}{}",
                    chars(0, first.0),
                    first.2,
                    chars(first.1, second.0),
                    second.2,
                    chars(second.1, base.len())
                ))
            } else {
                None
            };
            prop_assert_eq!(rebase_edit(&base_text, &sent, &current), expected);
        }

        /// Where the two changes merge, taking the edit back leaves out
        /// nothing: the text put back and theirs are both in the result, and
        /// it is never longer than the two merged.
        #[test]
        fn an_edit_taken_back_keeps_both_texts(
            (wrote, found, now) in text().prop_flat_map(|wrote| {
                let (found, now) = (edited(&wrote), edited(&wrote));
                (Just(wrote), found, now)
            })
        ) {
            if let Some(merged) = rebase_edit(&wrote, &found, &now) {
                let taken = take_edit_back(&wrote, &found, &now);
                prop_assert!(taken.is_some());
                let taken = taken.unwrap_or_default();
                prop_assert!(taken.contains(super::splice(&wrote, &found).2));
                prop_assert!(taken.contains(super::splice(&wrote, &now).2));
                prop_assert!(taken.len() <= merged.len());
            }
        }

        /// An edit of a text of distinct chars, and an edit of the other
        /// device on each side of it: taking the first back gives the text
        /// with the other two alone.
        #[test]
        fn an_edit_between_two_of_theirs_is_taken_back_alone(
            (base, mine, theirs) in proptest::sample::subsequence(
                vec!['a', 'b', 'c', 'é', 'ñ', '日', '本', '😀', 'א', 'Ω'],
                2..=10,
            )
            .prop_flat_map(|base| {
                let len = base.len();
                (1..len, 1..len).prop_flat_map(move |(a, b)| {
                    let (start, end) = (a.min(b), a.max(b));
                    let typed = proptest::collection::vec(
                        proptest::sample::select(&['X', '🙂', 'ß'][..]),
                        0..3,
                    );
                    (
                        Just((start, end)),
                        typed,
                        edit(start - 1, &['P', '🎉']),
                        edit(len - end - 1, &['Q', 'ç']),
                    )
                })
                .prop_filter("mine changes something", |((start, end), typed, ..)| {
                    start < end || !typed.is_empty()
                })
                .prop_map(move |((start, end), typed, first, second)| {
                    let typed: String = typed.into_iter().collect();
                    let second = (second.0 + end + 1, second.1 + end + 1, second.2);
                    (base.clone(), (start, end, typed), [first, second])
                })
            })
        ) {
            // Later edits first, so that the earlier offsets still hold.
            let all = |edits: &[&(usize, usize, String)]| {
                let mut text = base.clone();
                for edit in edits.iter().rev() {
                    text = apply(&text, edit).chars().collect();
                }
                text.into_iter().collect::<String>()
            };
            let [first, second] = &theirs;
            let (found, wrote) = (all(&[]), all(&[&mine]));
            let now = all(&[first, &mine, second]);
            prop_assert_eq!(take_edit_back(&wrote, &found, &now), Some(all(&[first, second])));
            // The undo of an undo: the edit is made again between theirs.
            let theirs = all(&[first, second]);
            prop_assert_eq!(take_edit_back(&found, &wrote, &theirs), Some(now));
        }
    }
}
