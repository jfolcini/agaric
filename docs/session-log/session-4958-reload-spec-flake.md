# Session 4958 — A reload spec that counted a right second read, and falsify without a shell

Two fixes to test tooling.

## The reload spec

`e2e/reload-keeps-editor.spec.ts`, "keys typed during and after the reload land", failed once on the bridge lane of #7573: two page loads where it expects one. The flake came with #7575 (session 4912).

**Cause**

The spec types " one", scrolls, sends the sync event and types " two". Its set-up takes most of the idle commit's debounce, so " one" could be committed after the event had started the reload and before the first key of " two" re-armed the debounce. Since #7575 an edit takes a load hold, and a snapshot read before the edit is read again. The second read is right, and a person typing loses nothing by it (measured below). The spec's premise that nothing is written during the reload was not kept.

**Fix**

The spec waits until " one" is stored before it sends the event. The next commit can then come only a whole debounce after the last key of " two". The count stays: it still says that one event reloads the page once.

**Not changed**

- The tests that reload under an unsaved key (selection and undo history, "a dirty editor keeps…", "a dirty editor's save keeps…") have the same window, and three of the four tried fail in it when the event is held back to just before the commit. They send the event right after the key, so only a stall of nearly the whole debounce would get them there. Their subject is a key not saved yet, so accepting a second read there would hide a commit in that window. One such red is a real bug, found by the independent review and reproduced here: leaving the block while its idle commit is unanswered overwrites the peer's edit (#7625).
- No other spec counts the loads of a page it reloads.

**Loops, on the bridge**

A temporary sweep held the event back until 600 to 720 ms after the last key of " one", in ten steps, each of the three reloads three times.

- Before the fix: 26 of 90 failed, all on `expect(await pageLoads(page, pageId)).toBe(1)` with 2, all with the event 650 to 690 ms after the key.
- Before the fix, without the count and with the event at 680 to 690 ms: 36 of 36 passed, 34 of them with the second read. Every key, the focus, the scroll position and the stored text were right, so the race loses and doubles nothing for a person typing.
- With the fix: 90 of 90 passed. The wait for the save puts every event after the commit.
- The spec as committed, three workers: the three tests, 20 times each, 60 of 60 passed.
- Before that, the three tests with the CPU slowed 1, 4, 10 and 20 times, twice each: all 24 passed, so the keys of " two" do not reach the commit on a slow runner either.
- The whole file on the bridge: 18 passed.

## `falsify`

Code-scanning alert 303 (`js/indirect-command-line-injection`) named the `bash -c` in `scripts/falsify.mjs`. It hid a real fault: bash turned a mistyped command into exit 127, and `falsify` reported the mutation as caught.

The command now starts without a shell, so one that cannot start exits 2 with the file restored. The form that took one shell line is gone; `-- bash -c '<line>'` replaces it.

- Red before the fix: `node --test scripts/falsify.test.mjs`, "a command that cannot start is an error, not a caught mutation": exit 0 where 2 is expected, after "caught (exit 127)".
- Green after it: all 8 tests, the SIGTERM and SIGHUP ones included.
