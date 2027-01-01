import { createReadStream, globSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { visualizer } from 'rollup-plugin-visualizer'
import { defineConfig, type Plugin } from 'vite'

import { VENDOR_CHUNK_GROUPS } from './scripts/vendor-chunk-groups.ts'

// Paths resolve from `import.meta.dirname`, not `__dirname`: Vite 8's native config
// loader warns on the CommonJS global, and CI keeps warnings on its console.

// #1458: the Playwright e2e suite runs against a static `vite preview`
// production build (not the HMR dev server, which stalled under shard load and
// cascaded a random shard to the CI job cap). One spec — `pdfjs-v6-smoke` —
// imports the pdfjs *API* module straight from `/node_modules/pdfjs-dist/
// legacy/build/pdf.min.mjs`, a URL only the DEV server serves; `vite preview`
// serves `dist/` alone, so that import 404s under preview. Rather than ship a
// dev-only artifact into every release `public/` (the worker is genuinely
// needed at runtime; this API module is not — the app bundles `pdfjs-dist`),
// this preview-only middleware maps that exact URL to the real node_modules
// file. It is wired ONLY when `VITE_E2E=1` (the e2e build), so normal `npm run
// preview` / releases are untouched, and the spec stays byte-for-byte
// unchanged (its asserted behaviour — worker/API version match, real raster —
// is what we want to verify against the prod build).
//
// It also serves every file uncompressed: a test starts the app on an empty
// cache, and the server would compress every file again for each test.
function e2ePreview(): Plugin {
  const URL_PATH = '/node_modules/pdfjs-dist/legacy/build/pdf.min.mjs'
  const realFile = path.resolve(
    realpathSync(path.resolve(import.meta.dirname, 'node_modules')),
    'pdfjs-dist/legacy/build/pdf.min.mjs',
  )
  return {
    name: 'e2e-preview',
    apply: 'serve',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        delete req.headers['accept-encoding']
        // Ignore any query string (`?import`, cache-busters) when matching.
        if (req.url && req.url.split('?')[0] === URL_PATH) {
          res.setHeader('Content-Type', 'text/javascript')
          createReadStream(realFile).pipe(res)
          return
        }
        next()
      })
    },
  }
}

// KaTeX lists a woff and a ttf after each woff2, and Vite ships every file a
// stylesheet names. Every webview the app runs in reads woff2 (Inter ships as
// nothing else), so the other two are dead weight in the binary.
function katexWoff2Only(): Plugin {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform: {
      filter: { id: /katex\.min\.css/ },
      handler(code) {
        const kept = code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '')
        if (/\.(?:woff|ttf)\b/.test(kept))
          this.error('katex.min.css names a font this cannot strip')
        return { code: kept, map: null }
      },
    },
  }
}

// What pdf.js fetches by name while it draws: the decoders of scanned images and the encodings
// of Chinese, Japanese and Korean text. Without them such a page stays blank. The decoders are the
// plain JavaScript ones: the app's security rule refuses WebAssembly. The dev server serves these
// files from `node_modules` itself.
function pdfjsFiles(): Plugin {
  const cwd = path.resolve(import.meta.dirname, 'node_modules/pdfjs-dist')
  const wanted = ['cmaps/*', 'wasm/{*_nowasm_fallback.js,LICENSE_*{JBIG2,OPENJPEG}}']
  return {
    name: 'pdfjs-files',
    apply: 'build',
    generateBundle() {
      for (const file of globSync(wanted, { cwd })) {
        this.emitFile({
          type: 'asset',
          fileName: `pdfjs/${file.replaceAll(path.sep, '/')}`,
          source: readFileSync(path.join(cwd, file)),
        })
      }
    },
  }
}

// https://vite.dev/config/
// Set `ANALYZE=1` (e.g. `ANALYZE=1 npm run build`) to emit a
// `dist/stats.html` bundle treemap from rollup-plugin-visualizer.
// `dist/` is gitignored, so the artefact never ships to the repo.
const analyze = process.env['ANALYZE'] === '1'

// #1458: set by `npm run build:e2e` / `preview:e2e`. Wires the preview
// middleware above. Never set for normal builds/releases.
const e2e = !!process.env['VITE_E2E']

// React Compiler (#887) — full-tree auto-memoization. The tree is NOT
// bail-free, and nothing in this repo measures whether it is: the
// "healthcheck 469/469, 0 bails" claim that stood here until #4469 named a
// script that has never existed, and re-running the plugin by hand refutes
// it. The compiler bails per FUNCTION, on ordinary things — a destructuring
// default in a parameter object pattern, a `try`/`finally` — and on every
// open `react/refs` violation, which is the compiler's own rule (#4469). A
// bail is not a build failure; that function is simply left unoptimised.
// TipTap NodeViews are vanilla DOM. `SelectionBubbleMenu` carries a
// deliberate `'use no memo'` opt-out (#4469) that any future bail-counting
// guard must allow for. `@vitejs/plugin-react` v6 runs on
// rolldown/oxc, so the compiler is wired via the `reactCompilerPreset`
// helper + `@rolldown/plugin-babel` (the v5 `react({ babel })` option no
// longer exists). The preset defaults to `compilationMode: 'infer'`
// (compile every component/hook) and `target: '19'`, which emits imports
// from React 19's built-in `react/compiler-runtime` — no
// `react-compiler-runtime` polyfill needed.
//
// REVERT TOGGLE: set `REACT_COMPILER=0` to disable in one shot (e.g.
// `REACT_COMPILER=0 npm run build`). Defaults to ON.
// OFF under Vitest: unit tests assert behavior (compiler-agnostic — the full suite passes
// identically with it on or off), and coverage must measure SOURCE lines, not the compiler's
// injected `_c(...)` memo-cache branches (generated code that otherwise drags branch/function
// coverage below the gate). The compiler IS exercised by the Playwright e2e suite (real
// vite dev/build output).
const reactCompiler = process.env['REACT_COMPILER'] !== '0' && !process.env['VITEST']

