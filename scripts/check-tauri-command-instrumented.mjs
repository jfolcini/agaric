#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────
// Tauri command tracing-span coverage check (#2110, M2).
//
// Every `#[tauri::command]` must be covered by a `tracing` span so the
// OpenTelemetry trace pipeline (issue #2110) sees every IPC entry point.
// The codebase convention is to put `#[tracing::instrument(skip(<non-PII
// args>), err(level = "info"))]` on the logic function and let the thin
// `#[tauri::command]` wrapper delegate to it (instrumenting the wrapper
// directly does not compose cleanly with the command + specta macro stack).
// This guard makes the convention exhaustive: a new command cannot ship
// without a span.
//
// ─── Scope ──────────────────────────────────────────────────────────
//
// Walks every `*.rs` file under `src-tauri/src/commands/`. For each file it
// (1) collects the names of every function that carries an `#[instrument]`
// attribute, then (2) checks each `#[tauri::command]` function against the
// coverage rule below.
//
// ─── Coverage rule ──────────────────────────────────────────────────
//
// A `#[tauri::command]` fn is COVERED iff either:
//   1. DIRECT   — the command fn itself carries `#[instrument]`; or
//   2. DELEGATED — its body calls an in-file function that carries
//      `#[instrument]` (the `*_inner` / logic-fn convention). The target is
//      resolved by NAME against the file's instrumented-fn set, NOT by a
//      `_inner` suffix — several real delegates are named differently
//      (`create_block` → `create_block_inner_with_space`, `get_block` →
//      `get_active_block_inner`).
//
// Anything else is flagged. A command that delegates to a helper in ANOTHER
// module (which this in-file check cannot resolve) or is a trivial span-free
// getter must be listed in `ALLOWLIST` with a reason.
//
// ─── Error level ────────────────────────────────────────────────────
//
// An `#[instrument]` under `commands/` that records errors spells it
// `err(level = "info")`: a bare `err` logs a caller's `NotFound` or
// `Validation` at ERROR, and the IPC boundary already logs internal failures
// there (#7136). Every run first checks this rule against `SELF_TEST`.
//
// ─── Output ─────────────────────────────────────────────────────────
//
// Prints offenders to stderr in `path:line: name` form and exits 1.
// On a clean run prints nothing and exits 0.
//
// ─── Usage ──────────────────────────────────────────────────────────
//
//   node scripts/check-tauri-command-instrumented.mjs
//
// Wired into `prek.toml` as a `local` repo hook, types = ["rust"].

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { findMatchingBrace, literalEnd } from './lib/rust-scan.mjs'

const HERE = import.meta.dirname
const REPO_ROOT = join(HERE, '..')
const COMMANDS_DIR = join(REPO_ROOT, 'src-tauri', 'src', 'commands')

/**
 * Commands that are intentionally span-free or whose span lives in a helper
 * this in-file check cannot resolve. Keyed `filename:command_name`.
 *
 * Each entry MUST carry a reason. Two legitimate categories:
 *   - Trivial synchronous getters / fire-and-forget signals that do no
 *     meaningful fallible work (a span would be pure noise).
 *   - Commands whose logic lives in a cross-module helper that IS
 *     `#[instrument]`-ed but lives outside `commands/`, so the in-file
 *     resolver can't see it.
 */
