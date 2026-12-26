/**
 * IntentV2: the one approved settlement a strict release may perform (CZ-003, ADR-002).
 * Canonical, length-prefixed encoding; SHA-256 with a domain tag. Strict validation:
 * values are rejected, never coerced. Test vectors: test/vectors/intent-v2.json.
 */
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import { canonicalEscrowAmount, normalizeEscrowAmount, type EscrowAmount } from './escrow-amount.js';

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

export const INTENT_V2_FIELDS = [
  'protocolVersion', 'domain', 'environment', 'xrplNetworkId', 'owner', 'offerSequence', 'destination',
  'destinationTag', 'asset', 'amountDrops', 'condition', 'finishAfter', 'cancelAfter', 'midnightNetwork',
  'circuitArtifactId', 'policyId', 'policyVersion', 'issuerX', 'issuerY', 'credentialType', 'asOf',
  'intentId', 'issuedAt', 'expiresAt',
] as const;

const MAX_DROPS = 100_000_000_000_000_000n; // 100 billion XRP
const U32 = 0xffffffff;

function fail(field: string, why: string, proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): never {
  throw new Error(`${proto}.${field}: ${why}`);
}
function uint(v: unknown, field: string, max = Number.MAX_SAFE_INTEGER, proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > max) fail(field, 'expected a non-negative safe integer in range', proto);
  return v as number;
}
function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[], proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) fail(field, `expected one of ${allowed.join(', ')}`, proto);
  return v as T;
}
function ident(v: unknown, field: string, maxLen: number, proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(v) || v.length > maxLen) fail(field, 'expected [A-Za-z0-9._:-], bounded length', proto);
  return v;
}
function account(v: unknown, field: string, proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): string {
  if (typeof v !== 'string' || !xrpl.isValidClassicAddress(v)) fail(field, 'expected a classic XRPL address', proto);
  return v;
}
function hexField(v: unknown, field: string, proto: 'IntentV2' | 'IntentV3' = 'IntentV2'): string {
  if (typeof v !== 'string' || !/^[0-9a-fA-F]{1,64}$/.test(v)) fail(field, 'expected hex without 0x', proto);
  return BigInt('0x' + v).toString(16);
}

/** Validate and normalize. Throws on anything unexpected. */
export function normalizeIntentV2(input: unknown): IntentV2 {
  if (!input || typeof input !== 'object') fail('*', 'expected an object');
  const i = input as Record<string, unknown>;
  for (const key of Object.keys(i)) if (!(INTENT_V2_FIELDS as readonly string[]).includes(key)) fail(key, 'unknown field');
  for (const key of INTENT_V2_FIELDS) if (!(key in i)) fail(key, 'missing');
  if (i.protocolVersion !== 2) fail('protocolVersion', 'expected 2');
  if (i.domain !== 'corvuszk:intent:v2') fail('domain', 'expected corvuszk:intent:v2');
  const amount = i.amountDrops;
  if (typeof amount !== 'string' || !/^[1-9][0-9]*$/.test(amount) || BigInt(amount) > MAX_DROPS) fail('amountDrops', 'expected canonical positive decimal string of drops');
  if (typeof i.condition !== 'string' || !/^A0258020[0-9A-F]{64}810120$/i.test(i.condition)) fail('condition', 'expected PREIMAGE-SHA-256 condition hex');
  if (typeof i.circuitArtifactId !== 'string' || !/^[0-9a-f]{64}$/.test(i.circuitArtifactId)) fail('circuitArtifactId', 'expected 64 lowercase hex');
  if (typeof i.credentialType !== 'string' || !/^[\x21-\x7e]{1,32}$/.test(i.credentialType)) fail('credentialType', 'expected 1-32 printable ASCII');
  if (typeof i.asOf !== 'string' || !/^(0|[1-9][0-9]*)$/.test(i.asOf) || BigInt(i.asOf) > 0xffffffffffffffffn) fail('asOf', 'expected uint64 decimal string');
  const out: IntentV2 = {
    protocolVersion: 2,
    domain: 'corvuszk:intent:v2',
    environment: oneOf(i.environment, 'environment', ['local', 'testnet', 'mainnet'] as const),
    xrplNetworkId: uint(i.xrplNetworkId, 'xrplNetworkId', U32),
    owner: account(i.owner, 'owner'),
    offerSequence: uint(i.offerSequence, 'offerSequence', U32),
    destination: account(i.destination, 'destination'),
    destinationTag: i.destinationTag === null ? null : uint(i.destinationTag, 'destinationTag', U32),
    asset: oneOf(i.asset, 'asset', ['XRP'] as const),
    amountDrops: amount,
    condition: i.condition.toUpperCase(),
    finishAfter: i.finishAfter === null ? null : uint(i.finishAfter, 'finishAfter', U32),
    cancelAfter: uint(i.cancelAfter, 'cancelAfter', U32),
    midnightNetwork: oneOf(i.midnightNetwork, 'midnightNetwork', ['local', 'preprod', 'preview', 'mainnet'] as const),
    circuitArtifactId: i.circuitArtifactId,
    policyId: ident(i.policyId, 'policyId', 64),
    policyVersion: uint(i.policyVersion, 'policyVersion', U32),
    issuerX: hexField(i.issuerX, 'issuerX'),
    issuerY: hexField(i.issuerY, 'issuerY'),
    credentialType: i.credentialType,
    asOf: i.asOf,
    intentId: ident(i.intentId, 'intentId', 128),
    issuedAt: uint(i.issuedAt, 'issuedAt'),
    expiresAt: uint(i.expiresAt, 'expiresAt'),
  };
  if (out.owner === out.destination) fail('destination', 'must differ from owner');
  if (out.finishAfter !== null && out.finishAfter >= out.cancelAfter) fail('finishAfter', 'must be before cancelAfter');
  if (out.expiresAt <= out.issuedAt) fail('expiresAt', 'must be after issuedAt');
  return out;
}

