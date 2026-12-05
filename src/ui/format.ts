const number = new Intl.NumberFormat('en');
const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
// gigabytes with two digits: limits like 1.25 GB must not read as 1.3 GB
const decimalGb = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function formatNumber(value: number): string {
  return number.format(value);
}

const UNITS = ['KB', 'MB', 'GB'] as const;

/**
 * Decimal units (1 KB = 1,000 B): whole bytes, one decimal for KB / MB, two for GB. The value is rounded before the
 * unit is chosen, so 999,999 B reads "1 MB", never "1,000 KB".
 */
export function formatBytes(bytes: number): string {
  if (Math.round(bytes) < 1000) {
    return `${number.format(Math.round(bytes))} B`;
  }
  let value = bytes / 1000;
  for (let unit = 0; ; unit++) {
    const last = unit === UNITS.length - 1;
    const scale = last ? 100 : 10;
    const rounded = Math.round(value * scale) / scale;
    if (rounded < 1000 || last) {
      return `${(last ? decimalGb : decimal).format(rounded)} ${UNITS[unit]}`;
    }
    value /= 1000;
  }
}
