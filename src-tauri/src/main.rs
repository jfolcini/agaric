// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // An AppImage's agent config runs the AppImage with `agaric-mcp` first.
    #[cfg(target_os = "linux")]
    agaric_lib::mcp::exec_bridge_if_asked();
    agaric_lib::run();
}
