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
import { RegistryConflict } from './registry.js';
import { TRUST_MODE, credentialAvailable, inspectStrictReleasePolicy, inspectXrplEscrow, thresholdOnlyDenial, } from './strict-release.js';
import { reconstructAndCheckCondition, } from './threshold-release.js';
import { zeroize, zeroizeShares } from './shamir.js';
export const TF_INNER_BATCH_TXN = 0x40000000;
export const BATCH_MIN_INNER = 2;
export const BATCH_MAX_INNER = 8;
export const DEFAULT_BASE_FEE_DROPS = 10;
export const BATCH_MODE_FLAGS = {
    ALLORNOTHING: 0x00010000,
    ONLYONE: 0x00020000,
    UNTILFAILURE: 0x00040000,
    INDEPENDENT: 0x00080000,
};
const resBatch = (status, reason, mode, extra = {}) => ({ status, reason, mode, outcomes: extra.outcomes ?? [], ...extra });
function ceilDrops(n) {
    return String(Math.ceil(n));
}
/** EscrowFinish base fee in drops: base × (33 + fulfillmentBytes/16), rounded up. */
export function escrowFinishFeeDrops(fulfillmentHex, baseFeeDrops = DEFAULT_BASE_FEE_DROPS) {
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
export function batchFeeDrops(o) {
    const base = o.baseFeeDrops ?? DEFAULT_BASE_FEE_DROPS;
    const extra = o.extraSignerCount ?? 0;
    if (!Number.isFinite(base) || base <= 0)
        throw new Error('batchFeeDrops: baseFeeDrops must be positive');
    if (!Number.isInteger(extra) || extra < 0)
        throw new Error('batchFeeDrops: extraSignerCount must be a non-negative integer');
    let sum = 0;
    for (const fee of o.innerFeesDrops) {
        const n = Number(fee);
        if (!Number.isFinite(n) || n < 0)
            throw new Error('batchFeeDrops: inner fee must be a non-negative number');
        sum += n;
    }
    return ceilDrops(base * 2 + sum + base * extra);
}
export function innerEscrowFinishTx(o) {
    const tx = {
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
    }
    else if (o.sequence != null) {
        tx.Sequence = o.sequence;
    }
    return tx;
}
export function hashInnerTransaction(tx) {
    return xrpl.hashes.hashSignedTx(tx);
}
async function readBaseFeeDrops(client) {
    try {
        const fee = await client.request({ command: 'fee' });
        const drops = fee?.result?.drops?.open_ledger_fee ?? fee?.result?.drops?.base_fee ?? fee?.result?.drops?.minimum_fee;
        const n = Number(drops);
        if (Number.isFinite(n) && n > 0)
            return n;
    }
    catch {
        // Fall through to the documented default.
    }
    return DEFAULT_BASE_FEE_DROPS;
}
async function nextSequence(client, account) {
    const info = await client.request({ command: 'account_info', account, ledger_index: 'current' });
    const seq = Number(info?.result?.account_data?.Sequence);
    if (!Number.isInteger(seq) || seq < 1)
        throw new Error('account-sequence-unavailable');
    return seq;
}
async function collectThresholdFulfillment(o, req, gate) {
    const t = req.threshold;
    if (!Number.isInteger(t.threshold) || t.threshold < 2) {
        return { ok: false, result: { status: 'refused', reason: 'invalid-threshold' } };
    }
    if (!Array.isArray(t.verifiers) || t.verifiers.length === 0) {
        return { ok: false, result: { status: 'refused', reason: 'no-verifiers' } };
    }
    if (gate.ledger.proven !== true) {
        return { ok: false, result: { status: 'pending', reason: 'midnight:predicate-not-proven-on-chain' } };
    }
    const shares = [];
    const seen = new Set();
    const timeoutMs = Number.isFinite(t.verifierTimeoutMs) && t.verifierTimeoutMs > 0
        ? t.verifierTimeoutMs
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
            .catch(() => ({ ok: false, reason: 'verifier-unavailable' }));
        const released = await Promise.race([
            pending,
            new Promise((resolve) => {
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
async function prepareOne(o, req) {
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
    if (!gate.ok)
        return { ok: false, result: gate.result, intentId: req.intent?.intentId };
    const { intent, ledger, nowSec } = gate;
    if (req.threshold?.requireThresholdOnly === true) {
        const denied = thresholdOnlyDenial(gate.template, ledger);
        if (denied)
            return { ok: false, result: { status: 'refused', reason: denied }, intentId: intent.intentId };
    }
    let fulfillment;
    let reconstructed;
    let collectedShares;
    if (req.threshold) {
        const opened = await collectThresholdFulfillment(o, req, { intent, ledger });
        if (!opened.ok)
            return { ok: false, result: opened.result, intentId: intent.intentId };
        fulfillment = opened.fulfillment;
        reconstructed = opened.reconstructed;
        collectedShares = opened.shares;
    }
    else {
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
        if (prior)
            return { ok: false, result: prior, intentId: intent.intentId };
    }
    const xrplFail = await inspectXrplEscrow(o.client, intent, nowSec);
    if (xrplFail)
        return { ok: false, result: xrplFail, intentId: intent.intentId };
    return { ok: true, prepared: { request: req, intent, fulfillment, reconstructed, collectedShares } };
}
function wipePrepared(items) {
    for (const item of items) {
        if (item.reconstructed)
            zeroize(item.reconstructed);
        if (item.collectedShares)
            zeroizeShares(item.collectedShares);
        item.fulfillment = '';
    }
}
async function lookupInner(client, hash) {
    try {
        const tx = await client.request({ command: 'tx', transaction: hash, binary: false });
        const r = tx?.result ?? tx;
        if (r?.error === 'txnNotFound' || tx?.error === 'txnNotFound')
            return { found: false };
        const meta = r?.meta ?? {};
        const code = meta.TransactionResult ?? r?.TransactionResult;
        return {
            found: true,
            validated: r?.validated === true,
            result: typeof code === 'string' ? code : 'unknown',
            parentBatchId: meta.ParentBatchID ?? r?.ParentBatchID,
        };
    }
    catch (e) {
        const code = e?.data?.error ?? e?.error;
        if (code === 'txnNotFound')
            return { found: false };
        throw e;
    }
}
function outcomeFromLookup(intentId, innerHash, batchHash, lookup) {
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
export async function releaseBatch(o) {
    const mode = o?.mode ?? 'ALLORNOTHING';
    if (!BATCH_MODE_FLAGS[mode])
        return resBatch('refused', `unknown-batch-mode: ${String(o?.mode)}`, 'ALLORNOTHING');
    if (o?.trustMode !== TRUST_MODE) {
        return resBatch('refused', `trust-mode-required: pass trustMode '${TRUST_MODE}' (ADR-001)`, mode);
    }
    if (!o?.submitter?.address)
        return resBatch('refused', 'submitter-required', mode);
    if (!Array.isArray(o.requests))
        return resBatch('refused', 'requests-required', mode);
    if (o.requests.length < BATCH_MIN_INNER) {
        return resBatch('refused', `batch-too-small: XRPL Batch requires ${BATCH_MIN_INNER}..${BATCH_MAX_INNER} inner transactions`, mode);
    }
    if (o.requests.length > BATCH_MAX_INNER) {
        return resBatch('refused', `batch-too-large: XRPL Batch allows at most ${BATCH_MAX_INNER} inner transactions`, mode);
    }
    const intentIds = new Set();
    const escrowKeys = new Set();
    for (const req of o.requests) {
        const id = req?.intent?.intentId;
        if (typeof id === 'string') {
            if (intentIds.has(id))
                return resBatch('refused', `duplicate-intent:${id}`, mode);
            intentIds.add(id);
        }
        const owner = req?.intent?.owner;
        const seq = req?.intent?.offerSequence;
        if (typeof owner === 'string' && typeof seq === 'number') {
            const key = `${owner}:${seq}`;
            if (escrowKeys.has(key))
                return resBatch('refused', `duplicate-escrow:${key}`, mode);
            escrowKeys.add(key);
        }
        const env = req?.intent;
        if (env?.environment === 'mainnet' || env?.midnightNetwork === 'mainnet') {
            return resBatch('refused', 'mainnet-not-supported: test networks only until the credential signature is replaced (CZ-005, ADR-004)', mode);
        }
    }
    const prepared = [];
    try {
        for (const req of o.requests) {
            const one = await prepareOne(o, req);
            if (!one.ok) {
                wipePrepared(prepared);
                return resBatch(one.result.status, one.result.reason, mode, {
                    outcomes: o.requests.map((r) => ({
                        intentId: r.intent?.intentId ?? '',
                        status: 'not-applied',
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
            }
            catch (e) {
                wipePrepared(prepared);
                if (e instanceof RegistryConflict)
                    return resBatch('refused', e.code, mode);
                throw e;
            }
        }
        let outerSeq;
        try {
            outerSeq = await nextSequence(o.client, o.submitter.address);
        }
        catch {
            wipePrepared(prepared);
            return resBatch('unavailable', 'xrpl-unavailable', mode);
        }
        const baseFee = await readBaseFeeDrops(o.client);
        const innerTxs = [];
        const innerFees = [];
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
            if (item.request.ticketSequence == null)
                nextInnerSeq += 1;
            innerTxs.push(inner);
            innerFees.push(escrowFinishFeeDrops(item.fulfillment, baseFee));
        }
        const feeDrops = batchFeeDrops({
            innerFeesDrops: innerFees,
            baseFeeDrops: baseFee,
            extraSignerCount: o.extraSignerCount ?? 0,
        });
        let batchTx = {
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
            }
            catch {
                wipePrepared(prepared);
                return resBatch('unavailable', 'xrpl-autofill-failed', mode);
            }
        }
        const filledInners = (batchTx.RawTransactions ?? []).map((r) => r.RawTransaction);
        const innerHashes = filledInners.map((tx) => hashInnerTransaction(tx));
        for (const item of prepared)
            o.registry.setState(item.intent.intentId, 'submitting');
        let submitted;
        try {
            submitted = await o.client.submitAndWait(batchTx, { wallet: o.submitter });
        }
        catch {
            for (const item of prepared)
                o.registry.setState(item.intent.intentId, 'submitted-unknown');
            wipePrepared(prepared);
            return resBatch('reconcile', 'submit-outcome-unknown: retry re-reads each escrow before submitting again', mode, {
                outcomes: prepared.map((item, i) => ({
                    intentId: item.intent.intentId,
                    status: 'reconcile',
                    reason: 'submit-outcome-unknown',
                    innerHash: innerHashes[i],
                })),
            });
        }
        const batchHash = submitted?.result?.hash;
        const batchResult = submitted?.result?.meta?.TransactionResult;
        if (submitted?.result?.validated !== true || !batchHash) {
            for (const item of prepared)
                o.registry.setState(item.intent.intentId, 'submitted-unknown', { txHash: batchHash });
            wipePrepared(prepared);
            return resBatch('reconcile', 'batch-not-validated', mode, { batchHash, batchResult, feeDrops });
        }
        if (batchResult && batchResult !== 'tesSUCCESS') {
            for (const item of prepared)
                o.registry.setState(item.intent.intentId, 'failed', { txHash: batchHash, reason: batchResult });
            wipePrepared(prepared);
            return resBatch('reconcile', `batch-result:${batchResult}`, mode, { batchHash, batchResult, feeDrops });
        }
        const outcomes = [];
        for (let i = 0; i < prepared.length; i++) {
            const item = prepared[i];
            let lookup;
            try {
                lookup = await lookupInner(o.client, innerHashes[i]);
            }
            catch {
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
            }
            else if (outcome.status === 'failed') {
                o.registry.setState(item.intent.intentId, 'failed', { txHash: innerHashes[i], reason: outcome.transactionResult });
            }
            else if (outcome.status === 'not-applied') {
                o.registry.setState(item.intent.intentId, 'failed', { txHash: innerHashes[i], reason: outcome.reason });
            }
            else {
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
    }
    catch (e) {
        wipePrepared(prepared);
        throw e;
    }
}
export class BatchReleaseCoordinator {
    async release(o) {
        return releaseBatch(o);
    }
}
