#!/usr/bin/env node
// Bump and audit pins.txt (AGENTS.md § Supply-chain pinning). Lookups for bash
// and the workflows live in scripts/pins.sh; this file owns the two jobs that
// need the network:
//
//   node scripts/pins.mjs bump <name> <version> [--allow-young]   rewrite the
//       version and recompute every asset's sha256 from the new download
//       (fetched, never run). `node` also bumps .nvmrc, `rust`
//       rust-toolchain.toml, `npm` package.json's packageManager. A version younger than
//       COOLDOWN_DAYS, or of unknown age, is refused without --allow-young.
//   node scripts/pins.mjs stale                   list pins behind upstream;
//       exit 1 if any is, or if an upstream could not be read (fail closed).
//       A release younger than COOLDOWN_DAYS is reported, not flagged, the
//       same quarantine Dependabot and .npmrc apply.
//   node scripts/pins.mjs crates <base>            exit 1 if a Cargo.lock has a
//       crate version <base> does not and that is younger than COOLDOWN_DAYS or
//       of unknown age. Dependabot's cooldown covers the versions it names, not
//       the ones its lock update resolves to (#7870). A commit since <base> with
//       the trailer `Allow-Young: <crate> <version>` lets one through.
//
// Zero dependencies, so it runs before `npm ci`.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync, appendFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { errorMessage } from './lib/error-message.mjs'

const ROOT = resolve(import.meta.dirname, '..')
export const COOLDOWN_DAYS = 7
export const NIGHTLY_MAX_AGE_DAYS = 28
const DAY_MS = 86_400_000

// Pins whose source of truth is a file a tool reads natively. `read` returns
// the version and `write` the file at a new version.
export const FILE_PINS = [
  {
    name: 'node',
    file: '.nvmrc',
    upstream: 'node:24',
    read: (text) => text.trim(),
    write: (_text, version) => `${version}\n`,
  },
  {
    name: 'rust',
    file: 'rust-toolchain.toml',
    upstream: 'rust-stable',
    read: (text) => text.match(/^channel = "([^"]+)"/m)?.[1],
    write: (text, version) => text.replace(/^channel = "[^"]+"/m, `channel = "${version}"`),
  },
  {
    name: 'npm',
    file: 'package.json',
    upstream: 'npm:npm',
    read: (text) => JSON.parse(text).packageManager?.match(/^npm@(.+)$/)?.[1],
    write: (text, version) =>
      text.replace(/"packageManager": "npm@[^"]+"/, `"packageManager": "npm@${version}"`),
  },
]

/** Parse pins.txt into version and asset records, keeping line numbers. */
export function parsePins(text) {
  const versions = new Map()
  const assets = []
  text.split('\n').forEach((raw, line) => {
    const fields = raw.trim().split(/\s+/)
    if (fields[0] === 'version') {
      if (fields.length !== 4)
        throw new Error(`pins.txt:${line + 1}: want "version <name> <version> <upstream>"`)
      const [, name, version, upstream] = fields
      if (versions.has(name)) throw new Error(`pins.txt:${line + 1}: ${name} has two version lines`)
      versions.set(name, { name, version, upstream, line })
    } else if (fields[0] === 'asset') {
      if (fields.length !== 5)
        throw new Error(`pins.txt:${line + 1}: want "asset <name> <platform> <sha256> <url>"`)
      const [, name, platform, sha256, url] = fields
      if (!/^[0-9a-f]{64}$/.test(sha256))
        throw new Error(`pins.txt:${line + 1}: ${sha256} is not a sha256`)
      if (!url.startsWith('https://')) throw new Error(`pins.txt:${line + 1}: ${url} is not https`)
      assets.push({ name, platform, sha256, url, line })
    } else if (fields[0] !== '' && !fields[0].startsWith('#')) {
      throw new Error(`pins.txt:${line + 1}: unknown line kind "${fields[0]}"`)
    }
  })
  for (const a of assets) {
    if (!versions.has(a.name) && !FILE_PINS.some((p) => p.name === a.name))
      throw new Error(`pins.txt:${a.line + 1}: asset ${a.name} has no version line`)
  }
  return { versions, assets }
}

