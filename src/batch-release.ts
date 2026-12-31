/**
 * XRPL Batch (XLS-56 / BatchV1_1) multi-escrow release.
 *
 * After the same per-escrow gates as `releaseStrict` (or the threshold path), submit
 * 2..8 inner `EscrowFinish` transactions in one outer `Batch`. Default mode is
 * ALLORNOTHING. The outer Batch can return tesSUCCESS even when inner transactions
 * fail or are skipped, so every inner hash is looked up and checked for its own
 * result, `validated`, and `ParentBatchID`.
 *
 * Eligibility is still one Midnight (or simulated) check per escrow: each
 * SettlementIntent binds exactly one owner, offer sequence, and destination.
 * Single-account batches only. Unaudited. Test networks only. Mainnet stays refused.
 *
 * Never log a preimage, fulfillment, or share bytes.
 */
import * as xrpl from 'xrpl';
import { preimageSha256 } from './crypto-condition.js';
import { RegistryConflict, type MemoryPolicyRegistry } from './registry.js';
import {
  TRUST_MODE,
  credentialAvailable,
  inspectStrictReleasePolicy,
  inspectXrplEscrow,
  thresholdOnlyDenial,
  type StrictBackend,
  type StrictReleaseResult,
  type StrictReleaseStatus,
  type StrictTemplate,
  type TrustMode,
  type XrplLike,
} from './strict-release.js';
import {
  reconstructAndCheckCondition,
  type ShareHolder,
  type ThresholdShare,
} from './threshold-release.js';
import type { SettlementIntent } from './intent.js';
import { zeroize, zeroizeShares } from './shamir.js';

export const TF_INNER_BATCH_TXN = 0x40000000;
export const BATCH_MIN_INNER = 2;
export const BATCH_MAX_INNER = 8;
export const DEFAULT_BASE_FEE_DROPS = 10;

export type BatchMode = 'ALLORNOTHING' | 'ONLYONE' | 'UNTILFAILURE' | 'INDEPENDENT';
export const BATCH_MODE_FLAGS: Record<BatchMode, number> = {
  ALLORNOTHING: 0x00010000,
  ONLYONE: 0x00020000,
  UNTILFAILURE: 0x00040000,
  INDEPENDENT: 0x00080000,
};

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
  submitter: { address: string };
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

type PreparedEscrow = {
  request: BatchEscrowReleaseRequest;
  intent: SettlementIntent;
  fulfillment: string;
  reconstructed?: Uint8Array;
  collectedShares?: ThresholdShare[];
};

const resBatch = (
  status: BatchReleaseResult['status'],
  reason: string,
  mode: BatchMode,
  extra: Partial<BatchReleaseResult> = {},
): BatchReleaseResult => ({ status, reason, mode, outcomes: extra.outcomes ?? [], ...extra });

function ceilDrops(n: number): string {
  return String(Math.ceil(n));
}

/** EscrowFinish base fee in drops: base × (33 + fulfillmentBytes/16), rounded up. */
export function escrowFinishFeeDrops(fulfillmentHex: string, baseFeeDrops = DEFAULT_BASE_FEE_DROPS): string {
  if (typeof fulfillmentHex !== 'string' || fulfillmentHex.length % 2 !== 0) {
    throw new Error('escrowFinishFeeDrops: fulfillment must be even-length hex');
  }
  const fulfillmentBytes = fulfillmentHex.length / 2;
  return ceilDrops(baseFeeDrops * (33 + fulfillmentBytes / 16));
}

/**
 * Outer Batch fee: (base × 2) + sum of inner base fees + (base × extra signatures).
 * Matches rippled Batch::calculateBaseFee and xrpl.js autofill for a single-account Batch.
 */
export function batchFeeDrops(o: {
  innerFeesDrops: readonly string[];
  baseFeeDrops?: number;
  extraSignerCount?: number;
}): string {
  const base = o.baseFeeDrops ?? DEFAULT_BASE_FEE_DROPS;
  const extra = o.extraSignerCount ?? 0;
  if (!Number.isFinite(base) || base <= 0) throw new Error('batchFeeDrops: baseFeeDrops must be positive');
  if (!Number.isInteger(extra) || extra < 0) throw new Error('batchFeeDrops: extraSignerCount must be a non-negative integer');
  let sum = 0;
  for (const fee of o.innerFeesDrops) {
    const n = Number(fee);
    if (!Number.isFinite(n) || n < 0) throw new Error('batchFeeDrops: inner fee must be a non-negative number');
    sum += n;
  }
  return ceilDrops(base * 2 + sum + base * extra);
}

