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
 * A validated outer Batch publishes every inner Fulfillment in RawTransactions,
 * including when ALLORNOTHING rolls the inner finishes back. Anyone who can
 * submit EscrowFinish may then finish a leftover escrow unless the destination
 * has DepositAuth and has not preauthorized that submitter.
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
  isValidThresholdShare,
  reconstructAndCheckCondition,
  type ShareHolder,
  type ThresholdShare,
} from './threshold-release.js';
import type { SettlementIntent } from './intent.js';
import { zeroize, zeroizeShares } from './shamir.js';
import {
  DEFAULT_BATCH_FEE_CAP_DROPS,
  PUBLIC_FULFILLMENT_GUIDANCE,
  escrowStillOpen,
  inspectBatchPreflight,
} from './batch-preflight.js';

export {
  BATCH_LAST_LEDGER_OFFSET,
  BATCH_TIME_MARGIN_SEC,
  DEFAULT_BATCH_FEE_CAP_DROPS,
  LSF_DEPOSIT_AUTH,
  LSF_GLOBAL_FREEZE,
  LSF_MPT_AUTHORIZED,
  LSF_MPT_LOCKED,
  LSF_MPT_REQUIRE_AUTH,
  LSF_REQUIRE_AUTH,
  PUBLIC_FULFILLMENT_GUIDANCE,
  inspectBatchPreflight,
} from './batch-preflight.js';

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

export type BatchPublicFulfillment = {
  intentId: string;
  owner: string;
  offerSequence: number;
  destination: string;
  innerHash?: string;
  escrowStillOpen: boolean | null;
  guidance: string;
};

export type BatchReleaseResult = {
  status: StrictReleaseStatus | 'partial';
  reason: string;
  mode: BatchMode;
  batchHash?: string;
  batchResult?: string;
  feeDrops?: string;
  lastLedgerSequence?: number;
  outcomes: BatchEscrowOutcome[];
  /** Escrows whose fulfillments are now in a validated Batch. Never treat these as settled. */
  publicFulfillments?: BatchPublicFulfillment[];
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
  /**
   * When true, refuse unless every destination has lsfDepositAuth and the
   * submitter is that destination or deposit-preauthorized. Recommended.
   */
  requireDepositAuthDestination?: boolean;
  /**
   * Threshold-path requests are refused unless this acknowledgment is true.
   * A Batch publishes reconstructed preimages even when inner finishes fail.
   */
  acknowledgeThresholdBatch?: boolean;
  /** Fee cap in drops. Default 1 XRP. Also honours client.maxFeeXRP when set. */
  maxFeeDrops?: string;
  timeMarginSec?: number;
  lastLedgerOffset?: number;
};

type PreparedEscrow = {
  request: BatchEscrowReleaseRequest;
  intent: SettlementIntent;
  fulfillment: string;
  credNull: string;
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
  const info = await client.request({ command: 'account_info', account, ledger_index: 'validated' });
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
  const collected = await new Promise<{
    shares: ThresholdShare[];
    opened?: { preimage: Uint8Array; fulfillment: string };
  }>((resolve) => {
    const shares: ThresholdShare[] = [];
    const seen = new Set<number>();
    const cancels: Array<() => void> = [];
    let remaining = t.verifiers.length;
    let finished = false;
    const finish = (opened?: { preimage: Uint8Array; fulfillment: string }) => {
      if (finished) return;
      finished = true;
      for (const cancel of cancels) cancel();
      resolve({ shares, opened });
    };
    const consider = () => {
      if (shares.length < t.threshold) return;
      const opened = reconstructAndCheckCondition(shares, t.threshold, gate.intent.condition);
      if (opened.ok) finish({ preimage: opened.preimage, fulfillment: opened.fulfillment });
    };
    for (const verifier of t.verifiers) {
      const pending = Promise.resolve()
        .then(() => verifier.releaseShare(reqShare))
        .catch(() => ({ ok: false as const, reason: 'verifier-unavailable' }));
      let timer: NodeJS.Timeout | undefined;
      const timed = new Promise<Awaited<ReturnType<ShareHolder['releaseShare']>>>((resolveShare, reject) => {
        timer = setTimeout(() => reject(new Error('verifier-timeout')), timeoutMs);
        pending.then(resolveShare, reject);
      });
      cancels.push(() => {
        if (timer) clearTimeout(timer);
      });
      timed
        .then((released) => {
          if (finished) return;
          if (released?.ok && isValidThresholdShare(released.share) && !seen.has(released.share.x)) {
            seen.add(released.share.x);
            shares.push({ x: released.share.x, y: Uint8Array.from(released.share.y) });
            consider();
          }
        })
        .catch(() => {
          // Timeout or unexpected failure: treat as unavailable.
        })
        .finally(() => {
          remaining -= 1;
          if (!finished && remaining === 0) finish();
        });
    }
    if (t.verifiers.length === 0) finish();
  });
  if (!collected.opened) {
    zeroizeShares(collected.shares);
    const opened = collected.shares.length < t.threshold
      ? { ok: false as const, reason: 'quorum-not-met' }
      : reconstructAndCheckCondition(collected.shares, t.threshold, gate.intent.condition);
    return { ok: false, result: { status: 'refused', reason: opened.ok ? 'quorum-not-met' : opened.reason } };
  }
  return {
    ok: true,
    fulfillment: collected.opened.fulfillment,
    reconstructed: collected.opened.preimage,
    shares: collected.shares,
  };
}

