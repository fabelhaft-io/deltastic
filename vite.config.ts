import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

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

/** Base path the app is served under: `/` locally, `/deltastic/` on GitHub Pages (set by the CI workflow). */
function basePath(): string {
  const base = process.env.DELTASTIC_BASE ?? '/';
  if (!base.startsWith('/') || !base.endsWith('/')) {
    throw new Error(`DELTASTIC_BASE must start and end with "/", got "${base}"`);
  }
  return base;
}

export default defineConfig({
  base: basePath(),
  plugins: [react(), contentSecurityPolicy()],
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
