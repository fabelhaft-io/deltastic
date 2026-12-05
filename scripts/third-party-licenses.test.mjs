import { describe, expect, it } from 'vitest';
import { bundledPackages, isAllowed, licenseFiles, readBundledPackages } from './third-party-licenses.mjs';

describe('isAllowed', () => {
  it('accepts permissive licenses and combinations of them', () => {
    expect(isAllowed('MIT')).toBe(true);
    expect(isAllowed('Apache-2.0')).toBe(true);
    expect(isAllowed('(MIT OR Apache-2.0)')).toBe(true);
    expect(isAllowed('MIT AND ISC')).toBe(true);
    expect(isAllowed('(GPL-3.0-only OR MIT)')).toBe(true);
  });

  it('rejects copyleft, unknown, missing and nested expressions', () => {
    expect(isAllowed('GPL-3.0-only')).toBe(false);
    expect(isAllowed('MIT AND GPL-2.0-only')).toBe(false);
    expect(isAllowed('SEE LICENSE IN LICENSE.md')).toBe(false);
    expect(isAllowed(undefined)).toBe(false);
    expect(isAllowed('')).toBe(false);
    expect(isAllowed('MIT AND (ISC OR GPL-3.0-only)')).toBe(false);
  });
});

describe('bundledPackages', () => {
  it('lists only non-dev packages, nested ones by their own name', () => {
    const lock = {
      packages: {
        '': { name: 'deltastic' },
        'node_modules/react': { version: '19.0.0', license: 'MIT' },
        'node_modules/vite': { version: '8.0.0', license: 'MIT', dev: true },
        'node_modules/fsevents': { version: '2.0.0', license: 'MIT', devOptional: true },
        'node_modules/a/node_modules/b': { version: '1.0.0', license: 'ISC' },
      },
    };
    expect(bundledPackages(lock).map((pkg) => `${pkg.name}@${pkg.version}`)).toEqual(['b@1.0.0', 'react@19.0.0']);
  });
});

describe('licenseFiles', () => {
  // what the build writes into dist/ and the dev server answers (vite.config.ts): the files the Licenses page links
  it('gives the three linked files of this project, every bundled package with its license', () => {
    const root = process.cwd();
    const packages = readBundledPackages(root);
    const files = licenseFiles(root, packages);
    expect(Object.keys(files).sort()).toEqual(['LICENSE.txt', 'NOTICE.txt', 'THIRD-PARTY-LICENSES.txt']);
    expect(files['LICENSE.txt']).toContain('Apache License');
    for (const pkg of packages) {
      expect(files['THIRD-PARTY-LICENSES.txt']).toContain(`${pkg.name}@${pkg.version} - ${pkg.license}`);
    }
  });
});
