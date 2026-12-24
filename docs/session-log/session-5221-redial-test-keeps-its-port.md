# Session 5221 — a sync test that let go of its port

`the_resync_round_redials_a_pairing_peer_that_was_not_listening_yet_6451` failed on `main` (f949a38) with *Address already in use*. It took a free port, released it, and bound it again a moment later as the joiner; another test's socket had taken it in between.

- The test keeps the port with a silent socket until the joiner binds it. The first dial still finds nobody answering.
- With a script that keeps taking and releasing loopback ports, the old test failed 12 of 40 with the error of the CI run; the new one passed 40 of 40.
- No other Rust test releases a port and binds it again: the other binds listed by `git grep` keep their socket.
