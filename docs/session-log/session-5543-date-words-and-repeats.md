# Session 5543 — One reading of the date words, and a repeat you can click and type

Asked: issue #8049, the first half of its second heading (dates, repeats, priority).

## What changed

- **`next friday` is the Friday of the next week**, by the *Week starts on* setting, wherever a date is typed. It was the first Friday after today, which on a Thursday is tomorrow. `fri` and `this friday` stay the coming one.
- **More words are read**: `next fri`, `in a week`, `dec 1st`, `1st dec`, `sept 3` everywhere; `tmr`, `tmrw` and `a week` in a date field; `no date` or `none` in a field that offers *Clear*.
- **`due:tomorrow`, `due:fri`, `due:next-friday` work in the search box and in queries**, a `-` for each space, read on the day the search runs. A date that cannot be read no longer shows `InvalidDateFilter:` before its reason.
- **The repeat chip is a button**: it opens the block's properties on the rule, in block mode and page mode. Where nothing can be changed it is plain text. It was an `<output>`, and an empty list a named region, so a screen reader announced both for nothing.
- **A repeat is taken in words**: *every 2 weeks*, or what the chip says in the app's language, in the properties and on a `repeat::` line. Every count of one reads as *daily*, *weekly*, *monthly*, *yearly*. A refused rule is not sent again each time the field is left.
- **A date kept as text says how to write it**, with the day its words meant when they name one.
- The *Block properties* text no longer names the state and the priority, which are not in it.

## Already gone

- Effort as a free text field (#8071), and the keyboard over the date editor on a phone (#8074).

## Left as it is

- No `weekend` and no numbers in words (`two weeks`): the issue says to leave them out.
- After a comparison the search box takes `YYYY-MM-DD` only.

## Checks

- Each new test was red with its part of the change taken out. The two browser tests ran ten times each on the real commands.
- The review found that *Edit query* opened `due:tomorrow` in the form and saved it as that day's date. The form now leaves such a word to the text, as it does `due:today`.
