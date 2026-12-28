/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { svelteTesting } from '@testing-library/svelte/vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// BASE : "/lifelog/" pour GitHub Pages, "/" quand la PWA est servie par le serveur.
const base = process.env.LIFELOG_BASE ?? './';

// Commit shown next to the version in About. Nix passes LIFELOG_COMMIT (no .git in the sandbox),
// GitHub Actions sets GITHUB_SHA, otherwise ask git.
function commit(): string {
  if (process.env.LIFELOG_COMMIT) return process.env.LIFELOG_COMMIT;
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'dev';
  }
}

/** The code of a connector (`../connectors/<id>/app`) is outside this package: its bare imports (`svelte`,
    testing libraries…) are looked up from here, where `node_modules` is. */
function connectorDeps(): Plugin {
  const here = fileURLToPath(new URL('./package.json', import.meta.url));
  const outside = fileURLToPath(new URL('../connectors/', import.meta.url));
  return {
    name: 'lifelog-connector-deps',
    async resolveId(id, importer, options) {
      if (!importer?.startsWith(outside) || /^([./]|@app|@connectors)/.test(id)) return null;
      return (await this.resolve(id, here, { ...options, skipSelf: true })) ?? null;
    },
  };
}

/** Writes `version.json` (version and commit of this build) next to index.html. Never precached:
    the app reads it from the server to know whether it runs the latest build (src/lib/pwa.svelte.ts). */
function versionFile(): Plugin {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  return {
    name: 'lifelog-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version, commit: commit() }) });
    },
  };
}

export default defineConfig({
  base,
  define: {
    // "solo" : version GitHub Pages, jamais de serveur. "auto" : détecte le serveur LifeLog.
    __LIFELOG_MODE__: JSON.stringify(process.env.LIFELOG_MODE === 'solo' ? 'solo' : 'auto'),
    __LIFELOG_COMMIT__: JSON.stringify(commit()),
  },
  plugins: [
    connectorDeps(),
    svelte(),
    versionFile(),
    // Tests only: Svelte's browser build and DOM cleanup after each test.
    svelteTesting(),
    VitePWA({
      // "prompt": the new version waits for the user's OK (see src/lib/pwa.svelte.ts), so that a
      // reload never interrupts an entry. Registration is done by that module.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: [
        'favicon.svg',
        'icon.svg',
        'icon-192.png',
        'icon-512.png',
        'icon-maskable-512.png',
        'apple-touch-icon.png',
      ],
      manifest: {
        name: 'LifeLog',
        short_name: 'LifeLog',
        description: 'Compte ce qui compte. Tes habitudes, tes tuiles, tes données.',
        theme_color: '#5b3df5',
        background_color: '#f6f4ff',
        display: 'standalone',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,json,woff2}'],
        // Read from the network to compare with the running build: a cached copy would always match.
        globIgnores: ['**/node_modules/**/*', 'version.json'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/api\//, /^\/auth\//, /^\/hooks\//],
      },
    }),
  ],
  resolve: {
    // The screens and code of a connector live in ../connectors/<id>/app and import the app by `@app`.
    alias: {
      '@app': fileURLToPath(new URL('./src', import.meta.url)),
      '@connectors': fileURLToPath(new URL('../connectors', import.meta.url)),
    },
  },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    // Vitest empties style sheets; touch-target.test.ts reads this one.
    css: { include: [/app\.css/] },
    include: ['src/**/*.test.ts', '../connectors/*/app/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,svelte}', '../connectors/*/app/**/*.{ts,svelte}'],
      allowExternal: true,
      exclude: [
        'src/**/*.test.ts',
        '../connectors/**/*.test.ts',
        'src/test/**',
        // Entry point: mounts the app and nothing else.
        'src/main.ts',
        'src/vite-env.d.ts',
      ],
      reporter: ['text-summary', 'text', 'html'],
      // CI fails below this: every new feature comes with its tests.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
  },
  server: {
    // The connectors (manifests, strings, screens) live in ../connectors.
    fs: { allow: ['..'] },
    proxy: { '/api': 'http://127.0.0.1:8080', '/auth': 'http://127.0.0.1:8080', '/hooks': 'http://127.0.0.1:8080' },
  },
});
