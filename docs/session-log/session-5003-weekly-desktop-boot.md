# Session 5003 — Windows and the Intel Mac are built and started every week

The *Weekly* part of #7646, and the spike #4080 left open: does the web view start on the hosted Windows and macOS runners?

The `desktop-boot` lane of `scheduled-deep-checks.yml` builds `release.yml`'s Windows and Intel Mac bundles without its secrets and uploads, starts each app in a sandboxed vault, and waits for the end of the Rust boot and then for the front end's `boot resolved` line. That second line goes through the backend sink, so a release build logs it, and only a running web view can send it.
