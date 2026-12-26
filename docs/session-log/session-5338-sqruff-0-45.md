# Session 5338: sqruff 0.45.0

The `stale-pins` lane went red when sqruff 0.45.0 passed the 7-day wait. `just pin-bump sqruff 0.45.0` moved the pin. The new version, installed through `scripts/pins.sh` with its sha256 checked, lints every migration without a finding.
