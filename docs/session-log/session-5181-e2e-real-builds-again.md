# Session 5181 — `just e2e-real` builds the app again

`just e2e-real` builds the app from inside WebdriverIO, and the build inherited two things from it.

- **The tsx loader** in `NODE_OPTIONS`. The React Compiler preset calls `import.meta.resolve`, which does not work under it, so the build failed before the first spec.
- **`NODE_ENV=test`**, hidden behind the first. Vite then packs development React, whose StrictMode runs every effect twice. The app asked for its tray icon twice at a start, sometimes got two, and `keep-running.e2e.ts` failed with "the icon outlived the switch" in about half of its runs.

The build now gets neither. CI builds the app in a job of its own and had neither problem.

## Reds

`wdio.conf.ts` has no unit test: the command is the test.

- `just falsify wdio.conf.ts "?.replace(/--import \\S*tsx\\S*/, '')" "" -- just e2e-real e2e-tauri/keep-running.e2e.ts`: "define_import_meta_default.resolve is not a function", and no spec runs.
- Without the `NODE_ENV` line the bundle holds React's development warnings (`grep -c 'Each child in a list' dist/assets/react-vendor*.js` prints 1, and 0 with it), and the bus lists two `StatusNotifierItem` names for one process in the runs that fail.
- With both, the command builds and the spec passes, and six more runs of that build pass.
