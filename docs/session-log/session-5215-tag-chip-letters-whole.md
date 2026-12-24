# Session 5215 — a tag chip on a block's row shows its letters whole

The tail of a "g" or "p" was cut off in the tag chip on a block's row (#7797), at every text size, in block and page mode and in an embed. `CHIP` set `leading-none`, and the name is a cut line (`truncate`), so its box was lower than the font. The chip keeps its height from `h-(--block-chip-height)`; the name has the normal line of `text-block-chip` now, as the PDF source chip's text already had.

The test is in `font-size-scaling.spec.ts`: the font's own height against the box that cuts it, in a real browser, for the editable chip and the one in an embed. On the old code it reads 2 px at each size. `scrollHeight` against `clientHeight` shows the fault at Medium only, as both round.

The same measure over the main views and the settings, at three sizes and on a phone, found no other text cut. The journal's day title and the linked references' names reach past their box by the font's empty margin only: "gypqj ÁÊ" is whole in both.
