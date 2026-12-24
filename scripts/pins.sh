#!/usr/bin/env bash
# Read pins.txt (AGENTS.md § Supply-chain pinning) for bash, the composite
# actions and the workflows. Bumping and staleness live in scripts/pins.mjs.
#
#   pins.sh version <name>                   the pinned version
#   pins.sh asset <name> <platform>          "<sha256> <url>" for that platform
#   pins.sh fetch <name> <platform> <dest>   download the asset to <dest> and
#                                            check its sha256; exit 1 on mismatch
#   pins.sh install <name>                   fetch the tool for this machine and
#                                            put it in ~/.cargo/bin, unless the
#                                            one on PATH is at the pinned version
#   pins.sh verify-rust <toolchain>          fail unless rustup installed that
#                                            toolchain from the channel manifest
#                                            pins.txt has the sha256 of
#   pins.sh platform                         this machine's platform key
#   pins.sh github-output                    every version as `<name>=<version>`
#                                            (dashes as underscores) into
#                                            $GITHUB_OUTPUT, for `steps.pins.outputs`,
#                                            plus `rust=` (rust-toolchain.toml's
#                                            channel) and `node_floor=` (the first
#                                            x.y.z of package.json's engines.node)
#
# Every lookup fails loudly for a name or platform pins.txt does not list.
set -euo pipefail

PINS_FILE="${PINS_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/pins.txt}"

die() {
  echo "pins.sh: $*" >&2
  exit 1
}

[ -r "$PINS_FILE" ] || die "cannot read $PINS_FILE"

# Node, Rust and npm keep their version in the file their own tools read, beside
# pins.txt (`FILE_PINS` in pins.mjs); pins.txt has only their assets.
pin_version() {
  local v dir
  dir="$(dirname "$PINS_FILE")"
  case "$1" in
    node) v="$(tr -d '[:space:]' <"$dir/.nvmrc")" ;;
    rust) v="$(sed -n 's/^channel = "\([^"]*\)".*/\1/p' "$dir/rust-toolchain.toml")" ;;
    npm) v="$(sed -n 's/^ *"packageManager": "npm@\([^"]*\)".*/\1/p' "$dir/package.json")" ;;
    *) v="$(pins_txt_version "$1")" ;;
  esac
  [ -n "$v" ] || die "no version of $1 beside $PINS_FILE"
  printf '%s\n' "$v"
}

pins_txt_version() {
  local v
  v="$(awk -v n="$1" '$1 == "version" && $2 == n { print $3; found = 1 } END { exit !found }' "$PINS_FILE")" \
    || die "no \`version $1\` line in $PINS_FILE"
  printf '%s\n' "$v"
}

pin_asset() {
  local version line
  version="$(pin_version "$1")" || exit 1
  line="$(awk -v n="$1" -v p="$2" '$1 == "asset" && $2 == n && ($3 == p || $3 == "any") { print $4, $5; found = 1; exit } END { exit !found }' "$PINS_FILE")" \
    || die "no \`asset $1 $2\` line in $PINS_FILE"
  printf '%s\n' "${line//\{version\}/$version}"
}

file_versions() {
  local dir rust node_floor
  dir="$(dirname "$PINS_FILE")"
  rust="$(pin_version rust)" || exit 1
  node_floor="$(awk '/"engines"/ { e = 1; next }
    e && /"node":/ { if (match($0, /[0-9]+\.[0-9]+\.[0-9]+/)) { print substr($0, RSTART, RLENGTH); found = 1 }; exit }
    e && /}/ { exit }
    END { exit !found }' "$dir/package.json")" \
    || die "no x.y.z in engines.node of $dir/package.json"
  printf 'rust=%s\nnode_floor=%s\n' "$rust" "$node_floor"
}

pin_platform() {
  local os arch
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    MINGW* | MSYS* | CYGWIN* | Windows_NT) os=windows ;;
    *) die "unknown OS $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64 | AMD64) arch=x86_64 ;;
    aarch64 | arm64) arch="$([ "$os" = darwin ] && echo arm64 || echo aarch64)" ;;
    *) die "unknown architecture $(uname -m)" ;;
  esac
  printf '%s-%s\n' "$os" "$arch"
}

# From stdin: given a path with a backslash (Windows' $RUNNER_TEMP is
# D:\a\_temp), sha256sum escapes its output line with a leading `\`.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | awk '{ print $1 }'
  else
    shasum -a 256 <"$1" | awk '{ print $1 }'
  fi
}

pin_fetch() {
  local line sha url got
  line="$(pin_asset "$1" "$2")"
  read -r sha url <<<"$line"
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$3" "$url" || die "download failed: $url"
  got="$(sha256_of "$3")"
  if [ "$got" != "$sha" ]; then
    rm -f "$3"
    die "sha256 mismatch for $1 ($2): pins.txt has $sha, $url has $got"
  fi
}

