import { type SettlementIntent } from './intent.js';
import { type MemoryPolicyRegistry } from './registry.js';
import type { ExpectedChainPolicy, VerificationOutcome } from './index.js';
export type StrictReleaseStatus = 'settled' | 'already-settled' | 'refused' | 'unavailable' | 'pending' | 'expired' | 'reconcile';
export type StrictReleaseResult = {
    status: StrictReleaseStatus;
    reason: string;
    txHash?: string;
};
export type TrustMode = 'trusted-policy-party';
export type StrictTemplate = 'eligibility_v2' | 'eligibility_v3';
export declare const STRICT_TEMPLATES: readonly StrictTemplate[];
/** ADR-001: the only supported product mode. */
export declare const TRUST_MODE: TrustMode;
export declare const TRUST_MODE_DISCLOSURE: string;
export type XrplLike = {
    request: (r: any) => Promise<any>;
    submitAndWait: (tx: any, o: {
        wallet: any;
    }) => Promise<any>;
};
export type StrictBackend = {
    verifyStrict: (proof: null, policy: ExpectedChainPolicy) => Promise<VerificationOutcome>;
    circuitArtifactId?: (template: string) => Promise<string>;
};
export type StrictReleaseInspectOk = {
    ok: true;
    intent: SettlementIntent;
    hash: string;
    ledger: Record<string, unknown>;
    nowSec: number;
    template: StrictTemplate;
};
export type StrictReleaseInspect = {
    ok: false;
    result: StrictReleaseResult;
} | StrictReleaseInspectOk;
export type StrictReleaseInspectOpts = {
    client?: XrplLike;
    backend: StrictBackend;
    registry: MemoryPolicyRegistry;
    intent: SettlementIntent;
    contractAddress: string;
    trustMode: TrustMode;
    now?: () => number;
    contractTemplate?: StrictTemplate;
    /**
     * Default true: eligibility verification requires `preimageRevealed`.
     * Threshold release passes false so shares can be collected after `prove()` only.
     */
    requirePreimageRevealed?: boolean;
    /**
     * When true, require eligibility_v3 with immutable `allowReveal === false` and
     * `preimageRevealed === false`. Closes the on-chain reveal() bypass of a k-of-n quorum.
     * Default false so existing threshold callers keep working; institutional threshold
     * release should pass true.
     */
    requireThresholdOnly?: boolean;
};
/**
 * Intent, registry, mainnet refusal, artifact id and strict Midnight verification.
 * Does not read a preimage, claim a credential, or touch XRPL.
 */
export declare function inspectStrictReleasePolicy(o: StrictReleaseInspectOpts): Promise<StrictReleaseInspect>;
/** Clear error codes when threshold-only mode is required. */
export declare function thresholdOnlyDenial(template: StrictTemplate, ledger: Record<string, unknown>): string | null;
/** Validated XRPL escrow must match the intent and sit inside its finish window. Null means ok. */
export declare function inspectXrplEscrow(client: XrplLike, intent: SettlementIntent, nowSec: number): Promise<StrictReleaseResult | null>;
/** True when the ledger nullifier is well-formed and not already bound to a different intent. */
export declare function credentialAvailable(registry: MemoryPolicyRegistry, credentialNullifier: string, intentId: string): boolean;
export declare function releaseStrict(o: {
    client: XrplLike;
    submitter: {
        address: string;
    };
    backend: StrictBackend;
    registry: MemoryPolicyRegistry;
    intent: SettlementIntent;
    contractAddress: string;
    trustMode: TrustMode;
    now?: () => number;
    /** Which strict-path contract the intent's circuitArtifactId names. Default eligibility_v2 (mock issuer);
     *  eligibility_v3 uses the standard-library JubJub Schnorr issuer signature (CZ-005). */
    contractTemplate?: StrictTemplate;
}): Promise<StrictReleaseResult>;
