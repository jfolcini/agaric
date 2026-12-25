// Tests for pins.txt, scripts/pins.mjs and scripts/pins.sh.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
// Every `describe()`/`it()` is `void`-ed: node:test's returned promise fulfils
// even when the test fails, so there is nothing to await.

import {
  FILE_PINS,
  UPSTREAMS,
  assertCooled,
  bumpText,
  compareVersions,
  expandUrl,
  filePinVersion,
  httpClient,
  lockedCrates,
  parsePins,
  publishedAt,
  staleMarkdown,
  staleRows,
  youngCrates,
} from './pins.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const PINS = readFileSync(join(ROOT, 'pins.txt'), 'utf8')
const sha = (c) => c.repeat(64)

const FIXTURE = `# comment kept
version tool 1.0.0 crate:tool
asset   tool linux-x86_64 ${sha('a')} https://example.com/v{version}/tool-linux.tgz
asset   tool darwin-arm64 ${sha('b')} https://example.com/v{version}/tool-mac.tgz
version other 2.0.0 crate:other
asset   other any ${sha('c')} https://example.com/other-{version}.sh
`

void describe('parsePins', () => {
  void it('reads versions and assets with their lines', () => {
    const { versions, assets } = parsePins(FIXTURE)
    assert.deepEqual(versions.get('tool'), {
      name: 'tool',
      version: '1.0.0',
      upstream: 'crate:tool',
      line: 1,
    })
    assert.equal(assets.length, 3)
    assert.equal(assets[1].platform, 'darwin-arm64')
  })

  void it('rejects an asset with no version line, a bad sha256 and a non-https url', () => {
    assert.throws(() => parsePins(`asset x any ${sha('a')} https://e.com/x`), /has no version line/)
    assert.throws(
      () => parsePins(`version x 1 crate:x\nasset x any abc https://e.com/x`),
      /is not a sha256/,
    )
    assert.throws(
      () => parsePins(`version x 1 crate:x\nasset x any ${sha('a')} http://e.com/x`),
      /is not https/,
    )
    assert.throws(() => parsePins('version x 1 crate:x\nversion x 2 crate:x'), /two version lines/)
    assert.throws(() => parsePins('pin x 1 -'), /unknown line kind/)
  })

  void it('accepts the real pins.txt', () => {
    const { versions, assets } = parsePins(PINS)
    assert.ok(versions.size > 0 && assets.length > 0)
  })

  void it('gives every real pin an upstream the stale lane can read', () => {
    const { versions } = parsePins(PINS)
    for (const p of [...versions.values(), ...FILE_PINS]) {
      assert.ok(p.upstream.split(':')[0] in UPSTREAMS, `${p.name}: upstream ${p.upstream}`)
    }
  })
})

void describe('bumpText', () => {
  const old = () => Promise.resolve()
  void it('rewrites only the named pin, recomputing each of its assets from the new url', async () => {
    const seen = []
    const hash = (url) => {
      seen.push(url)
      return Promise.resolve(url.endsWith('linux.tgz') ? sha('d') : sha('e'))
    }
    const out = await bumpText(FIXTURE, 'tool', '1.1.0', hash, old)
    assert.deepEqual(seen, [
      'https://example.com/v1.1.0/tool-linux.tgz',
      'https://example.com/v1.1.0/tool-mac.tgz',
    ])
    const { versions, assets } = parsePins(out)
    assert.equal(versions.get('tool').version, '1.1.0')
    assert.deepEqual(
      assets.map((a) => a.sha256),
      [sha('d'), sha('e'), sha('c')],
    )
    assert.equal(versions.get('other').version, '2.0.0')
    assert.ok(out.startsWith('# comment kept\n'))
  })

  void it('refuses a name pins.txt does not list, a failed download and a version too young', async () => {
    const hash = () => Promise.resolve(sha('a'))
    const fail = (why) => () => Promise.reject(new Error(why))
    await assert.rejects(bumpText(FIXTURE, 'nope', '1', hash, old), /no version line for nope/)
    await assert.rejects(bumpText(FIXTURE, 'tool', '9', fail('GET failed'), old), /GET failed/)
    await assert.rejects(bumpText(FIXTURE, 'tool', '9', hash, fail('too young')), /too young/)
  })
})

