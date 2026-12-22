# Session 4973 — What a person sees while Agaric starts slowly, or cannot start

Four things a start could do that the screen did not say. No issue; the evidence is in the PR body.

**A slow start gave up after five seconds.** Tauri opens the window before `setup` has run, and on Android the web view's commands are answered while `setup` is still upgrading the vault. A command that needs the pool is refused with `state not managed for field …`. `refreshAvailableSpaces` asked `list_spaces` 50 times, 100 ms apart, then failed: with no saved space the gate said *Could not load your spaces. Check your connection…*, and with one saved it raised a toast and opened the app on an empty space list. Nothing refreshed that list afterwards but a sync event, an import or a space edit, so a phone with no peer stayed empty until it was restarted.

Now the wait lasts as long as the refusal is that one (`listSpacesOnceBackendStarted`, `src/stores/space.ts`); any other error fails on the first answer, as before. After three seconds `BootGate` says *Getting your notes ready… After an update this can take a few minutes. Keep Agaric open.* The timer belongs to `StartingText`, which is mounted for one start: a retry counts its own three seconds. A failed first load is a hard error whenever no space is loaded: a saved space id alone no longer opens the app, so the empty list is not reachable from boot.

**A failed start on Android showed nothing.** `setup_app` exited the process, and the window went with it. On a phone it now keeps the error as managed state (`BootFailure`) and returns `Ok`, so the window stays up with no vault state. `get_boot_failure` takes only the `AppHandle` and reads it with `try_state`, so it answers before and without any other state. The frontend asks it each time `list_spaces` is refused as not started, and a kept failure ends the wait as a hard error the gate shows. Desktop is unchanged: dialog, then exit. `cfg!(mobile)` is a value, not an attribute, so both arms compile and are tested on the host.

The refusal of a vault too old to upgrade says what a phone can do (`vault_too_old_refusal`, `db/pool.rs`): a paired phone reinstalls and pairs again, a phone never paired must not uninstall or clear storage, because either deletes the notes. Backend error text is English only, as every other one is.

Traps on a phone, none of them checked on a device:

- The process outlives the failed start, and Back at the root sends the task to the background (`useAndroidBackButton`). *Retry* on the gate asks the same process and gets the same answer. A new start needs the process gone: removing Agaric from the recent apps. The kept text ends with that sentence, and TROUBLESHOOTING § 8 says so.
- `android-launch-smoke.mjs` failed a build whose start failed because the process died. It no longer dies, so the script now also fails on the `fatal error during application setup` log line.
- Whether the web view keeps answering commands after `setup` returned `Ok` with nothing managed is what the design rests on. The bridge and the desktop binary cannot show it.

**A restore given up at start was only logged.** `restore_pending` returns what it gave up (`RestoreGivenUp { reason, snapshot }`), `init_persistence` hands it to `surface_recovery_status`, and it rides `RecoveryStatus` to `useRecoveryStatus`, which shows one message that stays until dismissed. `HeadlessApp::boot` does the same. A marker that cannot be read at all still reports nothing: it names no snapshot.

`useRecoveryStatus` asked `get_recovery_status` at mount, which a slow start refused, so the degraded-boot and sync-quarantine messages were lost on exactly the starts that take long. It now asks once the gate has opened. `useMdnsStatus`, `useBindExposure`, the deep-link router and `useAppBootRecovery`'s draft flush still ask at mount and were left alone: none of them is one of the four.

**The desktop failure dialog promised a backup.** *Before each update … so your data should be recoverable* was shown for every failure, including a vault refused before any backup and a disk too full to take one. `boot_failure_dialog_body` now lists the copies that are in the data folder (`vault_copy_names`: pre-update backups and daily snapshots, by name), says the folder holds none when it holds none, and says nothing when the folder could not be read.

Red first, on the unchanged code: the 60-call store test (`expected true to be false`: the wait had ended at 5.8 s); the gate still reading *Starting Agaric…* after three seconds; seven Rust assertions on stubs that kept the old behaviour (the dialog body, the restore result, the kept failure, the copies, the recovery status); the gate with no alert for a failed backend; `get_recovery_status` asked while the gate was closed; the launch smoke returning no finding for a failed start that stayed up.

Falsified with `just falsify`, each red on its predicted assertion: the soft-error arm widened back to a saved space id, the phone arm of the refusal inverted, the kept failure ignored, the slow text never chosen, the wait ended on the first refusal, and on the real binary `surface_recovery_status` handed `None` (the new case in `e2e-tauri/snapshot-restore.e2e.ts` then found no toast). A falsified store leaves `BootGate.test.tsx`'s failed-start case polling for ever, which also reddens the test after it; that is the break, not a flake.

Edited assertions, each the old behaviour: the 51-call store test (the give-up), *SOFT: persisted currentSpaceId* (now hard), and the two `boot_failure_dialog_body` call sites (the new parameter).

The independent review (review-branch, a separate session) re-ran every red and found no correctness defect. Its six findings:

- The slow text was never cleared, so a retry after a start that had run past three seconds opened on it. Fixed: the timer moved into `StartingText`, and the retry test covers both a quick and a slow failed start.
- Three comments still called a hard failure "no prior snapshot" (`i18n/common.ts`, `stores/boot.ts`, `boot.test.ts`). Fixed.
- No mutation counts in the log. They are below.
- The error screen was `h-screen` and centred with no scroll: on a 360x640 phone with *Show details* open its top was above the viewport, out of reach. The long phone text is what makes that likely. Fixed with `ScrollArea`; `e2e/boot-gate.spec.ts` now runs the phone case at 360x640 and brings the heading into view with the details open (red before: `toBeInViewport` failed).
- Nothing on screen said *Retry* cannot work on a phone. Fixed: the kept failure ends with *Retry will show this again. To start Agaric again, remove it from the recent apps and open it.*, and the gate's text keeps line breaks.
- On macOS and Windows the failure dialog does not hide the main window, as the Linux one does, so the window behind it plausibly reads *Getting your notes ready… Keep Agaric open* three seconds in, where it read *Starting Agaric…* before. Not changed and not checked: no such host here. It is in the PR body as unchecked.

Mutants, frontend (`node scripts/run-mutation.mjs` with a temporary registry entry per file, since none of the three is in `stryker.modules.mjs`; the entries are not committed): `stores/space.ts` 161 mutants, `BootGate.tsx` 67, `useRecoveryStatus.ts` 101. The first run left five survivors on changed lines: the error's `cause`, the gate timer's guard, cleanup and dependency list, the restore toast's null guard and its id. Each got an assertion; after the rework of the gate one more, a leaked timer, got `vi.getTimerCount()`. The last runs leave one on a changed line, the constant-for-empty dependency list of `StartingText`, which is equivalent and is in `mutation-accepted.tsv` beside the same case in `use-block-swipe-actions.ts`. Survivors on lines this PR did not change were left.
