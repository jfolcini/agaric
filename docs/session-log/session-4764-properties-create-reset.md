# Session 4764 — the property-definition test typed into a form that was about to reset

`properties-system.spec.ts` › "a date and a url definition are offered in a page's Properties with their editors" failed in PR #7381's bridge-specs shard 3 (run 48259447988): the second click on Create timed out on a disabled button.

## Cause

- The test creates two definitions in a loop: fill the key, choose the type, click Create, then straight on to the next key.
- `PropertyDefinitionsList.handleCreate` awaits `createPropertyDef` and only then resets the form (`setNewKey('')`, `setNewType('text')`). On a slow bridge the reset lands after the second fill and choose, wiping them, so Create stays disabled on the empty key.
- A user does not type into the form while its create is in flight, so this is the test, not the product.

## Fix

After each Create, the test waits for the key field to read empty before the next fill.

## Red to green

Repro, local only: the test wraps `__TAURI_INTERNALS__.invoke` to delay `create_property_def` by 1500 ms. On the bridge, `-g "a date and a url definition" --repeat-each 3 --workers 3`:

- original test: 3 failed, `locator.click` timeout on Create (the CI error)
- with the wait: 3 passed

Then, without the repro: the same test on the bridge, `--repeat-each 10 --workers 4` under `stress-ng --cpu 4`, 10 passed.