export function innerEscrowFinishTx(o: {
  account: string;
  owner: string;
  offerSequence: number;
  condition: string;
  fulfillment: string;
  sequence?: number;
  ticketSequence?: number;
}): Record<string, unknown> {
  const tx: Record<string, unknown> = {
    TransactionType: 'EscrowFinish',
    Account: o.account,
    Owner: o.owner,
    OfferSequence: o.offerSequence,
    Condition: o.condition,
    Fulfillment: o.fulfillment,
    Flags: TF_INNER_BATCH_TXN,
    Fee: '0',
    SigningPubKey: '',
  };
  if (o.ticketSequence != null) {
    tx.Sequence = 0;
    tx.TicketSequence = o.ticketSequence;
  } else if (o.sequence != null) {
    tx.Sequence = o.sequence;
  }
  return tx;
}

export function hashInnerTransaction(tx: Record<string, unknown>): string {
  return xrpl.hashes.hashSignedTx(tx as unknown as xrpl.Transaction);
}

async function readBaseFeeDrops(client: BatchXrplLike): Promise<number> {
  try {
    const fee = await client.request({ command: 'fee' });
    const drops = fee?.result?.drops?.open_ledger_fee ?? fee?.result?.drops?.base_fee ?? fee?.result?.drops?.minimum_fee;
    const n = Number(drops);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // Fall through to the documented default.
  }
  return DEFAULT_BASE_FEE_DROPS;
}

async function nextSequence(client: BatchXrplLike, account: string): Promise<number> {
  const info = await client.request({ command: 'account_info', account, ledger_index: 'current' });
  const seq = Number(info?.result?.account_data?.Sequence);
  if (!Number.isInteger(seq) || seq < 1) throw new Error('account-sequence-unavailable');
  return seq;
}

async function collectThresholdFulfillment(
  o: BatchReleaseOpts,
  req: BatchEscrowReleaseRequest,
  gate: { intent: SettlementIntent; ledger: Record<string, unknown> },
): Promise<{ ok: true; fulfillment: string; reconstructed: Uint8Array; shares: ThresholdShare[] } | { ok: false; result: StrictReleaseResult }> {
  const t = req.threshold!;
  if (!Number.isInteger(t.threshold) || t.threshold < 2) {
    return { ok: false, result: { status: 'refused', reason: 'invalid-threshold' } };
  }
  if (!Array.isArray(t.verifiers) || t.verifiers.length === 0) {
    return { ok: false, result: { status: 'refused', reason: 'no-verifiers' } };
  }
  if (gate.ledger.proven !== true) {
    return { ok: false, result: { status: 'pending', reason: 'midnight:predicate-not-proven-on-chain' } };
  }
  const shares: ThresholdShare[] = [];
  const seen = new Set<number>();
  const timeoutMs = Number.isFinite(t.verifierTimeoutMs) && (t.verifierTimeoutMs as number) > 0
    ? (t.verifierTimeoutMs as number)
    : 10_000;
  const reqShare = {
    client: o.client,
    backend: o.backend,
    registry: o.registry,
    intent: req.intent,
    contractAddress: req.contractAddress,
    trustMode: o.trustMode,
    now: o.now,
    contractTemplate: req.contractTemplate ?? o.contractTemplate,
    requireThresholdOnly: t.requireThresholdOnly === true,
  };
  await Promise.all(t.verifiers.map(async (verifier) => {
    const pending = Promise.resolve()
      .then(() => verifier.releaseShare(reqShare))
      .catch(() => ({ ok: false as const, reason: 'verifier-unavailable' }));
    const released = await Promise.race([
      pending,
      new Promise<{ ok: false; reason: string }>((resolve) => {
        setTimeout(() => resolve({ ok: false, reason: 'verifier-timeout' }), timeoutMs);
      }),
    ]);
    if (released?.ok && released.share && !seen.has(released.share.x)) {
      seen.add(released.share.x);
      shares.push({ x: released.share.x, y: Uint8Array.from(released.share.y) });
    }
  }));
  if (shares.length < t.threshold) {
    zeroizeShares(shares);
    return { ok: false, result: { status: 'refused', reason: 'quorum-not-met' } };
  }
  const opened = reconstructAndCheckCondition(shares, t.threshold, gate.intent.condition);
  if (!opened.ok) {
    zeroizeShares(shares);
    return { ok: false, result: { status: 'refused', reason: opened.reason } };
  }
  return { ok: true, fulfillment: opened.fulfillment, reconstructed: opened.preimage, shares };
}

