# Session 4896 — knip loads the Stryker vitest config

`main` went red on `validate / lint` at `npx knip` (exit 2) with the Dependabot sweep (#7558). knip 6.56's Stryker plugin follows `vitest.configFile` in `stryker.config.mjs` and imports `stryker.vitest.config.mjs`; 6.53 did not. That config threw at import when `STRYKER_MODULE` was unset, and knip never sets it.

The throw is gone and `test.include` is empty without a module. vitest then exits 1 with "No test files found" and Stryker with "No tests were executed", after `stryker.config.mjs` has printed the module names and `npm run mutation`.

Trap: leaving `configFile` undefined without a module also turns knip green, but a bare `stryker run` then falls back to `vitest.config.ts` and runs the whole suite instead of refusing.

Checked: `npx knip` red before (exit 2) and green after; a bare `npx stryker run`, and `vitest --config stryker.vitest.config.mjs` with no module and with an unknown one, all exit 1; `node scripts/run-mutation.mjs classify-word` still runs and kills every mutant. `knip --debug` shows 6.56 analysing every file 6.53 did, plus `stryker.vitest.config.mjs`. No other suite ran: nothing else imports the config.
