# Session 4884 — Sign agaric-mcp before the Intel Mac app

The 1.0.11 release failed in its Intel Mac build: `codesign` refused `Agaric.app/Contents/MacOS/agaric` with "code object is not signed at all, in subcomponent agaric-mcp". Tauri signs the macOS binaries in `[[bin]]` order. While `agaric` was implicit, Tauri appended it after the explicit `agaric-mcp`; #7467 made it an explicit entry above `agaric-mcp`, which reversed the order. The Apple Silicon build passed because the linker already ad-hoc signs arm64 binaries.

The fix lists `agaric-mcp` first again. Only a macOS release build can show it: no PR lane bundles for macOS. The release logs of 1.0.10 (`agaric-mcp`, then `agaric`, signed) and 1.0.11 (`agaric` first, refused) are the green and the red.

Ran: `cargo metadata` for the bin order, and the commit hooks. No Rust suite: no code changed.
