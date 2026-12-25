/**
 * k-of-n threshold preimage release.
 *
 * Each ThresholdVerifier holds only its own Shamir share. It releases that share only after
 * independently running the same intent, Midnight, replay and XRPL escrow checks as strict
 * release. The coordinator collects at least `threshold` verified shares, reconstructs the
 * 32-byte preimage, checks that it opens the intent condition, then submits EscrowFinish.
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
import type { IntentV2 } from './intent.js';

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
  intent: IntentV2;
  contractAddress: string;
  trustMode: TrustMode;
  now?: () => number;
  contractTemplate?: StrictTemplate;
};

export type ShareRelease =
  | { ok: true; share: ThresholdShare }
  | { ok: false; reason: string };

export type ShareHolder = {
  readonly id: string;
  releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease>;
};

const MAX_SUBSET_TRIES = 256;

function copyShare(share: ThresholdShare): ThresholdShare {
  return { x: share.x, y: Uint8Array.from(share.y) };
}

function combinations<T>(items: T[], k: number): T[][] {
  const out: T[][] = [];
  const rec = (start: number, acc: T[]) => {
    if (out.length >= MAX_SUBSET_TRIES) return;
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < items.length; i++) {
      acc.push(items[i]);
      rec(i + 1, acc);
      acc.pop();
      if (out.length >= MAX_SUBSET_TRIES) return;
    }
  };
  rec(0, []);
  return out;
}

/**
 * Independent share holder. Holds one share plus public parameters. Releases the share
 * only after the same strict policy, Midnight and XRPL checks used by `releaseStrict`.
 */
export class ThresholdVerifier implements ShareHolder {
  readonly id: string;
  readonly shareIndex: number;
  readonly threshold: number;
  readonly totalShares: number;
  readonly intentId: string;
  readonly condition: string;
  #share: ThresholdShare;

  constructor(o: {
    id?: string;
    share: ThresholdShare;
    threshold: number;
    totalShares: number;
    intentId: string;
    condition: string;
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
  }

  /** Drop the held share bytes. */
  wipe(): void {
    zeroizeShare(this.#share);
  }

  async releaseShare(req: ThresholdReleaseRequest): Promise<ShareRelease> {
    if (req?.trustMode !== TRUST_MODE) {
      return { ok: false, reason: `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)` };
    }
    const gate = await inspectStrictReleasePolicy(req);
    if (!gate.ok) return { ok: false, reason: gate.result.reason };
    if (gate.intent.intentId !== this.intentId) return { ok: false, reason: 'intent-id-mismatch' };
    if (gate.intent.condition !== this.condition) return { ok: false, reason: 'condition-mismatch' };

    const credNull = String(gate.ledger.credentialNullifier ?? '');
    if (!credentialAvailable(req.registry, credNull, gate.intent.intentId)) {
      const owner = req.registry.credentialOwner(credNull);
      if (owner && owner !== gate.intent.intentId) return { ok: false, reason: 'credential-already-used' };
      return { ok: false, reason: 'credential-nullifier-missing' };
    }

    const xrplFail = await inspectXrplEscrow(req.client, gate.intent, gate.nowSec);
    if (xrplFail) return { ok: false, reason: xrplFail.reason };

    return { ok: true, share: copyShare(this.#share) };
  }
}

export type ThresholdCoordinatorOpts = ThresholdReleaseRequest & {
  submitter: { address: string };
  verifiers: ShareHolder[];
  threshold: number;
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
 * If more than `threshold` shares are present, try other k-subsets before refusing.
 */
export function reconstructAndCheckCondition(
  shares: readonly ThresholdShare[],
  threshold: number,
  expectedCondition: string,
): { ok: true; preimage: Uint8Array; fulfillment: string } | { ok: false; reason: string } {
  if (!Array.isArray(shares) || shares.length < threshold) {
    return { ok: false, reason: 'quorum-not-met' };
  }
  const subsets = shares.length === threshold ? [shares.slice()] : combinations(shares.slice(), threshold);
  let lastReason = 'condition-mismatch';
  for (const subset of subsets) {
    let preimage: Uint8Array | undefined;
    try {
      preimage = reconstructPreimage(subset, threshold);
      const opened = preimageSha256(preimage);
      if (opened.condition === expectedCondition.toUpperCase() || opened.condition === expectedCondition) {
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

export async function releaseThreshold(o: ThresholdCoordinatorOpts): Promise<ThresholdReleaseResult> {
  const collected: ThresholdShare[] = [];
  let reconstructed: Uint8Array | undefined;
  let fulfillment: string | undefined;
  const asked = o?.verifiers?.length ?? 0;
  try {
    if (o?.trustMode !== TRUST_MODE) {
      return result('refused', `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)`);
    }

    const gate = await inspectStrictReleasePolicy(o);
    if (!gate.ok) return { ...gate.result, verifiersAsked: asked, sharesCollected: 0 };
    if (!Number.isInteger(o.threshold) || o.threshold < 2) {
      return result('refused', 'invalid-threshold');
    }
    if (!Array.isArray(o.verifiers) || o.verifiers.length === 0) {
      return result('refused', 'no-verifiers');
    }
    const { intent, ledger, nowSec } = gate;

    const req: ThresholdReleaseRequest = {
      client: o.client,
      backend: o.backend,
      registry: o.registry,
      intent: o.intent,
      contractAddress: o.contractAddress,
      trustMode: o.trustMode,
      now: o.now,
      contractTemplate: o.contractTemplate,
    };

    for (const verifier of o.verifiers) {
      if (collected.length >= o.verifiers.length) break;
      try {
        const released = await verifier.releaseShare(req);
        if (released?.ok && released.share) collected.push(copyShare(released.share));
      } catch {
        // Offline or unavailable verifier: continue; quorum may still be met.
      }
    }

    if (collected.length < o.threshold) {
      return result('refused', 'quorum-not-met', { sharesCollected: collected.length, verifiersAsked: asked });
    }

    const opened = reconstructAndCheckCondition(collected, o.threshold, intent.condition);
    if (!opened.ok) {
      return result('refused', opened.reason, { sharesCollected: collected.length, verifiersAsked: asked });
    }
    reconstructed = opened.preimage;
    fulfillment = opened.fulfillment;

    // Detect a reconstructed preimage that does not open the intent condition before any XRPL submit.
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