void describe('bumpText on a pin whose version or file name is elsewhere', () => {
  const old = () => Promise.resolve()
  void it('rehashes the asset of a file pin, which has no version line', async () => {
    const text = `asset node any ${sha('a')} https://example.com/v{version}.tgz\n`
    const hash = (url) => Promise.resolve(url === 'https://example.com/v9.tgz' ? sha('b') : '')
    assert.equal(await bumpText(text, 'node', '9', hash, old), text.replace(sha('a'), sha('b')))
  })

  void it('refuses a url without {version} that still gives the file pinned now', async () => {
    const text = `version ndk 1.0 -\nasset ndk any ${sha('a')} https://example.com/r1.zip\n`
    const same = () => Promise.resolve(sha('a'))
    await assert.rejects(bumpText(text, 'ndk', '2.0', same, old), /r1\.zip is still the file/)
  })
})

void describe('compareVersions', () => {
  void it('orders numerically across separators', () => {
    assert.equal(compareVersions('0.10.0', '0.9.2'), 1)
    assert.equal(compareVersions('2026-11-10', '2026-11-10'), 0)
    assert.equal(compareVersions('16863232', '16740729'), 1)
  })
})

const fakeHttp = (routes) => ({
  json(url) {
    const hit = Object.entries(routes).find(([k]) => url.includes(k))
    return hit ? Promise.resolve(hit[1]) : Promise.reject(new Error(`no route for ${url}`))
  },
  text(url) {
    return this.json(url)
  },
})
const NOW = Date.parse('2026-11-18T00:00:00Z')

void describe('the cooldown on a bump', () => {
  const pin = { name: 'tool', upstream: 'crate:tool' }
  const http = fakeHttp({
    '/crates/tool': {
      crate: { max_stable_version: '3.0.0' },
      versions: [{ num: '2.0.0', created_at: '2026-11-01T00:00:00Z' }],
    },
  })

  void it('refuses a version younger than 7 days or of unknown age, naming the override', () => {
    assert.throws(
      () => assertCooled('tool', '2.0.0', Date.parse('2026-11-11T00:00:01Z'), NOW),
      /published 2026-11-11.*less than 7 days.*pin-bump tool 2\.0\.0 --allow-young/,
    )
    assert.throws(() => assertCooled('tool', '2.0.0', Number.NaN, NOW), /no publish date/)
    assertCooled('tool', '2.0.0', Date.parse('2026-11-11T00:00:00Z'), NOW)
  })

  void it('dates a version by its newest download, else by its own upstream entry', async () => {
    const dates = ['Sun, 01 Nov 2026 00:00:00 GMT', 'Tue, 17 Nov 2026 00:00:00 GMT']
    assert.equal(await publishedAt(pin, '2.0.0', dates, http), Date.parse('2026-11-17T00:00:00Z'))
    const upstream = Date.parse('2026-11-01T00:00:00Z')
    assert.equal(
      await publishedAt(pin, '2.0.0', ['Tue, 17 Nov 2026 00:00:00 GMT', null], http),
      upstream,
    )
    assert.equal(await publishedAt(pin, '2.0.0', [], http), upstream)
    assert.ok(Number.isNaN(await publishedAt(pin, '9.9.9', [], http)))
  })
})

