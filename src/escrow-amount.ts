/**
 * Typed XRPL escrow amounts for native XRP and XLS-85 TokenEscrow (IOU / MPT).
 *
 * TokenEscrow activated on XRPL mainnet in February 2026. EscrowCreate Amount may be:
 *   - XRP drops (string)
 *   - IOU { currency, issuer, value }
 *   - MPT { mpt_issuance_id, value }
 * Condition / Fulfillment stay PREIMAGE-SHA-256, same as native XRP escrows.
 *
 * IOU issuers must set asfAllowTrustLineLocking (AccountSet SetFlag 17), which stores
 * lsfAllowTrustLineLocking (0x40000000) on AccountRoot. RLUSD and every other IOU issuer
 * must enable that flag themselves; this SDK does not assume any issuer has done so.
 * MPT issuances need lsfMPTCanEscrow (0x00000008) on the MPTokenIssuance.
 *
 * Unaudited. Test networks only. Not for real value.
 */
import * as xrpl from 'xrpl';

/** AccountRoot flag: issuer allows its trust-line tokens to be held in escrow. */
export const LSF_ALLOW_TRUST_LINE_LOCKING = 0x40000000;
/** AccountSet flag that sets lsfAllowTrustLineLocking. */
export const ASF_ALLOW_TRUST_LINE_LOCKING = 17;
/** MPTokenIssuance flag: this issuance may be held in escrow. */
export const LSF_MPT_CAN_ESCROW = 0x00000008;

const MAX_DROPS = 100_000_000_000_000_000n;
const MAX_MPT = 0x7fffffffffffffffn; // XLS-85: MPT escrow amount upper bound

export type EscrowAmountXrp = { asset: 'XRP'; drops: string };
export type EscrowAmountIou = { asset: 'IOU'; currency: string; issuer: string; value: string };
export type EscrowAmountMpt = { asset: 'MPT'; mpt_issuance_id: string; value: string };
export type EscrowAmount = EscrowAmountXrp | EscrowAmountIou | EscrowAmountMpt;

/** XRPL JSON Amount: drops string, IOU object, or MPT object. */
export type XrplEscrowAmount =
  | string
  | { currency: string; issuer: string; value: string }
  | { mpt_issuance_id: string; value: string };

export type TokenEscrowSupport =
  | { supported: true; kind: 'IOU' | 'MPT'; id: string; flags: number }
  | { supported: false; kind: 'IOU' | 'MPT'; id: string; reason: string; flags?: number };

export type AccountInfoClient = {
  request: (r: any) => Promise<any>;
};

function fail(why: string): never {
  throw new Error(`EscrowAmount: ${why}`);
}

/** Canonical positive drops: no sign, no leading zeros, within XRP supply. */
export function normalizeDrops(v: unknown): string {
  if (typeof v !== 'string' || !/^[1-9][0-9]*$/.test(v) || BigInt(v) > MAX_DROPS) {
    fail('XRP drops must be a canonical positive decimal string within the XRP supply');
  }
  return v;
}

/** XRPL standard currency characters: 3 bytes, case-sensitive, not XRP. */
const STANDARD_CURRENCY = /^[A-Za-z0-9?!@#$%^&*<>(){}[\]|]{3}$/;

function isStandardCurrency(code: string): boolean {
  return STANDARD_CURRENCY.test(code) && code.toUpperCase() !== 'XRP';
}

/**
 * Decode a 40-hex currency that is the standard encoding of a 3-character code:
 * 12 zero bytes, then the 3 ASCII bytes, then 5 zero bytes.
 * Returns the 3-character code with its original case, or null if non-standard.
 */
function decodeStandardCurrencyHex(hex: string): string | null {
  const h = hex.toUpperCase();
  if (!/^0{24}[0-9A-F]{6}0{10}$/.test(h)) return null;
  const code = Buffer.from(h.slice(24, 30), 'hex').toString('latin1');
  return isStandardCurrency(code) ? code : null;
}

/**
 * Normalize an XRPL currency code to the form used in Amount objects.
 * 3-character codes keep their exact case (`usd` and `USD` are different assets).
 * Standard-code 40-hex encodings canonicalize to that 3-character code.
 * Non-standard 40-hex currencies (for example RLUSD) stay uppercase 40-hex.
 * A 1–20 character ASCII ticker other than a 3-character code is encoded as 160-bit hex.
 */
export function normalizeCurrency(v: unknown): string {
  if (typeof v !== 'string' || v.length === 0) fail('IOU currency is required');
  if (v.length === 3) {
    if (v.toUpperCase() === 'XRP') fail('IOU currency cannot be XRP');
    if (!isStandardCurrency(v)) fail('IOU currency must be a 3-character XRPL currency code');
    return v;
  }
  if (/^[0-9A-Fa-f]{40}$/.test(v)) {
    const standard = decodeStandardCurrencyHex(v);
    if (standard) return standard;
    const hex = v.toUpperCase();
    // Standard encoding of XRP is not a valid IOU currency.
    if (hex === '0000000000000000000000005852500000000000') fail('IOU currency cannot be XRP');
    return hex;
  }
  if (/^[A-Za-z0-9]{1,20}$/.test(v)) {
    return Buffer.from(v, 'ascii').toString('hex').toUpperCase().padEnd(40, '0');
  }
  fail('IOU currency must be a 3-character code, 40 hex characters, or a 1-20 character ticker');
}

/**
 * Positive IOU value in rippled's canonical decimal string form:
 * strip trailing fractional zeros and a trailing decimal point
 * (`25.0` -> `25`, `25.10` -> `25.1`, `0.500` -> `0.5`).
 */
export function normalizeIouValue(v: unknown): string {
  if (typeof v !== 'string' || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(v)) {
    fail('IOU value must be a canonical positive decimal string');
  }
  let out = v;
  if (out.includes('.')) {
    let end = out.length;
    while (end > 0 && out.charCodeAt(end - 1) === 48) end -= 1;
    if (end > 0 && out.charCodeAt(end - 1) === 46) end -= 1;
    out = out.slice(0, end);
  }
  if (out === '0' || out === '') fail('IOU value must be positive');
  return out;
}

/** Positive MPT integer amount, at most 0x7FFFFFFFFFFFFFFF. */
export function normalizeMptValue(v: unknown): string {
  if (typeof v !== 'string' || !/^[1-9][0-9]*$/.test(v) || BigInt(v) > MAX_MPT) {
    fail('MPT value must be a canonical positive integer string at most 9223372036854775807');
  }
  return v;
}

export function normalizeMptIssuanceId(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9A-Fa-f]{48}$/.test(v)) {
    fail('mpt_issuance_id must be 48 hex characters');
  }
  return v.toUpperCase();
}