export const expandUrl = (url, version) => url.replaceAll('{version}', version)

/**
 * Return pins.txt with `name` at `version` and every one of its assets'
 * sha256 recomputed by `sha256Of(url)`, once `checkAge(pin)` accepts them.
 * Other lines are untouched.
 */
export async function bumpText(text, name, version, sha256Of, checkAge) {
  const { versions, assets } = parsePins(text)
  const pin = versions.get(name) ?? FILE_PINS.find((p) => p.name === name)
  if (!pin) throw new Error(`pins.txt has no version line for ${name}`)
  const lines = text.split('\n')
  if (pin.line !== undefined)
    lines[pin.line] = lines[pin.line].replace(/^(\s*version\s+\S+\s+)\S+/, `$1${version}`)
  for (const a of assets.filter((x) => x.name === name)) {
    const sha = await sha256Of(expandUrl(a.url, version))
    if (sha === a.sha256 && !a.url.includes('{version}') && version !== pin.version)
      throw new Error(`${a.url} is still the file pinned now; put the new one's name in pins.txt`)
    lines[a.line] = lines[a.line].replace(a.sha256, sha)
  }
  await checkAge(pin)
  return lines.join('\n')
}

/** Compare dotted/dashed versions numerically ("0.10.0", "2026-11-10"). */
export function compareVersions(a, b) {
  const pa = String(a)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number)
  const pb = String(b)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  return 0
}

// --- upstream readers: each takes the scheme argument and an `http` with
// `json(url)` / `text(url)`, and returns { version, publishedAt? } of the newest
// version, or of `ctx.version` where the upstream dates older ones too --------

export function taikiShaFromWorkflows(root = ROOT) {
  const dir = join(root, '.github/workflows')
  for (const f of readdirSync(dir)) {
    const m = readFileSync(join(dir, f), 'utf8').match(/taiki-e\/install-action@([0-9a-f]{40})/)
    if (m) return m[1]
  }
  throw new Error('no taiki-e/install-action@<sha> in .github/workflows')
}

