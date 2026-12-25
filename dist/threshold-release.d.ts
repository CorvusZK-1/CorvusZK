import { type Share } from './shamir.js';
import { type StrictBackend, type StrictReleaseResult, type StrictReleaseStatus, type StrictTemplate, type TrustMode, type XrplLike } from './strict-release.js';
import { type MemoryPolicyRegistry } from './registry.js';
import type { IntentV2 } from './intent.js';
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
    intent: IntentV2;
    contractAddress: string;
    trustMode: TrustMode;
    now?: () => number;
    contractTemplate?: StrictTemplate;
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
/**
 * Independent share holder. Holds one share plus public parameters. Releases the share
 * only after the same strict policy, Midnight and XRPL checks used by `releaseStrict`.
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
 * If more than `threshold` shares are present, try other k-subsets before refusing.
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