void describe('upstream readers', () => {
  void it('taiki reads the manifest at the pinned action sha, mapping taplo-cli/typos-cli', async () => {
    const http = fakeHttp({ 'abc/manifests/taplo.json': { latest: { version: '0.11.0' } } })
    assert.deepEqual(await UPSTREAMS.taiki('taplo-cli', http, { taikiSha: 'abc' }), {
      version: '0.11.0',
    })
  })

  void it('github strips the tag prefix and rejects a tag without it', async () => {
    const http = fakeHttp({
      'repos/o/r/releases/latest': {
        tag_name: 'lychee-v0.25.0',
        published_at: '2026-11-01T00:00:00Z',
      },
    })
    assert.equal((await UPSTREAMS.github('o/r@lychee-v', http)).version, '0.25.0')
    await assert.rejects(UPSTREAMS.github('o/r@v', http), /lacks prefix/)
  })

  void it('crate, node, rust-stable and the emulator parse their payloads', async () => {
    const http = fakeHttp({
      'crates.io/api/v1/crates/just': {
        crate: { max_stable_version: '1.60.0' },
        versions: [{ num: '1.60.0', created_at: '2026-10-01T00:00:00Z' }],
      },
      'nodejs.org': [
        { version: 'v25.0.0', date: '2026-10-01' },
        { version: 'v24.23.0', date: '2026-11-01' },
      ],
      'channel-rust-stable.toml':
        'date = "2026-11-01"\n[pkg.rust]\nversion = "1.100.0 (abc 2026-10-30)"\n',
      'repository2-3.xml':
        '<remotePackage path="emulator"><channelRef ref="channel-2"/><url>emulator-linux_x64-999.zip</url></remotePackage>' +
        '<remotePackage path="emulator"><channelRef ref="channel-0"/><url>emulator-linux_x64-123.zip</url></remotePackage>',
    })
    assert.equal((await UPSTREAMS.crate('just', http)).version, '1.60.0')
    assert.equal((await UPSTREAMS.node('24', http)).version, '24.23.0')
    assert.equal((await UPSTREAMS['rust-stable']('', http)).version, '1.100.0')
    assert.equal((await UPSTREAMS['android-emulator']('', http)).version, '123')
  })

  void it('tauri-bundler reads the AppImage tool names prepare_tools pins at the Tauri CLI tag', async () => {
    const packageLock = { packages: { 'node_modules/@tauri-apps/cli': { version: '2.12.4' } } }
    const http = fakeHttp({
      'tauri/@tauri-apps/cli-v2.12.4/crates/tauri-bundler/src/bundle/linux/appimage/linuxdeploy.rs':
        '  const LINUXDEPLOY_COMMIT_HASH: &str = "abc1234";\n' +
        '  "https://github.com/tauri-apps/binary-releases/releases/download/apprun-new/AppRun-{arch}"\n',
    })
    assert.deepEqual(await UPSTREAMS['tauri-bundler']('linuxdeploy', http, { packageLock }), {
      version: 'abc1234',
      exact: true,
    })
    assert.equal((await UPSTREAMS['tauri-bundler']('apprun', http, { packageLock })).version, 'new')
    await assert.rejects(UPSTREAMS['tauri-bundler']('nope', http, { packageLock }), /nope/)
  })

  void it('docker reads the digest a tag points to, and when it was pushed', async () => {
    const http = fakeHttp({
      'repositories/library/ubuntu/tags/22.04': {
        digest: 'sha256:abc',
        tag_last_pushed: '2026-12-16T13:04:12Z',
      },
    })
    assert.deepEqual(await UPSTREAMS.docker('library/ubuntu@22.04', http), {
      version: 'sha256:abc',
      publishedAt: '2026-12-16T13:04:12Z',
      exact: true,
    })
  })

  void it('ubuntu reads the version in the -updates pocket and its publish time', async () => {
    const entry = {
      binary_package_version: '17.0.22+7-1~24.04.1',
      date_published: '2027-01-20T02:02:27.863775+00:00',
    }
    const http = fakeHttp({
      'binary_name=openjdk-17-jdk-headless&exact_match=true&status=Published&pocket=Updates&distro_arch_series=https://api.launchpad.net/1.0/ubuntu/noble/amd64':
        { entries: [entry] },
      'binary_name=gone&': { entries: [] },
    })
    assert.deepEqual(await UPSTREAMS.ubuntu('noble/openjdk-17-jdk-headless', http), {
      version: '17.0.22+7-1~24.04.1',
      publishedAt: '2027-01-20T02:02:27.863775+00:00',
      exact: true,
    })
    await assert.rejects(UPSTREAMS.ubuntu('noble/gone', http), /want one gone in noble-updates/)
  })

  void it('android-sdk takes the newest stable release of the package line, skipping release candidates', async () => {
    const pkg = (path, channel = 0) =>
      `<remotePackage path="${path}"><channelRef ref="channel-${channel}"/></remotePackage>`
    const http = fakeHttp({
      'repository2-3.xml':
        pkg('ndk;28.0.1') +
        pkg('ndk;27.3.1375', 2) +
        pkg('ndk;27.2.1247') +
        pkg('ndk;27.10.1') +
        pkg('build-tools;36.2.0-rc1') +
        pkg('build-tools;36.1.0'),
    })
    assert.equal((await UPSTREAMS['android-sdk']('ndk;27', http)).version, '27.10.1')
    assert.equal((await UPSTREAMS['android-sdk']('build-tools;36', http)).version, '36.1.0')
    await assert.rejects(UPSTREAMS['android-sdk']('ndk;26', http), /no stable ndk;26/)
  })

  void it('android-archive reads the revision in the archive name of that one package', async () => {
    const pkg = (path, url) => `<remotePackage path="${path}"><url>${url}</url></remotePackage>`
    const http = fakeHttp({
      'repository/repository2-3.xml':
        pkg('platforms;android-37.0-ext9', 'platform-37.0-ext9_r05.zip') +
        pkg('platforms;android-37.0', 'platform-37.0_r02.zip') +
        pkg('platforms;android-38', ''),
      'sys-img/android/sys-img2-3.xml': pkg(
        'system-images;android-34;default;x86_64',
        'x86_64-34_r04.zip',
      ),
    })
    const read = UPSTREAMS['android-archive']
    assert.deepEqual(await read('platforms;android-37.0', http), { version: '37.0_r02' })
    assert.deepEqual(await read('system-images;android-34;default;x86_64', http), {
      version: '34_r04',
    })
    await assert.rejects(read('platforms;android-38', http), /no platforms;android-38 archive/)
  })

  void it("playwright reads the browser version of package-lock.json's Playwright", async () => {
    const http = fakeHttp({
      '/v1.66.0/packages/playwright-core/browsers.json': {
        browsers: [{ name: 'chromium', browserVersion: '160.0.1.2' }],
      },
    })
    const ctx = {
      packageLock: { packages: { 'node_modules/playwright-core': { version: '1.66.0' } } },
    }
    assert.deepEqual(await UPSTREAMS.playwright('chromium', http, ctx), {
      version: '160.0.1.2',
      exact: true,
    })
    await assert.rejects(UPSTREAMS.playwright('webkit', http, ctx), /no webkit in Playwright 1\.66/)
  })

  void it('engines reads the first x.y.z of that tool, and no other key', () => {
    const packageJson = { engines: { npm: '11.0.0', node: '^24.2.1 || >=26.1.0' } }
    assert.deepEqual(UPSTREAMS.engines('node', undefined, { packageJson }), {
      version: '24.2.1',
      exact: true,
    })
    assert.throws(
      () => UPSTREAMS.engines('yarn', undefined, { packageJson }),
      /no x\.y\.z in package\.json's engines\.yarn/,
    )
  })

  void it('npm reads the latest dist-tag and its publish time', async () => {
    const http = fakeHttp({
      'registry.npmjs.org/npm': {
        'dist-tags': { latest: '12.3.0', next: '13.0.0-pre' },
        time: { '12.3.0': '2026-10-01T00:00:00Z' },
      },
    })
    assert.deepEqual(await UPSTREAMS.npm('npm', http), {
      version: '12.3.0',
      publishedAt: '2026-10-01T00:00:00Z',
    })
  })

  void it('lock reads the highest version of the crate in Cargo.lock', () => {
    const cargoLock = 'name = "sqlx"\nversion = "0.8.6"\n\nname = "sqlx"\nversion = "0.9.0"\n'
    assert.equal(UPSTREAMS.lock('sqlx', null, { cargoLock }).version, '0.9.0')
    assert.throws(() => UPSTREAMS.lock('nope', null, { cargoLock }), /has no nope/)
  })
})