export const UPSTREAMS = {
  async taiki(tool, http, ctx) {
    // The manifest has no dates; every tool pinned through it is also a crate.
    if (ctx.version) return UPSTREAMS.crate(tool, http, ctx)
    const manifest = tool.replace(/^(taplo|typos)-cli$/, '$1')
    const sha = ctx.taikiSha ?? taikiShaFromWorkflows()
    const m = await http.json(
      `https://raw.githubusercontent.com/taiki-e/install-action/${sha}/manifests/${manifest}.json`,
    )
    return { version: m.latest.version }
  },
  async github(arg, http, ctx = {}) {
    const [repo, prefix = ''] = arg.split('@')
    const release = ctx.version ? `tags/${prefix}${ctx.version}` : 'latest'
    const r = await http.json(`https://api.github.com/repos/${repo}/releases/${release}`)
    if (!r.tag_name.startsWith(prefix))
      throw new Error(`${repo}: tag ${r.tag_name} lacks prefix "${prefix}"`)
    return { version: r.tag_name.slice(prefix.length), publishedAt: r.published_at }
  },
  async crate(name, http, ctx = {}) {
    const r = await http.json(`https://crates.io/api/v1/crates/${name}`)
    const version = ctx.version ?? r.crate.max_stable_version
    const v = r.versions?.find((x) => x.num === version)
    return { version, publishedAt: v?.created_at }
  },
  lock(crate, _http, ctx) {
    const lock = ctx.cargoLock ?? readFileSync(join(ROOT, 'src-tauri/Cargo.lock'), 'utf8')
    const found = [...lock.matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"/gm)]
      .filter(([, n]) => n === crate)
      .map(([, , v]) => v)
      .toSorted(compareVersions)
    if (found.length === 0) throw new Error(`Cargo.lock has no ${crate}`)
    return { version: found.at(-1) }
  },
  // `library/ubuntu@22.04`: the digest the tag points to now.
  async docker(arg, http) {
    const [repo, tag] = arg.split('@')
    const r = await http.json(`https://hub.docker.com/v2/repositories/${repo}/tags/${tag}`)
    return { version: r.digest, publishedAt: r.tag_last_pushed, exact: true }
  },
  engines(tool, _http, ctx) {
    const pkg = ctx.packageJson ?? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const version = pkg.engines?.[tool]?.match(/\d+\.\d+\.\d+/)?.[0]
    if (!version) throw new Error(`no x.y.z in package.json's engines.${tool}`)
    return { version, exact: true }
  },
  // The browser build the Playwright in package-lock.json drives. Exact: any
  // other one is a build that Playwright does not look for.
  async playwright(browser, http, ctx) {
    const lock =
      ctx.packageLock ?? JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
    const { version: tag } = lock.packages['node_modules/playwright-core']
    const { browsers } = await http.json(
      `https://raw.githubusercontent.com/microsoft/playwright/v${tag}/packages/playwright-core/browsers.json`,
    )
    const version = browsers.find((b) => b.name === browser)?.browserVersion
    if (!version) throw new Error(`no ${browser} in Playwright ${tag}'s browsers.json`)
    return { version, exact: true }
  },
  // The AppImage tools tauri-bundler's `prepare_tools` downloads, as named at
  // the tag of the Tauri CLI package-lock.json resolves. Not a version line:
  // any difference means the CLI now fetches a file pins.txt does not verify.
  async 'tauri-bundler'(tool, http, ctx) {
    const lock =
      ctx.packageLock ?? JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
    const cli = lock.packages['node_modules/@tauri-apps/cli'].version
    const src = await http.text(
      `https://raw.githubusercontent.com/tauri-apps/tauri/@tauri-apps/cli-v${cli}/crates/tauri-bundler/src/bundle/linux/appimage/linuxdeploy.rs`,
    )
    const pattern = {
      apprun: /binary-releases\/releases\/download\/apprun-([^/]+)\//,
      linuxdeploy: /LINUXDEPLOY_COMMIT_HASH: &str = "([^"]+)"/,
    }[tool]
    const version = pattern && src.match(pattern)?.[1]
    if (!version) throw new Error(`no ${tool} in tauri-bundler's linuxdeploy.rs at CLI ${cli}`)
    return { version, exact: true }
  },
  // `ndk;27` is the newest stable 27.x NDK; release candidates share the
  // stable channel, so only all-numeric versions count.
  async 'android-sdk'(line, http) {
    const xml = await http.text('https://dl.google.com/android/repository/repository2-3.xml')
    const [pkg, major] = line.split(';')
    const found = [...xml.matchAll(/<remotePackage path="([^"]+)">([\s\S]*?)<\/remotePackage>/g)]
      .filter(
        ([, path, body]) =>
          path.startsWith(`${pkg};`) && body.includes('channelRef ref="channel-0"'),
      )
      .map(([, path]) => path.slice(pkg.length + 1))
      .filter((v) => v.startsWith(`${major}.`) && /^[0-9.]+$/.test(v))
      .toSorted(compareVersions)
    if (found.length === 0) throw new Error(`no stable ${line}.x in repository2-3.xml`)
    return { version: found.at(-1) }
  },
  // `platforms;android-37.0` is the newest archive of that one package, as the
  // revision its file name ends with: `37.0_r02`.
  async 'android-archive'(path, http) {
    const list = path.startsWith('system-images;')
      ? 'sys-img/android/sys-img2-3.xml'
      : 'repository2-3.xml'
    const xml = await http.text(`https://dl.google.com/android/repository/${list}`)
    const [, body = ''] = xml.split(`<remotePackage path="${path}">`)
    const version = body.split('</remotePackage>')[0].match(/-(\d[\d.]*_r\d+)\.zip</)?.[1]
    if (!version) throw new Error(`no ${path} archive in ${list}`)
    return { version }
  },
  async npm(name, http, ctx = {}) {
    const r = await http.json(`https://registry.npmjs.org/${name}`)
    const version = ctx.version ?? r['dist-tags'].latest
    return { version, publishedAt: r.time[version] }
  },
  // Launchpad's record of what the Ubuntu archive publishes. `exact`, because
  // `compareVersions` ranks 17.0.21+9 above 17.0.21.1+2.
  async ubuntu(arg, http) {
    const [series, name] = arg.split('/')
    const api = 'https://api.launchpad.net/1.0/ubuntu'
    const r = await http.json(
      `${api}/+archive/primary?ws.op=getPublishedBinaries&binary_name=${name}&exact_match=true&status=Published&pocket=Updates&distro_arch_series=${api}/${series}/amd64`,
    )
    if (r.entries.length !== 1)
      throw new Error(`want one ${name} in ${series}-updates, got ${r.entries.length}`)
    const [entry] = r.entries
    return {
      version: entry.binary_package_version,
      publishedAt: entry.date_published,
      exact: true,
    }
  },
  async 'android-emulator'(_arg, http) {
    const xml = await http.text('https://dl.google.com/android/repository/repository2-3.xml')
    for (const m of xml.matchAll(/<remotePackage path="emulator">([\s\S]*?)<\/remotePackage>/g)) {
      if (m[1].includes('channelRef ref="channel-0"')) {
        const build = m[1].match(/emulator-linux_x64-(\d+)\.zip/)
        if (build) return { version: build[1] }
      }
    }
    throw new Error('no stable-channel emulator in repository2-3.xml')
  },
  async 'rust-nightly'(_arg, http, ctx = {}) {
    const date =
      ctx.version ??
      (await http.text('https://static.rust-lang.org/dist/channel-rust-nightly-date.txt')).trim()
    return { version: date, publishedAt: `${date}T00:00:00Z` }
  },
  async node(major, http, ctx = {}) {
    const index = await http.json('https://nodejs.org/dist/index.json')
    const r = index.find((x) =>
      ctx.version ? x.version === `v${ctx.version}` : x.version.startsWith(`v${major}.`),
    )
    if (!r) throw new Error(`nodejs.org lists no ${ctx.version ?? `${major}.x`}`)
    return { version: r.version.slice(1), publishedAt: r.date }
  },
  async 'rust-stable'(_arg, http, ctx = {}) {
    const channel = ctx.version ?? 'stable'
    const toml = await http.text(`https://static.rust-lang.org/dist/channel-rust-${channel}.toml`)
    const date = toml.match(/^date = "([^"]+)"/m)?.[1]
    const version = toml.match(/\[pkg\.rust\]\nversion = "([0-9.]+)/)?.[1]
    if (!version) throw new Error(`no [pkg.rust] version in channel-rust-${channel}.toml`)
    return { version, publishedAt: date && `${date}T00:00:00Z` }
  },
}

