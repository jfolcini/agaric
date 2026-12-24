# Session 5223 — Three small faults

Refs #7792: two from its last comment's list, one found while the docs were compared with the code.

- **The journal template's dated and repeating tasks showed in the day lists.** #7803 hid its undated ones in the frontend; the SQL behind the day lists knew only the `template` property. `agenda_cache`, `projected_agenda_cache` (its two rebuilds and the one-block refresh) and the three reads in `commands/agenda.rs` leave out pages with either property now, and setting or removing `journal-template` rebuilds both caches, as `template` does. `Derivation::Agenda` is at version 2, so a vault that already has a journal template rebuilds `agenda_cache` once at boot; `projected_agenda_cache` is rebuilt at every boot.
- Marking the page as a template instead was not taken: it would put the page in the Templates view and the `/template` picker, take it out of the graph and the tag counts, need a second write for existing vaults, and leave *Remove journal template* unable to tell whose mark it was.
- **Queries** leave out the journal template's tasks and nothing else of it: its page and its notes stay findable, where a template page's do not. A query that names `journal-template` sees the tasks.
- Several pages can be set as the journal template (the page menu does not unset the last one). `loadTemplatePageIds` named the first; it names them all, as the SQL does.
- **A `.webm` with sound alone attaches.** Browsers label every `.webm` `video/webm`, so a voice note saved from the app was refused by drop, paste and `/attach`. `extractFileInfo` reads the codec names in the first 64 KB, where the track list is, and calls a file with an `A_…` codec and no `V_…` one `audio/webm`. A real video is refused as before, H.264 (`V_MPEG4/ISO/AVC`, which Chromium records) included; the pattern names codecs rather than any `V_…`, which compressed sound can hold by chance. A file that cannot be read counts as a video, so it is refused with a message and the rest of the drop goes on. The imports and `attach_file` still go by the extension and are unchanged.
- **Save in the PDF reader follows the comment being typed.** pdf.js reports an annotation only once its field is left, so the reader listens to `input` in the comment's field. Pressing *Save* leaves the field, which commits the comment before the click arrives.

Left as they are: the graph, the tag counts and the properties a tag offers look at `template` alone, since they are not lists of tasks. Reminders leave out neither kind of template.

**Reds**, each with its fix taken out:

- Bridge: `agenda-projected-repeat.spec.ts` ("Water the beds" found on tomorrow), `pdf-highlight-blocks-6629.spec.ts` (*Save* disabled after "No" is typed).
- Mock: `voice-note-record.spec.ts`, run before the fix: the picked `.webm` never attached.
- Unit: `file-utils`, `template-utils`, `useSlashCommandProperty`, `PdfViewerDialog`; `cache::agenda`, `cache::tests`, `query::tests`, `dispatch`, `derivations`, `agenda_cmd_tests`, and the two agenda fixtures of `reconciliation_oracle`.

Edited assertions: the `extractFileInfo` tests await it, since it reads the file; `loadTemplatePageIds` expects two journal templates; the golden hash of `Derivation::Agenda`.

Ran: the related vitest suites, the agenda, template, query, derivation, dispatch, oracle and conformance nextest suites, the bindings test, clippy, the bridge specs that touch templates, the agenda or the PDF reader, the mock voice-note and PDF specs, and `bench-slo` on the branch. The full lanes are CI's.
