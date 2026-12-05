/** Hashing shared by the tree and table diffs. */

/** A mixed 53-bit hash (two 32-bit lanes; the second contributes 21 bits) - safe as a Number and a Map key. */
export const TWO_32 = 4294967296;

export function hashString(text: string, seed: number): [number, number] {
  let h1 = 0x811c9dc5 ^ seed;
  let h2 = 0x9747b28c ^ Math.imul(seed, 0x5bd1e995);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  return [h1 >>> 0, h2 >>> 0];
}

export function finish(h1: number, h2: number): number {
  let a = h1 >>> 0;
  let b = h2 >>> 0;
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
  a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  a ^= a >>> 16;
  b = Math.imul(b ^ (b >>> 16), 0x7feb352d);
  b = Math.imul(b ^ (b >>> 15), 0x846ca68b);
  b ^= b >>> 16;
  return (b >>> 11) * TWO_32 + (a >>> 0);
}

/** The two lanes of a finished hash, for combining. */
export function lanes(hash: number): [number, number] {
  return [(hash % TWO_32) >>> 0, Math.floor(hash / TWO_32) >>> 0];
}
