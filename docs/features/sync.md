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
   The code expires after 5 minutes: it fades, and *Retry* makes a new one.
2. On the **second device**: same path, then *Have a code from the other device?*.
   Choose *Scan QR code* (camera), which a phone starts with, or *Type passphrase* (4 word boxes; Backspace in an empty one goes to the one before).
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
When the pairing could not start, *Retry* sends the same words again.

Pressing Sync before any device is paired opens a *No devices paired* dialog whose *Pair a device* opens the pairing dialog.
The welcome dialog's *Connect my other device* (*Connect to my computer* on a phone) opens the same settings section.

## What the user sees

- **Sidebar Sync row** (footer, above Settings), with the sync state in a word or two beside its label; the whole sentence, such as *Last synced 5m ago*, is in the tooltip and read out by a screen reader.
  In the desktop icon rail the row folds to an icon.
  On a phone the drawer button carries a coloured dot once a device is paired:
  - *5m ago*, green dot: idle, and when it last synced; *Never* until a first sync has finished.
  - *Syncing...*, spinning glyph, amber dot: syncing now.
  - *Failed* in red, with an alert glyph and the error in the tooltip, red dot: the last sync with a device failed.
    It stays while any device has a failure; with several, the tooltip gives the latest.
    A toast says so only when you pressed Sync.
  - *Waiting*, grey dot: the other device is away (off, asleep or on another network); the tooltip names it: *Waiting for Pixel 8, last synced 2h ago*.
    This is not a failure.
    It turns to *Failed* when the device goes on not answering although it is there: it is still found on the network, or still fetches from this device for minutes.
  - No word: no device is paired; the tooltip says *No devices paired*.
  - *Offline*, strikethrough WiFi, grey dot: offline.
- **"Last synced N ago"** survives a restart: it is the last sync stored with the paired devices, not *Never synced*.
- **Settings › Sync & devices**, at the top once a device is paired: the overall sync state, the last successful sync, and the number of devices.
  To retry, use a device's *Sync now* (or *Sync all*, shown with two or more devices).
- **Each paired device** says when this device last received from it and last sent to it: *Received 5m ago · Sent just now*, or *Received and sent just now* when the two read the same.
  The two run on their own, so a device can keep sending while it receives nothing: *Received 21d ago · Sent just now*, or *Nothing received yet*.
- **A failed sync stays with its device**: its row says *Last sync failed* until this device receives from that one, you cancel a sync with it, or you unpair it.
  A sync with another device, or one where this device only sent, does not clear it.
  A device that is merely away says *Waiting for this device* there instead; a failure it still has shows again once it is back.
- **Warnings in Sync & devices**: one when automatic discovery is unavailable (pair by QR code instead), and one when sync listens on a public internet address.
  A public address is expected on some home routers; on a server, block inbound UDP or turn sync off.
  *Got it* hides that warning until the address changes.
- **Versions of Agaric with different sync formats** do not sync; the release notes say when an update brings a new one.
  Both devices say which one to update, in the Sync & devices card, on the Sync button, and in a toast when you press Sync: *Pixel 8 runs an older version of Agaric.
  Update Agaric on Pixel 8, then sync again.*
  On Android the toast links the releases page when the phone is the one to update.
  Update your devices in any order. What a device had not sent arrives once both run the same version.
- **Per-peer progress** in the device's row during a sync this device started: messages sent and received, then attachment files and bytes with a progress bar.
- **Undo survives a sync**: `Ctrl+Z` still takes back your own last change.
  What another device wrote in the same text meanwhile stays, unless you both changed the same words.
  Taking back an erase types the words again: words that another device erased meanwhile are back, and words that both devices erased and both took back before they synced are there twice.
- **Background sync is quiet**.
  Changes from another device land in the open page with no toast.
  A press on Sync is answered: *Sync complete* once every device synced, or why it failed.
  *Sync now* and *Sync all* in Settings answer in the status card at the top of Sync & devices instead, except that a toast names a device that was not found or, on *Sync now*, that is already syncing.