void describe('staleRows', () => {
  const http = fakeHttp({
    'crates/old': {
      crate: { max_stable_version: '2.0.0' },
      versions: [{ num: '2.0.0', created_at: '2026-10-01T00:00:00Z' }],
    },
    'crates/fresh': {
      crate: { max_stable_version: '2.0.0' },
      versions: [{ num: '2.0.0', created_at: '2026-11-15T00:00:00Z' }],
    },
    'crates/same': { crate: { max_stable_version: '1.0.0' }, versions: [] },
    'nightly-date.txt': '2026-11-17\n',
    'tags/moved': { digest: 'sha256:1b', tag_last_pushed: '2026-10-01T00:00:00Z' },
    'tags/just-moved': { digest: 'sha256:1b', tag_last_pushed: '2026-11-15T00:00:00Z' },
    'cli-v2.0.0/crates/tauri-bundler': 'const LINUXDEPLOY_COMMIT_HASH: &str = "0abc";',
  })
  const ctx = {
    packageLock: { packages: { 'node_modules/@tauri-apps/cli': { version: '2.0.0' } } },
  }
  void it('flags a release past the cooldown, holds one inside it, and fails closed on errors', async () => {
    const rows = await staleRows(
      [
        { name: 'old', version: '1.0.0', upstream: 'crate:old' },
        { name: 'fresh', version: '1.0.0', upstream: 'crate:fresh' },
        { name: 'same', version: '1.0.0', upstream: 'crate:same' },
        { name: 'ld-moved', version: '9fff', upstream: 'tauri-bundler:linuxdeploy' },
        { name: 'ld-same', version: '0abc', upstream: 'tauri-bundler:linuxdeploy' },
        { name: 'image-moved', version: 'sha256:2a', upstream: 'docker:library/x@moved' },
        { name: 'image-fresh', version: 'sha256:2a', upstream: 'docker:library/x@just-moved' },
        { name: 'broken', version: '1', upstream: 'crate:missing' },
        { name: 'bogus', version: '1', upstream: 'nope:x' },
        { name: 'nightly-old', version: '2026-10-01', upstream: 'rust-nightly' },
        { name: 'nightly-new', version: '2026-11-10', upstream: 'rust-nightly' },
      ],
      http,
      { now: NOW, ctx },
    )
    assert.deepEqual(
      rows.map((r) => [r.name, r.status]),
      [
        ['old', 'stale'],
        ['fresh', 'cooling'],
        ['same', 'current'],
        ['ld-moved', 'stale'],
        ['ld-same', 'current'],
        ['image-moved', 'stale'],
        ['image-fresh', 'cooling'],
        ['broken', 'error'],
        ['bogus', 'error'],
        ['nightly-old', 'stale'],
        ['nightly-new', 'current'],
      ],
    )
    const md = staleMarkdown(rows)
    assert.match(md, /Pins behind upstream: 6/)
    assert.match(md, /^just pin-bump old 2\.0\.0$/m)
    assert.match(md, /^just pin-bump ld-moved 0abc$/m)
    assert.doesNotMatch(md, /pin-bump (fresh|same|ld-same|broken) /)
  })
})