async function prepareOne(o: BatchReleaseOpts, req: BatchEscrowReleaseRequest): Promise<
  { ok: true; prepared: PreparedEscrow } | { ok: false; result: StrictReleaseResult; intentId?: string }
> {
  const inspectOpts = {
    client: o.client,
    backend: o.backend,
    registry: o.registry,
    intent: req.intent,
    contractAddress: req.contractAddress,
    trustMode: o.trustMode,
    now: o.now,
    contractTemplate: req.contractTemplate ?? o.contractTemplate,
    requirePreimageRevealed: req.threshold ? false : undefined,
    requireThresholdOnly: req.threshold?.requireThresholdOnly === true,
  };
  const gate = await inspectStrictReleasePolicy(inspectOpts);
  if (!gate.ok) return { ok: false, result: gate.result, intentId: (req.intent as { intentId?: string })?.intentId };
  const { intent, ledger, nowSec } = gate;

  if (req.threshold?.requireThresholdOnly === true) {
    const denied = thresholdOnlyDenial(gate.template, ledger);
    if (denied) return { ok: false, result: { status: 'refused', reason: denied }, intentId: intent.intentId };
  }

  let fulfillment: string;
  let reconstructed: Uint8Array | undefined;
  let collectedShares: ThresholdShare[] | undefined;
  if (req.threshold) {
    const opened = await collectThresholdFulfillment(o, req, { intent, ledger });
    if (!opened.ok) return { ok: false, result: opened.result, intentId: intent.intentId };
    fulfillment = opened.fulfillment;
    reconstructed = opened.reconstructed;
    collectedShares = opened.shares;
  } else {
    const pre = String(ledger.revealedPreimage ?? '');
    if (!/^[0-9a-f]{64}$/.test(pre)) {
      return { ok: false, result: { status: 'refused', reason: 'no-revealed-preimage' }, intentId: intent.intentId };
    }
    const opened = preimageSha256(Buffer.from(pre, 'hex'));
    if (opened.condition !== intent.condition) {
      return { ok: false, result: { status: 'refused', reason: 'revealed-preimage-does-not-open-condition' }, intentId: intent.intentId };
    }
    fulfillment = opened.fulfillment;
  }

  const credNull = String(ledger.credentialNullifier ?? '');
  if (!credentialAvailable(o.registry, credNull, intent.intentId)) {
    const owner = o.registry.credentialOwner(credNull);
    if (owner && owner !== intent.intentId) {
      return { ok: false, result: { status: 'refused', reason: 'credential-already-used' }, intentId: intent.intentId };
    }
    return { ok: false, result: { status: 'refused', reason: 'credential-nullifier-missing' }, intentId: intent.intentId };
  }

  const rec = o.registry.get(intent.intentId);
  if (rec?.state === 'submitted-unknown' || rec?.state === 'submitting') {
    const prior = await inspectXrplEscrow(o.client, intent, nowSec);
    if (prior) return { ok: false, result: prior, intentId: intent.intentId };
  }

  const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
  if (xrplFail) return { ok: false, result: xrplFail, intentId: intent.intentId };

  return { ok: true, prepared: { request: req, intent, fulfillment, reconstructed, collectedShares } };
}

function wipePrepared(items: PreparedEscrow[]): void {
  for (const item of items) {
    if (item.reconstructed) zeroize(item.reconstructed);
    if (item.collectedShares) zeroizeShares(item.collectedShares);
    item.fulfillment = '';
  }
}