/**
 * Canonical bytes: "CZKI2" || for each field in INTENT_V2_FIELDS order:
 * u16be(len(name)) || name || u32be(len(value)) || value, where value is the UTF-8 of the
 * normalized value (integers in decimal, null as the 4 bytes "null", accounts as 40-hex account id).
 */
export function encodeIntentV2(input: unknown): Buffer {
  const n = normalizeIntentV2(input);
  const parts: Buffer[] = [Buffer.from('CZKI2', 'ascii')];
  for (const key of INTENT_V2_FIELDS) {
    let v: unknown = n[key];
    if (key === 'owner' || key === 'destination') v = Buffer.from(xrpl.decodeAccountID(v as string)).toString('hex');
    const value = Buffer.from(v === null ? 'null' : String(v), 'utf8');
    const name = Buffer.from(key, 'ascii');
    const hdr = Buffer.alloc(6);
    hdr.writeUInt16BE(name.length, 0);
    hdr.writeUInt32BE(value.length, 2);
    parts.push(hdr.subarray(0, 2), name, hdr.subarray(2), value);
  }
  return Buffer.concat(parts);
}

/** Hex SHA-256 of the canonical encoding. This is what eligibility_v2 stores as intentHash. */
export function intentHashV2(input: unknown): string {
  return crypto.createHash('sha256').update(encodeIntentV2(input)).digest('hex');
}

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

export const INTENT_V3_FIELDS = [
  'protocolVersion', 'domain', 'environment', 'xrplNetworkId', 'owner', 'offerSequence', 'destination',
  'destinationTag', 'amount', 'condition', 'finishAfter', 'cancelAfter', 'midnightNetwork',
  'circuitArtifactId', 'policyId', 'policyVersion', 'issuerX', 'issuerY', 'credentialType', 'asOf',
  'intentId', 'issuedAt', 'expiresAt',
] as const;

export type SettlementIntent = IntentV2 | IntentV3;

function failV3(field: string, why: string): never {
  throw new Error(`IntentV3.${field}: ${why}`);
}

