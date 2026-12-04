/**
 * Licenses of everything that can end up in the app bundle: every package in package-lock.json that is not a
 * dev-only dependency (CLAUDE.md, principle 5).
 *
 *   node scripts/third-party-licenses.mjs --check      fail on a non-permissive or missing license
 *   node scripts/third-party-licenses.mjs --out dist   check, then write dist/THIRD-PARTY-LICENSES.txt and copy
 *                                                      LICENSE / NOTICE to dist/LICENSE.txt / dist/NOTICE.txt
 *
 * Over-inclusive on purpose: a runtime dependency that tree-shaking removes completely is still listed.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** SPDX ids allowed for bundled code. Anything else needs a decision (and an update of CLAUDE.md). */
export const ALLOWED_LICENSES = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
]);

/**
 * Whether an SPDX expression is allowed: `MIT`, `(MIT OR Apache-2.0)`, `MIT AND ISC`. Nested parentheses are
 * not evaluated and count as not allowed - review those by hand.
 */
export function isAllowed(expression) {
  if (typeof expression !== 'string' || expression.trim() === '') {
    return false;
  }
  let text = expression.trim();
  if (text.startsWith('(') && text.endsWith(')')) {
    text = text.slice(1, -1).trim();
  }
  if (text.includes('(') || text.includes(')')) {
    return false;
  }
  return text
    .split(/\s+OR\s+/)
    .some((alternative) => alternative.split(/\s+AND\s+/).every((id) => ALLOWED_LICENSES.has(id.trim())));
}

/** Non-dev packages from a package-lock.json (lockfile v2 / v3), sorted by name. */
export function bundledPackages(lock) {
  return Object.entries(lock.packages ?? {})
    .filter(([path, entry]) => path.startsWith('node_modules/') && !entry.dev && !entry.devOptional)
    .map(([path, entry]) => ({
      path,
      name: entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length),
      version: entry.version,
      license: entry.license,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

function licenseTexts(root, path) {
  const dir = join(root, path);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file))
    .sort()
    .map((file) => readFileSync(join(dir, file), 'utf8').trim());
}

function declaredLicense(root, pkg) {
  if (pkg.license) {
    return pkg.license;
  }
  const manifest = join(root, pkg.path, 'package.json');
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).license : undefined;
}

function main(argv) {
  const root = process.cwd();
  const outIndex = argv.indexOf('--out');
  const outDir = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!argv.includes('--check') && !outDir) {
    console.error('usage: third-party-licenses.mjs --check | --out <dir>');
    process.exit(2);
  }

  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const packages = bundledPackages(lock).map((pkg) => ({ ...pkg, license: declaredLicense(root, pkg) }));

  const violations = packages.filter((pkg) => !isAllowed(pkg.license));
  if (violations.length > 0) {
    console.error('Bundled dependencies with a license that is not allowed (CLAUDE.md, principle 5):');
    for (const pkg of violations) {
      console.error(`  ${pkg.name}@${pkg.version}: ${pkg.license ?? '(no license declared)'}`);
    }
    process.exit(1);
  }
  console.log(`third-party licenses: ${packages.length} bundled package(s), all allowed`);

  if (outDir) {
    const sections = packages.map((pkg) => {
      const texts = licenseTexts(root, pkg.path);
      const body = texts.length > 0 ? texts.join('\n\n') : '(the package ships no license file)';
      return `${pkg.name}@${pkg.version} - ${pkg.license}\n${'-'.repeat(78)}\n${body}`;
    });
    const header =
      'deltastic bundles the following open-source packages.\n' +
      'deltastic itself is licensed under the Apache License 2.0, see LICENSE.txt and NOTICE.txt.\n';
    writeFileSync(join(outDir, 'THIRD-PARTY-LICENSES.txt'), `${header}\n\n${sections.join('\n\n\n')}\n`);
    copyFileSync(join(root, 'LICENSE'), join(outDir, 'LICENSE.txt'));
    copyFileSync(join(root, 'NOTICE'), join(outDir, 'NOTICE.txt'));
    console.log(`wrote ${join(outDir, 'THIRD-PARTY-LICENSES.txt')}, LICENSE.txt, NOTICE.txt`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