function classicIssuer(v: unknown): string {
  if (typeof v !== 'string' || !xrpl.isValidClassicAddress(v)) fail('IOU issuer must be a classic XRPL address');
  return v;
}

/** Validate and normalize a typed escrow amount. Throws on anything unexpected. */
export function normalizeEscrowAmount(input: unknown): EscrowAmount {
  if (!input || typeof input !== 'object') fail('expected an object { asset, ... }');
  const a = input as Record<string, unknown>;
  if (a.asset === 'XRP') {
    for (const key of Object.keys(a)) if (key !== 'asset' && key !== 'drops') fail(`unknown field ${key}`);
    return { asset: 'XRP', drops: normalizeDrops(a.drops) };
  }
  if (a.asset === 'IOU') {
    for (const key of Object.keys(a)) if (!['asset', 'currency', 'issuer', 'value'].includes(key)) fail(`unknown field ${key}`);
    return { asset: 'IOU', currency: normalizeCurrency(a.currency), issuer: classicIssuer(a.issuer), value: normalizeIouValue(a.value) };
  }
  if (a.asset === 'MPT') {
    for (const key of Object.keys(a)) if (!['asset', 'mpt_issuance_id', 'value'].includes(key)) fail(`unknown field ${key}`);
    return { asset: 'MPT', mpt_issuance_id: normalizeMptIssuanceId(a.mpt_issuance_id), value: normalizeMptValue(a.value) };
  }
  fail("asset must be 'XRP', 'IOU', or 'MPT'");
}

/** Convert a typed amount (or a legacy XRP drops string) to the XRPL EscrowCreate Amount field. */
export function toXrplAmount(amount: EscrowAmount | string): XrplEscrowAmount {
  if (typeof amount === 'string') return normalizeDrops(amount);
  const n = normalizeEscrowAmount(amount);
  if (n.asset === 'XRP') return n.drops;
  if (n.asset === 'IOU') return { currency: n.currency, issuer: n.issuer, value: n.value };
  return { mpt_issuance_id: n.mpt_issuance_id, value: n.value };
}

/** Parse an XRPL ledger Amount (drops string or token object) or a typed EscrowAmount. */
export function fromXrplAmount(amount: unknown): EscrowAmount {
  if (typeof amount === 'string' || typeof amount === 'number') {
    return { asset: 'XRP', drops: normalizeDrops(String(amount)) };
  }
  if (amount && typeof amount === 'object') {
    const a = amount as Record<string, unknown>;
    if (a.asset === 'XRP' || a.asset === 'IOU' || a.asset === 'MPT') return normalizeEscrowAmount(a);
    if (typeof a.mpt_issuance_id === 'string') {
      return normalizeEscrowAmount({ asset: 'MPT', mpt_issuance_id: a.mpt_issuance_id, value: String(a.value ?? '') });
    }
    if (typeof a.currency === 'string' && typeof a.issuer === 'string') {
      return normalizeEscrowAmount({ asset: 'IOU', currency: a.currency, issuer: a.issuer, value: String(a.value ?? '') });
    }
  }
  fail('XRPL Amount must be drops, an IOU object, an MPT object, or a typed EscrowAmount');
}

/** Canonical string committed into IntentV3 hashes. */
export function canonicalEscrowAmount(amount: EscrowAmount): string {
  const n = normalizeEscrowAmount(amount);
  if (n.asset === 'XRP') return `XRP:${n.drops}`;
  if (n.asset === 'IOU') return `IOU:${n.currency}:${n.issuer}:${n.value}`;
  return `MPT:${n.mpt_issuance_id}:${n.value}`;
}

