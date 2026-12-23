# Session 5023 — one heading for a part of a view

PR 4 of the design-system sweep (#7602): the title of a part of a view, a dialog or a settings panel is a `SectionHeading`.

- `src/components/ui/section-heading.tsx`: `size="section"` (16 px) or `"sub"` (14 px), both semibold. `level` sets the place in the outline. The count is the existing `SectionCount`, and the action sits beside the heading, so it is not part of its name.
- The headings of search help, a tag's page (*Notes*, *Properties*), the Settings panels, pairing, the query board's columns, the new page dialog, the history legend, and the crash screens use it. Most were medium weight and are semibold now; the crash screens' were 18 px.
- *Paired devices (2)* is *Paired devices 2*, as every other count in the app, and *Sync all* sits at the end of its row.
- Left as they are: the headers of lists (`listHeaderVariants`, `SectionGroupHeader`, and the small muted labels that look like them), the titles of the side pane and of a Settings section, which are titles of a view, and the tag page's *Blocks* and *Pages*, whose file another change is editing.

Shown red on the old code: two tests of the query board and two of *Paired devices*, on the heading's name with its count. The reviewer found the board's spec on the real backend still expecting the names without counts; a mock run skips it.

Met on the way: `page-undo-message.test.tsx` failed 5 runs of 18 on a busy machine, on main too. Sonner draws a message on a timer and takes one away on an animation frame; two undos in a row could take away the first before it was drawn, and it stayed. A step in that test now ends once its message is drawn: 24 runs of 24 pass under the same load.