export default defineConfig({
  // On CI the console carries warnings and errors only; the asset listing is info.
  logLevel: process.env['CI'] ? 'warn' : 'info',
  plugins: [
    react(),
    // Scope babel (React Compiler) to component files only. The default
    // include matches all .ts files too; running babel over plain .ts emits
    // codegen (e.g. dropping disambiguating parens around `(x as T) ? a : b`)
    // that the dev server's vite:oxc transformer then fails to re-parse,
    // breaking every e2e run. .jsx/.tsx is where components/hooks live.
    ...(reactCompiler
      ? [babel({ include: /\.[jt]sx(?:$|\?)/, presets: [reactCompilerPreset()] })]
      : []),
    tailwindcss(),
    katexWoff2Only(),
    pdfjsFiles(),
    ...(e2e ? [e2ePreview()] : []),
    ...(analyze
      ? [
          visualizer({
            filename: 'dist/stats.html',
            template: 'treemap',
            gzipSize: true,
            brotliSize: true,
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // Allow Vite to serve files from the REAL `node_modules` directory even
    // when it is a symlink pointing outside the project root (the e2e/CI
    // worktree layout symlinks `node_modules` to the main checkout). Without
    // this, dev-server `/@fs/<realpath>/node_modules/...` asset requests — e.g.
    // KaTeX's `dist/fonts/*.woff2`, referenced by the bundled `katex.min.css`
    // (#1437) — are rejected with a 403 outside the FS allow-list. Harmless in
    // a normal checkout (the realpath is the project's own node_modules) and
    // dev-server-only (production bundles these fonts into `dist/assets`).
    fs: {
      allow: [
        path.resolve(import.meta.dirname),
        realpathSync(path.resolve(import.meta.dirname, 'node_modules')),
      ],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  // 4 is lightningcss's `Features.DirSelector`: rewritten to a list of languages, `:dir()` never
  // matches a `dir="auto"` direction.
  css: { lightningcss: { exclude: 4 } },
  build: {
    // Tauri ships WebKitGTK / WebView2 / WKWebView — all current platform
    // webviews understand ES2023 natively. WebView2 on Windows is
    // Chromium-based and evergreen; `es2023` is a subset it handles
    // natively, so we don't need the old `chrome105` override. Aligns the
    // runtime target with `tsconfig.app.json target: ES2023`, so what Vite
    // emits matches what the type-checker already assumes.
    //
    // (historical): the single uniform target also sidestepped an
    // esbuild worker-pipeline bug at lower targets ('Transforming
    // destructuring … is not supported yet' on discriminated-union
    // narrowing inside workers). That bug class is structurally off the
    // Codepath now that Track B flipped the minifier to `'oxc'`
    // below, but the `es2023` target stays — it's minifier-independent
    // and the type-checker alignment alone is reason enough.
    target: 'es2023',
    // Track B: Vite 8 already runs on Rolldown (oxc-transform +
    // oxc-resolver are on the build path); the minifier is the last
    // remaining non-OXC step in the pipeline. Vite 8 types
    // `BuildOptions.minify` as `boolean | 'oxc' | 'terser' | 'esbuild'`;
    // selecting `'oxc'` aligns the entire production build path with the
    // OXC toolchain. The esbuild worker-pipeline destructuring
    // bug class is structurally off the codepath under `oxc-minify`; the
    // `es2023` target rationale above is minifier-independent and still
    // applies.
    minify: !process.env['TAURI_DEBUG'] ? 'oxc' : false,
    // `E2E_COVERAGE_DIR`: the e2e coverage run maps executed code back to `src/` (`e2e/coverage.ts`).
    sourcemap: !!process.env['TAURI_DEBUG'] || !!process.env['E2E_COVERAGE_DIR'],
    // `scripts/check-bundle-budget.mjs` is the size check for the chunks on the
    // startup path. Vite's generic one fires only on mermaid's own lazily loaded
    // chunk, which loads when a diagram renders.
    chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
    rolldownOptions: {
      // The React Compiler runs through babel by design (the `babel` plugin
      // above), so a note that JS plugins take most of the build restates that
      // on every build.
      checks: { bundlerTimings: false },
      output: {
        // Vendor chunking via Rolldown's native `codeSplitting` (see
        // VENDOR_CHUNK_GROUPS). #2939 — this REPLACES the previous Rollup-compat
        // `manualChunks` function. That function's return value is silently
        // ignored by Rolldown for a module shared between a DYNAMIC chunk and a
        // STATIC one: once the editor stack became dynamically-imported
        // (`RovingEditorHost`), @floating-ui/dom + fast-equals — shared with
        // startup Radix/useEditorState — were pulled INTO the editor chunk and
        // the static side made to import it, dragging the whole ~507 kB editor
        // chunk onto the cold-start path (modulepreloaded). `codeSplitting`
        // groups with explicit `priority` ARE honoured, so the editor chunk now
        // holds only @tiptap/prosemirror and stays lazy. Priority also fixes the
        // nested-dependency problem (deps like react/jsx-runtime shipped under
        // @tiptap/*/node_modules): the higher-priority vendor group wins over the
        // broad editor group, so common runtime deps never anchor the editor
        // chunk to startup.
        codeSplitting: {
          groups: VENDOR_CHUNK_GROUPS,
        },
      },
    },
  },
})
