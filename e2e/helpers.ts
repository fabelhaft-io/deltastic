import type { Page } from '@playwright/test';

/**
 * Whether the build under test is the official one (with the imprint and privacy policy): set
 * `DELTASTIC_OFFICIAL` the same as for the build, as CI does.
 */
export const OFFICIAL = process.env.DELTASTIC_OFFICIAL === 'true';

/** Chooses a file for a side (instead of its text box). */
export async function chooseFile(
  page: Page,
  side: 'A' | 'B',
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  await page.getByLabel(`File for side ${side}`, { exact: true }).setInputFiles(file);
}
