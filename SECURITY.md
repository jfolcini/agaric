# Security Policy

## Threat model — read this first

Agaric is a **single-user, multi-device, local-first** application with **no cloud connectivity by default**. Sync runs over the local network between devices the same user has explicitly paired. There is no maintainer-operated server. The one opt-in exception is the **internet fallback** in Settings → Sync & Devices (#4549): off on every install, and when a user turns it on, on both devices, sync may go through a relay server run by iroh's maintainers (n0) when the local network cannot carry it. The relay forwards end-to-end-encrypted QUIC datagrams by endpoint id; it cannot read notes, but it does see both devices' endpoint ids and public addresses, connection timing and traffic volume, and the device holds a standing connection to it while sync is running. The full threat model is documented in [`AGENTS.md` § Threat Model](AGENTS.md#threat-model); the short version is:

- Notes never leave the user's devices in a form anyone else can read. Note content never leaves them at all unless the internet fallback is on, and then only encrypted end to end.
- Sync peers are **the user's own devices**, not adversaries. Mutually authenticated QUIC (TLS 1.3) guards data integrity and prevents accidental cross-talk; it is not a defence against an attacker on the LAN.
- Defensive effort is concentrated on **data integrity** — append-only op log, hash-chain consistency, atomic transactions — not on adversarial-peer scenarios.

That makes the in-scope / out-of-scope list shorter than for a typical web app, and it determines which reports get triaged as security findings versus regular bugs.

## In scope

A vulnerability report is welcome if you can demonstrate any of the following:

- **Memory safety / undefined behaviour** in the Rust backend, despite the crate-wide `unsafe_code = "deny"` lint. New `unsafe { … }` blocks slipping past review, FFI mistakes, or out-of-bounds reads in any `bytes::` / `&[u8]` decoder all count.
- **Accidental data exposure** — file modes that are too permissive on `notes.db` or `~/.local/share/com.agaric.app/`, secrets in logs (a log line that prints the device's secret key, the pairing passphrase or an integration token; the rolling `agaric.log` is in-process and unredacted), the `bug_report` deny-by-default redactor missing a code path so user content leaks into a support bundle, plaintext dumps of user content, IPC commands that return data outside the calling page.
- **Supply-chain concerns** — a direct or transitive dependency that ships a known CVE not yet covered by the `.nsprc` exception list, a typosquat in `package.json` / `Cargo.toml`, an install/post-install script that contacts an external network.
- **Threat-model violations in code** — anything that adds an outbound network call to a server the maintainer doesn't operate, opens a listening port the user didn't ask for, or otherwise widens the attack surface beyond "the user's own paired devices on a local network." (Three documented, bounded exceptions: the opt-in, loopback-only observability exporter — see *Observability telemetry egress* below; a way to bypass its loopback enforcement is in scope — the opt-in sync internet fallback above; a relay connection made while that setting is off, or a path by which enabling it re-installs iroh's address-lookup services, is in scope; and the opt-in issue and pull-request status lookups, which ask only `api.github.com` and the GitLab servers the user added in Settings › GitHub & GitLab, nothing until one is added; a status request to any other host, or a token sent anywhere but its own host, is in scope.)
- **CSP / IPC bypass** — code that escapes Tauri's command allowlist, that lets the WebView reach arbitrary `file://` or `asset:` URLs, or that defeats the `default-src 'self'` policy declared in `tauri.conf.json`.
- **Crypto misuse** — incorrect use of the `rustls` / iroh (ed25519, QUIC TLS 1.3) / `blake3` primitives the sync and op-log layers rely on.

## Out of scope

These are not security bugs in this project — they are by design and reports describing them will be closed:

- "An attacker on the local network can see / modify sync packets." Mitigations exist (mutually authenticated QUIC, TOFU pinning) but the threat model assumes the LAN is trusted; see AGENTS.md.
- "An attacker who already has filesystem access can read `notes.db`." Local-first apps store local data — that is the model, not a leak.
- "An attacker sends malformed sync messages and the daemon panics." Sync peers are the user's own devices, not adversarial. Robustness against accidental corruption is welcome (file a regular bug); panics under hostile peer input are not treated as security issues.
- DoS / rate-limit scenarios against any local-only listener (sync daemon, MCP socket).
- Vulnerabilities that require the user to install a malicious package outside the legitimate distribution channel — that is outside the project's control surface.
- Findings against pre-tag commits on `main`. Always reproduce against the latest tagged release.

## Observability telemetry egress (opt-in, loopback-only)

Agaric ships a standards-based OpenTelemetry observability layer (issue #2110) — traces, logs, and metrics that let the user (or a maintainer helping debug) see an interaction flow end-to-end. **It is off by default and, by default, zero-egress:** when enabled (`AGARIC_OTEL=1`) it writes signals only to local files under the app log directory (next to `agaric.log`), the same trust boundary as the existing rolling log.

One **opt-in** path can send *traces* beyond the local file sink. Setting `AGARIC_OTEL_ENDPOINT` (in addition to `AGARIC_OTEL=1`) makes the **backend** also export spans over OTLP/HTTP to a collector the user runs themselves (e.g. a local Jaeger / Tempo / Grafana). It is constrained so it cannot become a phone-home:

- **Off by default.** Unset `AGARIC_OTEL_ENDPOINT` ⇒ no OTLP exporter is constructed; behaviour is byte-identical to the file-only pipeline.
- **Loopback-only, enforced in code.** The endpoint host must be `localhost`, `::1`, or an address in `127.0.0.0/8`; any other host (LAN IP, public host, DNS name) is **rejected at startup** (`observability::config::validate_loopback_endpoint`) and the app falls back to file-only export with a warning. The only permitted destination is a collector on the same machine. Validating the URL is not sufficient on its own, because two request-time mechanisms can redirect the bytes elsewhere, so the export client disables both: **HTTP redirects** (`reqwest::redirect::Policy::none`), so a `3xx` from the collector cannot bounce a span batch off-host, and **the system proxy** (`.no_proxy()`), because reqwest otherwise routes requests through `HTTP_PROXY` / `http_proxy` / `ALL_PROXY` and exempts only hosts named in `NO_PROXY`. (Residual: `localhost` is resolved by the OS at request time, so a tampered `hosts`/resolver mapping `localhost` to a non-loopback address could still misdirect — but that presupposes a host already compromised below the app's trust boundary; pin a literal `127.0.0.1` to avoid even that.)
- **Backend-only egress; CSP unchanged.** Export is a Rust-side HTTP call; the WebView's `connect-src` policy in `tauri.conf.json` is **not** modified and the frontend never makes a network call (it ships its spans to the backend over the existing `ingest_otel_spans` IPC — the backend is the collector).
- **PII discipline: span attributes are allowlisted (by a scoped scan, not by convention); span events are not.** Span *attributes* carry opaque ids / counts / enums / durations / booleans only — never note content, query strings, tag names, or property values — enforced by a workspace-source scan (`commands::observability::tests::span_fields_stay_on_the_pii_allowlist`). The scan covers every `#[instrument(... fields(...))]` key, every `...span!("name", ...)` inline field — the generic `tracing::span!` and all five `{info,debug,trace,warn,error}_span!` shorthands — and every `<receiver>.record("key", ...)` call, whatever the receiver is named. Both scans are **deny-by-default**: the `.record()` scan checks every call site and skips only the `(file, receiver)` pairs on an explicit `NON_SPAN_RECORD_RECEIVERS` list, each confirmed at that call site not to be a span, so a span held under any name — `s`, `tracing_ctx`, `make_span().record(...)`, a struct field, or the excluded receiver name in any other file — is still scanned. It is a text scan, not a type check. Its residual limits are stated in full on the test itself and repeated here, because a list of admitted weaknesses is what a reviewer needs when deciding how hard to look at a new span: **under-flags** — a real field the scan does not see — are three, all in the `.record(` marker: `.record_all(...)` (and any other spelling where `(` does not follow `record` immediately); a `.record()` whose first argument is not a literal at all (`span.record(key_var, ...)`); and the **raw and byte-string key spellings** (`span.record(r"key", v)`, `b"key"`, `br#"key"#`), which are literals but are still not read, so "non-literal key" alone understates the clause; the only **skip** is the one reviewed `(file, receiver)` pair above, and an entry that stops matching a real call site fails the test rather than lingering; and there are two **review questions, not mechanical ones** — a value that turns into user content under an already-allowlisted key, and the fact that the allowlist is keyed on the field NAME, so a shape-generic entry (`kind`, `size`) inherits its allowance at any second site that adopts the name. Neither is something a test can catch; re-reading the emitting sites is the only control over them. The scan also over-flags in the safe direction (a full macro invocation spelled inside a string literal or block comment is read as one, reddening CI at an innocent site). Span *events* — the `tracing` events `tracing-opentelemetry` folds into the enclosing span, including the `err` line — carry their fields verbatim and are **not** allowlisted, so an OTLP payload can contain free-text log fields and error strings. They reach no local trace file (the file exporter does not serialize events); what keeps them safe is the containment above (loopback + no redirects + no proxy) and the bug-report bundle's deny-by-default redaction, not a claim that the payload is PII-free.

This is a **deliberate, bounded exception** to the "no outbound network call to a server the maintainer doesn't operate" rule in *In scope* above: the destination is the user's own loopback collector, opt-in, and code-enforced never to reach off-host. A report that this opt-in egress *exists* is therefore not a finding. A report that the loopback enforcement can be **bypassed** — a non-loopback host reaching the network, the frontend gaining an egress path, the CSP being widened, or user content leaking into a span — **is** in scope and welcome.

## Supported versions

The supported version is **the latest tagged release on `main`**. Earlier releases do not receive security updates; the upgrade path is to move to the latest tag, which stays binary-compatible with on-disk data per the append-only-migrations invariant in AGENTS.md.

| Version range             | Status        | Security updates                                       | EOL trigger                          |
|---------------------------|---------------|--------------------------------------------------------|--------------------------------------|
| Latest tag                | Supported     | Until the next tag (typically days to weeks).          | A newer tag is pushed.               |
| Earlier tags              | End-of-life   | No backports — upgrade to the latest tag instead.      | EOL the day a newer tag ships.       |
| Pre-tag commits on `main` | Best-effort   | No guarantee — tagged releases are the supported unit. | Always best-effort (no EOL trigger). |

**Why there is no LTS branch.** The project has a single maintainer, and the upgrade path is binary-compatible with on-disk data (append-only migrations + op-log invariants documented in AGENTS.md), so users can always move to the latest tag without losing data. Maintaining a parallel LTS branch would cost more than it gives users.

**End-of-life signalling.** An EOL release is **not removed** from GitHub Releases — its artefacts stay downloadable for reproducibility / archive value (and for users who must temporarily pin to a prior version while investigating an upgrade regression). EOL only means "no further security updates for that release; install the latest tag for the fix." The signal is implicit in the table above and in this document; there is no separate EOL announcement channel.

## How to report

**Do not open a public GitHub issue or PR for a security finding.** Use one of the following private channels, in this order of preference:

1. **GitHub Security Advisory** — open a draft via the "Report a vulnerability" button at <https://github.com/jfolcini/agaric/security/advisories/new>. This keeps the report inside the same threading model used for Dependabot triage, and GitHub will assign a CVE / GHSA identifier when the advisory is published.
2. **Email** — `agaric.app@gmail.com`, subject prefix `[agaric security]`. PGP is not currently published; if you would like an encrypted reply, say so in the first message and a key will be exchanged out-of-band.

Please include in the report:

- The affected commit SHA or release tag.
- A reproduction (commands, sample files, or a minimal patch demonstrating the issue).
- Your assessment of impact and which in-scope category it falls under.
- Whether you intend to publish the finding and on what timeline.

## What to expect

- **Acknowledgement** within 7 days. If you do not get one, please re-send via the other channel — the maintainer is a single person and email occasionally gets buried.
- **Triage decision** (in scope / out of scope / duplicate / not-a-bug) within 14 days.
- For in-scope reports, a **fix or mitigation plan** within 30 days where feasible. If a fix requires upstream changes (e.g. a CVE in a dependency that has no patched release yet), the response will say so explicitly and link to the upstream tracker.
- **Public disclosure** happens via a tagged release containing the fix plus a published GitHub Security Advisory. Reporters are credited unless they ask not to be.

## Credits

Researchers who report a valid in-scope vulnerability are credited here unless they explicitly ask to remain anonymous. The credit lists the reporter, the GHSA / CVE identifier of the resolved advisory, and the first release that ships the fix.

| Reporter | Advisory | First fixed in |
| --- | --- | --- |
| *(none yet — this section will populate as advisories are resolved)* | — | — |

> If you would prefer to remain anonymous, say so in your initial report and the row above will record only "anonymous" + the advisory ID. The disclosure timeline (acknowledgement within 7 days, triage within 14 days, fix-or-plan within 30 days where feasible) is the same either way.

## Existing automated coverage

The repository already runs the following automatically — many classes of issue are caught here before they ship, so a report is most useful when it points at a class the existing tooling does **not** cover:

- **CodeQL** — weekly `security-and-quality` queries over JavaScript/TypeScript, Rust and the workflows (`.github/workflows/codeql.yml`, `.github/codeql/codeql-config.yml`).
- **Dependabot** — npm and Cargo, with triage notes in `.nsprc` for accepted exceptions.
- **OpenSSF Scorecard** — weekly supply-chain audit (`.github/workflows/scorecard.yml`); the public badge is in the README.
- **`prek` hook bundle** (`prek.toml`, run by CI's `lint` job) — `gitleaks` (scans a PR's own commits, and the whole history on `main`), `cargo-deny` (license + advisory + crate-source policy), `cargo-machete` (unused deps), `npm audit` + `better-npm-audit` against `.nsprc`, and a license check of the production npm dependencies (`scripts/check-npm-licenses.mjs`).
- **`unsafe_code = "deny"`** in `src-tauri/Cargo.toml` — new `unsafe { … }` blocks fail CI before they land.

A report that points at an issue already covered by one of the above is still useful — it usually means a config gap. Please mention which tool(s) you ran when filing.

### OpenSSF Scorecard `Code-Review` is partial by design

For transparency, the Scorecard `Code-Review` check does not read full marks, as a deliberate consequence of the single-maintainer workflow rather than a gap a contributor should report. Changes reach `main` through pull requests that need the automated reviewer's approval, but Markdown-only PRs are skipped by that reviewer and merge through an admin bypass on the branch ruleset, so Scorecard sees some changesets without an approval. There is no per-check waiver knob for Scorecard. The live score is on the public Scorecard page behind the README badge. Full rationale: [`docs/architecture/ci-and-tooling.md`](docs/architecture/ci-and-tooling.md) § *Asymmetric branch-protection convention*.

It is not an in-scope finding.

`Vulnerabilities` counts only advisories we have not waived: the waivers in [`src-tauri/deny.toml`](src-tauri/deny.toml) `[advisories].ignore` and [`.nsprc`](.nsprc) are generated into the `osv-scanner.toml` files that Scorecard's scanner reads ([#5207](https://github.com/jfolcini/agaric/issues/5207)), so an advisory that check reports is one nobody has triaged yet.

## Threat-model reference (for maintainers)

The sections below are the canonical reference for triaging advisories and reviewing security-sensitive changes. The framing here lets a fresh contributor decide "is this finding something we already accepted, something we mitigate elsewhere, or something we need to fix?" without re-deriving the threat model each time.

For the **structured detail** — assets, trust-boundary enumeration, a data-flow diagram, and per-boundary STRIDE tables (the OSPS-SA-03.02 artefact) — see [`docs/architecture/threat-model.md`](docs/architecture/threat-model.md), the structured complement to the prose below.

### Trust anchors

Anything compromised below would bypass the rest of the policy. We trust:

- **The maintainer's machine.** Code is signed and tags are cut from a developer workstation. A compromise here ships malware to every user; no in-repo control mitigates this.
- **Anthropic / Claude Code.** Used as an authoring assistant. Outputs are reviewed before commit, but a malicious patch landing through this path would still be a maintainer-machine compromise (above).
- **GitHub.** Hosts source, releases, Actions runners, and the advisory database used by Dependabot / CodeQL. A GitHub-side compromise would defeat SHA-pinned actions and the release pipeline.
- **The npm registry and crates.io.** Dependency tarballs are fetched from these registries. Sigstore provenance (`npm audit signatures`) covers packages that publish it; the rest are trusted on registry integrity alone. A registry-side compromise would defeat lockfile hashes only if the original publish was malicious.
- **Direct dependency maintainers.** Especially Tauri, rustls, Loro, TipTap, and SQLite. A malicious release would land via Dependabot and reach users at the next tag; lockfile pinning slows but does not prevent this.

### Untrusted inputs

These are the bytes that cross into Agaric from outside the trust boundary. Each one needs to survive whatever decoder receives it without granting code execution or data exfiltration:

- **Synced peer payloads (LAN).** Peers authenticate each other's endpoint key in the QUIC handshake and pin it on first contact (TOFU), but there is no application-layer authentication of peer messages beyond device identity. Per the threat model, peers are the user's own devices — we do not harden the protocol against adversarial peers (see Out-of-scope).
- **Loro CRDT bytes.** Op-log entries from a paired peer are decoded by the `loro` crate. Decoder panics on hostile input are not treated as security issues (peers are trusted) but are welcome as regular bug reports.
- **User-pasted text and clipboard.** Rendered through the TipTap editor and the custom markdown serializer; sanitisation lives in the editor extensions and `dompurify` (via mermaid).
- **File imports (Markdown, OPML, JSON exports).** Parsed by frontend importers; treated as user-supplied content, not adversarial.
- **WebView content.** Constrained by the Tauri CSP (`default-src 'self'`, see `src-tauri/tauri.conf.json`) and the per-window capability allowlist ([`src-tauri/capabilities/default.json`](src-tauri/capabilities/default.json)).

### Residual risk: a poisoned frontend dependency

A malicious dependency that reaches a build runs inside the WebView with the app's full reach: every IPC command the capabilities grant, and so the vault. Once it runs, no in-app control reliably stops it from sending data out, so the defence is keeping it out: the lockfile with `npm ci`, blocked install scripts, the npm 12 floor, the 7-day cooldowns, and the blocking signature check. The CSP's `connect-src` is defence in depth, not a boundary.

### Accepted risks

Each accepted finding lives in exactly one canonical file. Do not duplicate the lists here — update the source and the rationale travels with it.

- **npm advisories** — [`.nsprc`](.nsprc). A waiver is an entry keyed by GHSA id, with `notes` and an `expiry` date (the field `better-npm-audit` reads) no more than 90 days out, to force periodic re-triage; an advisory with no entry fails closed, and so does an entry that matches no advisory.
- **Cargo advisories** — [`src-tauri/deny.toml`](src-tauri/deny.toml) `[advisories].ignore`. `cargo deny` reads the whole lockfile, unsound transitive crates included, the same view as OSV and Scorecard. Add an entry only with a `reason =` that names the upstream blocker. An entry that matches no advisory fails the check, and the deep checks run it on `main` every night, so a waiver goes once its advisory is withdrawn or its crate patched or dropped. On a Dependabot PR whose bump leaves a waiver (here or in `.nsprc`) matching nothing, `advisory-waiver-prune.yml` deletes it on the branch.
- **Zizmor workflow findings** — [`.github/zizmor.yml`](.github/zizmor.yml) holds no finding baseline; a suppression is an inline `# zizmor: ignore[<rule>]` comment with its reason, at the line it covers. Every release publishing lane is cache-free: the two dependency-building jobs — `build-desktop` (`_desktop-build.yml`) and `android-build-and-release` — neither restore nor save a cache. One `cache-poisoning` suppression remains, on the Rust cache in `ci.yml`'s `android-build`; the single-user, no-adversarial-peers threat model explains that posture. `unpinned-uses` is enforced; every action is pinned to a 40-char SHA and bumped weekly by Dependabot.

### Mitigations

Each item below names the file or tool that enforces it. If you change one, update the corresponding control here.

- **Tauri CSP** — `default-src 'self'; script-src 'self'; …` declared in `src-tauri/tauri.conf.json`. Blocks inline scripts and arbitrary outbound fetches from the WebView.
- **Tauri capabilities** — per-window allowlist in [`src-tauri/capabilities/default.json`](src-tauri/capabilities/default.json) and, on desktop, `src-tauri/capabilities/desktop.json`. Frontend can only invoke the listed plugin permissions; adding one requires editing these files. App commands are the ones registered in `agaric_commands!` (`src-tauri/src/command_list.rs`).
- **Pinned inputs** — every external input is pinned by digest (lockfiles, Actions by commit SHA, a recorded sha256 for each direct download), or by exact version where the installer takes no hash; `scripts/pins.sh` checks each recorded sha256 before the file is used. rustup and Playwright check their downloads only against their own server or not at all, so `pins.sh verify-rust` compares the installed toolchain with the pinned channel manifest, and `scripts/install-chromium.sh` fetches the browsers itself. The Temurin JDK is pinned by version alone. Runner images and apt packages are the exceptions. The rule and its list: [AGENTS.md § Supply-chain pinning](AGENTS.md#supply-chain-pinning). `npm ci` installs the lockfile in CI, and `verify-lockfiles` (`.github/workflows/_validate.yml`) fails when either `Cargo.lock` drifts from its manifests.
- **SHA-pinned GitHub Actions** — every `uses:` reference in `.github/workflows/` is pinned to a 40-char commit SHA with a `# vX` comment. [`.github/dependabot.yml`](.github/dependabot.yml) bumps these weekly.
- **`cargo deny check`** — one prek hook (`cargo-deny`, see `prek.toml`) and its CI steps in `.github/workflows/_validate.yml`. It covers RustSec advisories, license policy, banned crates (`openssl` family), and the source allowlist (crates.io only).
- **`npm audit signatures`** — registry-signature and Sigstore provenance verification in `.github/workflows/_validate.yml`, blocking on a PR that changes an npm manifest and on every push to `main`, scheduled run and release, and skipped on other PRs (retried through `scripts/npm-audit-retry.sh` against registry blips). It fails on an invalid signature or attestation; a package that publishes no attestation is reported, not failed.
- **Publish gate** — `release.yml`'s last job, `publish-release`, runs in the `release-publish` environment (release tags only, no secrets) and waits for the maintainer, who starts the draft's files first. It then checks the build provenance of every attested file on the draft, naming the workflow, the tag and the commit, right before it publishes; published releases are immutable. Every release's notes hold the same check as a command to copy.
- **Builds without a write token** — the jobs of `release.yml` that compile what ships have a token that can only read the repository: no `id-token` and no `attestations` permission, no secret, no cache. They are `build-desktop` (`_desktop-build.yml`: Linux, Windows, macOS) and `android-build-and-release`. Each hands its files on as an artifact and reports their sha256s as a job output. `attest-desktop` and `attest-android`, which compile nothing and install no package, attest a file only when its sha256 is the reported one (`scripts/handover.mjs`, covered by `scripts/handover.test.mjs`), so a changed, missing or extra file stops the release; `attest-desktop` then uploads the desktop files to the draft, and `sign` verifies the attestation of every file before it signs. The weekly `desktop-boot` lane runs the same desktop build and the same check on Windows and the Intel Mac.
- **Release gate** — `release.yml`'s `sign` job, the only one that reads the signing secrets, runs in the `release` GitHub environment: it waits for the maintainer's approval, the environment only accepts deployments from release tags (`v*`, `[0-9]*`), and the signing secrets live in that environment, not at repo level. A tag ruleset on the same patterns limits tag creation, update and deletion to repo admins, and `verify-version` fails a tag whose commit is not an ancestor of `origin/main`. Approval is the maintainer's check that the release run is the one they started (run page → "Review deployments", or `gh api`; see the header of `scripts/release.sh`).
- **Secrets only `main` can read** — anyone with write access can read a repository secret from a workflow changed on their branch. So the reviewer app's key and the Claude token live in the `review` environment and the Snap Store login in `snap-store`, and both accept only `main`. The two jobs with the Snap Store login neither build nor run the app: one releases the file that a job without secrets built, once its sha256 matches, and the other sends the store page's pictures with a script from `main` (`.github/workflows/publish-snap.yml`). The reviewer runs on `pull_request_target`, whose workflow file is `main`'s. It takes only pull requests from branches of this repository into `main`, and it reads their files from a subdirectory: nothing of theirs runs or loads as configuration (header of `.github/workflows/claude-code-review.yml`). The model's job has a read-only token and no reviewer key: it returns a verdict, and a second job on another machine posts that as the review of the commit that was read. GitHub blocks that trigger in public repositories by default; an Actions policy allows it for this one workflow. The Microsoft Store and Google Play jobs have no environment: they log in with an OIDC token whose subject is the `main` branch, and the IDs stored for them grant nothing by themselves.
- **Dependency cooldowns** — Dependabot waits 7 days after publish before proposing an update for every ecosystem (`cooldown` in [`.github/dependabot.yml`](.github/dependabot.yml)), and `.npmrc` sets `min-release-age=7` so a local `npm install` / `npm update` cannot resolve a version younger than 7 days either. `src-tauri/.cargo/config.toml` (`global-min-publish-age`) does the same for `cargo update` and `cargo add`, and `just pin-bump` for `pins.txt`. Dependabot's wait covers the versions it names, not the ones its lock update resolves to, so CI fails a pull request whose `Cargo.lock` brings in any crate version younger than 7 days. `npm ci` and `cargo build --locked` install the lockfiles' exact versions and are unaffected. Each has an override for a security fix that cannot wait; Dependabot's own security PRs for npm and Cargo read the same files, so a fix younger than 7 days is taken by hand.
- **npm 12 floor** — `engines.npm` requires npm 12 (a deliberate floor, for its supply-chain controls) and `packageManager` pins the exact version every installer reads (`scripts/require-npm.sh`).
- **SBOM and OpenVEX** — each release artifact ships SPDX and CycloneDX SBOMs and an OpenVEX document, written in the job that builds it (`.github/actions/syft-sbom`) and attested with the files it describes; the `sign` job puts the signed APK's name and digest into the Android SPDX file and attests it again. syft lists the installer and the bundled OS libraries; the Rust crates come from the binaries themselves: release builds run under `cargo auditable`, which embeds each binary's exact crate list, syft reads it back from the shipped binaries, and `scripts/sbom.mjs` adds their `Cargo.lock` sha256s and the frontend's npm runtime packages (with lockfile integrity hashes), which the bundle hides from a scanner. `sbom.mjs check` fails the release if an SBOM lacks either half; `ci.yml`'s Linux and Android builds run the same step, so a change that would empty it reds on the pull request. `scripts/generate-vex.mjs` turns every waiver in `deny.toml` and `.nsprc` into a `not_affected` statement on that SBOM's product purl (`pkg:github/jfolcini/agaric@<version>`), listing as subcomponents the affected versions the platform ships (from the advisory's OSV ranges), or `component_not_present` when it ships none; the waiver's `reason` is the impact statement, and a `[vex:<justification>]` tag in it overrides the default justification. Both scripts are covered by `scripts/sbom.test.mjs`.
- **Gradle wrapper checksum and dependency verification** — `scripts/patch-android-build.sh` sets `distributionSha256Sum` on the generated wrapper from Gradle's published checksum and fails if the Gradle version changes without a matching one. It also fails if the tracked `src-tauri/gen/android/gradle/verification-metadata.xml` is missing; with it, Gradle refuses any dependency whose sha256 differs (regenerate: `scripts/update-gradle-verification.sh`).
- **`better-npm-audit` against `.nsprc`** — `npm-audit` prek hook (`prek.toml`) fails on any advisory not listed in `.nsprc`. The 90-day `expiry` ensures waivers do not become permanent.
- **`gitleaks` + `detect-private-key`** — hooks in `prek.toml`. At commit time they stop a secret or a stray PEM block, on a machine where the hooks are wired. CI runs `gitleaks` again over a PR's own commits, and over the whole history on `main`, on release tags and in the weekly deep checks (`scripts/gitleaks-hook.sh`). CI sees a secret only once it is pushed, so what it finds is already public: end it ([If a secret leaks](#if-a-secret-leaks)).
- **`unsafe_code = "deny"`** — crate-wide lint in `src-tauri/Cargo.toml`. New `unsafe { … }` blocks fail CI.
- **`zizmor`** — workflow-security linter; baseline in `.github/zizmor.yml`, see Accepted risks above.
- **CodeQL** — weekly JS/TS, Rust and Actions analysis (`.github/workflows/codeql.yml`); advisory, not a merge gate.
- **IPC error sanitisation** — `tauri-command-sanitize` prek hook (`scripts/check-tauri-command-sanitize.mjs`) requires every IPC error path to route through `sanitize_internal_error` so internal error payloads never reach the frontend.

### Out of scope

The following are explicitly outside this threat model. Reports that fit these categories will be closed; designs that would require us to address them must first propose updating this document.

- Multi-tenant deployments. Agaric has no concept of "other users" — every paired device belongs to the same person.
- Network-exposed servers. There is no maintainer-operated backend; the sync daemon binds one local network interface.
- Mobile MDM, secure-enclave attestation, or jailbreak detection.
- Anonymity properties of the LAN sync protocol (who is paired with whom, traffic-analysis resistance).
- Adversarial-peer hardening. See AGENTS.md § Threat Model and the In-scope / Out-of-scope sections above.
- DoS / rate-limiting on local-only listeners (sync daemon, MCP socket).

**If a future change shifts any of these into scope** — for example a server-mode build, a multi-user feature, or a public deployment — this document must be revisited *before* the change lands. The trust anchors, untrusted-input list, and mitigation set above all assume the local-first, single-user framing.

## If a secret leaks

Deleting or overwriting a secret on GitHub does not end what it opens. End it where it was issued first, then store the new one in the same environment (repo Settings → Environments).

| Secret | End it | Replace it |
| --- | --- | --- |
| Updater key (`release`) | It cannot be withdrawn from installed copies. | [Updater signing-key rotation](#updater-signing-key-rotation), at once. |
| Android keystore (`release`) | It cannot be withdrawn: whoever holds it can sign an APK that installs over Agaric. | [Generate a new keystore](docs/BUILD.md#generate-the-keystore-one-time) and set the four secrets. Android 13 and later take the new key as an update only if the APK carries a lineage made with [`apksigner rotate`](https://developer.android.com/tools/apksigner), which the `sign` job does not add yet. Without one, and on older phones, Agaric has to be uninstalled first, which deletes the notes on that phone: the release notes and a Security Advisory say to sync first. |
| `SNAPCRAFT_STORE_CREDENTIALS` (`snap-store`) | Change the Ubuntu One password. Exported credentials then [stop within a day](https://forum.snapcraft.io/t/revoking-exported-credentials/19031), according to the Snapcraft forum; exporting new ones does not end the old ones. | Step 4 of [Snap Store](docs/BUILD.md#snap-store). They can only upload and release this snap, so look in its dashboard for a revision that is not ours. |
| `CLAUDE_CODE_OAUTH_TOKEN` (`review`) | Revoke it on claude.ai under *Settings › Claude Code › Authorization tokens*, then check that it is refused: some people report that a revoked one kept working. If it does, write to Anthropic's support. | `claude setup-token`. |
| `REVIEWER_APP_PRIVATE_KEY` (`review`) | Delete the old key in the [app's settings](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps), after making the new one: GitHub refuses to delete an app's only key. | *Generate a private key* on the same page. |
| Microsoft Store, Google Play | Nothing is stored: the jobs log in with a short-lived GitHub token. To shut them out, delete the federated credential in Microsoft Entra, or the provider in Google Cloud's workload identity pool. | The *Submission API* and *Upload API* steps in [docs/BUILD.md](docs/BUILD.md). |

**The maintainer's GitHub account or computer.** Work from a device that is not suspect.

1. Follow [GitHub's list](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/preventing-unauthorized-access): change the password, check the two-factor methods and email addresses, and remove every session, token, app, SSH key and GPG key you do not know. If the computer is suspect, remove its own `gh` login, SSH key and GPG key too.
2. Read the [security log](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/reviewing-your-security-log), which goes back 90 days, and look at the repository's recent commits, tags, releases, workflow runs, collaborators, deploy keys, webhooks, rulesets and environment reviewers.
3. Treat every secret in the table as leaked.

**If a file that is not ours reached users**, delete that release, publish a [Security Advisory](https://github.com/jfolcini/agaric/security/advisories) that says how to recognise it, and cut a new release.

## Updater signing-key rotation

The `TAURI_SIGNING_PRIVATE_KEY` secret (a `release` environment secret) is the **root of trust for every auto-update**: it signs the updater payload that `release.yml` ships (in its `sign` job), and the matching public key embedded in [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json) (`plugins.updater.pubkey`) is what the in-app updater (`src/hooks/useUpdateCheck.ts`) checks before applying a new bundle. If that private key leaks **and** the attacker can also induce the user's app to fetch a malicious payload (DNS spoofing, GitHub release-asset replacement via account compromise), the in-app signature check passes and the malicious update installs cleanly. The key is long-lived; rotation is the documented response.

**Android installs nothing.** It has no in-app updater. Once a day it fetches the same `latest.json` from the same GitHub Releases endpoint the desktop updater contacts (`check_latest_release` in [`src-tauri/src/commands/release_check.rs`](src-tauri/src/commands/release_check.rs), through the platform's HTTPS client), reads its `version`, and says when a newer release exists, with a button that opens the releases page in the browser. It downloads no bundle, so the signing key plays no part there; a change that makes the Android build download or run anything from that response is in scope.

**Cadence.** Rotate at least annually. Rotate immediately on any suspected compromise (laptop loss, leaked CI logs, suspicious GitHub Actions activity). The annual rotation runs on a calendar reminder kept in the maintainer's personal calendar, not in the repo — there is no in-repo automation for it.

**Procedure.**

1. Generate a fresh keypair locally: `cargo tauri signer generate -w ~/.tauri/agaric-<YYYY-MM>.key`. Choose a strong password; the maintainer stores the password in the system keychain (Secret Service / Keychain / Credential Manager). Never commit the private key.
2. Update the secrets `TAURI_SIGNING_PRIVATE_KEY` (the new private key file's contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (its password) in the `release` environment (repo Settings → Environments → release), not as repo-level secrets.
3. Update the embedded **public** key in [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json) `plugins.updater.pubkey` (the `cargo tauri signer generate` output prints both halves; the public half is what goes here). Commit on `main`.
4. Cut a release with `scripts/release.sh <version>` — the `sign` job uses the new secrets, the new bundle is signed by the new key, and the new binary embeds the new public key.
5. **Document the user-facing consequence in the release notes.** Existing installs hold the *old* public key, so when their auto-updater fetches the new bundle the signature check fails (different key, signature can't be verified) and the update is refused. Users on the old binary will need to **manually download and re-install** the new release from GitHub Releases. This is the cost of rotation; advertise it loudly in the release notes and the GitHub Security Advisory (below) so users don't read the refusal as a bug.

**Revocation.** Tauri's updater ships no online revocation channel — there is no CRL, no OCSP, no Rekor lookup. The implicit revocation is bidirectional and mechanical: the new binary will not trust anything signed by the old key (its embedded pubkey is the new one), and the old binary will not trust anything signed by the new key. Both directions are blocked by construction. That is the only revocation path available today.

**User notification.** On any rotation (especially compromise-triggered): (i) publish a GitHub Security Advisory under <https://github.com/jfolcini/agaric/security/advisories> describing the rotation and the manual re-install requirement; (ii) pin a notice at the top of the README for the duration of the rotation cycle; (iii) include a one-shot toast in the next release announcing the rotation so users opening the app see it even if they never read release notes. For routine annual rotations, the README notice and release-notes mention are sufficient; an advisory is reserved for compromise-triggered rotations.

**Sigstore-keyless alternative (deferred).** Tauri 2.x has discussion threads on cosign / Sigstore-based updater payload signing (no long-lived key; ephemeral Fulcio certificates bound to a GHA OIDC identity, transparency-logged in Rekor). Upstream tracker: the Tauri v2 updater plugin docs at <https://v2.tauri.app/plugin/updater/> are the canonical reference; cosign-based signing is not yet a first-class option in the plugin as of this writing. Adoption deferred pending upstream support maturity. Revisit when Tauri ships a stable Sigstore signing path; the migration would remove this section's reason for existing.
