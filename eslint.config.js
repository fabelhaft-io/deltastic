import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// principle 1 in CLAUDE.md: the app makes no network requests (the production CSP enforces it as well)
const NETWORK_NAMES = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport'];
const NETWORK_GLOBALS = [...NETWORK_NAMES, 'importScripts'].map((name) => ({
  name,
  message: 'deltastic makes no network requests (CLAUDE.md, principle 1).',
}));

// core/ runs in the worker, in tests and later in a CLI: no DOM
const DOM_GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage'].map((name) => ({
  name,
  message: 'core/ must not touch the DOM (CLAUDE.md, Architecture).',
}));

export default defineConfig(
  { ignores: ['dist/', 'coverage/', 'playwright-report/', 'test-results/', 'bench/out/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    languageOptions: { globals: globals.browser },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      'no-restricted-globals': ['error', ...NETWORK_GLOBALS],
      'no-restricted-properties': [
        'error',
        { object: 'navigator', property: 'sendBeacon', message: 'deltastic makes no network requests.' },
        // the same through the global object: window.fetch, self.fetch (in the worker), globalThis.fetch
        ...['window', 'self', 'globalThis'].flatMap((object) =>
          [...NETWORK_NAMES, 'importScripts'].map((property) => ({
            object,
            property,
            message: 'deltastic makes no network requests (CLAUDE.md, principle 1).',
          })),
        ),
      ],
    },
  },
  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', ...NETWORK_GLOBALS, ...DOM_GLOBALS],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/ui/**', '**/worker/**'], message: 'core/ must not depend on ui/ or worker/.' },
            { group: ['react', 'react-dom', 'react-dom/*'], message: 'core/ is framework-free.' },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs', 'e2e/**/*.ts', '*.config.{js,ts}'],
    languageOptions: { globals: globals.node },
  },
);
