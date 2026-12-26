/**
 * k-of-n threshold preimage release.
 *
 * Each ThresholdVerifier holds only its own Shamir share. It releases that share only after
 * independently checking the intent, Midnight proof (`proven`, not `preimageRevealed`),
 * credential claim, and XRPL escrow. The coordinator collects at least `threshold` verified
 * shares, reconstructs the 32-byte preimage, checks that it opens the intent condition, then
 * submits EscrowFinish.
 *
 * This is a k-of-n threshold trust model. It is not a substitute for XRPL verifying a
 * Midnight proof. Unaudited. Test networks only. Mainnet stays refused (`mainnet-not-supported`).
 *
 * Never log a preimage, fulfillment, or raw share bytes.
 */
import { conditionFromPreimage, preimageSha256 } from './crypto-condition.js';
import {
  reconstructPreimage,
  zeroize,
  zeroizeShare,
  zeroizeShares,
  type Share,
} from './shamir.js';
import {
  TRUST_MODE,
  credentialAvailable,
  inspectStrictReleasePolicy,
  inspectXrplEscrow,
  type StrictBackend,
  type StrictReleaseResult,
  type StrictReleaseStatus,
  type StrictTemplate,
  type TrustMode,
  type XrplLike,
} from './strict-release.js';
import { RegistryConflict, type MemoryPolicyRegistry } from './registry.js';
import type { SettlementIntent } from './intent.js';
import { thresholdOnlyDenial } from './strict-release.js';

export type ThresholdShare = Share;

export type ThresholdReleaseStatus = StrictReleaseStatus;
export type ThresholdReleaseResult = StrictReleaseResult & {
  sharesCollected?: number;
  verifiersAsked?: number;
};

export type ThresholdReleaseRequest = {
  client: XrplLike;
  backend: StrictBackend;
  registry: MemoryPolicyRegistry;
  intent: SettlementIntent;
  contractAddress: string;
  trustMode: TrustMode;
  now?: () => number;
  contractTemplate?: StrictTemplate;
  /**
   * When true, refuse share release unless eligibility_v3 has allowReveal === false
   * and the preimage is not already on the public ledger.
   */
  requireThresholdOnly?: boolean;
};

export type ShareRelease =
  | { ok: true; share: ThresholdShare }
  | { ok: false; reason: string };

export type ShareHolder = {
  readonly id: string;
  releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease>;
};

export const DEFAULT_VERIFIER_TIMEOUT_MS = 10_000;
const MAX_SUBSET_TRIES = 256;
const PREIMAGE_BYTES = 32;

function copyShare(share: ThresholdShare): ThresholdShare {
  return { x: share.x, y: Uint8Array.from(share.y) };
}

/** True when x is an integer 1..255 and y is a 32-byte Uint8Array. */
export function isValidThresholdShare(share: unknown): share is ThresholdShare {
  if (!share || typeof share !== 'object') return false;
  const s = share as ThresholdShare;
  return Number.isInteger(s.x) && s.x >= 1 && s.x <= 255 && s.y instanceof Uint8Array && s.y.length === PREIMAGE_BYTES;
}

/**
 * Lazy k-subsets. Prunes prefixes that cannot reach length k. Stops after maxSubsets yields.
 */
export function* combinations<T>(items: readonly T[], k: number, maxSubsets = MAX_SUBSET_TRIES): Generator<T[]> {
  if (!Number.isInteger(k) || k < 0 || k > items.length) return;
  let yielded = 0;
  const acc: T[] = [];
  function* rec(start: number): Generator<T[]> {
    if (yielded >= maxSubsets) return;
    if (acc.length === k) {
      yielded += 1;
      yield acc.slice();
      return;
    }
    const needed = k - acc.length;
    if (items.length - start < needed) return;
    for (let i = start; i < items.length; i++) {
      acc.push(items[i]);
      yield* rec(i + 1);
      acc.pop();
      if (yielded >= maxSubsets) return;
    }
  }
  yield* rec(0);
}

function withTimeout<T>(p: Promise<T>, ms: number): { promise: Promise<T>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('verifier-timeout')), ms);
    p.then(
      (v) => {
        if (timer) clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (timer) clearTimeout(timer);
        reject(e);
      },
    );
  });
  return {
    promise,
    cancel: () => {
      if (timer) clearTimeout(timer);
    },
  };
}

/**
 * Independent share holder. Holds one share plus public parameters. Releases the share
 * only after policy, Midnight (`proven`), credential claim, and XRPL checks.
 *
 * Production deployments should pin verifier-owned `backend`, `registry`, `xrpl`, `now`
 * and `contractTemplate`. Request-supplied dependencies are a fallback for in-process tests.
 */
