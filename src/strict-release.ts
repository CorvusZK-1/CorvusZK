/**
 * Strict release for the eligibility_v2 path (CZ-003, CZ-008; ADR-001 mode A, ADR-002).
 *
 * The caller is the trusted policy party. Funds move only if ALL of these hold:
 *  - the intent is well formed, registered, unexpired and bound to exactly this contract;
 *  - strict Midnight verification (verifyStrict) of that contract returns `verified`, with the
 *    deployed circuits matching the local artifacts and the public state matching the intent
 *    (intentHash, issuer, credential type, asOf, owner, sequence, destination), proven + revealed;
 *  - the revealed preimage opens the intent's condition;
 *  - the credential nullifier has not authorized a different intent;
 *  - the validated XRPL escrow object matches the intent (network, owner, destination, amount,
 *    condition, time bounds, destination tag) and is inside its finish window.
 * Retries are idempotent: a settled intent is never submitted again. XRPL consumes an escrow
 * once, so a duplicate EscrowFinish cannot pay twice; an unknown outcome returns `reconcile`.
 *
 * `inspectStrictReleasePolicy` and `inspectXrplEscrow` are the same checks, exported so a
 * threshold verifier can run them independently before releasing its share.
 */
import { preimageSha256 } from './crypto-condition.js';
import * as xrpl from 'xrpl';
import {
  normalizeSettlementIntent,
  settlementIntentAmount,
  settlementIntentHash,
  type SettlementIntent,
} from './intent.js';
import { escrowAmountsEqual, toXrplAmount } from './escrow-amount.js';
import { RegistryConflict, type MemoryPolicyRegistry } from './registry.js';
import type { ExpectedChainPolicy, VerificationOutcome } from './index.js';

export type StrictReleaseStatus = 'settled' | 'already-settled' | 'refused' | 'unavailable' | 'pending' | 'expired' | 'reconcile';
export type StrictReleaseResult = { status: StrictReleaseStatus; reason: string; txHash?: string };

export type TrustMode = 'trusted-policy-party';
export type StrictTemplate = 'eligibility_v2' | 'eligibility_v3';
export const STRICT_TEMPLATES: readonly StrictTemplate[] = ['eligibility_v2', 'eligibility_v3'];
/** ADR-001: the only supported product mode. */
export const TRUST_MODE: TrustMode = 'trusted-policy-party';
export const TRUST_MODE_DISCLOSURE =
  'Trusted policy party mode (ADR-001). XRPL does not verify the Midnight proof: it checks only the ' +
  'crypto-condition, the fixed destination and the time bounds. The policy party that holds the preimage ' +
  '(by default the payer side) can release early or withhold; withholding ends in a refund to the payer ' +
  'after CancelAfter. Testnet only: the demo credential signature is not secure (CZ-005).';

export type XrplLike = {
  request: (r: any) => Promise<any>;
  submitAndWait: (tx: any, o: { wallet: any }) => Promise<any>;
};
export type StrictBackend = {
  verifyStrict: (proof: null, policy: ExpectedChainPolicy) => Promise<VerificationOutcome>;
  circuitArtifactId?: (template: string) => Promise<string>;
};

const RIPPLE_EPOCH = 946684800;
const accountHex32 = (a: string) => Buffer.from(xrpl.decodeAccountID(a)).toString('hex') + '00'.repeat(12);
const pad32Hex = (s: string) => {
  const b = Buffer.alloc(32);
  Buffer.from(s, 'utf8').copy(b);
  return b.toString('hex');
};

const res = (status: StrictReleaseStatus, reason: string, txHash?: string): StrictReleaseResult => ({ status, reason, ...(txHash ? { txHash } : {}) });

