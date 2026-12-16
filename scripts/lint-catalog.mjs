#!/usr/bin/env node
// Lists the lint rules the installed oxlint and clippy offer that this repo
// does not turn on, so a prose rule can be matched to a check that already
// exists before anyone writes a guard of their own (AGENTS.md § Guards earn
// their keep). Read from the tools themselves, so the list moves with a bump.
//
// Usage: node scripts/lint-catalog.mjs [FILTER]
//   FILTER keeps the rules whose name (and, for Rust, description) holds it,
//   case ignored: oxlint gives no description.

import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error !== undefined || r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${r.error?.message ?? r.stderr.trim()}`)
  }
  return r.stdout
}

/** An oxlint rule's name as `--print-config` spells it. */
const oxlintKey = ({ scope, value }) => (scope === 'eslint' ? value : `${scope}/${value}`)

/**
 * The oxlint rules in `available` (`oxlint --rules -f json`) that `config`
 * (`oxlint --print-config`) leaves off, at the root and in every override.
 */
export function oxlintUnused(available, config) {
  const on = new Set(Object.keys(config.rules ?? {}))
  for (const o of config.overrides ?? []) for (const k of Object.keys(o.rules ?? {})) on.add(k)
  const plugins = new Set(['eslint', ...(config.plugins ?? []).map((p) => p.replaceAll('-', '_'))])
  if (plugins.has('react')) plugins.add('react_perf')
  return available
    .filter((r) => !on.has(oxlintKey(r)))
    .map((r) => Object.assign(r, { pluginOn: plugins.has(r.scope) }))
}

/** Parses `clippy-driver -W help`: every lint with its default level, and each group's members. */
export function parseLintHelp(text) {
  const lints = []
  const groups = new Map()
  let section = ''
  for (const line of text.split('\n')) {
    if (line.startsWith('Lint groups')) section = 'groups'
    else if (line.startsWith('Lint checks')) section = 'lints'
    const lint = /^\s+([a-z0-9:-]+)\s+(allow|warn|deny|forbid)\s+(.*)$/.exec(line)
    if (section === 'lints' && lint)
      lints.push({ name: lint[1], level: lint[2], description: lint[3] })
    const group = /^\s+([a-z0-9:-]+)\s+([a-z0-9:-]+(?:, [a-z0-9:-]+)*)\s*$/.exec(line)
    if (section === 'groups' && group) groups.set(group[1] ?? '', (group[2] ?? '').split(', '))
  }
  return { lints, groups }
}

/** The lint names and groups the `[lints]` tables of `tomls` set, as `clippy::x` or `x`. */
export function configuredLints(tomls) {
  const set = new Set()
  for (const text of tomls) {
    /** @type {string | null} */
    let tool = null
    for (const line of text.split('\n')) {
      const header = /^\[(?:workspace\.)?lints\.(\w+)\]/.exec(line)
      if (header) tool = header[1] ?? null
      else if (line.startsWith('[')) tool = null
      const entry = tool && /^([a-z0-9_]+)\s*=/.exec(line)
      if (entry) {
        const name = (entry[1] ?? '').replaceAll('_', '-')
        set.add(tool === 'rust' ? name : `${tool}::${name}`)
      }
    }
  }
  return set
}

/** The allow-by-default lints in `help` that no `[lints]` table sets, directly or by group. */
export function rustUnused({ lints, groups }, configured) {
  const groupOf = new Map()
  for (const [group, members] of groups) {
    if (group.endsWith('::all') || group === 'warnings') continue
    for (const m of members) if (!groupOf.has(m)) groupOf.set(m, group)
  }
  return lints
    .filter(
      (l) => l.level === 'allow' && !configured.has(l.name) && !configured.has(groupOf.get(l.name)),
    )
    .map((l) =>
      Object.assign(l, {
        group: groupOf.get(l.name) ?? (l.name.startsWith('clippy::') ? 'clippy' : 'rustc'),
      }),
    )
}

function cargoTomls(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && !['target', 'node_modules', 'gen', 'fuzz'].includes(e.name))
      out.push(...cargoTomls(join(dir, e.name)))
    else if (e.name === 'Cargo.toml') out.push(join(dir, e.name))
  }
  return out
}

function groupBy(items, key) {
  const map = new Map()
  for (const item of items) {
    const k = key(item)
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(item)
  }
  return [...map.entries()].toSorted(([a], [b]) => a.localeCompare(b))
}

function main() {
  const root = resolve(import.meta.dirname, '..')
  const filter = (process.argv[2] ?? '').toLowerCase()
  const keep = (...texts) => texts.some((t) => t.toLowerCase().includes(filter))
  const out = [
    '# Lint rules on offer but not turned on',
    '',
    'Read from the installed oxlint and clippy. Turning one on means burning its hits down to zero in the same PR (AGENTS.md § How we work).',
  ]

  const oxlint = join(root, 'node_modules/.bin/oxlint')
  const available = JSON.parse(run(oxlint, ['--rules', '-f', 'json'], root))
  const config = JSON.parse(run(oxlint, ['--print-config'], root))
  const ox = oxlintUnused(available, config).filter((r) => keep(oxlintKey(r), r.category))
  out.push('', `## oxlint (${ox.length})`)
  for (const [scope, rules] of groupBy(ox, (r) => r.scope)) {
    out.push('', `### ${scope}${rules[0].pluginOn ? '' : ' (plugin off)'}`, '')
    for (const r of rules) {
      const notes = [
        r.category,
        r.type_aware ? 'type-aware' : '',
        r.fix === 'none' ? '' : `fix: ${r.fix}`,
      ].filter(Boolean)
      out.push(`- [\`${r.value}\`](${r.docs_url}) (${notes.join(', ')})`)
    }
  }

  // From src-tauri, so rustup picks the pinned toolchain for clippy.
  const help = parseLintHelp(run('clippy-driver', ['-W', 'help'], join(root, 'src-tauri')))
  const configured = configuredLints(
    cargoTomls(join(root, 'src-tauri')).map((p) => readFileSync(p, 'utf8')),
  )
  const rust = rustUnused(help, configured).filter((l) => keep(l.name, l.description))
  out.push('', `## Rust: rustc and clippy (${rust.length})`)
  for (const [group, lints] of groupBy(rust, (l) => l.group)) {
    out.push('', `### ${group}`, '')
    for (const l of lints) out.push(`- \`${l.name}\`: ${l.description}`)
  }
  process.stdout.write(`${out.join('\n')}\n`)
}

const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
if (isMainModule) {
  try {
    main()
  } catch (err) {
    console.error(`lint-catalog: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