# The binary a tool is run by, where it is not named after its pin.
pin_bin() {
  case "$1" in
    sqlx-cli) echo sqlx ;;
    taplo-cli | typos-cli) echo "${1%-cli}" ;;
    *) echo "$1" ;;
  esac
}

# A `.crate` is compiled with the Cargo.lock inside it, whose checksums cover
# its dependencies; any other asset holds the binary itself.
pin_install() {
  local name="$1" platform version line file bin found dest="${CARGO_HOME:-$HOME/.cargo}/bin"
  version="$(pin_version "$name")"
  bin="$(pin_bin "$name")"
  if command -v "$bin" >/dev/null 2>&1 \
    && [ "$("$bin" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)" = "$version" ]; then
    return
  fi
  platform="$(pin_platform)"
  line="$(pin_asset "$name" "$platform")"
  tmp="$(mktemp -d)" || die "mktemp -d failed"
  trap 'rm -rf "$tmp"' EXIT
  file="$tmp/${line##*/}"
  pin_fetch "$name" "$platform" "$file"
  mkdir -p "$tmp/out" "$dest"
  case "$file" in
    *.crate)
      tar -xzf "$file" -C "$tmp/out"
      set --
      # The features CI and the dev DB need; the default ones add three databases.
      [ "$name" != sqlx-cli ] || set -- --no-default-features --features rustls,sqlite
      cargo install --locked --force --path "$tmp/out/$name-$version" "$@"
      ;;
    *.tar.* | *.tgz) tar -xf "$file" -C "$tmp/out" ;;
    *.gz) gunzip -c "$file" >"$tmp/out/$bin" ;;
    *) mv "$file" "$tmp/out/$bin" ;;
  esac
  if [ "${file%.crate}" = "$file" ]; then
    found="$(find "$tmp/out" -type f -name "$bin")"
    [ -f "$found" ] || die "want one file named $bin in ${line##* }"
    install -m 0755 "$found" "$dest/$bin"
  fi
  found="$(PATH="$PATH:$dest" command -v "$bin")"
  [ "$found" -ef "$dest/$bin" ] || die "$found comes before $dest on PATH and hides $name $version; delete it"
}

# rustup checks each component against the channel manifest, and the manifest
# only against a checksum from the same server. So compare the manifest it kept:
# every component hash in it must be in the one pins.txt pins. (Not the file's
# own sha256: rustup writes it out again in its own layout.)
pin_verify_rust() {
  local name=rust home kept unknown
  [ "$1" = "${1#nightly-}" ] || name="rust-nightly"
  [ "${1#nightly-}" = "$(pin_version "$name")" ] || die "Rust toolchain $1 is not the pinned $name"
  home="${RUSTUP_HOME:-$HOME/.rustup}"
  if command -v cygpath >/dev/null 2>&1; then home="$(cygpath -u "$home")"; fi
  tmp="$(mktemp -d)" || die "mktemp -d failed"
  trap 'rm -rf "$tmp"' EXIT
  pin_fetch "$name" any "$tmp/pinned"
  kept="$(echo "$home/toolchains/$1"-*/lib/rustlib/multirust-channel-manifest.toml)"
  [ -f "$kept" ] || die "no one manifest of Rust $1 at $kept"
  manifest_hashes "$tmp/pinned" >"$tmp/pinned.hashes"
  manifest_hashes "$kept" >"$tmp/kept.hashes"
  [ -s "$tmp/kept.hashes" ] || die "no component hash in $kept"
  unknown="$(LC_ALL=C comm -13 "$tmp/pinned.hashes" "$tmp/kept.hashes" | wc -l)"
  [ "$unknown" -eq 0 ] || die "Rust $1: $unknown component hashes in $kept are not in the manifest pins.txt pins"
}

manifest_hashes() { sed -n 's/^\(xz_\)\{0,1\}hash = "\([0-9a-f]\{64\}\)".*/\2/p' "$1" | LC_ALL=C sort -u; }

case "${1:-}" in
  version) pin_version "${2:?name}" ;;
  asset) pin_asset "${2:?name}" "${3:?platform}" ;;
  fetch) pin_fetch "${2:?name}" "${3:?platform}" "${4:?dest}" ;;
  install) pin_install "${2:?name}" ;;
  verify-rust) pin_verify_rust "${2:?toolchain}" ;;
  platform) pin_platform ;;
  github-output)
    : "${GITHUB_OUTPUT:?github-output runs inside a GitHub Actions step}"
    files="$(file_versions)"
    {
      awk '$1 == "version" { gsub(/-/, "_", $2); print $2 "=" $3 }' "$PINS_FILE"
      printf '%s\n' "$files"
    } >>"$GITHUB_OUTPUT"
    ;;
  *) die "usage: pins.sh version|asset|fetch|install|verify-rust|platform|github-output …" ;;
esac
