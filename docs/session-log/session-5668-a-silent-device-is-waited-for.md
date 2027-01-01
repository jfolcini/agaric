# Session 5668 — a paired device that stops answering is waited for

#8281: each time a phone left the Wi-Fi, the computer showed *Last sync failed*, *Error* and *Failed* for two minutes before it said that it waited. `dial_timeout_report` read "pulled from us within two resync intervals" and "announced by mDNS" as proof that the peer was there. Both are also true of a phone that left a moment ago.

Now a silent paired peer is `PeerAway` from the first unanswered dial on, and a failure only when a sign of it outlasts its silence (`silent_but_there`): an announcement that still stands more than a `RESYNC_TICK` into it, or pulls that go on for more than two resync intervals into it. So a device behind a firewall or a tunnel turns red after about one minute if it is announced, and after about three if it only pulls.

- `peer_pulled_from_us_recently` has a second reader, the key that keeps a repeated failure quiet (#4120), and its window has to stay wider than a healthy peer's own period. It is unchanged; the new rule asks a second question on top of it.
- One pull into the silence is not enough. A phone opened for a few seconds pulls once, and our own dial may wait out a minute of backoff and find it gone again.
- The start of the silence is kept beside the backoff entry, not in it: a press on Sync drops that entry, and each press would then read a firewalled device as one that left.
- mDNS: `iroh-mdns-address-lookup` reports a peer once and again only when its record changes, and expires it within seconds of the last reply. So the announcement of a phone that left goes quickly, except when this device changes network: the closed endpoint's lookup expires nothing, and its entries stayed for up to five minutes. A rebind empties the map now.
- The device's row says *Waiting for this device*. Only the card above it did so before. The store keeps the moment each device was found away, and the row compares it with the peer's own last sync, so another device's syncs do not clear it.

The review found that the daemon forgot each peer five minutes after its announcement, although the lookup announces once. So a device behind a firewall read as waiting from then on. That sweep and its age check are gone, and the lookup's own expiry ends an entry. What it costs: an expiry that the lookup drops, because its channel was full while the daemon was busy, leaves a departed phone announced, and so *Failed*, until it is back or this device changes network.

Red first, on `main` with the two new expectations: `cargo nextest run -p agaric-sync -E 'test(6523)'` failed with `left: ([(None, None)], 2)`, `right: ([(Some(PeerAway), None), (Some(PeerAway), None)], 0)`, for a peer that pulled just before it fell silent. For the sweep: an announcement an hour old and ten minutes of silence gave `([(Some(PeerAway), None), (Some(PeerAway), None)], 0)` where `([(None, None)], 2)` was wanted.

The real app is covered by an `it` in `e2e-tauri/sync-two-device.e2e.ts`, which freezes the second device and lets the dial run out.