function wipeThresholdMaterial(reconstructed?: Uint8Array, shares?: ThresholdShare[]): void {
  if (reconstructed) zeroize(reconstructed);
  if (shares) zeroizeShares(shares);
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

  const fail = (result: StrictReleaseResult) => {
    wipeThresholdMaterial(reconstructed, collectedShares);
    return { ok: false as const, result, intentId: intent.intentId };
  };

  const credNull = String(ledger.credentialNullifier ?? '');
  if (!credentialAvailable(o.registry, credNull, intent.intentId)) {
    const owner = o.registry.credentialOwner(credNull);
    if (owner && owner !== intent.intentId) {
      return fail({ status: 'refused', reason: 'credential-already-used' });
    }
    return fail({ status: 'refused', reason: 'credential-nullifier-missing' });
  }

  const rec = o.registry.get(intent.intentId);
  if (rec?.state === 'submitted-unknown' || rec?.state === 'submitting') {
    const prior = await inspectXrplEscrow(o.client, intent, nowSec);
    if (prior) return fail(prior);
  }

  const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
  if (xrplFail) return fail(xrplFail);

  return { ok: true, prepared: { request: req, intent, fulfillment, credNull, reconstructed, collectedShares } };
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
  ledgerIndex?: number,
): Promise<
  | { found: false; searchedAll: boolean }
  | { found: true; validated: boolean; result: string; parentBatchId?: string }