void describe('httpClient', () => {
  void it('sends GITHUB_TOKEN to api.github.com only, not to a url that merely contains it', async () => {
    const sent = []
    const { fetch } = globalThis
    const token = process.env['GITHUB_TOKEN']
    globalThis.fetch = (url, init) => {
      sent.push([url, init.headers.authorization])
      return Promise.resolve(new Response('{}'))
    }
    process.env['GITHUB_TOKEN'] = 't0k'
    try {
      const http = httpClient()
      await http.json('https://api.github.com/repos/o/r/releases/latest')
      await http.json('https://example.com/api.github.com/x')
      await http.json('https://api.github.com.example.com/x')
    } finally {
      globalThis.fetch = fetch
      if (token === undefined) delete process.env['GITHUB_TOKEN']
      else process.env['GITHUB_TOKEN'] = token
    }
    assert.deepEqual(sent, [
      ['https://api.github.com/repos/o/r/releases/latest', 'Bearer t0k'],
      ['https://example.com/api.github.com/x', undefined],
      ['https://api.github.com.example.com/x', undefined],
    ])
  })
})

void describe('file pins', () => {
  void it('read the version each tool reads natively', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pins-file-'))
    try {
      writeFileSync(join(dir, '.nvmrc'), '24.1.0\n')
      writeFileSync(join(dir, 'rust-toolchain.toml'), '[toolchain]\nchannel = "1.90.0"\n')
      writeFileSync(
        join(dir, 'package.json'),
        '{\n  "name": "x",\n  "packageManager": "npm@12.2.0"\n}\n',
      )
      assert.deepEqual(
        FILE_PINS.map((p) => [p.name, filePinVersion(p, dir)]),
        [
          ['node', '24.1.0'],
          ['rust', '1.90.0'],
          ['npm', '12.2.0'],
        ],
      )
      for (const p of FILE_PINS) {
        const text = readFileSync(join(dir, p.file), 'utf8')
        assert.equal(p.read(p.write(text, '9.9.9')), '9.9.9', p.name)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

void describe('pins.sh agrees with pins.mjs on the real pins.txt', () => {
  const { versions, assets } = parsePins(PINS)
  const sh = (...args) =>
    execFileSync('bash', [join(ROOT, 'scripts/pins.sh'), ...args], { encoding: 'utf8' }).trim()
  void it('for every version and asset', () => {
    for (const v of versions.values()) assert.equal(sh('version', v.name), v.version, v.name)
    for (const p of FILE_PINS) assert.equal(sh('version', p.name), filePinVersion(p), p.name)
    for (const a of assets.filter((x) => x.platform !== 'any')) {
      const version = sh('version', a.name)
      assert.equal(
        sh('asset', a.name, a.platform),
        `${a.sha256} ${expandUrl(a.url, version)}`,
        `${a.name} ${a.platform}`,
      )
    }
  })
  void it('fails for an unknown name', () => {
    assert.throws(() => sh('version', 'no-such-pin'), /no `version no-such-pin` line/)
  })
})

void describe('pins.sh fetch', () => {
  void it('accepts a download whose destination path holds a backslash, as on Windows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pins-fetch-'))
    try {
      const bytes = 'tool bytes'
      const digest = createHash('sha256').update(bytes).digest('hex')
      writeFileSync(
        join(dir, 'pins.txt'),
        `version tool 1.0.0 -\nasset tool any ${digest} https://example.com/tool\n`,
      )
      // A curl stand-in that writes the bytes to its `-o` argument.
      const curl = join(dir, 'curl')
      writeFileSync(
        curl,
        `#!/usr/bin/env bash\nwhile [ "$1" != -o ]; do shift; done\nprintf %s '${bytes}' >"$2"\n`,
      )
      chmodSync(curl, 0o755)
      execFileSync(
        'bash',
        [join(ROOT, 'scripts/pins.sh'), 'fetch', 'tool', 'any', join(dir, 'a\\b')],
        {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env['PATH']}`,
            PINS_FILE: join(dir, 'pins.txt'),
          },
          encoding: 'utf8',
        },
      )
      assert.equal(readFileSync(join(dir, 'a\\b'), 'utf8'), bytes)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

void describe('youngCrates', () => {
  const lock = (...crates) =>
    crates
      .map((c) => {
        const [name, version] = c.split(' ')
        return `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`
      })
      .join('\n')
  const now = Date.parse('2026-12-25T00:00:00Z')
  const index = {
    'https://index.crates.io/zu/ne/zune-core':
      '{"vers":"0.5.5","pubtime":"2026-12-16T00:00:00Z"}\n{"vers":"0.5.6","pubtime":"2026-12-23T12:00:00Z"}\n',
    'https://index.crates.io/3/j/jni': '{"vers":"1.0.0"}\n',
    'https://index.crates.io/2/cc': '{"vers":"1.0.0","pubtime":"2026-12-18T00:00:00Z"}\n',
  }
  const http = { json: assert.fail, text: (url) => Promise.resolve(index[url] ?? assert.fail(url)) }

  void it('names each new version that is too young, undated or not in the index', async () => {
    const after = lock('zune-core 0.5.6', 'jni 1.0.0', 'cc 1.0.0', 'cc 9.9.9')
    assert.deepEqual(await youngCrates('', after, http, now), [
      { crate: 'zune-core 0.5.6', when: '2026-12-23T12:00:00.000Z' },
      { crate: 'jni 1.0.0', when: 'unknown' },
      { crate: 'cc 9.9.9', when: 'unknown' },
    ])
  })

  void it('passes an old enough version and one the base already has', async () => {
    const before = lock('zune-core 0.5.6')
    const after = lock('zune-core 0.5.6', 'zune-core 0.5.5')
    assert.deepEqual(await youngCrates(before, after, http, now), [])
  })

  void it('reads every crates.io crate of the real lock files', () => {
    for (const file of ['src-tauri/Cargo.lock', 'src-tauri/fuzz/Cargo.lock']) {
      const text = readFileSync(join(ROOT, file), 'utf8')
      const names = text.match(/^source = "registry/gm)
      assert.equal(lockedCrates(text).size, names?.length, file)
    }
  })
})

void describe('pins.sh install', () => {
  /** Install `tool` from a `name` download made of `files`, in a sandbox `check` reads. */
  const install = (name, build, check, digest) => {
    const dir = mkdtempSync(join(tmpdir(), 'pins-install-'))
    const stub = (cmd, body) => {
      writeFileSync(join(dir, 'bin', cmd), `#!/usr/bin/env bash\n${body}\n`)
      chmodSync(join(dir, 'bin', cmd), 0o755)
    }
    try {
      mkdirSync(join(dir, 'bin'))
      build(dir, name)
      const bytes = readFileSync(join(dir, name))
      digest ??= createHash('sha256').update(bytes).digest('hex')
      writeFileSync(
        join(dir, 'pins.txt'),
        `version tool 1.2.3 -\nasset tool any ${digest} https://example.com/${name}\n`,
      )
      stub('curl', `while [ "$1" != -o ]; do shift; done\ncp '${join(dir, name)}' "$2"`)
      stub(
        'cargo',
        `echo "$@" >'${join(dir, 'cargo-args')}'\ninstall -m 755 "$0" '${join(dir, 'home/bin/tool')}'`,
      )
      const run = (path = `${join(dir, 'home/bin')}:${join(dir, 'bin')}:${process.env['PATH']}`) =>
        execFileSync('bash', [join(ROOT, 'scripts/pins.sh'), 'install', 'tool'], {
          env: {
            ...process.env,
            PATH: path,
            CARGO_HOME: join(dir, 'home'),
            PINS_FILE: join(dir, 'pins.txt'),
          },
          stdio: 'pipe',
        })
      check(run, dir, stub)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const script = (version) => `#!/usr/bin/env bash\necho "tool ${version}"\n`
  const tarball = (path) => (dir, name) => {
    mkdirSync(join(dir, 'src', path, '..'), { recursive: true })
    writeFileSync(join(dir, 'src', path), script('1.2.3'))
    execFileSync('tar', ['-czf', join(dir, name), '-C', join(dir, 'src'), '.'])
  }
  const installed = (dir) => execFileSync(join(dir, 'home/bin/tool'), { encoding: 'utf8' })

  void it('puts the binary of a tarball or a bare download in ~/.cargo/bin', () => {
    const bare = (dir, name) => writeFileSync(join(dir, name), script('1.2.3'))
    /** @type {[string, (dir: string, name: string) => void][]} */
    const cases = [
      ['tool.tar.gz', tarball('nested/tool')],
      ['tool_linux', bare],
    ]
    for (const [name, build] of cases) {
      install(name, build, (run, dir) => {
        run()
        assert.equal(installed(dir), 'tool 1.2.3\n', name)
      })
    }
  })

  void it('compiles a crate with its own Cargo.lock', () => {
    install('tool-1.2.3.crate', tarball('tool-1.2.3/Cargo.lock'), (run, dir) => {
      run()
      assert.match(
        readFileSync(join(dir, 'cargo-args'), 'utf8'),
        /^install --locked --force --path .*\/tool-1\.2\.3$/m,
      )
    })
  })

  void it('installs nothing from a download that does not match its sha256', () => {
    install(
      'tool.tar.gz',
      tarball('tool'),
      (run, dir) => {
        assert.throws(run, (/** @type {{ stderr: Buffer }} */ e) =>
          /sha256 mismatch for tool/.test(e.stderr.toString()),
        )
        assert.equal(existsSync(join(dir, 'home/bin/tool')), false)
      },
      sha('a'),
    )
  })

  void it('keeps a tool on PATH at the pinned version and replaces any other', () => {
    install('tool.tar.gz', tarball('tool'), (run, dir, stub) => {
      stub('tool', 'echo "tool 1.2.3"')
      run()
      assert.equal(existsSync(join(dir, 'home/bin/tool')), false)
      stub('tool', 'echo "tool 1.2.4"')
      run()
      assert.equal(installed(dir), 'tool 1.2.3\n')
    })
  })

  void it("reads tauri-driver's version from cargo's record of what it installed", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pins-driver-'))
    const run = (version) => {
      writeFileSync(join(dir, 'cargo'), `#!/bin/sh\necho 'tauri-driver v${version} (/crate):'\n`, {
        mode: 0o755,
      })
      return spawnSync('bash', [join(ROOT, 'scripts/pins.sh'), 'install', 'tauri-driver'], {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env['PATH']}`,
          PINS_FILE: join(dir, 'pins.txt'),
        },
        encoding: 'utf8',
      }).stderr
    }
    try {
      writeFileSync(join(dir, 'pins.txt'), 'version tauri-driver 1.2.3 -\n')
      writeFileSync(join(dir, 'tauri-driver'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      assert.equal(run('1.2.3'), '')
      assert.match(run('1.2.2'), /no `asset tauri-driver/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  void it('fails naming an older copy that stays first on PATH', () => {
    install('tool.tar.gz', tarball('tool'), (run, dir, stub) => {
      stub('tool', 'echo "tool 1.2.2"')
      assert.throws(
        () => run(`${join(dir, 'bin')}:${process.env['PATH']}`),
        (/** @type {{ stderr: Buffer }} */ e) =>
          /bin\/tool comes before .* hides tool 1\.2\.3; delete it/.test(e.stderr.toString()),
      )
    })
  })
})

void describe('pins.sh verify-rust', () => {
  const manifest = (...hashes) => hashes.map((h) => `hash = "${sha(h)}"\n`).join('')
  /** Verify a toolchain whose kept manifest has `kept`, against a pinned one with `a` and `b`. */
  const verify = (kept, toolchain = '1.2.3') => {
    const dir = mkdtempSync(join(tmpdir(), 'pins-rust-'))
    try {
      const lib = join(dir, 'rustup/toolchains/1.2.3-x86_64-unknown-linux-gnu/lib/rustlib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(join(lib, 'multirust-channel-manifest.toml'), kept)
      writeFileSync(join(dir, 'channel'), manifest('a', 'b'))
      const digest = createHash('sha256').update(manifest('a', 'b')).digest('hex')
      writeFileSync(join(dir, 'rust-toolchain.toml'), 'channel = "1.2.3"\n')
      writeFileSync(join(dir, 'pins.txt'), `asset rust any ${digest} https://example.com/channel\n`)
      mkdirSync(join(dir, 'bin'))
      writeFileSync(
        join(dir, 'bin/curl'),
        `#!/usr/bin/env bash\nwhile [ "$1" != -o ]; do shift; done\ncp '${join(dir, 'channel')}' "$2"\n`,
      )
      chmodSync(join(dir, 'bin/curl'), 0o755)
      execFileSync('bash', [join(ROOT, 'scripts/pins.sh'), 'verify-rust', toolchain], {
        env: {
          ...process.env,
          PATH: `${join(dir, 'bin')}:${process.env['PATH']}`,
          RUSTUP_HOME: join(dir, 'rustup'),
          PINS_FILE: join(dir, 'pins.txt'),
        },
        stdio: 'pipe',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  void it('accepts a manifest whose hashes are all in the pinned one', () => {
    verify(manifest('b'))
  })

  void it('refuses an unknown hash, a manifest without hashes and another toolchain', () => {
    assert.throws(() => verify(manifest('a', 'c')), /1 component hashes .* are not in/)
    assert.throws(() => verify('xz_url = "x"\n'), /no component hash in/)
    assert.throws(() => verify(manifest('a'), '1.2.4'), /1\.2\.4 is not the pinned rust/)
  })
})

/** Run `pins.sh github-output` on `pinsFile` into a fresh `out`; the lines it wrote. */
const githubOutput = (pinsFile, out) => {
  writeFileSync(out, '')
  execFileSync('bash', [join(ROOT, 'scripts/pins.sh'), 'github-output'], {
    env: { ...process.env, GITHUB_OUTPUT: out, PINS_FILE: pinsFile },
    stdio: 'pipe',
  })
  return readFileSync(out, 'utf8').split('\n').filter(Boolean)
}

/** Call `fn(pinsFile, out)` in a temp dir holding a one-pin pins.txt and `files`. */
const inPinsDir = (files, fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-gh-'))
  try {
    writeFileSync(join(dir, 'pins.txt'), 'version tool-x 1.0.0 -\n')
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return fn(join(dir, 'pins.txt'), join(dir, 'out'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void describe('pins.sh github-output', () => {
  const RUST_TOOLCHAIN = '[toolchain]\n# channel = "0.0.0"\nchannel = "1.90.0"\n'
  const NO_CHANNEL = /no version of rust beside|rust-toolchain\.toml: No such file/

  void it("adds rust-toolchain.toml's channel to the pins", () => {
    const lines = inPinsDir({ 'rust-toolchain.toml': RUST_TOOLCHAIN }, githubOutput)
    assert.deepEqual(lines, ['tool_x=1.0.0', 'rust=1.90.0'])
  })

  void it('fails, writing nothing, when the file has no version', () => {
    for (const files of [{}, { 'rust-toolchain.toml': '[toolchain]\n' }]) {
      inPinsDir(files, (pinsFile, out) => {
        assert.throws(
          () => githubOutput(pinsFile, out),
          (/** @type {{ stderr: Buffer }} */ e) => NO_CHANNEL.test(e.stderr.toString()),
        )
        assert.equal(readFileSync(out, 'utf8'), '')
      })
    }
  })
})

void describe('workflows read versions from pins.txt', () => {
  const { versions } = parsePins(PINS)
  const outputs = new Set(
    inPinsDir({}, (_, out) => githubOutput(join(ROOT, 'pins.txt'), out)).map(
      (l) => l.split('=')[0],
    ),
  )
  const dirs = [
    '.github/workflows',
    ...readdirSync(join(ROOT, '.github/actions')).map((d) => `.github/actions/${d}`),
  ]
  const files = dirs.flatMap((d) =>
    readdirSync(join(ROOT, d))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => join(d, f)),
  )
  void it('names only pins that exist in `steps.pins.outputs.*`', () => {
    for (const f of files) {
      for (const [, name] of readFileSync(join(ROOT, f), 'utf8').matchAll(
        /steps\.pins\.outputs\.([\w]+)/g,
      )) {
        assert.ok(outputs.has(name), `${f}: steps.pins.outputs.${name} is not a pin in pins.txt`)
      }
    }
  })
  void it('hard-codes no version of a pinned tool in a `tool:` list, toolchain, node-version or Android SDK package', () => {
    for (const f of files) {
      for (const line of readFileSync(join(ROOT, f), 'utf8').split('\n')) {
        const tool = line.match(/^\s*tool:\s*(.*)$/)?.[1]
        for (const entry of tool?.split(',') ?? []) {
          const [name, version] = entry.split('@')
          if (versions.has(name))
            assert.match(version ?? '', /steps\.pins\.outputs/, `${f}: ${entry.trim()}`)
        }
        if (/^\s*(toolchain|node-version):\s*\d|\b(ndk|build-tools)[;/]\d/.test(line))
          assert.match(line, /steps\.pins\.outputs/, `${f}: ${line.trim()}`)
      }
    }
  })
})
