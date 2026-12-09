# Session 4712 — error surfaces take the error, not its message

Issue #7341, Tier 3 item "Errors shown to the user". The rule "errors shown to the user go through `formatErrorForDisplay`, never the raw `message`" kept being missed, so the type now refuses a raw message instead of the prose asking for it.

## Design

- `t()` returns a branded `UiCopy` (`src/lib/i18n/index.ts`), through i18next's `CustomTypeOptions` (`resources` typed `Record<string, UiCopy>`, `keySeparator: false` to match the runtime). No call site of `t()` changed.
- `ErrorOrCopy<E>` (`src/lib/error-display.ts`) accepts `UiCopy` or any non-string value, and turns a plain `string` or `number` into a type error. `notify.error`, `notify.retry`, `ListErrorState` and `formatErrorForDisplay` take it; `formatErrorForDisplay` returns `UiCopy`, the one place a backend message becomes copy.
- The deliberate-copy path is `t()` itself; a raw string needs an explicit `as UiCopy`, which reads as what it is.
- `ListErrorState`'s `message` prop became `error`. Error states that feed inline banners are typed `UiCopy | null`, so tsc found each raw message that reached them.
- The types cannot see an error interpolated into copy (`t('…', { message: String(err) })`); those were found by grep.
- The root AGENTS.md bullet is deleted, per the maintainer's ruling that a rule code enforces keeps no prose, not even a pointer.

## What the migration fixed

- An IPC `AppError` read "[object Object]": TagList's rename toast, PairingDialog's start and unpair banners, the page-create error.
- The bridge's `Validation error: ` prefix and untranslated internal errors reached the import reports through `importErrorReason`, now deleted for `formatErrorForDisplay`.
- The query banners (`useQueryExecution`, `useAdvancedQuery`) showed only the generic copy for any IPC refusal; a validation refusal now says why, translated by its code when it has one. The updater's install toast names the plugin's reason, which arrives as a bare string.
- Hard-coded English became keys: `pdfViewer.initFailed`, `pdfViewer.loadFailed`, `status.loadFailed`, `help.updateInstallFailedReason`; the sync state's "Sync failed" uses `device.syncFailed`. A non-`Error` install failure no longer reads "Update install failed: Update install failed".
- `takenNameReason` moved to `error-display.ts` to avoid an import cycle.
- Left alone on purpose: the search regex alert (a coded error whose backend reason is the point), local parser messages in `query-text.ts`, sync event payload messages, and `notify.success` / `warning` / `info`, which take copy built by joining translated parts.

## Tests

- vitest: `notify.test.ts` and `ListViewState.test.tsx` pin a coded error translated by its code, a bridge-shaped uncoded error shown without its prefix, and `@ts-expect-error` on a raw message (an unused directive fails `tsc`). Rejection tests added for TagList, PairingDialog, usePageCreation, useUpdateCheck, useQueryExecution and useAdvancedQuery; BibliographySection's fixture now carries the bridge's prefix.
- Updated assertions that pinned the old text: `Failed to create page: Error: X` became `Failed to create page: X` in usePageCreation, PageBrowser.crud, NewPageDialog and App tests.
- e2e: `import-formats.spec.ts` (bridge, `@real-only`) gained a refused CSL-JSON file whose toast must name the reason without the prefix. It passes with `just e2e-bridge`'s binary and, with the old raw-message code, fails reading `Failed to import refs.json: Validation error: CSL-JSON must be an array of entry objects`.
- An independent reviewer session found nothing blocking; its notes on the query banners, the updater's string reason and a vacuous type-test assertion were applied.
- Each new test was shown red by reverting the code it covers; `vitest related` over the changed files ran 1193 files, `npm run typecheck`, `npm run lint`, `oxfmt --check` and `knip` are clean.
