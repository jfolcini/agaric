fn main() {
    // `sqlx::migrate!` reads the directory listing but tells cargo only about
    // the files it found, so a new migration would leave a stale build.
    println!("cargo::rerun-if-changed=../migrations");
}