const ALLOWLIST = new Map([
  // ── Trivial sync getters / fire-and-forget signals ──
  ['mcp.rs:get_mcp_recent_activity', 'reads an in-memory ring buffer'],
  ['mcp.rs:mcp_disconnect_all', 'fire-and-forget disconnect signal, returns Ok(())'],
  ['recovery.rs:get_recovery_status', 'clones a lock-guarded boot-status value'],
  ['sync_cmds.rs:get_mdns_status', 'clones a lock-guarded mDNS-status value (#2506)'],
  [
    'sync_cmds.rs:get_bind_exposure_status',
    'clones a lock-guarded bind-exposure value; same shape as get_mdns_status (#3864)',
  ],
  // ── Cross-module helpers that carry the span ──
  [
    'sync_cmds.rs:start_pairing',
    'delegates to agaric_sync::pairing::start_pairing_armed, instrumented there (#3120)',
  ],
  [
    'sync_cmds.rs:confirm_pairing',
    'delegates to agaric_sync::pairing::confirm_pairing, instrumented there (#3120)',
  ],
  [
    'sync_cmds.rs:get_os_network_block_status',
    'reads a process-global bool the JNI callback writes; no state, no I/O, nothing fallible (#4035)',
  ],
  [
    'mod.rs:self_update_disabled',
    'a few exists()/env checks; nothing fallible worth a span (#2974)',
  ],
  ['speech.rs:get_speech_status', 'returns a cfg-picked constant (#5745)'],

  // ── Instrumented via a cross-module helper the in-file resolver can't see ──
  [
    'advanced_query.rs:run_advanced_query',
    'span on query::engine::compile_and_run (query/engine.rs)',
  ],
  ['drafts.rs:save_draft', 'span on draft::save_draft (draft.rs)'],
  ['drafts.rs:delete_draft', 'span on draft::delete_draft (draft.rs)'],
  ['drafts.rs:list_drafts', 'span on draft::get_all_drafts (draft.rs)'],
])

const INFO_ERR = 'err(level = "info")'

/**
 * Where the `#[...]` attribute opening at `src[open]` ends (exclusive), or -1
 * when unmatched. Brackets inside comments and literals do not count.
 */
function attributeEnd(src, open) {
  let depth = 0
  let i = open
  while (i < src.length) {
    const end = literalEnd(src, i)
    if (end !== -1) {
      i = end
      continue
    }
    if (src[i] === '[') depth += 1
    else if (src[i] === ']') {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return -1
}

/**
 * Line numbers of the `#[instrument]` attributes in `src` that record errors
 * other than as `err(level = "info")`, or whose `]` never comes.
 */
function errNotAtInfo(src) {
  const lines = []
  const re = /^[ \t]*#\[(?:tracing::)?instrument\b/gm
  let m
  while ((m = re.exec(src)) !== null) {
    const open = src.indexOf('[', m.index)
    const end = attributeEnd(src, open)
    const errs = end === -1 ? [''] : (src.slice(open, end).match(/\berr\b(?:\s*\([^)]*\))?/g) ?? [])
    if (errs.some((e) => e !== INFO_ERR)) lines.push(src.slice(0, m.index).split('\n').length)
  }
  return lines
}

// Each fixture and the lines this check must name in it.
const SELF_TEST = [
  { src: '#[instrument(skip(pool), err)]\nfn a_inner() {}\n', want: [1] },
  {
    src: '#[instrument(\n    skip(pool),\n    err(level = "info"),\n)]\nfn b_inner() {}\n',
    want: [],
  },
  { src: '#[tracing::instrument(skip_all, err(Debug))]\nfn c_inner() {}\n', want: [1] },
  { src: '#[instrument(skip(pool))]\nfn d_inner() {}\n', want: [] },
]
for (const { src, want } of SELF_TEST) {
  const got = errNotAtInfo(src).join()
  if (got !== want.join()) {
    console.error(
      `check-tauri-command-instrumented self-test: expected lines [${want.join()}], got [${got}] for:`,
    )
    console.error(src)
    process.exit(1)
  }
}

/** Recursively yield every `*.rs` path under `dir`. */
function* walkRustFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      yield* walkRustFiles(full)
    } else if (st.isFile() && full.endsWith('.rs')) {
      yield full
    }
  }
}

/**
 * Names of every function in `src` that carries an `#[instrument]` (or
 * `#[tracing::instrument]`) attribute.
 *
 * Anchors on `#[instrument` at the START of a line (after indentation) so a
 * mention inside a `///` doc comment or a string literal is ignored, then
 * binds it to the next `fn <name>` — attributes always precede their fn, so
 * the first `fn` token after the attribute is the instrumented function.
 */
