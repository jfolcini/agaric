# Session 5332 — A page's node says which space it is in

Second step of one Loro document (#7901), still with a document per space. Nothing reads the new entries yet.

A top-level block's node now holds an entry per device that put it in a space: the space and the time. The later time wins (`LoroEngine::placed`), and a block below takes the answer of its outermost block, so a page put inside another one follows it. One shared key would not do: Loro keeps the write with the higher counter, so a busy device's earlier move would beat a quiet device's later one (#7586, `of_two_moves_the_later_wins_whoever_wrote_more_7901`).

A page that comes out from under another one keeps the space it was shown in, with the time it inherited, so that a move of that page itself on another device still wins when it is later (`LoroEngine::keep_space`).

`ENGINE_FORMAT_VERSION` is 11, and migration 0145 does nothing but turn an older build away, as every bump needs.

The everyday histories now also ask, at the end, that every top-level node names the space whose document holds it. It held in every history with and without moves, which is what lets the next step read the entry instead of the document.
