# Session 5139 — Search words that fit in no block have their own reason

#7619. A view with only search words that no query block can hold (`[[Page]]`, `state:TODO` as words) had *Copy as query block* off with "Search words and these conditions do not fit in one block", though it has no conditions. It now says "These search words do not fit in a block", in all five languages. The maintainer chose the text.

`viewQueryBlock` returns which of the two reasons holds instead of `null`. The row's test, over the old text, was red on the description a screen reader hears. Mutants on the choice and on the description are killed.
