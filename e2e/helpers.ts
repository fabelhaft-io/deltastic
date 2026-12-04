import type { Page } from '@playwright/test';

/** Chooses a file for a side (instead of its text box). */
export async function chooseFile(
  page: Page,
  side: 'A' | 'B',
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  await page.getByLabel(`File for side ${side}`, { exact: true }).setInputFiles(file);
}
