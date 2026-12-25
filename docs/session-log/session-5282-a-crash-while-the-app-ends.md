# Session 5282 — a crash while the app ends

`keep-running.e2e.ts`, "closing ends the process at once while a page that is loading does not listen yet", failed once with "the app is still running" (run 51678422947, attempt 1). The page was not what it waited for: the app log shows the close taken and the exit's last line 4 ms later. The process then took another 15.3 s to go. An earlier case of the same run took 15.6 s and passed, because it waits 60 s.

**The app crashed as it ended.** On X11, `tao` starts a thread that waits for raw key events, and leaves it running. `exit` runs the C libraries' destructors, and `libX11`'s clears a lock that this thread takes at the next key. Releasing the Alt+F4 that closed the window is such a key. Everything typed is saved by then, so a user loses nothing, but the desktop may report that Agaric crashed. On the runner, reading the core dump of several GB keeps the process there.

On Linux the app now ends without those destructors (`skip_library_teardown`), which covers quitting and a restart alike. `tao` offers no way to stop the thread there, and has no newer release.

Shown red:

- The real binary, with the exit held for 300 ms after the lock is cleared and one key pressed in that time: a segmentation fault in 30 of 30 runs before, none of 30 after. With a crash handler that reads the dump, the crashed process stayed for 17 s.
- Without holding the exit, looping the spec gave one core dump, with the same thread in `XextFindDisplay` on a null mutex.
- `exit_does_not_reach_a_destructor_that_crashes` ends with SIGABRT when the handler is not registered.
