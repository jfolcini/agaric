# Session 4659 — Snap Store listing and badge

1.0.2 is the first Agaric snap on `stable` (revision 4), and the store page and search show it. The README gets the Snap Store badge, and its install section no longer says Agaric is in no store: the Microsoft Store has published it too.

The store asked for a `contact` in `snapcraft.yaml`, which now names the issue tracker, and the description lists what the app does, how to connect the camera and microphone, and where the SBOMs are. The listing's category, screenshots, an animated demo and a banner went onto the dashboard; they live only there.

The store page's Security tab shows Build, Commit and Download SBOM as unavailable. Those come from Canonical's build records, and the same page for `snapcraft` itself showed them unavailable too, with "Couldn't load build information right now". A forum answer of 2026-10-20 calls the SBOM an early feature not yet available for most snaps. The dashboard's Builds tab asks for a `snapcraft.yaml` in the repository because it builds on Launchpad; it stays unlinked, since our yaml repackages the release's `.deb`.

Suites run: `prek` on the changed files.