> {
  const searchedAllOf = (value: unknown): boolean =>
    (value as { searched_all?: unknown } | undefined)?.searched_all === true;
  try {
    const req: Record<string, unknown> = { command: 'tx', transaction: hash, binary: false };
    if (ledgerIndex != null) {
      req.min_ledger = ledgerIndex;
      req.max_ledger = ledgerIndex;
    }
    const tx = await client.request(req);
    const r = tx?.result ?? tx;
    if (r?.error === 'txnNotFound' || tx?.error === 'txnNotFound') {
      return { found: false, searchedAll: searchedAllOf(r) || searchedAllOf(tx) };
    }
    const meta = r?.meta ?? {};
    const code = meta.TransactionResult ?? r?.TransactionResult;
    return {
      found: true,
      validated: r?.validated === true,
      result: typeof code === 'string' ? code : 'unknown',
      parentBatchId: meta.ParentBatchID ?? r?.ParentBatchID,
    };
  } catch (e) {
    const data = (e as { data?: { error?: string; searched_all?: unknown } })?.data;
    const code = data?.error ?? (e as { error?: string })?.error;
    if (code === 'txnNotFound') return { found: false, searchedAll: searchedAllOf(data) || searchedAllOf(e) };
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
    if (!lookup.searchedAll) {
      return { intentId, status: 'reconcile', reason: 'inner-lookup-incomplete', innerHash };
    }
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

async function publicFulfillmentReport(
  client: BatchXrplLike,
  prepared: PreparedEscrow[],
  outcomes: BatchEscrowOutcome[],
): Promise<BatchPublicFulfillment[]> {
  const report: BatchPublicFulfillment[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const outcome = outcomes[i];
    if (outcome?.status === 'settled') continue;
    const open = await escrowStillOpen(client, item.intent.owner, item.intent.offerSequence);
    report.push({
      intentId: item.intent.intentId,
      owner: item.intent.owner,
      offerSequence: item.intent.offerSequence,
      destination: item.intent.destination,
      innerHash: outcome?.innerHash,
      escrowStillOpen: open,
      guidance: PUBLIC_FULFILLMENT_GUIDANCE,
    });
  }
  return report;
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

  if (o.requests.some((req) => req?.threshold) && o.acknowledgeThresholdBatch !== true) {
    return resBatch(
      'refused',
      'threshold-batch-opt-in-required: a Batch publishes reconstructed preimages even when inner finishes fail; pass acknowledgeThresholdBatch true to proceed',
      mode,
    );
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

    const baseFeePreview = await readBaseFeeDrops(o.client);
    const previewInnerFees = prepared.map((item) => escrowFinishFeeDrops(item.fulfillment, baseFeePreview));
    const previewFee = batchFeeDrops({
      innerFeesDrops: previewInnerFees,
      baseFeeDrops: baseFeePreview,
      extraSignerCount: o.extraSignerCount ?? 0,
    });
    const maxFeeXrpPreview = (o.client as { maxFeeXRP?: string }).maxFeeXRP;
    let feeCap = o.maxFeeDrops ?? DEFAULT_BATCH_FEE_CAP_DROPS;
    if (maxFeeXrpPreview) {
      const maxDrops = xrpl.xrpToDrops(maxFeeXrpPreview);
      if (BigInt(maxDrops) < BigInt(feeCap)) feeCap = maxDrops;
    }

    const preflight = await inspectBatchPreflight({
      client: o.client,
      submitter: o.submitter.address,
      intents: prepared.map((item) => item.intent),
      feeDrops: previewFee,
      requireDepositAuthDestination: o.requireDepositAuthDestination === true,
      maxFeeDrops: feeCap,
      timeMarginSec: o.timeMarginSec,
      lastLedgerOffset: o.lastLedgerOffset,
    });
    if (!preflight.ok) {
      wipePrepared(prepared);
      return resBatch(preflight.status, preflight.reason, mode, {
        outcomes: o.requests.map((r) => ({
          intentId: (r.intent as { intentId?: string })?.intentId ?? '',
          status: 'not-applied' as const,
          reason: preflight.reason,
        })),
      });
    }

    // Claim credentials only after every escrow passed inspection and preflight.
    for (const item of prepared) {
      try {
        o.registry.claimCredential(item.credNull, item.intent.intentId);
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

    // Call autofill on the client object. Copying the method and invoking it unbound
    // drops `this`, which breaks xrpl.js Client.autofill (`this.networkID`).
    const canAutofill = typeof o.client.autofill === 'function';
    let batchTx: Record<string, unknown> = {
      TransactionType: 'Batch',
      Account: o.submitter.address,
      Flags: BATCH_MODE_FLAGS[mode],
      Sequence: outerSeq,
      LastLedgerSequence: preflight.lastLedgerSequence,
      RawTransactions: innerTxs.map((RawTransaction) => ({ RawTransaction })),
      ...(canAutofill ? {} : { Fee: feeDrops }),
    };

    if (canAutofill) {
      try {
        batchTx = await o.client.autofill!(batchTx);
      } catch {
        wipePrepared(prepared);
        return resBatch('unavailable', 'xrpl-autofill-failed', mode);
      }
    }

    batchTx.LastLedgerSequence = preflight.lastLedgerSequence;
    const finalFeeDrops = String(batchTx.Fee ?? feeDrops);
    if (BigInt(finalFeeDrops) > BigInt(feeCap)) {
      wipePrepared(prepared);
      return resBatch('refused', 'fee-exceeds-max', mode, { feeDrops: finalFeeDrops });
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
      return resBatch('reconcile', 'submit-outcome-unknown: retry re-reads each escrow before submitting again. If the Batch validated, its RawTransactions published every inner fulfillment', mode, {
        lastLedgerSequence: preflight.lastLedgerSequence,
        outcomes: prepared.map((item, i) => ({
          intentId: item.intent.intentId,
          status: 'reconcile' as const,
          reason: 'submit-outcome-unknown',
          innerHash: innerHashes[i],
        })),
        publicFulfillments: prepared.map((item, i) => ({
          intentId: item.intent.intentId,
          owner: item.intent.owner,
          offerSequence: item.intent.offerSequence,
          destination: item.intent.destination,
          innerHash: innerHashes[i],
          escrowStillOpen: null,
          guidance: PUBLIC_FULFILLMENT_GUIDANCE,
        })),
      });
    }

    const batchHash = submitted?.result?.hash as string | undefined;
    const batchResult = submitted?.result?.meta?.TransactionResult as string | undefined;
    if (submitted?.result?.validated !== true || !batchHash) {
      for (const item of prepared) o.registry.setState(item.intent.intentId, 'submitted-unknown', { txHash: batchHash });
      wipePrepared(prepared);
      return resBatch('reconcile', 'batch-not-validated', mode, { batchHash, batchResult, feeDrops: finalFeeDrops });
    }
    if (batchResult && batchResult !== 'tesSUCCESS') {
      // A validated outer Batch publishes RawTransactions, including inner
      // Fulfillment bytes, even when the outer result is a tec code. Inner
      // finishes are applied only after an outer tesSUCCESS.
      for (const item of prepared) o.registry.setState(item.intent.intentId, 'failed', { txHash: batchHash, reason: batchResult });
      const outcomes: BatchEscrowOutcome[] = prepared.map((item, i) => ({
        intentId: item.intent.intentId,
        status: 'not-applied' as const,
        reason: `batch-result:${batchResult}`,
        innerHash: innerHashes[i],
      }));
      const publicFulfillments = await publicFulfillmentReport(o.client, prepared, outcomes);
      wipePrepared(prepared);
      return resBatch('reconcile', `batch-result:${batchResult}: fulfillments-public`, mode, {
        batchHash,
        batchResult,
        feeDrops: finalFeeDrops,
        outcomes,
        ...(publicFulfillments.length ? { publicFulfillments } : {}),
      });
    }

    const batchLedger = Number(submitted?.result?.ledger_index ?? submitted?.result?.ledger_index);
    const outcomes: BatchEscrowOutcome[] = [];
    for (let i = 0; i < prepared.length; i++) {
      const item = prepared[i];
      let lookup: Awaited<ReturnType<typeof lookupInner>>;
      try {
        lookup = await lookupInner(o.client, innerHashes[i], Number.isInteger(batchLedger) ? batchLedger : undefined);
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

    const publicFulfillments = await publicFulfillmentReport(o.client, prepared, outcomes);
    wipePrepared(prepared);
    const settled = outcomes.filter((x) => x.status === 'settled').length;
    const reconcile = outcomes.some((x) => x.status === 'reconcile');
    const extra = {
      batchHash,
      batchResult,
      feeDrops: finalFeeDrops,
      lastLedgerSequence: preflight.lastLedgerSequence,
      outcomes,
      ...(publicFulfillments.length ? { publicFulfillments } : {}),
    };
    if (reconcile) {
      return resBatch('reconcile', publicFulfillments.length ? 'inner-outcome-needs-reconcile: fulfillments-public' : 'inner-outcome-needs-reconcile', mode, extra);
    }
    if (settled === outcomes.length) {
      return resBatch('settled', 'ok', mode, extra);
    }
    if (settled === 0) {
      return resBatch('refused', publicFulfillments.length ? 'no-inner-escrow-settled: fulfillments-public' : 'no-inner-escrow-settled', mode, extra);
    }
    return resBatch('partial', publicFulfillments.length ? 'some-inner-escrows-settled: fulfillments-public' : 'some-inner-escrows-settled', mode, extra);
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
