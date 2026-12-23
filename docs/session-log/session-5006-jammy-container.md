# Session 5006 — the Linux bundles compile in an Ubuntu 22.04 container

Part of #7646, the last of three PRs on `release.yml`. GitHub retires the `ubuntu-22.04` runner, and the bundles must keep that release's glibc 2.35. `scripts/in-jammy.sh` runs one command in a container of `ubuntu:22.04`, pinned by digest in `pins.txt`, and both workflows call it for the build and the AppImage repack on `ubuntu-24.04`. Everything else stays on the runner.

- A `container:` for the whole job was the alternative. The plain image has no `sudo`, `git`, `curl`, `jq` or `gh`, which the other steps and the apt actions need, so it would have meant a second set of tools.
- `release.yml` compiles `agaric-mcp` in its frontend step, apart from the Tauri build. That step runs in the container too: on the runner it would have raised the glibc floor of a file that ships.
- The AppImage takes a few desktop libraries from the system. They used to come with the `-dev` packages, so the release job now installs them by name for the smoke start.
- **The pinned AppImage tools were not used.** The Tauri CLI had moved its cache to one folder per tool, so it did not find the checked copies and downloaded `linuxdeploy` and the rolling AppImage plugin itself. The plugin in turn downloaded the newest AppImage runtime, which ships inside the file. The action now fills the new folders and pins the runtime, and the container has no network, so a tool that `pins.txt` does not cover fails the build. The check that only looked for the `linuxdeploy` commit in the CLI is gone.
- `just pins-stale` reads the image's digest from Docker Hub. Ubuntu rebuilds the tag about once a month.