export type StrictReleaseInspectOk = {
  ok: true;
  intent: SettlementIntent;
  hash: string;
  ledger: Record<string, unknown>;
  nowSec: number;
  template: StrictTemplate;
};
export type StrictReleaseInspect = { ok: false; result: StrictReleaseResult } | StrictReleaseInspectOk;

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
export async function inspectStrictReleasePolicy(o: StrictReleaseInspectOpts): Promise<StrictReleaseInspect> {
  const nowSec = Math.floor((o.now ? o.now() : Date.now()) / 1000);
  if (o?.trustMode !== TRUST_MODE) return { ok: false, result: res('refused', `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)`) };
  const template: StrictTemplate = o.contractTemplate ?? 'eligibility_v2';
  if (!STRICT_TEMPLATES.includes(template)) return { ok: false, result: res('refused', `unknown-contract-template: ${String(template)}`) };

  let intent: SettlementIntent;
  let hash: string;
  try {
    intent = normalizeSettlementIntent(o.intent);
    hash = settlementIntentHash(intent);
  } catch (e) {
    return { ok: false, result: res('refused', 'malformed-intent: ' + (e as Error).message) };
  }
  // Mainnet stays refused: the demo issuer is insecure (CZ-005), and eligibility_v3 is unreviewed (ADR-004).
  if (intent.environment === 'mainnet' || intent.midnightNetwork === 'mainnet') {
    return { ok: false, result: res('refused', 'mainnet-not-supported: test networks only until the credential signature is replaced (CZ-005, ADR-004)') };
  }
  const rec = o.registry.get(intent.intentId);
  if (!rec) return { ok: false, result: res('refused', 'intent-not-registered') };
  if (rec.intentHash !== hash) return { ok: false, result: res('refused', 'intent-hash-conflict') };
  if (rec.contractAddress !== o.contractAddress) return { ok: false, result: res('refused', 'contract-not-bound-to-intent') };
  if (rec.state === 'settled') return { ok: false, result: res('already-settled', 'idempotent-retry', rec.txHash) };
  if (nowSec > intent.expiresAt) return { ok: false, result: res('expired', 'intent-expired') };

  if (!o.backend.circuitArtifactId) return { ok: false, result: res('unavailable', 'artifact-id-unavailable') };
  let localArtifact: string;
  try {
    localArtifact = await o.backend.circuitArtifactId(template);
  } catch {
    return { ok: false, result: res('unavailable', 'artifact-id-unavailable') };
  }
  if (localArtifact !== intent.circuitArtifactId) return { ok: false, result: res('refused', 'circuit-artifact-mismatch') };

  const outcome = await o.backend.verifyStrict(null, {
    network: intent.midnightNetwork,
    template,
    contractAddress: o.contractAddress,
    requirePreimageRevealed: o.requirePreimageRevealed,
    publicParams: {
      intentHash: hash,
      issuerX: BigInt('0x' + intent.issuerX).toString(),
      issuerY: BigInt('0x' + intent.issuerY).toString(),
      credentialType: pad32Hex(intent.credentialType),
      asOf: intent.asOf,
      escrowOwner: accountHex32(intent.owner),
      offerSequence: String(intent.offerSequence),
      escrowDestination: accountHex32(intent.destination),
      ...(o.requireThresholdOnly ? { allowReveal: 'false' } : {}),
    },
  });
  if (outcome.status !== 'verified' || !outcome.evidence) {
    const map: Record<string, StrictReleaseStatus> = { rejected: 'refused', unavailable: 'unavailable', pending: 'pending', expired: 'expired' };
    return { ok: false, result: res(map[outcome.status] ?? 'refused', 'midnight:' + outcome.reason) };
  }
  if (o.requireThresholdOnly) {
    const denied = thresholdOnlyDenial(template, outcome.evidence.ledger);
    if (denied) return { ok: false, result: res('refused', denied) };
  }
  return { ok: true, intent, hash, ledger: outcome.evidence.ledger, nowSec, template };
}

/** Clear error codes when threshold-only mode is required. */
export function thresholdOnlyDenial(template: StrictTemplate, ledger: Record<string, unknown>): string | null {
  if (template !== 'eligibility_v3') {
    return 'threshold-only-required:eligibility_v3-required: eligibility_v2 still exposes reveal()';
  }
  if (ledger.allowReveal !== false) {
    if (ledger.allowReveal === true) {
      return 'threshold-only-required:reveal-still-allowed: deploy eligibility_v3 with allowReveal false';
    }
    return 'threshold-only-required:allowReveal-missing: this contract predates the immutable allowReveal flag; redeploy eligibility_v3 with allowReveal false';
  }
  if (ledger.preimageRevealed === true) {
    return 'threshold-only-required:preimage-already-revealed';
  }
  return null;
}