export function filePinVersion(pin, root = ROOT) {
  const version = pin.read(readFileSync(join(root, pin.file), 'utf8'))
  if (!version) throw new Error(`${pin.file}: no ${pin.name} version`)
  return version
}

/**
 * One row per pin: `status` is `current`, `stale`, `cooling` (newer release
 * younger than the cooldown) or `error`.
 */
export async function staleRows(pins, http, { now = Date.now(), ctx = {} } = {}) {
  const rows = []
  for (const pin of pins) {
    const row = { name: pin.name, pinned: pin.version, upstream: pin.upstream }
    rows.push(row)
    const [scheme, ...rest] = pin.upstream.split(':')
    const reader = UPSTREAMS[scheme]
    if (!reader) {
      row.status = 'error'
      row.note = `unknown upstream scheme "${scheme}"`
      continue
    }
    try {
      const latest = await reader(rest.join(':'), http, ctx)
      row.latest = latest.version
      const ageDays = latest.publishedAt
        ? (now - Date.parse(latest.publishedAt)) / DAY_MS
        : Infinity
      if (latest.exact) {
        const moved = ageDays < COOLDOWN_DAYS ? 'cooling' : 'stale'
        row.status = latest.version === pin.version ? 'current' : moved
      } else if (scheme === 'rust-nightly') {
        const pinAge = (now - Date.parse(`${pin.version}T00:00:00Z`)) / DAY_MS
        row.status = pinAge > NIGHTLY_MAX_AGE_DAYS ? 'stale' : 'current'
      } else if (compareVersions(latest.version, pin.version) <= 0) {
        row.status = 'current'
      } else {
        row.status = ageDays < COOLDOWN_DAYS ? 'cooling' : 'stale'
      }
    } catch (e) {
      row.status = 'error'
      row.note = errorMessage(e)
    }
  }
  return rows
}