async function lookupInner(
  client: BatchXrplLike,
  hash: string,
): Promise<{ found: false } | { found: true; validated: boolean; result: string; parentBatchId?: string }> {
  try {
    const tx = await client.request({ command: 'tx', transaction: hash, binary: false });
    const r = tx?.result ?? tx;
    if (r?.error === 'txnNotFound' || tx?.error === 'txnNotFound') return { found: false };
    const meta = r?.meta ?? {};
    const code = meta.TransactionResult ?? r?.TransactionResult;
    return {
      found: true,
      validated: r?.validated === true,
      result: typeof code === 'string' ? code : 'unknown',
      parentBatchId: meta.ParentBatchID ?? r?.ParentBatchID,
    };
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error ?? (e as { error?: string })?.error;
    if (code === 'txnNotFound') return { found: false };
    throw e;
  }
}

function outcomeFromLookup(
  intentId: string,
  innerHash: string,
  batchHash: string,
  lookup: Awaited<ReturnType<typeof lookupInner>>,
): BatchEscrowOutcome {
  if (!lookup.found) {
    return { intentId, status: 'not-applied', reason: 'inner-not-in-ledger', innerHash };
  }
  if (lookup.parentBatchId && lookup.parentBatchId.toUpperCase() !== batchHash.toUpperCase()) {
    return {
      intentId,
      status: 'reconcile',
      reason: 'parent-batch-id-mismatch',
      innerHash,
      transactionResult: lookup.result,
      parentBatchId: lookup.parentBatchId,
      validated: lookup.validated,
    };
  }
  if (!lookup.parentBatchId) {
    return {
      intentId,
      status: 'reconcile',
      reason: 'parent-batch-id-missing',
      innerHash,
      transactionResult: lookup.result,
      validated: lookup.validated,
    };
  }
  if (lookup.validated !== true) {
    return {
      intentId,
      status: 'reconcile',
      reason: 'inner-not-validated',
      innerHash,
      transactionResult: lookup.result,
      parentBatchId: lookup.parentBatchId,
      validated: false,
    };
  }
  if (lookup.result === 'tesSUCCESS') {
    return {
      intentId,
      status: 'settled',
      reason: 'ok',
      innerHash,
      transactionResult: lookup.result,
      parentBatchId: lookup.parentBatchId,
      validated: true,
    };
  }
  return {
    intentId,
    status: 'failed',
    reason: `finish-result:${lookup.result}`,
    innerHash,
    transactionResult: lookup.result,
    parentBatchId: lookup.parentBatchId,
    validated: true,
  };
}

/**
 * Gate every escrow, then submit one single-account Batch of inner EscrowFinish txns.
 * Refuses the whole batch before submit if any gate fails. Eligibility is checked
 * once per escrow: the intent model binds one contract to one owner/sequence/destination.
 */
