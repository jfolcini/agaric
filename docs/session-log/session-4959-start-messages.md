# Session 4959 — What a person sees while Agaric starts slowly, or cannot start

Four things a start could do that the screen did not say. No issue; the evidence is in the PR body.

**A slow start gave up after five seconds.** Tauri opens the window before `setup` has run, and on Android the web view's commands are answered while `setup` is still upgrading the vault. A command that needs the pool is refused with `state not managed for field …`. `refreshAvailableSpaces` asked `list_spaces` 50 times, 100 ms apart, then failed: with no saved space the gate said *Could not load your spaces. Check your connection…*, and with one saved it raised a toast and opened the app on an empty space list. Nothing refreshed that list afterwards but a sync event, an import or a space edit, so a phone with no peer stayed empty until it was restarted.

Now the wait lasts as long as the refusal is that one (`listSpacesOnceBackendStarted`, `src/stores/space.ts`); any other error fails on the first answer, as before. After three seconds `BootGate` says *Getting your notes ready… After an update this can take a few minutes. Keep Agaric open.* The timer is the gate's own state. A failed first load is a hard error whenever no space is loaded: a saved space id alone no longer opens the app, so the empty list is not reachable from boot.

**A failed start on Android showed nothing.** `setup_app` exited the process, and the window went with it. On a phone it now keeps the error as managed state (`BootFailure`) and returns `Ok`, so the window stays up with no vault state. `get_boot_failure` takes only the `AppHandle` and reads it with `try_state`, so it answers before and without any other state. The frontend asks it each time `list_spaces` is refused as not started, and a kept failure ends the wait as a hard error the gate shows. Desktop is unchanged: dialog, then exit. `cfg!(mobile)` is a value, not an attribute, so both arms compile and are tested on the host.

The refusal of a vault too old to upgrade says what a phone can do (`vault_too_old_refusal`, `db/pool.rs`): a paired phone reinstalls and pairs again, a phone never paired must not uninstall or clear storage, because either deletes the notes. Backend error text is English only, as every other one is.

Traps on a phone, none of them checked on a device:

- The process outlives the failed start, and Back at the root sends the task to the background (`useAndroidBackButton`). *Retry* on the gate asks the same process and gets the same answer. A new start needs the process gone: removing Agaric from the recent apps. TROUBLESHOOTING § 8 says so.
- `android-launch-smoke.mjs` failed a build whose start failed because the process died. It no longer dies, so the script now also fails on the `fatal error during application setup` log line.
- Whether the web view keeps answering commands after `setup` returned `Ok` with nothing managed is what the design rests on. The bridge and the desktop binary cannot show it.

**A restore given up at start was only logged.** `restore_pending` returns what it gave up (`RestoreGivenUp { reason, snapshot }`), `init_persistence` hands it to `surface_recovery_status`, and it rides `RecoveryStatus` to `useRecoveryStatus`, which shows one message that stays until dismissed. `HeadlessApp::boot` does the same. A marker that cannot be read at all still reports nothing: it names no snapshot.

`useRecoveryStatus` asked `get_recovery_status` at mount, which a slow start refused, so the degraded-boot and sync-quarantine messages were lost on exactly the starts that take long. It now asks once the gate has opened. `useMdnsStatus`, `useBindExposure`, the deep-link router and `useAppBootRecovery`'s draft flush still ask at mount and were left alone: none of them is one of the four.

**The desktop failure dialog promised a backup.** *Before each update … so your data should be recoverable* was shown for every failure, including a vault refused before any backup and a disk too full to take one. `boot_failure_dialog_body` now lists the copies that are in the data folder (`vault_copy_names`: pre-update backups and daily snapshots, by name), says the folder holds none when it holds none, and says nothing when the folder could not be read.

Red first, on the unchanged code: the 60-call store test (`expected true to be false`: the wait had ended at 5.8 s); the gate still reading *Starting Agaric…* after three seconds; seven Rust assertions on stubs that kept the old behaviour (the dialog body, the restore result, the kept failure, the copies, the recovery status); the gate with no alert for a failed backend; `get_recovery_status` asked while the gate was closed; the launch smoke returning no finding for a failed start that stayed up.

Falsified with `just falsify`, each red on its predicted assertion: the soft-error arm widened back to a saved space id, the phone arm of the refusal inverted, the kept failure ignored, the slow text never chosen, the wait ended on the first refusal, and on the real binary `surface_recovery_status` handed `None` (the new case in `e2e-tauri/snapshot-restore.e2e.ts` then found no toast). A falsified store leaves `BootGate.test.tsx`'s failed-start case polling for ever, which also reddens the test after it; that is the break, not a flake.

Edited assertions, each the old behaviour: the 51-call store test (the give-up), *SOFT: persisted currentSpaceId* (now hard), and the two `boot_failure_dialog_body` call sites (the new parameter).
