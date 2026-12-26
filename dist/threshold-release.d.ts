import { type Share } from './shamir.js';
import { type StrictBackend, type StrictReleaseResult, type StrictReleaseStatus, type StrictTemplate, type TrustMode, type XrplLike } from './strict-release.js';
import { type MemoryPolicyRegistry } from './registry.js';
import type { SettlementIntent } from './intent.js';
export type ThresholdShare = Share;
export type ThresholdReleaseStatus = StrictReleaseStatus;
export type ThresholdReleaseResult = StrictReleaseResult & {
    sharesCollected?: number;
    verifiersAsked?: number;
};
export type ThresholdReleaseRequest = {
    client: XrplLike;
    backend: StrictBackend;
    registry: MemoryPolicyRegistry;
    intent: SettlementIntent;
    contractAddress: string;
    trustMode: TrustMode;
    now?: () => number;
    contractTemplate?: StrictTemplate;
    /**
     * When true, refuse share release unless eligibility_v3 has allowReveal === false
     * and the preimage is not already on the public ledger.
     */
    requireThresholdOnly?: boolean;
};
export type ShareRelease = {
    ok: true;
    share: ThresholdShare;
} | {
    ok: false;
    reason: string;
};
export type ShareHolder = {
    readonly id: string;
    releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease>;
};
export declare const DEFAULT_VERIFIER_TIMEOUT_MS = 10000;
/** True when x is an integer 1..255 and y is a 32-byte Uint8Array. */
export declare function isValidThresholdShare(share: unknown): share is ThresholdShare;
/**
 * Lazy k-subsets. Prunes prefixes that cannot reach length k. Stops after maxSubsets yields.
 */
export declare function combinations<T>(items: readonly T[], k: number, maxSubsets?: number): Generator<T[]>;
/**
 * Independent share holder. Holds one share plus public parameters. Releases the share
 * only after policy, Midnight (`proven`), credential claim, and XRPL checks.
 *
 * Production deployments should pin verifier-owned `backend`, `registry`, `xrpl`, `now`
 * and `contractTemplate`. Request-supplied dependencies are a fallback for in-process tests.
 */
export declare class ThresholdVerifier implements ShareHolder {
    #private;
    readonly id: string;
    readonly shareIndex: number;
    readonly threshold: number;
    readonly totalShares: number;
    readonly intentId: string;
    readonly condition: string;
    constructor(o: {
        id?: string;
        share: ThresholdShare;
        threshold: number;
        totalShares: number;
        intentId: string;
        condition: string;
        backend?: StrictBackend;
        registry?: MemoryPolicyRegistry;
        xrpl?: XrplLike;
        now?: () => number;
        contractTemplate?: StrictTemplate;
    });
    /** Drop the held share bytes. */
    wipe(): void;
    releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease>;
}
export type ThresholdCoordinatorOpts = ThresholdReleaseRequest & {
    submitter: {
        address: string;
    };
    verifiers: ShareHolder[];
    threshold: number;
    /** Per-verifier wait bound. Default 10000 ms. Timers are cleared on settlement. */
    verifierTimeoutMs?: number;
};
/**
 * Query independent verifiers, reconstruct after a k-share quorum, check the XRPL condition,
 * then submit EscrowFinish. Continues when up to n-k verifiers are offline or refuse.
 */
export declare class ThresholdReleaseCoordinator {
    release(o: ThresholdCoordinatorOpts): Promise<ThresholdReleaseResult>;
}
/**
 * Reconstruct from collected shares and require the XRPL condition to match.
 * Invalid shares must already have been filtered. Tries k-subsets lazily and stops on the first match.
 */
export declare function reconstructAndCheckCondition(shares: readonly ThresholdShare[], threshold: number, expectedCondition: string): {
    ok: true;
    preimage: Uint8Array;
    fulfillment: string;
} | {
    ok: false;
    reason: string;
};
export declare function releaseThreshold(o: ThresholdCoordinatorOpts): Promise<ThresholdReleaseResult>;