export async function releaseBatch(o: BatchReleaseOpts): Promise<BatchReleaseResult> {
  const mode: BatchMode = o?.mode ?? 'ALLORNOTHING';
  if (!BATCH_MODE_FLAGS[mode]) return resBatch('refused', `unknown-batch-mode: ${String(o?.mode)}`, 'ALLORNOTHING');
  if (o?.trustMode !== TRUST_MODE) {
    return resBatch('refused', `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)`, mode);
  }
  if (!o?.submitter?.address) return resBatch('refused', 'submitter-required', mode);
  if (!Array.isArray(o.requests)) return resBatch('refused', 'requests-required', mode);
  if (o.requests.length < BATCH_MIN_INNER) {
    return resBatch('refused', `batch-too-small: XRPL Batch requires ${BATCH_MIN_INNER}..${BATCH_MAX_INNER} inner transactions`, mode);
  }
  if (o.requests.length > BATCH_MAX_INNER) {
    return resBatch('refused', `batch-too-large: XRPL Batch allows at most ${BATCH_MAX_INNER} inner transactions`, mode);
  }

  const intentIds = new Set<string>();
  const escrowKeys = new Set<string>();
  for (const req of o.requests) {
    const id = (req?.intent as { intentId?: string } | undefined)?.intentId;
    if (typeof id === 'string') {
      if (intentIds.has(id)) return resBatch('refused', `duplicate-intent:${id}`, mode);
      intentIds.add(id);
    }
    const owner = (req?.intent as { owner?: string } | undefined)?.owner;
    const seq = (req?.intent as { offerSequence?: number } | undefined)?.offerSequence;
    if (typeof owner === 'string' && typeof seq === 'number') {
      const key = `${owner}:${seq}`;
      if (escrowKeys.has(key)) return resBatch('refused', `duplicate-escrow:${key}`, mode);
      escrowKeys.add(key);
    }
    const env = (req?.intent as { environment?: string; midnightNetwork?: string } | undefined);
    if (env?.environment === 'mainnet' || env?.midnightNetwork === 'mainnet') {
      return resBatch('refused', 'mainnet-not-supported: test networks only until the credential signature is replaced (CZ-005, ADR-004)', mode);
    }
  }

  const prepared: PreparedEscrow[] = [];
  try {
    for (const req of o.requests) {
      const one = await prepareOne(o, req);
      if (!one.ok) {
        wipePrepared(prepared);
        return resBatch(one.result.status, one.result.reason, mode, {
          outcomes: o.requests.map((r) => ({
            intentId: (r.intent as { intentId?: string })?.intentId ?? '',
            status: 'not-applied' as const,
            reason: one.result.reason,
          })),
        });
      }
      prepared.push(one.prepared);
    }

    // Claim credentials only after every escrow passed inspection.
    for (let i = 0; i < prepared.length; i++) {
      const req = prepared[i].request;
      const gate = await inspectStrictReleasePolicy({
        client: o.client,
        backend: o.backend,
        registry: o.registry,
        intent: req.intent,
        contractAddress: req.contractAddress,
        trustMode: o.trustMode,
        now: o.now,
        contractTemplate: req.contractTemplate ?? o.contractTemplate,
        requirePreimageRevealed: req.threshold ? false : undefined,
        requireThresholdOnly: req.threshold?.requireThresholdOnly === true,
      });
      if (!gate.ok) {
        wipePrepared(prepared);
        return resBatch(gate.result.status, gate.result.reason, mode);
      }
      const credNull = String(gate.ledger.credentialNullifier ?? '');
      try {
        o.registry.claimCredential(credNull, prepared[i].intent.intentId);
      } catch (e) {
        wipePrepared(prepared);
        if (e instanceof RegistryConflict) return resBatch('refused', e.code, mode);
        throw e;
      }
    }

    let outerSeq: number;
    try {
      outerSeq = await nextSequence(o.client, o.submitter.address);
    } catch {
      wipePrepared(prepared);
      return resBatch('unavailable', 'xrpl-unavailable', mode);
    }

    const baseFee = await readBaseFeeDrops(o.client);
    const innerTxs: Record<string, unknown>[] = [];
    const innerFees: string[] = [];
    let nextInnerSeq = outerSeq + 1;
    for (const item of prepared) {
      const inner = innerEscrowFinishTx({
        account: o.submitter.address,
        owner: item.intent.owner,
        offerSequence: item.intent.offerSequence,
        condition: item.intent.condition,
        fulfillment: item.fulfillment,
        sequence: item.request.ticketSequence == null ? nextInnerSeq : undefined,
        ticketSequence: item.request.ticketSequence,
      });
      if (item.request.ticketSequence == null) nextInnerSeq += 1;
      innerTxs.push(inner);
      innerFees.push(escrowFinishFeeDrops(item.fulfillment, baseFee));
    }

    const feeDrops = batchFeeDrops({
      innerFeesDrops: innerFees,
      baseFeeDrops: baseFee,
      extraSignerCount: o.extraSignerCount ?? 0,
    });

    let batchTx: Record<string, unknown> = {
      TransactionType: 'Batch',
      Account: o.submitter.address,
      Flags: BATCH_MODE_FLAGS[mode],
      Sequence: outerSeq,
      Fee: feeDrops,
      RawTransactions: innerTxs.map((RawTransaction) => ({ RawTransaction })),
    };

    if (typeof o.client.autofill === 'function') {
      try {
        batchTx = await o.client.autofill(batchTx);
      } catch {
        wipePrepared(prepared);
        return resBatch('unavailable', 'xrpl-autofill-failed', mode);
      }
    }

    const filledInners = ((batchTx.RawTransactions as Array<{ RawTransaction: Record<string, unknown> }>) ?? []).map((r) => r.RawTransaction);
    const innerHashes = filledInners.map((tx) => hashInnerTransaction(tx));

    for (const item of prepared) o.registry.setState(item.intent.intentId, 'submitting');

    let submitted: any;
    try {
      submitted = await o.client.submitAndWait(batchTx, { wallet: o.submitter });
    } catch {
      for (const item of prepared) o.registry.setState(item.intent.intentId, 'submitted-unknown');
      wipePrepared(prepared);
      return resBatch('reconcile', 'submit-outcome-unknown: retry re-reads each escrow before submitting again', mode, {
        outcomes: prepared.map((item, i) => ({
          intentId: item.intent.intentId,
          status: 'reconcile' as const,
          reason: 'submit-outcome-unknown',
          innerHash: innerHashes[i],
        })),
      });
    }

    const batchHash = submitted?.result?.hash as string | undefined;
    const batchResult = submitted?.result?.meta?.TransactionResult as string | undefined;
    if (submitted?.result?.validated !== true || !batchHash) {
      for (const item of prepared) o.registry.setState(item.intent.intentId, 'submitted-unknown', { txHash: batchHash });
      wipePrepared(prepared);
      return resBatch('reconcile', 'batch-not-validated', mode, { batchHash, batchResult, feeDrops });
    }
    if (batchResult && batchResult !== 'tesSUCCESS') {
      for (const item of prepared) o.registry.setState(item.intent.intentId, 'failed', { txHash: batchHash, reason: batchResult });
      wipePrepared(prepared);
      return resBatch('reconcile', `batch-result:${batchResult}`, mode, { batchHash, batchResult, feeDrops });
    }

    const outcomes: BatchEscrowOutcome[] = [];
    for (let i = 0; i < prepared.length; i++) {
      const item = prepared[i];
      let lookup: Awaited<ReturnType<typeof lookupInner>>;
      try {
        lookup = await lookupInner(o.client, innerHashes[i]);
      } catch {
        o.registry.setState(item.intent.intentId, 'submitted-unknown', { txHash: innerHashes[i] });
        outcomes.push({
          intentId: item.intent.intentId,
          status: 'reconcile',
          reason: 'inner-lookup-unavailable',
          innerHash: innerHashes[i],
        });
        continue;
      }
      const outcome = outcomeFromLookup(item.intent.intentId, innerHashes[i], batchHash, lookup);
      outcomes.push(outcome);
      if (outcome.status === 'settled') {
        o.registry.setState(item.intent.intentId, 'settled', { txHash: innerHashes[i] });
      } else if (outcome.status === 'failed') {
        o.registry.setState(item.intent.intentId, 'failed', { txHash: innerHashes[i], reason: outcome.transactionResult });
      } else if (outcome.status === 'not-applied') {
        o.registry.setState(item.intent.intentId, 'failed', { txHash: innerHashes[i], reason: outcome.reason });
      } else {
        o.registry.setState(item.intent.intentId, 'submitted-unknown', { txHash: innerHashes[i], reason: outcome.reason });
      }
    }

    wipePrepared(prepared);
    const settled = outcomes.filter((x) => x.status === 'settled').length;
    const reconcile = outcomes.some((x) => x.status === 'reconcile');
    if (reconcile) {
      return resBatch('reconcile', 'inner-outcome-needs-reconcile', mode, { batchHash, batchResult, feeDrops, outcomes });
    }
    if (settled === outcomes.length) {
      return resBatch('settled', 'ok', mode, { batchHash, batchResult, feeDrops, outcomes });
    }
    if (settled === 0) {
      return resBatch('refused', 'no-inner-escrow-settled', mode, { batchHash, batchResult, feeDrops, outcomes });
    }
    return resBatch('partial', 'some-inner-escrows-settled', mode, { batchHash, batchResult, feeDrops, outcomes });
  } catch (e) {
    wipePrepared(prepared);
    throw e;
  }
}

export class BatchReleaseCoordinator {
  async release(o: BatchReleaseOpts): Promise<BatchReleaseResult> {
    return releaseBatch(o);
  }
}
