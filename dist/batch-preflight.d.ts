import { type SettlementIntent } from './intent.js';
export declare const LSF_DEPOSIT_AUTH = 16777216;
export declare const LSF_REQUIRE_AUTH = 262144;
export declare const LSF_GLOBAL_FREEZE = 4194304;
/** MPToken and MPTokenIssuance: locked / frozen. */
export declare const LSF_MPT_LOCKED = 1;
/** MPToken: issuer authorized this holder. */
export declare const LSF_MPT_AUTHORIZED = 2;
/** MPTokenIssuance: holders must be authorized. */
export declare const LSF_MPT_REQUIRE_AUTH = 4;
/** Seconds of slack after FinishAfter and before CancelAfter, using validated close time. */
export declare const BATCH_TIME_MARGIN_SEC = 60;
/** LastLedgerSequence = validated ledger index + this offset. */
export declare const BATCH_LAST_LEDGER_OFFSET = 8;
/** Default fee cap: 1 XRP. Callers may set a tighter `maxFeeDrops`. */
export declare const DEFAULT_BATCH_FEE_CAP_DROPS = "1000000";
export type BatchPreflightClient = {
    request: (r: any) => Promise<any>;
};
export type BatchPreflightOk = {
    ok: true;
    ledgerIndex: number;
    closeTime: number;
    lastLedgerSequence: number;
    feeDrops: string;
};
export type BatchPreflightFail = {
    ok: false;
    status: 'refused' | 'unavailable' | 'pending' | 'reconcile';
    reason: string;
};
export type BatchPreflightResult = BatchPreflightOk | BatchPreflightFail;
export type BatchPreflightOpts = {
    client: BatchPreflightClient;
    submitter: string;
    intents: SettlementIntent[];
    feeDrops: string;
    requireDepositAuthDestination?: boolean;
    maxFeeDrops?: string;
    timeMarginSec?: number;
    lastLedgerOffset?: number;
};
export declare const PUBLIC_FULFILLMENT_GUIDANCE = "fulfillment-public: this escrow is not settled. Finish it promptly with an authorized EscrowFinish, or wait until CancelAfter and submit EscrowCancel. Funds can only go to the fixed destination or back to the payer.";
/**
 * Re-read every escrow and destination on a fresh validated ledger.
 * Returns lastLedgerSequence for the Batch. On any doubt, ok is false.
 */
export declare function inspectBatchPreflight(o: BatchPreflightOpts): Promise<BatchPreflightResult>;
export declare function escrowStillOpen(client: BatchPreflightClient, owner: string, seq: number): Promise<boolean | null>;