export class ThresholdVerifier implements ShareHolder {
  readonly id: string;
  readonly shareIndex: number;
  readonly threshold: number;
  readonly totalShares: number;
  readonly intentId: string;
  readonly condition: string;
  #share: ThresholdShare;
  #backend?: StrictBackend;
  #registry?: MemoryPolicyRegistry;
  #client?: XrplLike;
  #now?: () => number;
  #contractTemplate?: StrictTemplate;

  constructor(o: {
    id?: string;
    share: ThresholdShare;
    threshold: number;
    totalShares: number;
    intentId: string;
    condition: string;
    backend?: StrictBackend;
    registry?: MemoryPolicyRegistry;
    xrpl?: XrplLike;
    now?: () => number;
    contractTemplate?: StrictTemplate;
  }) {
    if (!o?.share || !Number.isInteger(o.share.x) || o.share.x < 1 || o.share.x > 255) {
      throw new Error('threshold-verifier: share x must be an integer 1..255');
    }
    if (!(o.share.y instanceof Uint8Array) || o.share.y.length !== 32) {
      throw new Error('threshold-verifier: share y must be 32 bytes');
    }
    if (!Number.isInteger(o.threshold) || !Number.isInteger(o.totalShares) || o.threshold < 2 || o.threshold > o.totalShares || o.totalShares > 255) {
      throw new Error('threshold-verifier: expected 2 <= threshold <= totalShares <= 255');
    }
    if (typeof o.intentId !== 'string' || !o.intentId) throw new Error('threshold-verifier: intentId required');
    if (typeof o.condition !== 'string' || !/^A0258020[0-9A-F]{64}810120$/i.test(o.condition)) {
      throw new Error('threshold-verifier: condition must be a PREIMAGE-SHA-256 condition');
    }
    this.id = o.id ?? `verifier-${o.share.x}`;
    this.shareIndex = o.share.x;
    this.threshold = o.threshold;
    this.totalShares = o.totalShares;
    this.intentId = o.intentId;
    this.condition = o.condition.toUpperCase();
    this.#share = copyShare(o.share);
    this.#backend = o.backend;
    this.#registry = o.registry;
    this.#client = o.xrpl;
    this.#now = o.now;
    this.#contractTemplate = o.contractTemplate;
  }

