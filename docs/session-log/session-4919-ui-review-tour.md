# Session 4919 — The UI review tour sees token changes and shoots each thing once

`just ui-review` was meant to show a person every screen and what a change did to them. It missed whole classes of change and showed the same screen many times over. This session fixed the comparison, the seed and the report, and cut the repeats. A second PR adds what the tour never covered: rich content, the other themes, a component gallery, menus and window sizes.

- **The comparison** (`scripts/ui-review.mjs`) called a pixel changed only past 24 levels out of 255. The app's surfaces sit as little as 2 apart, so a design token could move and the report said "same". The bar is now 3, with fewer than 20 pixels over it counting as the same, because two runs of one build differ by a few at the edges of text and of the logo; `--border` moved by 0.05 lightness is reported on every shot, where the old bar reported none. Shots of two sizes are compared top left instead of being called wholly different.
- **Lost shots**: a run with `-- --grep` deleted every other shot. Each scene now clears its own folder, and the base's shots are kept only while they are of the same commit; once it moves, the base is shot whole again. A run where a shot failed exits 1.
- **Sets**: each scene names the profiles and themes it runs in. Dark stays where a theme can break something on its own; settings, menus and states are light only. A menu or dialog on a desktop is cropped to itself. A long view (settings, content) is one tall shot instead of pages of scrolling: the window grows until the view stops scrolling.
- **The two tables** `VIEW_SHOTS` and `SETTINGS_TABS` are typed over the app's own unions, so a new view or tab fails the typecheck until it has a shot. `SettingsTab` moved to `src/types/` for that: the e2e tsconfig has no JSX.
- **The seed** writes a vault with a past by moving Playwright's fixed clock between writes. That needed the mock's `fakeId` to carry the time in its first ten characters as a ULID does: the app reads a page's creation date from there, and every page dated from 1970.
- **The report** has one row per shot with its sets side by side, a search, and an address for each shot.

Traps:

- The mock's `set_due_date`, `set_priority` and `set_scheduled_date` log op types the backend does not have (it logs `set_property`), so History shows the raw name. The seed uses `set_property_batch`, which logs what the backend does. Changing the three handlers means moving their revert and undo arms, left alone.
- Today's page is open when the seed runs, so purging it leaves an empty editor. The seed keeps it.
- After seeding, one `blocks:changed` event makes the app reload names, tag colours and counts. Without it links read "Untitled".
- A phone has no Escape: the tour closes a layer with a tap in the top right corner, the one place no drawer or sheet reaches.
- `vite preview` refuses to start while another preview of the project runs. The script swallowed that message; it now shows.

Independent review: eleven findings on the script, the report and stale docs. Ten are fixed; the pairing QR stays generated, since the point of it is to look like a code. The report was then driven on synthetic shots, one per finding.

Ran: the tour in full three times and filtered twice, `npx vitest run` in full, the mock Playwright lane in full, `npm run typecheck`. Seen red: `SETTINGS_TABS` with a tab removed (`npm run typecheck`), and `fakeId` with its time set to 0 (`npx vitest run src/lib/__tests__/tauri-mock.test.ts`, "has an id that carries when it was created").
