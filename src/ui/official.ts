/** Replaced by the build (`define` in `vite.config.ts`, from `DELTASTIC_OFFICIAL`). */
declare const __DELTASTIC_OFFICIAL__: boolean;

/**
 * Whether this is the operator's own hosted instance (GitHub Pages, built by the CI workflow with
 * `DELTASTIC_OFFICIAL=true`). Only that build has the operator's imprint and privacy policy: they name the operator
 * and the host, so they would be wrong in the Docker image or anyone else's build - which leave them out completely
 * (the build replaces this with a literal, and the unused pages are dropped from the bundle).
 */
export const OFFICIAL: boolean = __DELTASTIC_OFFICIAL__;
