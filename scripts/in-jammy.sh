#!/usr/bin/env bash
# in-jammy.sh <command> [args...] — run one command of the Linux bundle build
# in an Ubuntu 22.04 container, as this user and in this directory.
#
# A binary needs the glibc it was linked against or newer, so the bundles are
# built on the oldest Ubuntu LTS in standard support (docs/BUILD.md § Minimum
# OS versions). Only the build and the AppImage repack need that; Rust, Node
# and every other tool are the host's, mounted at their own paths.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The -dev packages are what the build links; the GStreamer plugins are what
# `bundleMediaFramework` copies into the AppImage for camera and microphone
# (#5718). zsync holds the `zsyncmake` the repack writes the `.zsync` with, and
# mold is ci.yml's linker.
docker build --progress plain --tag agaric-jammy \
  --build-arg "BASE=ubuntu@$(bash "$root/scripts/pins.sh" version ubuntu-jammy)" - >&2 <<'DOCKERFILE'
ARG BASE=ubuntu:22.04
FROM $BASE
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/99-ci-resilience \
  && apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    build-essential file mold patchelf pkg-config zsync \
    libwebkit2gtk-4.1-dev libgtk-3-dev libssl-dev librsvg2-dev libsoup-3.0-dev \
    libayatana-appindicator3-dev \
    gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
    gstreamer1.0-pipewire gstreamer1.0-gl
DOCKERFILE

# By name, so that no token of the calling step reaches the build. The app logs
# the commit it was built from (GITHUB_SHA), and the runtime is the one
# .github/actions/tauri-appimage-tools checked.
vars=(--env "LDAI_RUNTIME_FILE=$HOME/.cache/tauri/runtime-x86_64")
while IFS= read -r name; do vars+=(--env "$name"); done \
  < <(compgen -e | grep -E '^(CARGO|RUST|LDAI_|FIX_APPIMAGE_)|^(CI|GITHUB_SHA|HOME|PATH)$')
mounts=(--volume "$HOME:$HOME" --volume "$root:$root")
if [ -n "${RUNNER_TOOL_CACHE:-}" ]; then
  mounts+=(--volume "$RUNNER_TOOL_CACHE:$RUNNER_TOOL_CACHE:ro")
fi
# No network, so that a tool pins.txt does not cover fails the build instead of
# being downloaded unchecked; the crates come from here, checked by Cargo.lock.
cargo fetch --locked --manifest-path "$root/src-tauri/Cargo.toml" >&2
exec docker run --rm --init --network none --user "$(id -u):$(id -g)" "${mounts[@]}" \
  --workdir "$PWD" "${vars[@]}" agaric-jammy "$@"
