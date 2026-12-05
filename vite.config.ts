import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { licenseFiles, readBundledPackages } from './scripts/third-party-licenses.mjs';

/**
 * Content Security Policy of the production build (principle 1 in CLAUDE.md): the app may load its own scripts,
 * styles and images, and nothing may be sent anywhere - `connect-src 'none'` blocks fetch, XHR, WebSocket,
 * EventSource and beacons.
 *
 * It is a `<meta>` tag, not a header, so it works on any static host (GitHub Pages can't set headers). The worker
 * is inlined and started from a `blob:` URL (`?worker&inline`): a blob worker inherits the page's policy, a worker
 * loaded from its own URL would get the (missing) headers of that response and could fetch freely.
 *
 * Only in `vite build`: the dev server needs inline scripts and a WebSocket for hot reloading.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  'worker-src blob:',
  "connect-src 'none'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'deltastic:content-security-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
          injectTo: 'head-prepend',
        },
      ],
    },
  };
}

/**
 * The license files the Licenses page links to (THIRD-PARTY-LICENSES.txt, LICENSE.txt, NOTICE.txt): the build
 * writes them into dist/ (`npm run build`), the dev server answers them from the same code - without this its
 * fallback would answer with the app's index.html.
 */
function devLicenseFiles(): Plugin {
  return {
    name: 'deltastic:dev-license-files',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { base } = server.config;
        const path = (request.url ?? '').split('?')[0] ?? '';
        const name = path.startsWith(base) ? path.slice(base.length) : '';
        const root = process.cwd();
        const text = /^[A-Z-]+.txt$/.test(name) ? licenseFiles(root, readBundledPackages(root))[name] : undefined;
        if (text === undefined) {
          next();
          return;
        }
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.end(text);
      });
    },
  };
}

/** Base path the app is served under: `/` locally, `/deltastic/` on GitHub Pages (set by the CI workflow). */
function basePath(): string {
  const base = process.env.DELTASTIC_BASE ?? '/';
  if (!base.startsWith('/') || !base.endsWith('/')) {
    throw new Error(`DELTASTIC_BASE must start and end with "/", got "${base}"`);
  }
  return base;
}

/**
 * Whether this is the operator's own hosted instance (`DELTASTIC_OFFICIAL=true`, set by the CI workflow for GitHub
 * Pages): only then the build has the imprint and privacy policy (`src/ui/official.ts`). Unset: any other build.
 */
function official(): boolean {
  const value = process.env.DELTASTIC_OFFICIAL ?? 'false';
  if (value !== 'true' && value !== 'false') {
    throw new Error(`DELTASTIC_OFFICIAL must be "true" or "false", got "${value}"`);
  }
  return value === 'true';
}

export default defineConfig({
  base: basePath(),
  define: { __DELTASTIC_OFFICIAL__: JSON.stringify(official()) },
  plugins: [react(), contentSecurityPolicy(), devLicenseFiles()],
  build: {
    target: 'es2022',
    // the polyfill fetch()es modules, which connect-src 'none' forbids; every supported browser has modulepreload
    modulePreload: { polyfill: false },
  },
  preview: { port: 4173, strictPort: true },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs'],
    environment: 'node',
  },
});