/** Validate and normalize an IntentV3. Throws on anything unexpected. */
export function normalizeIntentV3(input: unknown): IntentV3 {
  if (!input || typeof input !== 'object') failV3('*', 'expected an object');
  const i = input as Record<string, unknown>;
  for (const key of Object.keys(i)) if (!(INTENT_V3_FIELDS as readonly string[]).includes(key)) failV3(key, 'unknown field');
  for (const key of INTENT_V3_FIELDS) if (!(key in i)) failV3(key, 'missing');
  if (i.protocolVersion !== 3) failV3('protocolVersion', 'expected 3');
  if (i.domain !== 'corvuszk:intent:v3') failV3('domain', 'expected corvuszk:intent:v3');
  let amount: EscrowAmount;
  try {
    amount = normalizeEscrowAmount(i.amount);
  } catch (e) {
    failV3('amount', (e as Error).message);
  }
  if (typeof i.condition !== 'string' || !/^A0258020[0-9A-F]{64}810120$/i.test(i.condition)) failV3('condition', 'expected PREIMAGE-SHA-256 condition hex');
  if (typeof i.circuitArtifactId !== 'string' || !/^[0-9a-f]{64}$/.test(i.circuitArtifactId)) failV3('circuitArtifactId', 'expected 64 lowercase hex');
  if (typeof i.credentialType !== 'string' || !/^[\x21-\x7e]{1,32}$/.test(i.credentialType)) failV3('credentialType', 'expected 1-32 printable ASCII');
  if (typeof i.asOf !== 'string' || !/^(0|[1-9][0-9]*)$/.test(i.asOf) || BigInt(i.asOf) > 0xffffffffffffffffn) failV3('asOf', 'expected uint64 decimal string');
  const out: IntentV3 = {
    protocolVersion: 3,
    domain: 'corvuszk:intent:v3',
    environment: oneOf(i.environment, 'environment', ['local', 'testnet', 'mainnet'] as const, 'IntentV3'),
    xrplNetworkId: uint(i.xrplNetworkId, 'xrplNetworkId', U32, 'IntentV3'),
    owner: account(i.owner, 'owner', 'IntentV3'),
    offerSequence: uint(i.offerSequence, 'offerSequence', U32, 'IntentV3'),
    destination: account(i.destination, 'destination', 'IntentV3'),
    destinationTag: i.destinationTag === null ? null : uint(i.destinationTag, 'destinationTag', U32, 'IntentV3'),
    amount,
    condition: i.condition.toUpperCase(),
    finishAfter: i.finishAfter === null ? null : uint(i.finishAfter, 'finishAfter', U32, 'IntentV3'),
    cancelAfter: uint(i.cancelAfter, 'cancelAfter', U32, 'IntentV3'),
    midnightNetwork: oneOf(i.midnightNetwork, 'midnightNetwork', ['local', 'preprod', 'preview', 'mainnet'] as const, 'IntentV3'),
    circuitArtifactId: i.circuitArtifactId,
    policyId: ident(i.policyId, 'policyId', 64, 'IntentV3'),
    policyVersion: uint(i.policyVersion, 'policyVersion', U32, 'IntentV3'),
    issuerX: hexField(i.issuerX, 'issuerX', 'IntentV3'),
    issuerY: hexField(i.issuerY, 'issuerY', 'IntentV3'),
    credentialType: i.credentialType,
    asOf: i.asOf,
    intentId: ident(i.intentId, 'intentId', 128),
    issuedAt: uint(i.issuedAt, 'issuedAt', Number.MAX_SAFE_INTEGER, 'IntentV3'),
    expiresAt: uint(i.expiresAt, 'expiresAt', Number.MAX_SAFE_INTEGER, 'IntentV3'),
  };
  if (out.owner === out.destination) failV3('destination', 'must differ from owner');
  if (out.finishAfter !== null && out.finishAfter >= out.cancelAfter) failV3('finishAfter', 'must be before cancelAfter');
  if (out.expiresAt <= out.issuedAt) failV3('expiresAt', 'must be after issuedAt');
  return out;
}

/** Canonical bytes: "CZKI3" || length-prefixed fields, amount as canonicalEscrowAmount. */
export function encodeIntentV3(input: unknown): Buffer {
  const n = normalizeIntentV3(input);
  const parts: Buffer[] = [Buffer.from('CZKI3', 'ascii')];
  for (const key of INTENT_V3_FIELDS) {
    let v: unknown = n[key];
    if (key === 'owner' || key === 'destination') v = Buffer.from(xrpl.decodeAccountID(v as string)).toString('hex');
    if (key === 'amount') v = canonicalEscrowAmount(n.amount);
    const value = Buffer.from(v === null ? 'null' : String(v), 'utf8');
    const name = Buffer.from(key, 'ascii');
    const hdr = Buffer.alloc(6);
    hdr.writeUInt16BE(name.length, 0);
    hdr.writeUInt32BE(value.length, 2);
    parts.push(hdr.subarray(0, 2), name, hdr.subarray(2), value);
  }
  return Buffer.concat(parts);
}

/** Hex SHA-256 of the canonical IntentV3 encoding. */
export function intentHashV3(input: unknown): string {
  return crypto.createHash('sha256').update(encodeIntentV3(input)).digest('hex');
}

/** IntentV2 (XRP, hashes unchanged) or IntentV3 (typed EscrowAmount). */
export function normalizeSettlementIntent(input: unknown): SettlementIntent {
  if (!input || typeof input !== 'object') throw new Error('SettlementIntent: expected an object');
  const v = (input as { protocolVersion?: unknown }).protocolVersion;
  if (v === 2) return normalizeIntentV2(input);
  if (v === 3) return normalizeIntentV3(input);
  throw new Error('SettlementIntent.protocolVersion: expected 2 or 3');
}

/** Hash a settlement intent with the encoding for its protocol version. */
export function settlementIntentHash(input: unknown): string {
  const n = normalizeSettlementIntent(input);
  return n.protocolVersion === 2 ? intentHashV2(n) : intentHashV3(n);
}

/** XRPL Amount field this intent commits to. */
export function settlementIntentAmount(intent: SettlementIntent): EscrowAmount {
  if (intent.protocolVersion === 2) return { asset: 'XRP', drops: intent.amountDrops };
  return intent.amount;
}