  /** Drop the held share bytes. */
  wipe(): void {
    zeroizeShare(this.#share);
  }

  async releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease> {
    const backend = this.#backend ?? req?.backend;
    const registry = this.#registry ?? req?.registry;
    const client = this.#client ?? req?.client;
    const now = this.#now ?? req?.now;
    const contractTemplate = this.#contractTemplate ?? req?.contractTemplate;
    if (req?.trustMode !== TRUST_MODE) {
      return { ok: false, reason: `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)` };
    }
    const gate = await inspectStrictReleasePolicy({
      ...req,
      backend,
      registry,
      now,
      contractTemplate,
      requirePreimageRevealed: false,
      requireThresholdOnly: req.requireThresholdOnly === true,
    });
    if (!gate.ok) return { ok: false, reason: gate.result.reason };
    if (gate.intent.intentId !== this.intentId) return { ok: false, reason: 'intent-id-mismatch' };
    if (gate.intent.condition !== this.condition) return { ok: false, reason: 'condition-mismatch' };
    if (gate.ledger.proven !== true) return { ok: false, reason: 'midnight:predicate-not-proven-on-chain' };
    if (req.requireThresholdOnly === true) {
      const denied = thresholdOnlyDenial(gate.template, gate.ledger);
      if (denied) return { ok: false, reason: denied };
    }

    const credNull = String(gate.ledger.credentialNullifier ?? '');
    if (!credentialAvailable(registry, credNull, gate.intent.intentId)) {
      const owner = registry.credentialOwner(credNull);
      if (owner && owner !== gate.intent.intentId) return { ok: false, reason: 'credential-already-used' };
      return { ok: false, reason: 'credential-nullifier-missing' };
    }

    const xrplFail = await inspectXrplEscrow(client, gate.intent, gate.nowSec);
    if (xrplFail) return { ok: false, reason: xrplFail.reason };

    try {
      registry.claimCredential(credNull, gate.intent.intentId);
    } catch (e) {
      if (e instanceof RegistryConflict) return { ok: false, reason: e.code };
      throw e;
    }

    return { ok: true, share: copyShare(this.#share) };
  }
}

export type ThresholdCoordinatorOpts = ThresholdReleaseRequest & {
  submitter: { address: string };
  verifiers: ShareHolder[];
  threshold: number;
  /** Per-verifier wait bound. Default 10000 ms. Timers are cleared on settlement. */
  verifierTimeoutMs?: number;
};

/**
 * Query independent verifiers, reconstruct after a k-share quorum, check the XRPL condition,
 * then submit EscrowFinish. Continues when up to n-k verifiers are offline or refuse.
 */
export class ThresholdReleaseCoordinator {
  async release(o: ThresholdCoordinatorOpts): Promise<ThresholdReleaseResult> {
    return releaseThreshold(o);
  }
}

function result(status: ThresholdReleaseStatus, reason: string, extra: Partial<ThresholdReleaseResult> = {}): ThresholdReleaseResult {
  return { status, reason, ...extra };
}

/**
 * Reconstruct from collected shares and require the XRPL condition to match.
 * Invalid shares must already have been filtered. Tries k-subsets lazily and stops on the first match.
 */
export function reconstructAndCheckCondition(
  shares: readonly ThresholdShare[],
  threshold: number,
  expectedCondition: string,
): { ok: true; preimage: Uint8Array; fulfillment: string } | { ok: false; reason: string } {
  const valid: ThresholdShare[] = [];
  const seen = new Set<number>();
  for (const share of shares) {
    if (!isValidThresholdShare(share) || seen.has(share.x)) continue;
    seen.add(share.x);
    valid.push(share);
  }
  if (valid.length < threshold) {
    return { ok: false, reason: 'quorum-not-met' };
  }
  const want = expectedCondition.toUpperCase();
  let lastReason = 'condition-mismatch';
  const subsets = valid.length === threshold ? [valid] : combinations(valid, threshold);
  for (const subset of subsets) {
    let preimage: Uint8Array | undefined;
    try {
      preimage = reconstructPreimage(subset, threshold);
      const opened = preimageSha256(preimage);
      if (opened.condition === want) {
        return { ok: true, preimage, fulfillment: opened.fulfillment };
      }
      lastReason = 'condition-mismatch';
      zeroize(preimage);
      preimage = undefined;
    } catch {
      lastReason = 'reconstruct-failed';
      if (preimage) zeroize(preimage);
    }
  }
  return { ok: false, reason: lastReason };
}

async function collectShares(
  verifiers: ShareHolder[],
  req: ThresholdReleaseRequest,
  threshold: number,
  expectedCondition: string,
  timeoutMs: number,
): Promise<{ shares: ThresholdShare[]; opened?: { preimage: Uint8Array; fulfillment: string } }> {
  const shares: ThresholdShare[] = [];
  const seen = new Set<number>();
  const cancels: Array<() => void> = [];
  let remaining = verifiers.length;
  let finished = false;

  return await new Promise((resolve) => {
    const finish = (opened?: { preimage: Uint8Array; fulfillment: string }) => {
      if (finished) return;
      finished = true;
      for (const cancel of cancels) cancel();
      resolve({ shares, opened });
    };

    const consider = () => {
      if (shares.length < threshold) return;
      const opened = reconstructAndCheckCondition(shares, threshold, expectedCondition);
      if (opened.ok) finish({ preimage: opened.preimage, fulfillment: opened.fulfillment });
    };

    for (const verifier of verifiers) {
      const pending = Promise.resolve()
        .then(() => verifier.releaseShare(req))
        .catch(() => ({ ok: false as const, reason: 'verifier-unavailable' }));
      const timed = withTimeout(pending, timeoutMs);
      cancels.push(timed.cancel);
      timed.promise
        .then((released) => {
          if (finished) return;
          if (released?.ok && isValidThresholdShare(released.share) && !seen.has(released.share.x)) {
            seen.add(released.share.x);
            shares.push(copyShare(released.share));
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

    if (verifiers.length === 0) finish();
  });
}

export async function releaseThreshold(o: ThresholdCoordinatorOpts): Promise<ThresholdReleaseResult> {
  const collected: ThresholdShare[] = [];
  let reconstructed: Uint8Array | undefined;
  let fulfillment: string | undefined;
  const asked = o?.verifiers?.length ?? 0;
  try {
    if (o?.trustMode !== TRUST_MODE) {
      return result('refused', `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)`);
    }

    const gate = await inspectStrictReleasePolicy({
      ...o,
      requirePreimageRevealed: false,
      requireThresholdOnly: o.requireThresholdOnly === true,
    });
    if (!gate.ok) return { ...gate.result, verifiersAsked: asked, sharesCollected: 0 };
    if (o.requireThresholdOnly === true) {
      const denied = thresholdOnlyDenial(gate.template, gate.ledger);
      if (denied) return result('refused', denied, { verifiersAsked: asked, sharesCollected: 0 });
    }
    if (!Number.isInteger(o.threshold) || o.threshold < 2) {
      return result('refused', 'invalid-threshold');
    }
    if (!Array.isArray(o.verifiers) || o.verifiers.length === 0) {
      return result('refused', 'no-verifiers');
    }
    const { intent, ledger, nowSec } = gate;
    if (ledger.proven !== true) {
      return result('pending', 'midnight:predicate-not-proven-on-chain', { verifiersAsked: asked, sharesCollected: 0 });
    }

    const rec = o.registry.get(intent.intentId);
    if (rec?.state === 'submitted-unknown' || rec?.state === 'submitting') {
      const prior = await inspectXrplEscrow(o.client, intent, nowSec);
      if (prior) return { ...prior, sharesCollected: 0, verifiersAsked: asked };
    }

    const req: ThresholdReleaseRequest = {
      client: o.client,
      backend: o.backend,
      registry: o.registry,
      intent: o.intent,
      contractAddress: o.contractAddress,
      trustMode: o.trustMode,
      now: o.now,
      contractTemplate: o.contractTemplate,
      requireThresholdOnly: o.requireThresholdOnly === true,
    };

    const timeoutMs = Number.isFinite(o.verifierTimeoutMs) && (o.verifierTimeoutMs as number) > 0
      ? (o.verifierTimeoutMs as number)
      : DEFAULT_VERIFIER_TIMEOUT_MS;
    const collectedResult = await collectShares(o.verifiers, req, o.threshold, intent.condition, timeoutMs);
    collected.push(...collectedResult.shares);

    if (collected.length < o.threshold) {
      const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
      if (xrplFail?.status === 'reconcile') return { ...xrplFail, sharesCollected: collected.length, verifiersAsked: asked };
      return result('refused', 'quorum-not-met', { sharesCollected: collected.length, verifiersAsked: asked });
    }

    const opened = collectedResult.opened
      ? { ok: true as const, preimage: collectedResult.opened.preimage, fulfillment: collectedResult.opened.fulfillment }
      : reconstructAndCheckCondition(collected, o.threshold, intent.condition);
    if (!opened.ok) {
      return result('refused', opened.reason, { sharesCollected: collected.length, verifiersAsked: asked });
    }
    reconstructed = opened.preimage;
    fulfillment = opened.fulfillment;

    if (conditionFromPreimage(reconstructed) !== intent.condition) {
      return result('refused', 'condition-mismatch', { sharesCollected: collected.length, verifiersAsked: asked });
    }

    const credNull = String(ledger.credentialNullifier ?? '');
    if (!credentialAvailable(o.registry, credNull, intent.intentId)) {
      const owner = o.registry.credentialOwner(credNull);
      if (owner && owner !== intent.intentId) {
        return result('refused', 'credential-already-used', { sharesCollected: collected.length, verifiersAsked: asked });
      }
      return result('refused', 'credential-nullifier-missing', { sharesCollected: collected.length, verifiersAsked: asked });
    }
    try {
      o.registry.claimCredential(credNull, intent.intentId);
    } catch (e) {
      if (e instanceof RegistryConflict) return result('refused', e.code, { sharesCollected: collected.length, verifiersAsked: asked });
      throw e;
    }

    const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
    if (xrplFail) return { ...xrplFail, sharesCollected: collected.length, verifiersAsked: asked };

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
        { wallet: o.submitter },
      );
    } catch {
      o.registry.setState(intent.intentId, 'submitted-unknown');
      return result('reconcile', 'submit-outcome-unknown: retry re-reads the escrow before submitting again', {
        sharesCollected: collected.length,
        verifiersAsked: asked,
      });
    }
    const code = r?.result?.meta?.TransactionResult;
    const txHash = r?.result?.hash;
    if (r?.result?.validated !== true) {
      o.registry.setState(intent.intentId, 'submitted-unknown', { txHash });
      return result('reconcile', 'finish-not-validated', { txHash, sharesCollected: collected.length, verifiersAsked: asked });
    }
    if (code === 'tesSUCCESS') {
      o.registry.setState(intent.intentId, 'settled', { txHash });
      return result('settled', 'ok', { txHash, sharesCollected: collected.length, verifiersAsked: asked });
    }
    o.registry.setState(intent.intentId, 'failed', { txHash, reason: code });
    return result('reconcile', `finish-result:${code}`, { txHash, sharesCollected: collected.length, verifiersAsked: asked });
  } finally {
    zeroizeShares(collected);
    if (reconstructed) zeroize(reconstructed);
    fulfillment = undefined;
  }
}
