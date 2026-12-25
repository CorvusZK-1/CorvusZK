/** XRPL PREIMAGE-SHA-256 preimage length used by CorvusZK escrows. */
export declare const PREIMAGE_BYTES = 32;
export declare const MIN_THRESHOLD = 2;
export declare const MAX_SHARES = 255;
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
export declare function zeroize(buf: Uint8Array | undefined | null): void;
export declare function zeroizeShare(share: Share | undefined | null): void;
export declare function zeroizeShares(shares: readonly Share[] | undefined | null): void;
/** GF(256) multiply, AES polynomial 0x11b. Table-free. */
export declare function gfMul(a: number, b: number): number;
/** GF(256) inverse via exponentiation a^254. Inverse of 0 is rejected. */
export declare function gfInv(a: number): number;
/**
 * Split a 32-byte preimage into `shares` shares with reconstruction threshold `threshold`.
 * The dealer must discard the preimage after creating the XRPL condition and distributing shares.
 */
export declare function splitPreimage(preimage: Uint8Array, opts: SplitOptions): Share[];
/**
 * Reconstruct the 32-byte preimage from at least `threshold` shares.
 * Uses the first `threshold` shares after validation. Extra shares are ignored here;
 * the threshold coordinator checks the XRPL condition and can try other subsets.
 */
export declare function reconstructPreimage(shares: readonly Share[], threshold: number): Uint8Array;
/** Constant-time equality for two equal-length buffers. */
export declare function bytesEqual(a: Uint8Array, b: Uint8Array): boolean;