/**
 * When `version` of `pin` was published, in ms: the newest Last-Modified of
 * the files just downloaded for it, else the date its upstream gives. NaN when
 * neither has one.
 */
export async function publishedAt(pin, version, lastModified, http) {
  const newest = Math.max(...lastModified.map((d) => Date.parse(d ?? '')))
  if (lastModified.length > 0 && !Number.isNaN(newest)) return newest
  const [scheme, ...rest] = pin.upstream.split(':')
  const found = await UPSTREAMS[scheme](rest.join(':'), http, { version })
  return found.version === version ? Date.parse(found.publishedAt ?? '') : Number.NaN
}

/** Throw unless `published` (ms) is at least COOLDOWN_DAYS before `now`. */
export function assertCooled(name, version, published, now = Date.now()) {
  if (now - published >= COOLDOWN_DAYS * DAY_MS) return
  const why = Number.isNaN(published)
    ? 'has no publish date this script can read'
    : `was published ${new Date(published).toISOString()}, less than ${COOLDOWN_DAYS} days ago`
  throw new Error(
    `${name} ${version} ${why}; nothing changed. For a security fix that cannot wait, or a date checked by hand: just pin-bump ${name} ${version} --allow-young`,
  )
}

/** Every `<crate> <version>` a Cargo.lock takes from crates.io. */
export function lockedCrates(lock) {
  const crates = lock.matchAll(/^name = "(.+)"\nversion = "(.+)"\nsource = "registry\+/gm)
  return new Set(Array.from(crates, ([, name, version]) => `${name} ${version}`))
}

/** The crates in `after` and not in `before` that are too young, with why. */
export async function youngCrates(before, after, http, now = Date.now()) {
  const known = lockedCrates(before)
  const young = []
  for (const crate of lockedCrates(after)) {
    if (known.has(crate)) continue
    const [name = '', version = ''] = crate.split(' ')
    const dir = name.length < 4 ? [name.length, name[0]] : [name.slice(0, 2), name.slice(2, 4)]
    const path = (name.length < 3 ? [name.length, name] : [...dir, name]).join('/').toLowerCase()
    const index = await http.text(`https://index.crates.io/${path}`)
    const entry = index.split('\n').find((line) => line.includes(`"vers":"${version}"`))
    const published = Date.parse(JSON.parse(entry ?? '{}').pubtime ?? '')
    if (now - published >= COOLDOWN_DAYS * DAY_MS) continue
    const when = Number.isNaN(published) ? 'unknown' : new Date(published).toISOString()
    young.push({ crate, when })
  }
  return young
}

/** The command that bumps a stale row. */
function bumpLine(r) {
  return `just pin-bump ${r.name} ${r.latest}`
}

export function staleMarkdown(rows) {
  const flagged = rows.filter((r) => r.status === 'stale' || r.status === 'error')
  const stale = rows.filter((r) => r.status === 'stale')
  const lines = [
    `## Pins behind upstream: ${flagged.length}`,
    '',
    'Bump with `just pin-bump <name> <version>` (it recomputes the sha256s); see AGENTS.md § Supply-chain pinning.',
    '',
    '| pin | pinned | upstream | status |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| \`${r.name}\` | ${r.pinned} | ${r.latest ?? '—'} (${r.upstream}) | ${r.status}${r.note ? `: ${r.note}` : ''} |`,
    ),
    ...(stale.length > 0 ? ['', '```sh', ...stale.map(bumpLine), '```'] : []),
  ]
  return `${lines.join('\n')}\n`
}