- **Sync changes that could not be applied**, first in Settings › Sync & devices when there are any: each row says when the change arrived, its size, and why it would not merge.
  *Retry* tries it again the next time Agaric starts (its toast offers *Restart now*); one that still fails comes back with the new reason.
  A listed change whose content has since reached this device another way is applied and leaves the list by itself the next time Agaric starts.
  A change that arrived and could not be written to disk (a full disk, for one) is tried again before your next edit and each time a sync starts, and the open pages show it from that next sync on.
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
- **A page another device deleted for good** is kept in the Trash when you wrote on it something that device had not received.
  If another device deletes a page and empties its Trash while this one, out of contact, adds a block to it, edits one, tags it or attaches a file, the next sync puts the page in the Trash on both, with all its blocks.
  A toast on the device that wrote says *Another device deleted or moved “Trip notes”…* with *Open Trash*; restoring the page brings the blocks back.
  A block dragged onto the page in that time is in the Trash with it.
  Once you delete the page for good again it is gone, unless there is something newer on it.
  Taking a tag or a file off a block does not keep the page.
  A page nobody wrote on is gone from every device after its next sync.
- **A space another device deleted** comes back when you put a page in it before the two synced: one you made there, moved there, or restored from its Trash.
  It is back on every device with its name, colour and properties and the page in it, also when the other device had deleted it for good.
  Nothing announces it; delete the space again once it is empty.
  A space nobody put a page in stays deleted. A page titled like a day of the journal, with no text and no file on it, does not count, whoever made it.
- **A page another device moved to another space** takes with it what you did on it here before the two synced, as if it had not moved: what both devices changed merges as it does on any other page.
  A property the new space does not define keeps its value.
  A sync that is cut off never leaves a page in two spaces or in none: a sync brings all of a device's changes or none of them.
- **Same names from two devices**: if two devices each create a page with the same name (case ignored) in a space while apart, both pages are kept.
  The one created later is renamed `Foo (2)`, with a toast and an entry in History.
  Two tags with the same name merge into the older one, and two pages for the same journal day merge into the older page.
- **A page moved to another space on two devices**: if both devices move a page while apart, the move made last wins on both, and what either wrote on the page is in it.
  A move made on a device that had already received the other one counts as the later, whatever the two clocks read.
- **Undoing a block another device has added to** takes back your block and leaves theirs.
  If you add a block, another device writes or drags blocks under it, and you then undo adding it, your block goes to the Trash with what you put under it yourself, and the other device's blocks move to where your block was, each with what lies under it.
  Redo brings your block back; the other device's blocks stay where the undo put them, just above it.
  Undoing a new page is the exception, unless the page is inside another page: it has no such place, so what the other device wrote on it goes to the Trash with the page, and restoring the page brings it back.
  An undo made before the other device's blocks reached this device is a delete like any other: at the next sync they go to the Trash under your block, and redo, or restoring your block, brings them back.

## Snapshot catch-up

When two devices have drifted too far for an ordinary sync, they exchange a full copy of the vault and merge it.
Nothing written on either device is lost.
A power cut or a flat battery cannot break sync; putting back an older copy of the database by hand can (see [Pitfalls](#pitfalls-to-know)).

## Per-peer settings

Each paired device's row in Settings › Sync & devices offers:

- **Rename** the device.
  Until you do, it shows the name the other device gives itself (its computer name), or a short ID.
- **Sync now**, and its status (last received, last sent, and whether the last sync failed).
- **Set a manual address** (an IP address and port, `192.168.1.7:4455`; a device name is not accepted) for a paired device on your own network that has not been found automatically, for example right after it restarted.
  Enter the address the other device shows as *This device's address* at the foot of its Sync & devices tab; it stays the same across restarts.
  It does not reach a device on another network: use the internet fallback for that.
- **Unpair**, after a confirmation; only pairing again undoes it.

## What's not synced

- **Settings and view state on this device**: theme, zoom, keyboard shortcuts, sidebar width and whether it is collapsed, open tabs, the last view of each space, *Space at startup*, reminders, the Markdown mirror, the internet fallback, and MCP agents with their activity feed.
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
  The other device keeps trying, is refused, and within a minute or two shows **Pairing lost**, with *Pair again* in place of *Sync now*.
  To be rid of a pairing on both sides, unpair on both; pairing again from either device revives it.
  Pairing a different device does not bring the removed one back, once both it and this device run a version that tells the two cases apart.
  While the removed device runs an older version, it can reappear in the list when you pair another device nearby: update it, or unpair on it too.
- **A change that will not merge is kept, not dropped.**
  After several restarts without applying, it is listed under *Sync changes that could not be applied* (see above).
  Its content is not in your notes, and unpairing does not clear it.
