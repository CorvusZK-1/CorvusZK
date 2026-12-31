import { type MemoryPolicyRegistry } from './registry.js';
import { type StrictBackend, type StrictReleaseStatus, type StrictTemplate, type TrustMode, type XrplLike } from './strict-release.js';
import { type ShareHolder } from './threshold-release.js';
import type { SettlementIntent } from './intent.js';
export declare const TF_INNER_BATCH_TXN = 1073741824;
export declare const BATCH_MIN_INNER = 2;
export declare const BATCH_MAX_INNER = 8;
export declare const DEFAULT_BASE_FEE_DROPS = 10;
export type BatchMode = 'ALLORNOTHING' | 'ONLYONE' | 'UNTILFAILURE' | 'INDEPENDENT';
export declare const BATCH_MODE_FLAGS: Record<BatchMode, number>;
export type BatchInnerOutcomeStatus = 'settled' | 'failed' | 'not-applied' | 'reconcile';
export type BatchEscrowOutcome = {
    intentId: string;
    status: BatchInnerOutcomeStatus;
    reason: string;
    innerHash?: string;
    transactionResult?: string;
    parentBatchId?: string;
    validated?: boolean;
};
export type BatchReleaseResult = {
    status: StrictReleaseStatus | 'partial';
    reason: string;
    mode: BatchMode;
    batchHash?: string;
    batchResult?: string;
    feeDrops?: string;
    outcomes: BatchEscrowOutcome[];
};
export type BatchXrplLike = XrplLike & {
    autofill?: (tx: any) => Promise<any>;
};
export type BatchEscrowReleaseRequest = {
    intent: SettlementIntent;
    contractAddress: string;
    contractTemplate?: StrictTemplate;
    /** Optional ticket instead of an auto-assigned Sequence for this inner EscrowFinish. */
    ticketSequence?: number;
    /**
     * When set, this escrow uses the threshold path: Midnight `proven` is required,
     * `preimageRevealed` is not, and `k` shares reconstruct the preimage.
     */
    threshold?: {
        verifiers: ShareHolder[];
        threshold: number;
        requireThresholdOnly?: boolean;
        verifierTimeoutMs?: number;
    };
};
export type BatchReleaseOpts = {
    client: BatchXrplLike;
    submitter: {
        address: string;
    };
    backend: StrictBackend;
    registry: MemoryPolicyRegistry;
    requests: BatchEscrowReleaseRequest[];
    trustMode: TrustMode;
    mode?: BatchMode;
    now?: () => number;
    contractTemplate?: StrictTemplate;
    /** Extra BatchSigners signatures. Single-account batches use 0. */
    extraSignerCount?: number;
};
/** EscrowFinish base fee in drops: base × (33 + fulfillmentBytes/16), rounded up. */
export declare function escrowFinishFeeDrops(fulfillmentHex: string, baseFeeDrops?: number): string;
/**
 * Outer Batch fee: (base × 2) + sum of inner base fees + (base × extra signatures).
 * Matches rippled Batch::calculateBaseFee and xrpl.js autofill for a single-account Batch.
 */
export declare function batchFeeDrops(o: {
    innerFeesDrops: readonly string[];
    baseFeeDrops?: number;
    extraSignerCount?: number;
}): string;
export declare function innerEscrowFinishTx(o: {
    account: string;
    owner: string;
    offerSequence: number;
    condition: string;
    fulfillment: string;
    sequence?: number;
    ticketSequence?: number;
}): Record<string, unknown>;
export declare function hashInnerTransaction(tx: Record<string, unknown>): string;
/**
 * Gate every escrow, then submit one single-account Batch of inner EscrowFinish txns.
 * Refuses the whole batch before submit if any gate fails. Eligibility is checked
 * once per escrow: the intent model binds one contract to one owner/sequence/destination.
 */
export declare function releaseBatch(o: BatchReleaseOpts): Promise<BatchReleaseResult>;
export declare class BatchReleaseCoordinator {
    release(o: BatchReleaseOpts): Promise<BatchReleaseResult>;
}