// --- CLI --------------------------------------------------------------------

export function httpClient() {
  const headers = { 'user-agent': 'agaric-pins (https://github.com/jfolcini/agaric)' }
  if (process.env['GITHUB_TOKEN']) headers.authorization = `Bearer ${process.env['GITHUB_TOKEN']}`
  const get = async (url) => {
    const res = await fetch(url, {
      headers:
        new URL(url).hostname === 'api.github.com'
          ? headers
          : { 'user-agent': headers['user-agent'] },
    })
    if (!res.ok) throw new Error(`GET ${url}: ${res.status}`)
    return res
  }
  return {
    json: async (url) => (await get(url)).json(),
    text: async (url) => (await get(url)).text(),
  }
}

async function sha256OfUrl(url, lastModified) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`GET ${url}: ${res.status}`)
  lastModified.push(res.headers.get('last-modified'))
  return createHash('sha256')
    .update(Buffer.from(await res.arrayBuffer()))
    .digest('hex')
}

async function main(argv) {
  const pinsPath = join(ROOT, 'pins.txt')
  const [cmd, name, version, flag] = argv
  if (cmd === 'bump') {
    if (!name || !version || (flag && flag !== '--allow-young'))
      throw new Error('usage: pins.mjs bump <name> <version> [--allow-young]')
    const checkAge = async (pin, lastModified) => {
      if (flag) return
      assertCooled(name, version, await publishedAt(pin, version, lastModified, httpClient()))
    }
    const before = readFileSync(pinsPath, 'utf8')
    const lastModified = []
    const after = await bumpText(
      before,
      name,
      version,
      (url) => sha256OfUrl(url, lastModified),
      (pin) => checkAge(pin, lastModified),
    )
    writeFileSync(pinsPath, after)
    const file = FILE_PINS.find((p) => p.name === name)
    if (file) {
      const path = join(ROOT, file.file)
      writeFileSync(path, file.write(readFileSync(path, 'utf8'), version))
    }
    console.log(`pins.txt: ${name} -> ${version}; review the sha256 diff before committing`)
    return 0
  }
  if (cmd === 'stale') {
    const { versions } = parsePins(readFileSync(pinsPath, 'utf8'))
    const pins = [...versions.values()]
    for (const p of FILE_PINS) pins.push(Object.assign({}, p, { version: filePinVersion(p) }))
    const rows = await staleRows(pins, httpClient())
    const md = staleMarkdown(rows)
    process.stdout.write(md)
    if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], md)
    return rows.some((r) => r.status === 'stale' || r.status === 'error') ? 1 : 0
  }
  if (cmd === 'crates') {
    if (!name) throw new Error('usage: pins.mjs crates <base>')
    const git = (...args) =>
      execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    const allowed = git('log', '--format=%(trailers:key=Allow-Young,valueonly)', `${name}..HEAD`)
    let failed = 0
    for (const lock of ['src-tauri/Cargo.lock', 'src-tauri/fuzz/Cargo.lock']) {
      const after = readFileSync(join(ROOT, lock), 'utf8')
      if (lockedCrates(after).size === 0) throw new Error(`${lock}: no crates.io crate found`)
      for (const { crate, when } of await youngCrates(
        git('show', `${name}:${lock}`),
        after,
        httpClient(),
      )) {
        if (allowed.split('\n').includes(crate)) continue
        failed = 1
        console.error(
          `::error file=${lock}::${crate} is younger than ${COOLDOWN_DAYS} days (published: ${when}). Lock an older one: cd ${dirname(lock)} && cargo update -p ${crate.replace(' ', '@')} --precise <version>. For a security fix that cannot wait, add the commit trailer "Allow-Young: ${crate}".`,
        )
      }
    }
    return failed
  }
  throw new Error('usage: pins.mjs bump <name> <version> [--allow-young] | stale | crates <base>')
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`pins.mjs: ${e.message}`)
      process.exit(1)
    },
  )
}
