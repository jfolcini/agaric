# Session 5619 — the store texts for 1.2.0

`packaging/msstore/listing.md` says what is new in 1.2.0, in English, German, French and Spanish, checked line by line against the merged pull requests (#8063 to #8194). It is written for Windows: what only a phone or a Mac shows is left out, and stands in the GitHub release notes.

- 1.1.1, 1.1.2 and 1.2.0 have the same sync format, so the note on updating still names 1.1.0 and older as the versions that do not sync with this one.
- The line on dates such as "next friday" is in English only: the date field reads English words in every language.
- The Store takes 1,500 characters. The translations run longer than English, so they are cut closer.

Ran: `node --test scripts/msstore-listing.test.mjs`.
