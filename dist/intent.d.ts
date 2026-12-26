import { type EscrowAmount } from './escrow-amount.js';
export type IntentV2 = {
    protocolVersion: 2;
    domain: 'corvuszk:intent:v2';
    environment: 'local' | 'testnet' | 'mainnet';
    xrplNetworkId: number;
    owner: string;
    offerSequence: number;
    destination: string;
    destinationTag: number | null;
    asset: 'XRP';
    /** Canonical decimal string of drops, no sign, no leading zeros. */
    amountDrops: string;
    /** PREIMAGE-SHA-256 crypto-condition, hex. */
    condition: string;
    /** XRPL (Ripple-epoch) seconds. */
    finishAfter: number | null;
    cancelAfter: number;
    midnightNetwork: 'local' | 'preprod' | 'preview' | 'mainnet';
    /** sha256 over the deployed circuit verifier keys (sdk-bridge circuitArtifactId). */
    circuitArtifactId: string;
    policyId: string;
    policyVersion: number;
    /** Issuer public key coordinates, hex without 0x. */
    issuerX: string;
    issuerY: string;
    credentialType: string;
    /** Decimal string, the contract's asOf. */
    asOf: string;
    intentId: string;
    /** Unix seconds. */
    issuedAt: number;
    expiresAt: number;
};
export declare const INTENT_V2_FIELDS: readonly ['protocolVersion', 'domain', 'environment', 'xrplNetworkId', 'owner', 'offerSequence', 'destination', 'destinationTag', 'asset', 'amountDrops', 'condition', 'finishAfter', 'cancelAfter', 'midnightNetwork', 'circuitArtifactId', 'policyId', 'policyVersion', 'issuerX', 'issuerY', 'credentialType', 'asOf', 'intentId', 'issuedAt', 'expiresAt'];
/** Validate and normalize. Throws on anything unexpected. */
export declare function normalizeIntentV2(input: unknown): IntentV2;
/**
 * Canonical bytes: "CZKI2" || for each field in INTENT_V2_FIELDS order:
 * u16be(len(name)) || name || u32be(len(value)) || value, where value is the UTF-8 of the
 * normalized value (integers in decimal, null as the 4 bytes "null", accounts as 40-hex account id).
 */
export declare function encodeIntentV2(input: unknown): Buffer;
/** Hex SHA-256 of the canonical encoding. This is what eligibility_v2 stores as intentHash. */
export declare function intentHashV2(input: unknown): string;
/**
 * IntentV3: same settlement binding as IntentV2, plus a typed EscrowAmount so IOU and MPT
 * TokenEscrow amounts are committed in the hash. IntentV2 encoding and hashes are unchanged:
 * existing XRP intents keep protocolVersion 2. Token escrows (and optional XRP) use v3.
 * Test vectors: test/vectors/intent-v3.json.
 */
export type IntentV3 = {
    protocolVersion: 3;
    domain: 'corvuszk:intent:v3';
    environment: 'local' | 'testnet' | 'mainnet';
    xrplNetworkId: number;
    owner: string;
    offerSequence: number;
    destination: string;
    destinationTag: number | null;
    amount: EscrowAmount;
    condition: string;
    finishAfter: number | null;
    cancelAfter: number;
    midnightNetwork: 'local' | 'preprod' | 'preview' | 'mainnet';
    circuitArtifactId: string;
    policyId: string;
    policyVersion: number;
    issuerX: string;
    issuerY: string;
    credentialType: string;
    asOf: string;
    intentId: string;
    issuedAt: number;
    expiresAt: number;
};
export declare const INTENT_V3_FIELDS: readonly ['protocolVersion', 'domain', 'environment', 'xrplNetworkId', 'owner', 'offerSequence', 'destination', 'destinationTag', 'amount', 'condition', 'finishAfter', 'cancelAfter', 'midnightNetwork', 'circuitArtifactId', 'policyId', 'policyVersion', 'issuerX', 'issuerY', 'credentialType', 'asOf', 'intentId', 'issuedAt', 'expiresAt'];
export type SettlementIntent = IntentV2 | IntentV3;
/** Validate and normalize an IntentV3. Throws on anything unexpected. */
export declare function normalizeIntentV3(input: unknown): IntentV3;
/** Canonical bytes: "CZKI3" || length-prefixed fields, amount as canonicalEscrowAmount. */
export declare function encodeIntentV3(input: unknown): Buffer;
/** Hex SHA-256 of the canonical IntentV3 encoding. */
export declare function intentHashV3(input: unknown): string;
/** IntentV2 (XRP, hashes unchanged) or IntentV3 (typed EscrowAmount). */
export declare function normalizeSettlementIntent(input: unknown): SettlementIntent;
/** Hash a settlement intent with the encoding for its protocol version. */
export declare function settlementIntentHash(input: unknown): string;
/** XRPL Amount field this intent commits to. */
export declare function settlementIntentAmount(intent: SettlementIntent): EscrowAmount;
