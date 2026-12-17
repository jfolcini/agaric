# Session 4813 — A ratchet on hand-written invoke routers; graph tests migrated

Item 7 of plan #7458.

- `hand-stub-ratchet.test.ts` gains a shrink-only `ROUTER_BACKLOG`: a `vi.mocked(invoke)` (or alias) `.mockImplementation(Once)` whose inline function takes the command is a router. A new unlisted router or a stale entry fails with the fix in the message; an empty walk or a detector that matches nothing fails too. Shown red for an added file, a stale entry and a dead detector. Known gaps: rest-parameter routers and routers passed by reference; nothing evades it on purpose today.
- Migrated the four routing files in `src/components/graph/__tests__/` (72 routers) to `mockInvokeCommands`; the backlog holds 119 files. No assertion changed. Typed fixtures surfaced one stub resolving a paginated envelope that `list_all_pages_in_space` never returns; it now resolves `PageHeading[]`.
- `GraphView.tsx` drops `?? []` on `listAllTagsInSpace`: only the tests' catch-all `null` ever fed it.
- Ran the ratchet and the graph tests (183 passed), typecheck, lint, and the mock-lane specs that touch the graph view (12 passed). The three bridge-lane graph specs are left to CI.
