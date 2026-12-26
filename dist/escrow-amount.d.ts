/** AccountRoot flag: issuer allows its trust-line tokens to be held in escrow. */
export declare const LSF_ALLOW_TRUST_LINE_LOCKING = 1073741824;
/** AccountSet flag that sets lsfAllowTrustLineLocking. */
export declare const ASF_ALLOW_TRUST_LINE_LOCKING = 17;
/** MPTokenIssuance flag: this issuance may be held in escrow. */
export declare const LSF_MPT_CAN_ESCROW = 8;
export type EscrowAmountXrp = {
    asset: 'XRP';
    drops: string;
};
export type EscrowAmountIou = {
    asset: 'IOU';
    currency: string;
    issuer: string;
    value: string;
};
export type EscrowAmountMpt = {
    asset: 'MPT';
    mpt_issuance_id: string;
    value: string;
};
export type EscrowAmount = EscrowAmountXrp | EscrowAmountIou | EscrowAmountMpt;
/** XRPL JSON Amount: drops string, IOU object, or MPT object. */
export type XrplEscrowAmount = string | {
    currency: string;
    issuer: string;
    value: string;
} | {
    mpt_issuance_id: string;
    value: string;
};
export type TokenEscrowSupport = {
    supported: true;
    kind: 'IOU' | 'MPT';
    id: string;
    flags: number;
} | {
    supported: false;
    kind: 'IOU' | 'MPT';
    id: string;
    reason: string;
    flags?: number;
};
export type AccountInfoClient = {
    request: (r: any) => Promise<any>;
};
/** Canonical positive drops: no sign, no leading zeros, within XRP supply. */
export declare function normalizeDrops(v: unknown): string;
/**
 * Normalize an XRPL currency code to the form used in Amount objects.
 * 3-character codes keep their exact case (`usd` and `USD` are different assets).
 * Standard-code 40-hex encodings canonicalize to that 3-character code.
 * Non-standard 40-hex currencies (for example RLUSD) stay uppercase 40-hex.
 * A 1–20 character ASCII ticker other than a 3-character code is encoded as 160-bit hex.
 */
export declare function normalizeCurrency(v: unknown): string;
/**
 * Positive IOU value in rippled's canonical decimal string form:
 * strip trailing fractional zeros and a trailing decimal point
 * (`25.0` -> `25`, `25.10` -> `25.1`, `0.500` -> `0.5`).
 */
export declare function normalizeIouValue(v: unknown): string;
/** Positive MPT integer amount, at most 0x7FFFFFFFFFFFFFFF. */
export declare function normalizeMptValue(v: unknown): string;
export declare function normalizeMptIssuanceId(v: unknown): string;
/** Validate and normalize a typed escrow amount. Throws on anything unexpected. */
export declare function normalizeEscrowAmount(input: unknown): EscrowAmount;
/** Convert a typed amount (or a legacy XRP drops string) to the XRPL EscrowCreate Amount field. */
export declare function toXrplAmount(amount: EscrowAmount | string): XrplEscrowAmount;
/** Parse an XRPL ledger Amount (drops string or token object) or a typed EscrowAmount. */
export declare function fromXrplAmount(amount: unknown): EscrowAmount;
/** Canonical string committed into IntentV3 hashes. */
export declare function canonicalEscrowAmount(amount: EscrowAmount): string;
export declare function escrowAmountsEqual(a: unknown, b: unknown): boolean;
/**
 * Inspect an IOU issuer's account_info for lsfAllowTrustLineLocking (0x40000000).
 * Call this before IOU EscrowCreate, or let createEscrow run it automatically.
 * Does not assume RLUSD or any other issuer has enabled the flag.
 */
export declare function checkIssuerTokenEscrowSupport(client: AccountInfoClient, issuer: string): Promise<TokenEscrowSupport>;
/**
 * Inspect an MPT issuance for lsfMPTCanEscrow (0x00000008).
 * IOU issuers use checkIssuerTokenEscrowSupport instead; MPT escrow is gated on the issuance, not AccountRoot.
 */
export declare function checkMptTokenEscrowSupport(client: AccountInfoClient, mptIssuanceId: string): Promise<TokenEscrowSupport>;
