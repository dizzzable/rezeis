/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'
import os from 'node:os'
import { adminPrecache } from './scripts/admin-precache'

const precache = adminPrecache()

export default defineConfig({
  optimizeDeps: { exclude: ['@paper-design/shaders-react'] },
  plugins: [
    {
      // Paper 0.0.77 passes a freshly created Image directly to WebGL.
      // WebKit can still be decoding it. Pass the same embedded data URL
      // through Paper's own async image loader, without any remote fetch.
      name: 'paper-wait-for-noise-texture',
      enforce: 'pre',
      transform(code, id) {
        const file = id.replaceAll('\\', '/').split('?')[0]
        if (!/\/@paper-design\/shaders-react\/dist\/shaders\/(warp|grain-gradient|metaballs)\.js$/.test(file)) return
        const direct = 'u_noiseTexture: getShaderNoiseTexture()'
        if (!code.includes(direct)) return
        return { code: code.replace(direct, direct + '?.src'), map: null }
      },
    },
    tailwindcss(),
    react(),
    precache.plugin,
    VitePWA({
      strategies: 'injectManifest',
      integration: {
        // Keep the worker in one file using Vite 8's output option.
        configureCustomSWViteBuild({ build }) {
          const output = build?.rollupOptions?.output
          if (output && !Array.isArray(output) && output.inlineDynamicImports === true) {
            delete output.inlineDynamicImports
            output.codeSplitting = false
          }
        },
      },
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: false, // own manifest.webmanifest in public/
      injectManifest: {
        globPatterns: [
          'index.html', 'manifest.webmanifest', '*.svg', 'icons/**/*.{ico,png,svg}',
          'assets/**/*.{js,css}',
          // First install starts after these two sign-in fonts have already loaded.
          'assets/geist-{latin,cyrillic}-wght-normal-*.woff2',
        ],
        manifestTransforms: [precache.filter],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    sourcemap: 'hidden',
    // `vendor-three` (950,826 B raw / 249,022 B gzip in this tree) is the
    // largest vendor bundle and is only ever pulled in when an operator
    // opts into a heavy 3D background. We raise the warning threshold past
    // it so the rest of the build output stays signal-noise free.
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          // ── The always-loaded theme stores travel with the state layer
          // they are built on.
          //
          // They live in the entry chunk when only the shell reads them
          // (AppearanceProvider, EffectsProvider). As soon as a LAZY page
          // reads one as well — the analytics surfaces card asks whether the
          // operator has animations on — rolldown lifts it into a chunk of
          // its own, and the entry then has to preload it: two more requests
          // on the login route for 3.9 KB, which is what took the eager chunk
          // count from 14 to 16 and tripped the build-graph check. Naming them
          // here puts them inside the eager vendor-state chunk instead —
          // same bytes, no extra request, and the zustand singleton these
          // stores are built on is in that very chunk.
          //
          // The theme and glass stores, and the background catalogue the glass
          // store reads, joined the first two for the same reason once the
          // admin shell became a lazy chunk (router.tsx): the shell reads all
          // three, and without a rule rolldown lifted them into a 22 KB chunk
          // of their own on the login route.
          if (
            id.includes('/src/lib/theme/appearance-store') ||
            id.includes('/src/lib/theme/effects-store') ||
            id.includes('/src/lib/theme/theme-store') ||
            id.includes('/src/lib/theme/glass-store') ||
            id.includes('/src/features/appearance/background-controls')
          ) {
            return 'vendor-state'
          }

          // ── Small first-party modules the entry loads anyway, in one chunk.
          //
          // Each of these is already on the login route (the shell, the error
          // boundary, the i18n bootstrap) and used to sit inside the entry
          // chunk. Then a NESTED lazy page — loaded lazily by another lazy page,
          // like the roles tab inside «Администраторы» — imported them too.
          // Rolldown cannot prove the entry is loaded before a nested chunk, so
          // it lifted every module the two share into a chunk of its own: eight
          // chunks of 0.2–6 KB, taking the login route from 14 eager chunks to 22,
          // over the build-graph ceiling of 15. (`utils` and `remnawave-icon` had
          // been lifted the same way long before.) Named here, they travel
          // together: the same bytes, one request.
          //
          // List a module here ONLY if the entry imports it statically. Anything
          // else would ride onto the login route with the group.
          //
          // That rule is why `badge`, `dialog` and `remnawave-icon` are no longer
          // listed: only the admin shell imported them, and the shell is lazy
          // now. Left here, the dialog alone kept Radix Dialog, react-remove-
          // scroll and the focus scope (~20 KB) on /sign-in, which renders no
          // dialog. `lazy-chunk` joined for the opposite reason: the router
          // imports it statically AND the lazy shell does too, which lifted it
          // into a 738 B chunk of its own.
          if (
            [
              '/src/lib/utils.ts',
              '/src/lib/translate-error.ts',
              '/src/lib/locale-storage.ts',
              '/src/lib/lazy-chunk.ts',
              '/src/i18n/i18n.ts',
              '/src/components/ui/alert.tsx',
              '/src/components/ui/button.tsx',
              '/src/components/ui/skeleton.tsx',
              '/src/components/ui/tooltip.tsx',
            ].some((module) => id.endsWith(module))
          ) {
            return 'app-core'
          }

          // ── The shadcn wrappers the admin shell renders, with the Radix
          // primitives they wrap (the `vendor-ui` rule below).
          //
          // Left to rolldown, each is a chunk of its own, shared by the shell
          // and the pages: seven of the 23 requests the lazy shell cost over
          // the eager set. Over HTTP/1.1 — six sockets per host, first come
          // first served — the shell's requests go out alongside the session
          // check, and `/me` queued behind them. Every wrapper here imports
          // only modules that already have a group (Radix, lucide, cva,
          // react-i18next, lib/utils), so the group pulls nothing else in.
          // A module with an ungrouped dependency must not be added: rolldown
          // brings a group's ungrouped dependencies along, and a trial that
          // grouped the shell's own modules this way pulled the API client
          // in, and with it the whole frame onto /sign-in.
          if (
            [
              '/src/components/ui/avatar.tsx',
              '/src/components/ui/badge.tsx',
              '/src/components/ui/dialog.tsx',
              '/src/components/ui/dropdown-menu.tsx',
              '/src/components/ui/popover.tsx',
              '/src/components/ui/scroll-area.tsx',
              '/src/components/ui/sheet.tsx',
            ].some((module) => id.endsWith(module))
          ) {
            return 'vendor-ui'
          }

          // ── Small modules the admin shell shares with the pages, in one
          // chunk instead of five — for the same `/me` as above.
          //
          // ONLY modules that import nothing at all. A group takes its
          // dependencies with it even when another group claims them: a trial
          // that added `admin-nav-config` (it imports lucide icons) moved the
          // icons out of `vendor-icons` into this group; the error boundary's
          // icons went with them, and the entry then loaded the group on
          // /sign-in. `scripts/check-build-graph.mjs` failed that build.
          // None of the five is reachable from the entry, /sign-in,
          // /change-password or the not-found page.
          if (
            [
              '/src/lib/admin-query-keys.ts',
              '/src/lib/admin-pwa-icon.ts',
              '/src/lib/copy-to-clipboard.ts',
              '/src/features/payments/payments-filters.ts',
              '/src/components/quick-search/search-text.ts',
            ].some((module) => id.endsWith(module))
          ) {
            return 'shell-kit'
          }

          if (id.includes('node_modules')) {
            // Country-flag assets are emitted as URL strings via
            // `import.meta.glob`, so they don't show up here. The page-level
            // dictionary that maps "DE" → "/assets/DE-…svg" is small and
            // can stay co-located with the Remnawave page chunk.

            // ── State layer (zustand + its use-sync-external-store shim).
            // MUST be split out explicitly: zustand is shared between the
            // always-loaded app stores (auth/glass/appearance) and
            // @react-three/fiber, so without a rule of its own rolldown
            // buckets it into `vendor-three` — which made the eager
            // `admin-session` chunk drag ~950 KB of three.js onto the
            // login route. A dedicated ~12 KB chunk keeps the state layer
            // eager and the 3D stack lazy. (Nested copies, e.g.
            // @xyflow/react's own zustand, land here too — a few KB of
            // duplication is cheaper than another accidental 3D pull.)
            if (id.includes('/zustand/') || id.includes('use-sync-external-store')) {
              return 'vendor-state'
            }

            // ── 3D / GPU-effects libraries — only loaded when the
            // operator turns on a React-Bits background. Keep them
            // out of the core bundle entirely.
            // `ogl` is a tiny standalone WebGL lib used by the DEFAULT
            // `liquidChrome` background — keep it out of the heavy three.js
            // chunk so turning that background on pulls ~60 KB, not ~950 KB.
            // (Since the background only mounts post-auth, the login route
            // itself loads none of these.)
            if (id.includes('/ogl/')) {
              return 'vendor-ogl'
            }
            if (
              id.includes('/three/') ||
              id.includes('@react-three/') ||
              id.includes('/postprocessing/') ||
              id.includes('/maath/')
            ) {
              return 'vendor-three'
            }
            if (id.includes('/gsap/') || id.includes('@gsap/react')) {
              return 'vendor-gsap'
            }
            // React core. Match whole path segments — a bare '/react/'
            // also matches scoped packages named "react" (@xyflow/react,
            // @number-flow/react), which used to drag React Flow into this
            // always-preloaded chunk instead of the lazy bot-map page.
            //
            // ⚠ THIS NAME IS NOT WHERE REACT ENDS UP. Measured on this tree by
            // sourcemap attribution: the emitted `vendor-react` chunk holds
            // react-dom, scheduler and react-router. React ITSELF —
            // react/index.js, react/jsx-runtime.js and both cjs/*.production.js
            // — is emitted into `vendor-data`, reached through the CJS interop
            // of react-query and react-hook-form, exactly the mechanism that
            // once put React in `vendor-charts`. (`vendor-forms` below is the
            // same story and is not emitted as a chunk at all: react-hook-form
            // and @hookform/resolvers ride in `vendor-data` too.)
            //
            // Harmless today — one copy, and `vendor-data` is eager, so React
            // is still render-blocking as it must be. It stops being harmless
            // the moment someone "splits zod/axios out of the eager set": React
            // travels with THEM, not with the chunk named after it, and would
            // follow them into a lazy chunk. `scripts/check-build-graph.mjs`
            // states that invariant over the EMITTED graph (EAGER_SINGLETONS:
            // exactly one copy, on the render-blocking graph) because that is
            // where it is true. Do not trust these names; re-run
            // `npm run check:build-graph` after touching any group below.
            if (
              /\/node_modules\/(?:react|react-dom|scheduler)\//.test(id) ||
              id.includes('react-router')
            ) {
              return 'vendor-react'
            }
            // Data layer. Must stay EAGER: React is emitted into this chunk
            // (see above), so making it lazy takes React off the login route.
            if (
              id.includes('@tanstack/react-query') ||
              id.includes('/zod/') ||
              id.includes('/axios/')
            ) {
              return 'vendor-data'
            }
            // Radix UI primitives — except the two the sign-in form renders.
            //
            // The label (the form's field labels) and the separator (the line
            // above the OAuth buttons) are the only Radix pieces /sign-in draws.
            // Inside this group they made the sign-in page chunk import all of
            // `vendor-ui` — Select, the menus, Dialog, ScrollArea, ~110 KB — so
            // the group stayed on the route even after it left the render-
            // blocking graph with the admin shell. Left to rolldown, each rides
            // in the small shared chunk of its shadcn wrapper instead. The
            // build-graph guard audits the sign-in page's own imports for this.
            if (
              id.includes('@radix-ui/react-label/') ||
              id.includes('@radix-ui/react-separator/')
            ) {
              return undefined
            }
            if (id.includes('@radix-ui/')) {
              return 'vendor-ui'
            }
            // ── Charts: deliberately NOT a manual chunk.
            // recharts/d3/victory are only imported by lazy route chunks
            // (analytics, dashboard, fraud, partners, payments, referrals,
            // advertising, appearance), so rolldown already emits them as
            // shared chunks reachable only from those routes.
            // Forcing them into one `vendor-charts` group did the opposite:
            // recharts pulls React through CJS interop, rolldown copies
            // React's CJS entry into the group, and the entry chunk then
            // binds two of its React imports to that copy — which made the
            // 449 KB chart bundle a `modulepreload` on the login route.
            // Measured on this tree: dropping the group takes the eager
            // login payload from 1,695,875 B raw / 499,321 B gzip across 13
            // chunks to 1,259,928 B / 375,533 B across 12, for +3.6 KB of
            // total build output. Do not "tidy" this back into a group
            // without re-checking dist/index.html's preload list.
            // Forms
            if (id.includes('react-hook-form') || id.includes('@hookform/')) {
              return 'vendor-forms'
            }
            // i18n
            if (id.includes('i18next') || id.includes('react-i18next')) {
              return 'vendor-i18n'
            }
            // Date helpers
            if (id.includes('date-fns') || id.includes('react-day-picker')) {
              return 'vendor-dates'
            }
            // Icons — heavy because of tree-shaking quirks across pages
            if (id.includes('lucide-react') || id.includes('react-icons')) {
              return 'vendor-icons'
            }
            // Animation primitive (Motion / framer-motion-fork)
            // Match the package boundary, never the name of the checkout.
            // A parent directory named "motion" otherwise bundles every dependency here.
            if (/(?:^|\/)node_modules\/(?:motion|motion-dom|motion-utils)\//.test(id)) {
              return 'vendor-motion'
            }
            // Remaining UI utilities. Only what the login route needs anyway:
            // the group is eager because `sonner` is (the Toaster lives in
            // providers.tsx), so anything else named here rides onto /sign-in
            // with it. `cmdk` did exactly that — 11 KB of command palette that
            // only the plan form and the timezone picker use — and `vaul` is not
            // imported at all. Both are left to rolldown now.
            if (
              id.includes('class-variance-authority') ||
              id.includes('clsx') ||
              id.includes('tailwind-merge') ||
              id.includes('sonner')
            ) {
              return 'vendor-ui-utils'
            }
          }
          return undefined
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup-tests.ts'],
    // ── Node's own Web Storage must not shadow jsdom's ──────────────────────
    //
    // Node 25 turned `localStorage` and `sessionStorage` on by default. On
    // Node 26 they are accessors on `globalThis`, and vitest's jsdom
    // environment copies a jsdom property onto the global only when the global
    // does not already have it (`getWindowKeys` skips every `k in global` that
    // is not on its short list of DOM class names — `Storage` is on it,
    // `localStorage` and `sessionStorage` are not). So under Node 26 a spec
    // saw NODE's storage: `localStorage` was `undefined` without
    // `--localstorage-file`, and `sessionStorage` was Node's own object, a
    // different class from jsdom's `Storage`. Everything a spec does to
    // `Storage.prototype` — the «storage that throws» specs in
    // `lib/lazy-chunk.test.ts` and
    // `features/dashboard/dashboard-online-trend.test.tsx` — then touched a
    // prototype the instance the code reads does not inherit from, and the
    // stub never fired. Node 24 had neither global, which is why CI passed.
    //
    // Switching Node's storage off in the test workers puts the world back as
    // the specs were written for it: the only `localStorage` is jsdom's, per
    // test file, and it can be stubbed. It is a worker flag and not a setup
    // file on purpose — the setup file runs after the environment has decided
    // which storage to expose. Browsers are untouched; this is the test
    // process only.
    execArgv: ['--no-experimental-webstorage'],
    // ── Worker cap. The problem here is OVERSUBSCRIPTION, not parallelism. ──
    //
    // Uncapped, vitest takes one worker per core (16 here) and each one pays
    // for its own jsdom and its own copy of the module graph. Measured on this
    // tree, 201 files, on an OTHERWISE IDLE machine — the cumulative figures
    // are vitest's own, summed across workers:
    //
    //     workers   wall     transform+import+tests+environment
    //        4      111s      ~301s
    //        8       69s      ~365s
    //       16       64s      ~910s
    //
    // Read the right-hand column before "optimising" the left one. Going from
    // 8 to 16 does roughly 2.5x the actual work to run the same 3239 tests —
    // sixteen jsdom environments and sixteen module graphs — and buys 5s, and
    // only buys it when all sixteen cores happen to be idle. That is the
    // exception, not the rule: the same machine is also running this repo's
    // backend suite, a build, an editor, or a second copy of this suite. On a
    // machine already busy the uncapped run went RED —
    // referral-eligible-plans-catalog blew its `findByRole` timeout waiting
    // for a chip that renders in ~2s in isolation, and another run put a
    // branding test at 76s. Nothing is wrong with those tests; every `waitFor`
    // in the suite is racing a machine that has been oversold.
    //
    // 8 leaves half the box free, which is what actually stops those timeouts,
    // and gives up 5s against uncapped to do it. 4 was measured too and is not
    // chosen: it buys safety beyond what the contention needs and costs 42s on
    // an idle machine — nearly double 8 — for no observed stability gain.
    //
    // Tune this for a developer running the suite, not for whatever is
    // saturating the machine this week. A number picked while several other
    // processes were hammering the box is an anecdote, not a measurement; the
    // table above was taken on an idle one, and so should its replacement be.
    //
    // ⚠ The symptom that costs the most time to diagnose: when a worker dies
    // under memory pressure, vitest's summary reads
    //
    //     Test Files  214 passed (215)
    //
    // — a total one higher than the passed count, with NOTHING listed as
    // failed and, depending on the reporter, exit code 0. That gap is a test
    // file whose worker was killed, not a file that passed. If you ever see
    // `N passed (N+1)`, you are looking at a dead worker, not a green run;
    // re-run with a lower cap rather than trusting the summary.
    //
    // An explicit `--maxWorkers` on the command line still wins — CLI options
    // override the config file — so bisecting with 1, 4 or 16 needs no edit
    // here.
    // 8 is the cap for THIS machine (16 cores). It is a ceiling, not a
    // floor: a CI runner has 2-4 vCPUs, and 8 workers there oversubscribe
    // it 2-4x — which is exactly the red run described above. It happened
    // for real on 23.08.2026: referral-eligible-plans-catalog, branding,
    // payments-tab-permissions and quick-search-overlay all blew their
    // `waitFor` on the hosted runner while the same suite was green here.
    // The prediction three paragraphs up was right; the number simply did
    // not follow the box it was running on. Now it does.
    maxWorkers: Math.max(1, Math.min(8, (os.availableParallelism?.() ?? os.cpus().length) - 1)),
    // jsdom + Recharts/userEvent heavy specs occasionally exceed the 5s default
    // under parallel worker contention (they finish in ~2s in isolation). A
    // genuinely hung test still fails — this just matches the threshold to the
    // environment so CI isn't flaky.
    testTimeout: 15000,
    coverage: {
      provider: 'v8',
      // Individual CI shards supply V8 data. Only the merge sees the whole
      // suite and applies the same thresholds as a local coverage run.
      thresholds: process.env.VITEST_COVERAGE_SHARD === '1' ? undefined : {
        lines: 60,
        branches: 60,
        functions: 60,
        statements: 60,
      },
      exclude: [
        'src/test/**',
        'src/**/*.test.{ts,tsx}',
        'src/**/*.spec.{ts,tsx}',
        '**/*.d.ts',
        'node_modules/**',
      ],
    },
  },
})