/** Validated XRPL escrow must match the intent and sit inside its finish window. Null means ok. */
export async function inspectXrplEscrow(client: XrplLike, intent: SettlementIntent, nowSec: number): Promise<StrictReleaseResult | null> {
  let networkId: number;
  let node: Record<string, unknown>;
  try {
    const info = await client.request({ command: 'server_info' });
    networkId = Number(info?.result?.info?.network_id ?? 0);
  } catch {
    return res('unavailable', 'xrpl-unavailable');
  }
  if (networkId !== intent.xrplNetworkId) return res('refused', 'xrpl-network-mismatch');
  try {
    const le = await client.request({ command: 'ledger_entry', escrow: { owner: intent.owner, seq: intent.offerSequence }, ledger_index: 'validated' });
    node = le?.result?.node;
    if (!node || le?.result?.validated === false) return res('reconcile', 'escrow-not-validated');
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code === 'entryNotFound') return res('reconcile', 'escrow-not-found: finished, cancelled or never created; look up the owner account history');
    return res('unavailable', 'xrpl-unavailable');
  }
  const want: Record<string, unknown> = {
    Account: intent.owner,
    Destination: intent.destination,
    Condition: intent.condition,
    CancelAfter: intent.cancelAfter,
    FinishAfter: intent.finishAfter ?? undefined,
    DestinationTag: intent.destinationTag ?? undefined,
  };
  for (const [key, v] of Object.entries(want)) {
    const got = key === 'Condition' && typeof node[key] === 'string' ? (node[key] as string).toUpperCase() : node[key];
    if (got !== v) return res('refused', `escrow-mismatch:${key}`);
  }
  if (!escrowAmountsEqual(node.Amount, toXrplAmount(settlementIntentAmount(intent)))) {
    return res('refused', 'escrow-mismatch:Amount');
  }
  const rippleNow = nowSec - RIPPLE_EPOCH;
  if (rippleNow >= intent.cancelAfter) return res('refused', 'cancel-window-open: escrow can no longer be finished; use EscrowCancel to refund the owner');
  if (intent.finishAfter !== null && rippleNow <= intent.finishAfter) return res('pending', 'finish-after-not-reached');
  return null;
}

/** True when the ledger nullifier is well-formed and not already bound to a different intent. */
export function credentialAvailable(registry: MemoryPolicyRegistry, credentialNullifier: string, intentId: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(credentialNullifier) || /^0+$/.test(credentialNullifier)) return false;
  const owner = registry.credentialOwner(credentialNullifier);
  return !owner || owner === intentId;
}

export async function releaseStrict(o: {
  client: XrplLike;
  submitter: { address: string };
  backend: StrictBackend;
  registry: MemoryPolicyRegistry;
  intent: SettlementIntent;
  contractAddress: string;
  trustMode: TrustMode;
  now?: () => number;
  /** Which strict-path contract the intent's circuitArtifactId names. Default eligibility_v2 (mock issuer);
   *  eligibility_v3 uses the standard-library JubJub Schnorr issuer signature (CZ-005). */
  contractTemplate?: StrictTemplate;
}): Promise<StrictReleaseResult> {
  const gate = await inspectStrictReleasePolicy(o);
  if (!gate.ok) return gate.result;
  const { intent, ledger, nowSec } = gate;

  // The revealed preimage must open exactly this intent's condition.
  const pre = String(ledger.revealedPreimage ?? '');
  if (!/^[0-9a-f]{64}$/.test(pre)) return res('refused', 'no-revealed-preimage');
  const opened = preimageSha256(Buffer.from(pre, 'hex'));
  if (opened.condition !== intent.condition) return res('refused', 'revealed-preimage-does-not-open-condition');
  const fulfillment = opened.fulfillment;

  // One credential, one intent (CZ-008).
  const credNull = String(ledger.credentialNullifier ?? '');
  if (!/^[0-9a-f]{64}$/.test(credNull) || /^0+$/.test(credNull)) return res('refused', 'credential-nullifier-missing');
  try {
    o.registry.claimCredential(credNull, intent.intentId);
  } catch (e) {
    if (e instanceof RegistryConflict) return res('refused', e.code);
    throw e;
  }

  const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
  if (xrplFail) return xrplFail;

  o.registry.setState(intent.intentId, 'submitting');
  let r: any;
  try {
    r = await o.client.submitAndWait(
      {
        TransactionType: 'EscrowFinish',
        Account: o.submitter.address,
        Owner: intent.owner,
        OfferSequence: intent.offerSequence,
        Condition: intent.condition,
        Fulfillment: fulfillment,
      },
      { wallet: o.submitter }
    );
  } catch {
    o.registry.setState(intent.intentId, 'submitted-unknown');
    return res('reconcile', 'submit-outcome-unknown: retry re-reads the escrow before submitting again');
  }
  const code = r?.result?.meta?.TransactionResult;
  const txHash = r?.result?.hash;
  if (r?.result?.validated !== true) {
    o.registry.setState(intent.intentId, 'submitted-unknown', { txHash });
    return res('reconcile', 'finish-not-validated', txHash);
  }
  if (code === 'tesSUCCESS') {
    o.registry.setState(intent.intentId, 'settled', { txHash });
    return res('settled', 'ok', txHash);
  }
  o.registry.setState(intent.intentId, 'failed', { txHash, reason: code });
  return res('reconcile', `finish-result:${code}`, txHash);
}
