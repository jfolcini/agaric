# Session 5282 — a crash while the app ends

`keep-running.e2e.ts`, "closing ends the process at once while a page that is loading does not listen yet", failed once with "the app is still running" (run 51678422947, attempt 1). The page was not what it waited for: the app log shows the close taken and the exit's last line 4 ms later. The process then took another 15.3 s to go. An earlier case of the same run took 15.6 s and passed, because it waits 60 s.

**The app crashed as it ended.** On X11, `tao` starts a thread that waits for raw key events, and leaves it running. `exit` runs the C libraries' destructors, and `libX11`'s clears a lock that this thread takes at the next key. Releasing the Alt+F4 that closed the window is such a key. Everything typed is saved by then, so a user loses nothing, but the desktop may report that Agaric crashed. The 15 s fit a crash handler that reads a core dump of several GB. The run's artifact holds no dump, so that last step is inferred.

On Linux every exit now ends the process before those destructors, with its status kept (`skip_library_teardown`). `tao` offers no way to stop the thread there, and has no newer release.

The first version covered only the exits that reach `RunEvent::Exit`. The review found that a key closing "Agaric failed to start" crashed the same way, and that the unit test passed when its child ran no test.

Shown red on the real binary, with the exit held for 300 ms after the lock is cleared and one key released or pressed in that time:

- Closing the app: a segmentation fault in 30 of 30 runs before, none of 30 after.
- Closing the boot failure dialog with Escape: 10 of 10 before, none of 10 after, and the status stays 1.
- With a crash handler that reads the dump, the crashed process stayed for 17 s.

Without holding the exit, looping the spec gave one core dump, with the same thread in `XextFindDisplay` on a null mutex. `exit_keeps_its_status_and_does_not_reach_a_destructor_that_crashes` ends with SIGABRT when the handler is not registered, and with status 0 for 7 when the handler drops the status.
