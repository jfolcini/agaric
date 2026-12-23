# Session 5141 — Tag filters match any part, and three answers the app did not give

Four decisions of the maintainer, in one PR because each is small.

**Tag filters (#7492).** `TagSearchList`, which the Pages, Search, Agenda, Graph, Backlinks and query builder filters share, reads the space's tags once through `list_all_tags_in_space` and matches them with `match-sorter`'s `CONTAINS` on the folded name, as the `#` picker's list is read. Its default `MATCHES` rank would also find letters that stand apart, which the decision did not ask for. 5,000 tags match in about 20 ms, so no new IPC. The list shows 50 and says when there are more.

- Red on `main`'s component, on the real backend: `just e2e-bridge e2e/search-filters.spec.ts`, *the tag picker finds any part of a name* finds one option where two are expected.

**Deleting a space (#7696).** `SpaceDeleteButton` counts the saved views (`loadSavedViews`) beside the Trash before it asks. With both, the views come first and the Trash's own text follows, so each count keeps its plural.

- Red on `main`'s component: `just e2e-bridge e2e/spaces-management.spec.ts`, *deleting a space that holds only saved views* reads "It's empty."

**The welcome (#7665).** `CLOSE_ALL_OVERLAYS_EVENT` closes it for now and leaves the onboarding flag. Its two senders are an Android icon shortcut and the `closeOverlays` key. Escape, that key's default, is Radix's first and still dismisses for good; a rebound key closes it for that start only.

- Red with `main`'s listener: `npx playwright test e2e/android-phone.spec.ts -g welcome`, the second start has no welcome.
- Not changed: a shortcut that *starts* the app sends the event before the lazy welcome listens, so the welcome shows as well: under Quick Capture for *New note*, on top of the search sheet for *Search*, alone for *Today*.

**Sync now (#7629).** The premise held in part. A device with a stored address is dialled, and its dial times out after ten seconds as `peer_away`, which said nothing to a press. A device with no address is dialled by nobody, so the press waited out its minute. Now the daemon's round answers the second kind `not_found` on the press's own channel once it has waited as long as a dial takes; until then the channel stays, so a device that announces itself meanwhile is dialled and reports its session there. For the first kind `ChannelEventSink` puts `not_found` in place of `error` on the channel. So every press, the sidebar's and the device row's, hears one state and says *Pixel 8 was not found on this network*. `not_found` is a state string of the existing progress update, not a new message.

- Red without the answer: `cargo nextest run -p agaric-sync -E 'test(has_no_address)'` times out on *both presses answered*.
- The wait has a unit test on paused time, `answer_if_not_found_gives_every_press_a_dials_time`: a peer that turns up late still finds the channel, and a second press gets a full wait. Without it, removing the sleep or taking any channel whatever its age survived.
- The device row's *Sync now* and *Sync all* do not wait for their sessions, so they have no wait to end; they show the same toast, and the card reads *Waiting for Pixel 8*.
- The search box's own `tag:#` completion still asks by prefix; the decision names the filters' list.
