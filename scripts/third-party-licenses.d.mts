// types of the parts of third-party-licenses.mjs that vite.config.ts uses
export interface BundledPackage {
  path: string;
  name: string;
  version: string;
  license: string | undefined;
}
export function readBundledPackages(root: string): BundledPackage[];
export function licenseFiles(root: string, packages: BundledPackage[]): Record<string, string>;