export function escrowAmountsEqual(a: unknown, b: unknown): boolean {
  try {
    return canonicalEscrowAmount(fromXrplAmount(a)) === canonicalEscrowAmount(fromXrplAmount(b));
  } catch {
    return false;
  }
}

function flagsOf(accountData: Record<string, unknown> | undefined): number {
  const flags = accountData?.Flags;
  return typeof flags === 'number' ? flags : Number(flags ?? 0);
}

/**
 * Inspect an IOU issuer's account_info for lsfAllowTrustLineLocking (0x40000000).
 * Call this before IOU EscrowCreate, or let createEscrow run it automatically.
 * Does not assume RLUSD or any other issuer has enabled the flag.
 */
export async function checkIssuerTokenEscrowSupport(
  client: AccountInfoClient,
  issuer: string,
): Promise<TokenEscrowSupport> {
  if (typeof issuer !== 'string' || !xrpl.isValidClassicAddress(issuer)) {
    return {
      supported: false,
      kind: 'IOU',
      id: String(issuer ?? ''),
      reason: 'issuer-invalid: expected a classic XRPL address for the IOU issuer',
    };
  }
  let info: { result?: { account_data?: Record<string, unknown>; account_flags?: Record<string, unknown> } };
  try {
    info = (await client.request({ command: 'account_info', account: issuer, ledger_index: 'validated' })) as typeof info;
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code === 'actNotFound') {
      return {
        supported: false,
        kind: 'IOU',
        id: issuer,
        reason: `issuer-not-found: ${issuer} is not a funded XRPL account. IOU TokenEscrow (including RLUSD) requires a live issuer that has set asfAllowTrustLineLocking.`,
      };
    }
    return {
      supported: false,
      kind: 'IOU',
      id: issuer,
      reason: 'xrpl-unavailable: could not read account_info for the IOU issuer',
    };
  }
  const data = info?.result?.account_data;
  if (!data) {
    return {
      supported: false,
      kind: 'IOU',
      id: issuer,
      reason: `issuer-not-found: account_info returned no account_data for ${issuer}`,
    };
  }
  const flags = flagsOf(data);
  const named = info?.result?.account_flags?.allowTrustLineLocking === true;
  if ((flags & LSF_ALLOW_TRUST_LINE_LOCKING) !== 0 || named) {
    return { supported: true, kind: 'IOU', id: issuer, flags };
  }
  return {
    supported: false,
    kind: 'IOU',
    id: issuer,
    flags,
    reason:
      `issuer-trustline-locking-disabled: ${issuer} does not have lsfAllowTrustLineLocking (0x40000000). ` +
      'IOU TokenEscrow, including RLUSD and other stablecoin issuers, requires the issuer to submit AccountSet with SetFlag asfAllowTrustLineLocking (17) before any EscrowCreate of that IOU. ' +
      'This SDK does not assume the flag is set. XRPL otherwise rejects the escrow with tecNO_PERMISSION.',
  };
}

/**
 * Inspect an MPT issuance for lsfMPTCanEscrow (0x00000008).
 * IOU issuers use checkIssuerTokenEscrowSupport instead; MPT escrow is gated on the issuance, not AccountRoot.
 */
export async function checkMptTokenEscrowSupport(
  client: AccountInfoClient,
  mptIssuanceId: string,
): Promise<TokenEscrowSupport> {
  let id: string;
  try {
    id = normalizeMptIssuanceId(mptIssuanceId);
  } catch {
    return { supported: false, kind: 'MPT', id: String(mptIssuanceId ?? ''), reason: 'mpt-issuance-id-invalid: expected 48 hex characters' };
  }
  let entry: { result?: { node?: Record<string, unknown> } };
  try {
    entry = (await client.request({
      command: 'ledger_entry',
      mpt_issuance: id,
      ledger_index: 'validated',
    })) as typeof entry;
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code === 'entryNotFound') {
      return { supported: false, kind: 'MPT', id, reason: `mpt-issuance-not-found: ${id} is not on the ledger` };
    }
    return { supported: false, kind: 'MPT', id, reason: 'xrpl-unavailable: could not read the MPT issuance' };
  }
  const node = entry?.result?.node;
  if (!node) {
    return { supported: false, kind: 'MPT', id, reason: `mpt-issuance-not-found: ${id} is not on the ledger` };
  }
  const flags = flagsOf(node);
  if ((flags & LSF_MPT_CAN_ESCROW) !== 0) {
    return { supported: true, kind: 'MPT', id, flags };
  }
  return {
    supported: false,
    kind: 'MPT',
    id,
    flags,
    reason:
      `mpt-escrow-disabled: issuance ${id} does not have lsfMPTCanEscrow (0x00000008). ` +
      'The issuer must create the MPT with tfMPTCanEscrow before EscrowCreate. XRPL otherwise rejects the escrow with tecNO_PERMISSION.',
  };
}
