/**
 * Shamir secret sharing over GF(256) for XRPL PREIMAGE-SHA-256 preimages.
 * Field: AES polynomial 0x11b. Arithmetic is table-free (no log/exp lookup tables).
 * Uses node:crypto only. Unaudited. Test networks only.
 */
import crypto from 'node:crypto';

/** XRPL PREIMAGE-SHA-256 preimage length used by CorvusZK escrows. */
export const PREIMAGE_BYTES = 32;
export const MIN_THRESHOLD = 2;
export const MAX_SHARES = 255;

export type Share = {
  /** Non-zero x-coordinate in 1..255. */
  x: number;
  /** Share bytes; same length as the secret. */
  y: Uint8Array;
};

export type SplitOptions = {
  threshold: number;
  shares: number;
};

/** Overwrite a buffer in place. Best-effort; JS cannot guarantee erasure of every copy. */
export function zeroize(buf: Uint8Array | undefined | null): void {
  if (buf && buf.length) buf.fill(0);
}

export function zeroizeShare(share: Share | undefined | null): void {
  if (share?.y) zeroize(share.y);
}

export function zeroizeShares(shares: readonly Share[] | undefined | null): void {
  if (!shares) return;
  for (const s of shares) zeroizeShare(s);
}

function fail(msg: string): never {
  throw new Error(`shamir: ${msg}`);
}

function asBytes(preimage: Uint8Array): Uint8Array {
  if (!(preimage instanceof Uint8Array)) fail('preimage must be a Uint8Array');
  if (preimage.length !== PREIMAGE_BYTES) fail(`preimage must be ${PREIMAGE_BYTES} bytes`);
  return preimage;
}

function checkSplitOpts(threshold: number, shares: number): void {
  if (!Number.isInteger(threshold) || !Number.isInteger(shares)) fail('threshold and shares must be integers');
  if (threshold < MIN_THRESHOLD || shares > MAX_SHARES || threshold > shares) {
    fail(`expected ${MIN_THRESHOLD} <= threshold <= shares <= ${MAX_SHARES}`);
  }
}

/** GF(256) multiply, AES polynomial 0x11b. Table-free. */
export function gfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (y & 1) p ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi) x ^= 0x1b;
    y >>= 1;
  }
  return p;
}

/** GF(256) inverse via exponentiation a^254. Inverse of 0 is rejected. */
export function gfInv(a: number): number {
  const x = a & 0xff;
  if (x === 0) fail('division by zero in GF(256)');
  // a^254 = a^(128+64+32+16+8+4+2)
  let r = 1;
  let b = x;
  let e = 254;
  while (e > 0) {
    if (e & 1) r = gfMul(r, b);
    b = gfMul(b, b);
    e >>= 1;
  }
  return r;
}

function gfDiv(a: number, b: number): number {
  return gfMul(a, gfInv(b));
}

/** Evaluate polynomial with coefficients[0] = secret byte at x. Horner, table-free. */
function evalPoly(coeffs: Uint8Array, x: number): number {
  let y = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) y = gfMul(y, x) ^ coeffs[i];
  return y;
}

/**
 * Split a 32-byte preimage into `shares` shares with reconstruction threshold `threshold`.
 * The dealer must discard the preimage after creating the XRPL condition and distributing shares.
 */
export function splitPreimage(preimage: Uint8Array, opts: SplitOptions): Share[] {
  const secret = asBytes(preimage);
  if (!opts || typeof opts !== 'object') fail('split options required');
  const threshold = opts.threshold;
  const n = opts.shares;
  checkSplitOpts(threshold, n);

  const out: Share[] = [];
  const coeffs = new Uint8Array(threshold);
  try {
    for (let x = 1; x <= n; x++) out.push({ x, y: new Uint8Array(PREIMAGE_BYTES) });
    for (let i = 0; i < PREIMAGE_BYTES; i++) {
      coeffs[0] = secret[i];
      if (threshold > 1) {
        const rnd = crypto.randomBytes(threshold - 1);
        coeffs.set(rnd, 1);
        rnd.fill(0);
      }
      for (let s = 0; s < n; s++) out[s].y[i] = evalPoly(coeffs, out[s].x);
    }
    return out;
  } catch (e) {
    zeroizeShares(out);
    throw e;
  } finally {
    coeffs.fill(0);
  }
}

function validateShares(shares: readonly Share[], threshold: number): { xs: number[]; ys: Uint8Array[] } {
  if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD || threshold > MAX_SHARES) {
    fail(`threshold must be an integer ${MIN_THRESHOLD}..${MAX_SHARES}`);
  }
  if (!Array.isArray(shares) || shares.length < threshold) fail('not enough shares to reconstruct');
  const seen = new Set<number>();
  const xs: number[] = [];
  const ys: Uint8Array[] = [];
  let len: number | undefined;
  for (const s of shares) {
    if (!s || typeof s !== 'object') fail('each share must be an object');
    if (!Number.isInteger(s.x) || s.x < 1 || s.x > 255) fail('share x-coordinates must be unique integers 1..255');
    if (seen.has(s.x)) fail('duplicate share x-coordinate');
    seen.add(s.x);
    if (!(s.y instanceof Uint8Array)) fail('share y must be a Uint8Array');
    if (len === undefined) len = s.y.length;
    if (s.y.length !== len) fail('share byte lengths must be consistent');
    if (s.y.length !== PREIMAGE_BYTES) fail(`share y must be ${PREIMAGE_BYTES} bytes`);
    xs.push(s.x);
    ys.push(s.y);
  }
  return { xs, ys };
}

/**
 * Reconstruct the 32-byte preimage from at least `threshold` shares.
 * Uses the first `threshold` shares after validation. Extra shares are ignored here;
 * the threshold coordinator checks the XRPL condition and can try other subsets.
 */
export function reconstructPreimage(shares: readonly Share[], threshold: number): Uint8Array {
  const { xs, ys } = validateShares(shares, threshold);
  const k = threshold;
  const secret = new Uint8Array(PREIMAGE_BYTES);
  try {
    for (let byte = 0; byte < PREIMAGE_BYTES; byte++) {
      let acc = 0;
      for (let i = 0; i < k; i++) {
        let num = 1;
        let den = 1;
        for (let j = 0; j < k; j++) {
          if (i === j) continue;
          num = gfMul(num, xs[j]);
          den = gfMul(den, xs[j] ^ xs[i]);
        }
        acc ^= gfMul(ys[i][byte], gfDiv(num, den));
      }
      secret[byte] = acc;
    }
    return secret;
  } catch (e) {
    secret.fill(0);
    throw e;
  }
}

/** Constant-time equality for two equal-length buffers. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