function instrumentedFnNames(src) {
  const names = new Set()
  const re = /^[ \t]*#\[(?:tracing::)?instrument\b/gm
  let m
  while ((m = re.exec(src)) !== null) {
    const fnMatch = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(m.index))
    if (fnMatch) names.add(fnMatch[1])
  }
  return names
}

/**
 * Yield every `#[tauri::command]` function in `src` as
 * `{ name, body, lineno }` (signature is irrelevant to this check).
 */
function* iterCommandFns(src) {
  const re =
    /#\[tauri::command\][^\n]*\n(?:\s*#\[[^\]]*\][^\n]*\n)*\s*pub\s+(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([\s\S]*?)\)\s*->\s*([^{]+?)\s*\{/g
  let m = re.exec(src)
  while (m !== null) {
    const [matched, name] = m
    const openIdx = m.index + matched.length - 1
    const closeIdx = findMatchingBrace(src, openIdx)
    if (closeIdx !== null) {
      const body = src.slice(openIdx + 1, closeIdx)
      const lineno = src.slice(0, m.index).split('\n').length
      yield { name, body, lineno }
    }
    m = re.exec(src)
  }
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Analyze one source file. Returns the list of uncovered command names as
 * `{ name, lineno }`. `allowlist` is a `Set` of `name` strings exempt for
 * THIS file (already filtered by filename by the caller).
 */
function uncoveredCommands(src, allowlist) {
  const instrumented = instrumentedFnNames(src)
  const offenders = []
  for (const { name, body, lineno } of iterCommandFns(src)) {
    // 1. DIRECT — the command fn itself is instrumented (its name was bound
    //    to an `#[instrument]` attribute).
    if (instrumented.has(name)) continue
    // 2. DELEGATED — the body calls an in-file instrumented fn.
    let delegated = false
    for (const fn of instrumented) {
      if (new RegExp(`\\b${escapeRegex(fn)}\\s*\\(`).test(body)) {
        delegated = true
        break
      }
    }
    if (delegated) continue
    if (allowlist.has(name)) continue
    offenders.push({ name, lineno })
  }
  return offenders
}

// ─── Entry point ────────────────────────────────────────────────────

const offenders = []
const errOffenders = []
for (const path of walkRustFiles(COMMANDS_DIR)) {
  const src = readFileSync(path, 'utf8')
  for (const lineno of errNotAtInfo(src)) {
    errOffenders.push(`  ${relative(REPO_ROOT, path)}:${lineno}`)
  }
  const filename = path.slice(path.lastIndexOf('/') + 1)
  const fileAllow = new Set(
    [...ALLOWLIST.keys()]
      .filter((k) => k.startsWith(`${filename}:`))
      .map((k) => k.slice(filename.length + 1)),
  )
  for (const { name, lineno } of uncoveredCommands(src, fileAllow)) {
    offenders.push({ path: relative(REPO_ROOT, path), name, lineno })
  }
}

if (errOffenders.length > 0) {
  console.error(`A command span records errors as \`${INFO_ERR}\`, never a bare \`err\` (#7136):`)
  for (const line of errOffenders) console.error(line)
}
if (offenders.length > 0) {
  console.error('Every `#[tauri::command]` must be covered by a `tracing` span (#2110 M2):')
  console.error(
    `add \`#[tracing::instrument(skip(<non-PII args>), ${INFO_ERR})]\` to the command or`,
  )
  console.error('its logic helper, or add it to ALLOWLIST in this script with a reason.')
  console.error('')
  console.error('Missing span coverage:')
  for (const { path, name, lineno } of offenders) {
    console.error(`  ${path}:${lineno}: ${name}`)
  }
}
process.exit(offenders.length > 0 || errOffenders.length > 0 ? 1 : 0)
