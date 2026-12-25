<!-- markdownlint-disable MD060 -->
# Sync

Agaric syncs across your own devices over local WiFi.
**No cloud, no accounts, and no third-party servers unless you turn on the internet fallback** (below).
Edits from different devices merge automatically, so there is no conflict dialog.

## What you can do

- **Pair a new device** by QR code (scanned with the new device's camera), a copied pairing code, or a typed 4-word passphrase; see [Pairing flow](#pairing-flow).
- **See your paired devices** in Settings › Sync & devices.
- **Sync now** with the sidebar's Sync button.
  A press syncs at once, even with a device that is waiting to be retried after a failure.
  If the other device is already syncing with this one, the press says *Already syncing with Pixel 8* instead of waiting.
  If the other device is off, asleep or on another network, the press, here or on the device's row in Settings, says after about ten seconds that *Pixel 8 was not found on this network*; the two sync by themselves once it is back.
- **Cancel a running sync** with *Cancel sync* on the device's row while it syncs.
  It stops every sync running on this device, not only that row's, and is not reported as a failure; changes already being applied finish first.
- **Rename, sync, set an address for, or unpair** each paired device from its row; see [Per-peer settings](#per-peer-settings).
- **Turn on the internet fallback** (Settings › Sync & devices, *Local network, with an internet fallback*; off by default) to sync devices on different networks, such as a phone on mobile data and a computer at home, or behind a VPN that breaks local connections.
  Turn it on on **both** devices; it takes effect the next time Agaric starts.
  When the direct path fails, sync goes through a connection server on the internet run by n0, the makers of iroh; the local network is still used whenever it works.
  The server forwards encrypted traffic it cannot read, but sees which of your devices talk, from which addresses, when, and how much.
  With it on, devices that have synced once find each other again on any network, and a first pair works across networks by QR code or pairing code (not by typed passphrase).
  If a scanned device does not answer while the fallback is off, the pairing dialog offers to turn it on.
  Both apps must be open: Android syncs only in the foreground.

## Pairing flow

1. On the **first device**: Settings › Sync & devices › *Pair new device*.
   The *Pair device* dialog opens with a QR code and a 4-word passphrase.
   The code expires after 5 minutes; *Retry* makes a new one.
2. On the **second device**: same path, then *Have a code from the other device?*.
   Choose *Scan QR code* (camera) or *Type passphrase* (4 word boxes).
   With no camera (a second desktop, say), press *Copy pairing code* on the first device and paste it into the first word box on the second; it works like a scan.
   The code contains the passphrase, so carry it privately.
3. Press *Pair*; once the other device confirms, both show *Device paired successfully* and remember each other.
   Pairing again with a device that is already listed says the same.
   If that device runs an older version, the device that enters the code may instead report no response, although the two stay paired.
   A listed device on an older version that has not connected yet can be taken for the one you are pairing, if it syncs while the dialog is open.
4. The first sync starts at once and brings over the whole vault; later syncs send only what changed.

While the pairing dialog is open the screen stays on, since Android cuts a sleeping app off the network.
If the camera fails (no permission, no camera), the scanner says why and offers *Retry camera*; *Type passphrase* stays available.
If the other device does not answer, the dialog says which address it is trying and suggests pairing the other way round (show the code on this device instead).
A wrong passphrase is reported as such.

Pressing Sync before any device is paired opens a *No devices paired* dialog whose *Pair a device* opens the pairing dialog.
The welcome dialog's *Connect my other device* (*Connect to my computer* on a phone) opens the same settings section.

## What the user sees

- **Sidebar Sync row** (footer, above Settings), with the sync state in words beside its label; in the desktop icon rail it folds to an icon and the state moves to the tooltip.
  On a phone the drawer button carries a coloured dot once a device is paired:
  - *Last synced 5m ago*, green dot: idle.
  - *Syncing...*, spinning glyph, amber dot: syncing now.
  - *Failed* in red, with an alert glyph and the error in the tooltip, red dot: last attempt failed.
    A toast says so only when you pressed Sync.
  - *Waiting for Pixel 8, last synced 2h ago*, grey dot: the other device is away (off, asleep or on another network).
    This is not a failure.
    For a few minutes after a device leaves, it may still show as *Failed*.
  - *No devices paired*: nothing to sync with yet.
  - *Offline*, strikethrough WiFi, grey dot: offline.
- **"Last synced N ago"** survives a restart: it is the last sync stored with the paired devices, not *Never synced*.
- **Settings › Sync & devices**, at the top once a device is paired: the overall sync state, the last successful sync, and the number of devices.
  To retry, use a device's *Sync now* (or *Sync all*, shown with two or more devices).
- **Warnings in Sync & devices**: one when automatic discovery is unavailable (pair by QR code instead), and one when sync listens on a public internet address.
  A public address is expected on some home routers; on a server, block inbound UDP or turn sync off.
  *Got it* hides that warning until the address changes.
- **Different versions of Agaric** do not sync.
  Both devices say which one to update, in the Sync & devices card, on the Sync button, and in a toast when you press Sync: *Pixel 8 runs an older version of Agaric.
  Update Agaric on Pixel 8, then sync again.*
  On Android the toast links the releases page when the phone is the one to update.
- **Per-peer progress** in the device's row during a sync this device started: messages sent and received, then attachment files and bytes with a progress bar.
- **Undo survives a sync**: `Ctrl+Z` still takes back your own last change.
  What another device typed elsewhere in the same block meanwhile stays, on a redo too; where it wrote over your change, the undo brings back the text from before both.
- **Background sync is quiet**.
  Changes from another device land in the open page with no toast.
  A press on Sync is answered: *Sync complete* once every device synced, or why it failed.
  *Sync now* and *Sync all* in Settings answer in the status card at the top of Sync & devices instead, except that a toast names a device that was not found or, on *Sync now*, that is already syncing.
- **A space whose changes are held back** is named in a warning in Sync & devices and in Settings › App health: *Changes in the space Work are not reaching your other devices…*.
  Other spaces keep syncing, and Agaric repairs it at the next sync when it can.
  If the warning stays, restart Agaric.
- **Sync changes that could not be applied**, first in Settings › Sync & devices when there are any: each row names the space, when the change arrived, its size, and why it would not merge.
  *Retry* tries it again the next time Agaric starts (its toast offers *Restart now*); one that still fails comes back with the new reason.
  A listed change whose content has since reached this device another way is applied and leaves the list by itself the next time Agaric starts.
  A toast at startup says when changes were newly moved to this list, and its *Review* opens it.

## How sync runs

- **Discovery**: devices find each other on the local network automatically.
  On Android this, and sync, happen only while Agaric is open on screen.
- **When it syncs**: about two seconds after you stop typing, every minute or so in the background, and at once when the network comes back.
  On a computer that goes on while the window is hidden or minimised; on Android the round every minute stops while the app is in the background.
  A device that keeps failing is retried less and less often until a sync succeeds or you press Sync.
- **Network changes**: moving to another network, or a connection that drops and comes back, is picked up without a restart within about half a minute.
- **Encrypted**: everything travels encrypted over UDP between your devices.
- **Attachments** reach the other device with their bytes, checked against the hash they were added with; bytes a device already holds are not sent again.
  A file refused because its bytes were damaged is not asked for again until you press Sync, restart Agaric, or another device offers it.
- **Blocks you added under a page another device purged** are kept.
  If another device deletes a page and empties its Trash while this one, out of contact, adds blocks under it, the next sync puts your new blocks in the Trash under a page with the old title.
  A toast says *Another device deleted or moved “Trip notes”…* with *Open Trash*; restoring the page brings the blocks back.
  A block the other device already had is kept the same way when you edited its text or gave it a tag or an attachment in that time; a page you renamed is kept as itself, without the blocks you did not touch.
  When two devices each keep the same block, it has what both wrote.
  Kept blocks sit directly under that page: a block between them that you did not touch is not kept.
  What the other device had received before it deleted the page goes with the page.
  A tag or an attachment you only took off does not keep the block, and what a third device wrote is kept by that device.
  A sync that is cut off after the purge arrived leaves the page on screen until the next sync completes. What you write on it in that time is kept the same way: blocks you add, and blocks you edit, tag or attach a file to, go to the Trash under a page with the old title (a page you renamed is kept as itself), and a block you moved onto it goes back where it was.
- **A page another device moved to another space** takes with it what you did on it here before the two synced, on both devices, with no toast: text, properties, task states, tags, attachments and aliases you changed, blocks you added or dragged onto it, a new order, and blocks you deleted, which are in the Trash of the new space.
  It makes no difference how often the other device moved the page, or that it moved it away and back; and what you write on the page between a sync that was cut off and the next one that completes follows it too.
  Where both devices changed the same thing (the text of one block, one property), what the device that did not move the page has is kept; changes to different things are both kept.
  A property the two spaces define differently stays behind, as when you move the page yourself: its value is in the page's history.
  A new order applies to the blocks both devices have; a block only one of them has stays behind the neighbour it had.
  A block you deleted goes to the Trash even when the other device edited it.
  A block you deleted and then emptied from the Trash comes back with the page, because the other device's copy of it is a new one.
  After a sync that was cut off, the page can show the other device's copy until the next sync completes; what you had done is back then.
- **Same names from two devices**: if two devices each create a page with the same name (case ignored) in a space while apart, both pages are kept.
  The one created later is renamed `Foo (2)`, with a toast and an entry in History.
  Two tags with the same name merge into the older one, and two pages for the same journal day merge into the older page.
- **A page moved to another space on two devices**: if both devices move a page to the same space while apart, the next sync leaves one copy of the page and of each of its blocks, with the text either of them wrote on it after its own move.
  If they move it to different spaces, the move made last wins on both devices and the page leaves the other space.
  A move made on a device that had already received the other one counts as the later, whatever the two clocks read.
  When neither move recorded a time (both made by a version older than this rule), the page ends in the space with the lowest id.
  A tag that both devices refiled while apart is settled the same way.
- **A page moved out of a space and back** returns as it left: an alias you removed and an attachment you deleted while it was away do not come back with the old copy, and an alias another page took meanwhile stays with that page.
  A vault an older version left with a page in two spaces, or twice in one, keeps it that way until the page syncs again; the integrity check (Settings › App health) lists its blocks as *blocks the sync engine holds more than once*.
- **Undoing a block another device has added to** takes back your block and leaves theirs.
  If you add a block, another device writes or drags blocks under it, and you then undo adding it, your block goes to the Trash with what you put under it yourself, and the other device's blocks move to where your block was, each with what lies under it.
  Redo brings your block back; the other device's blocks stay where the undo put them, just above it.
  Undoing a new page is the exception, unless the page is inside another page: it has no such place, so what the other device wrote on it goes to the Trash with the page, and restoring the page brings it back.
  An undo made before the other device's blocks reached this device is a delete like any other: at the next sync they go to the Trash under your block, and redo, or restoring your block, brings them back.

## Snapshot catch-up

When two devices have drifted too far for an ordinary sync, they exchange a full copy of each space and merge it.
Nothing written on either device is lost.
A power cut or a flat battery cannot break sync; putting back an older copy of the database by hand can (see [Pitfalls](#pitfalls-to-know)).

## Per-peer settings

Each paired device's row in Settings › Sync & devices offers:

- **Rename** the device.
  Until you do, it shows the name the other device gives itself (its computer name), or a short ID.
- **Sync now**, and its status (last sync, last error).
- **Set a manual address** (an IP address and port, `192.168.1.7:4455`; a device name is not accepted) for a paired device on your own network that has not been found automatically, for example right after it restarted.
  Enter the address the other device shows as *This device's address* at the foot of its Sync & devices tab; it stays the same across restarts.
  It does not reach a device on another network: use the internet fallback for that.
- **Unpair**, after a confirmation; only pairing again undoes it.

## What's not synced

- **Settings and view state on this device**: theme, zoom, keyboard shortcuts, sidebar width and whether it is collapsed, open tabs, the last view of each space, *Open on launch*, reminders, the Markdown mirror, the internet fallback, and MCP agents with their activity feed.
  What lives on a page or a space syncs: bookmarks, saved views, templates, the journal template, and property definitions.
- ***Keep running when I close the window***: each computer has its own switch.
- **Link preview cache**: each device fetches its own.

## Pitfalls to know

- **Without the internet fallback, both devices must be on the same network.**
  Pairing by passphrase also needs the network to pass multicast (some routers block it); a QR code or pairing code does not.
  Across networks (two subnets, a guest WiFi that isolates devices, a phone on mobile data), turn the internet fallback on on both devices, restart both, and pair by QR code or pairing code.
  Guest networks that isolate devices have not been tested on the local path alone.
- **The other device appears, and no sync ever starts.**
  Discovery works and every connection attempt dies.
  The usual causes are a VPN that sends local traffic through its tunnel, or a default-deny firewall (below).
  **Check every device, not just the desktop.**
  When this device's own routing sends the other device's traffic away from the local network, the failure reads *discovered on the network, but traffic to this device is being routed elsewhere - a VPN or firewall may be capturing your LAN*.
  Only the device with the problem shows it; the other shows a timeout.
  Fix the VPN or firewall, or turn on the internet fallback on both devices.
- **Firewall**: allow Agaric to receive **UDP** (not TCP) on every device.
  macOS and Windows ask on first launch; on Linux a default-deny `ufw` or firewalld drops it silently.
  The port is shown as *This device's address* in Sync & devices and stays the same across restarts unless another program takes it, so the most robust rule allows UDP from your local subnet on the LAN interface, e.g. `ufw allow in on <iface> proto udp from 192.168.1.0/24`.
  Allow the whole subnet, not one device: the firewall also blocks discovery, so you may not know the other device's address.
  A rule without a port opens every UDP port on that interface to that subnet, not only Agaric's.
- **A computer on both WiFi and Ethernet listens on only one**, usually the one your internet traffic uses.
  If another device finds it but cannot connect, unplug or turn off the other interface.
- **Reinstalling Agaric with its app data wiped makes a new device.**
  Pair it again and unpair its old entry.
- **Don't set up a second device by copying the app data folder.**
  The copy is the same device and will never pair with the original.
  Install Agaric and pair; the first sync brings everything over.
  (Android phones never start as a copy: Agaric opts out of backup and phone-to-phone transfer.)
  If you already made such a copy and have not edited it, quit it, delete `device-id` and `sync-endpoint.key` from its app data folder and restart: it becomes a new device.
  If you have edited it, export its notes, set Agaric up fresh, pair, and import them.
- **Never put back an older copy of the database by hand.**
  Use Settings › Data › *Restore…*, which restores a [daily snapshot](import-export.md#daily-snapshot-settings--data) safely.
  A hand-restored device can silently lose edits, or fail every sync with a message that it *holds changes … no longer has* (the other device reports the same failure from its side).
  Then, on the restored device: export its notes, set Agaric up fresh, pair again, and import.
- **Unpairing only takes effect on the device you do it from.**
  The other device keeps trying, is refused, and within a minute or two shows **Pairing lost**, asking you to pair again.
  To be rid of a pairing on both sides, unpair on both; pairing again from either device revives it.
  Pairing a different device does not bring the removed one back, once both it and this device run a version that tells the two cases apart.
  While the removed device runs an older version, it can reappear in the list when you pair another device nearby: update it, or unpair on it too.
- **A change that will not merge is kept, not dropped.**
  After several restarts without applying, it is listed under *Sync changes that could not be applied* (see above).
  Its content is not in your notes, and unpairing does not clear it.
