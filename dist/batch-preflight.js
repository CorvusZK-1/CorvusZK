/**
 * Fresh validated-ledger preflight for `releaseBatch`.
 *
 * Reads the current validated ledger immediately before signing. On any doubt
 * the whole batch is refused and nothing is submitted. This reduces races; it
 * cannot close the window between the read and ledger close.
 *
 * Never log a preimage, fulfillment, or share bytes.
 */
import * as xrpl from 'xrpl';
import { escrowAmountsEqual, toXrplAmount } from './escrow-amount.js';
import { settlementIntentAmount } from './intent.js';
export const LSF_DEPOSIT_AUTH = 0x01000000;
export const LSF_REQUIRE_AUTH = 0x00040000;
export const LSF_GLOBAL_FREEZE = 0x00400000;
export const LSF_MPT_LOCKED = 0x00000002;
/** Seconds of slack after FinishAfter and before CancelAfter, using validated close time. */
export const BATCH_TIME_MARGIN_SEC = 60;
/** LastLedgerSequence = validated ledger index + this offset. */
export const BATCH_LAST_LEDGER_OFFSET = 8;
/** Default fee cap: 1 XRP. Callers may set a tighter `maxFeeDrops`. */
export const DEFAULT_BATCH_FEE_CAP_DROPS = '1000000';
export const PUBLIC_FULFILLMENT_GUIDANCE = 'fulfillment-public: this escrow is not settled. Finish it promptly with an authorized EscrowFinish, or wait until CancelAfter and submit EscrowCancel. Funds can only go to the fixed destination or back to the payer.';
function fail(status, reason) {
    return { ok: false, status, reason };
}
function flagsOf(accountData) {
    const flags = accountData?.Flags;
    if (typeof flags === 'number' && Number.isFinite(flags))
        return flags;
    const n = Number(flags ?? 0);
    return Number.isFinite(n) ? n : 0;
}
function dropsOf(v) {
    if (typeof v === 'number' && Number.isFinite(v))
        return BigInt(Math.trunc(v));
    if (typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v))
        return BigInt(v);
    return null;
}
async function readValidatedLedger(client) {
    try {
        const led = await client.request({ command: 'ledger', ledger_index: 'validated' });
        const ledger = led?.result?.ledger ?? led?.result ?? {};
        const ledgerIndex = Number(led?.result?.ledger_index ?? ledger.ledger_index);
        const closeTime = Number(ledger.close_time ?? led?.result?.close_time);
        if (!Number.isInteger(ledgerIndex) || ledgerIndex < 1)
            return fail('unavailable', 'validated-ledger-unavailable');
        if (!Number.isInteger(closeTime) || closeTime < 1)
            return fail('unavailable', 'validated-close-time-unavailable');
        if (led?.result?.validated === false)
            return fail('unavailable', 'validated-ledger-unavailable');
        const info = await client.request({ command: 'server_info' });
        const vl = info?.result?.info?.validated_ledger ?? {};
        const baseXrp = vl.reserve_base_xrp ?? info?.result?.info?.reserve_base_xrp;
        const incXrp = vl.reserve_inc_xrp ?? info?.result?.info?.reserve_inc_xrp;
        if (baseXrp == null || incXrp == null)
            return fail('unavailable', 'reserve-unavailable');
        const reserveBase = BigInt(xrpl.xrpToDrops(String(baseXrp)));
        const reserveInc = BigInt(xrpl.xrpToDrops(String(incXrp)));
        return { ok: true, ledgerIndex, closeTime, reserveBase, reserveInc };
    }
    catch {
        return fail('unavailable', 'xrpl-unavailable');
    }
}
async function accountInfo(client, account) {
    const info = await client.request({ command: 'account_info', account, ledger_index: 'validated' });
    return info?.result?.account_data ?? null;
}
async function escrowNode(client, owner, seq) {
    try {
        const le = await client.request({
            command: 'ledger_entry',
            escrow: { owner, seq },
            ledger_index: 'validated',
        });
        if (!le?.result?.node || le?.result?.validated === false)
            return null;
        return le.result.node;
    }
    catch (e) {
        const code = e?.data?.error;
        if (code === 'entryNotFound')
            return null;
        throw e;
    }
}
function matchEscrow(node, intent) {
    const want = {
        Account: intent.owner,
        Destination: intent.destination,
        Condition: intent.condition,
        CancelAfter: intent.cancelAfter,
        FinishAfter: intent.finishAfter ?? undefined,
        DestinationTag: intent.destinationTag ?? undefined,
    };
    for (const [key, v] of Object.entries(want)) {
        const got = key === 'Condition' && typeof node[key] === 'string' ? node[key].toUpperCase() : node[key];
        if (got !== v)
            return `escrow-mismatch:${key}`;
    }
    if (!escrowAmountsEqual(node.Amount, toXrplAmount(settlementIntentAmount(intent)))) {
        return 'escrow-mismatch:Amount';
    }
    return null;
}
async function depositAuthorized(client, source, destination) {
    try {
        const r = await client.request({
            command: 'deposit_authorized',
            source_account: source,
            destination_account: destination,
            ledger_index: 'validated',
        });
        if (typeof r?.result?.deposit_authorized === 'boolean')
            return r.result.deposit_authorized;
        return null;
    }
    catch {
        return null;
    }
}
function currencyMatches(got, want) {
    if (typeof got !== 'string')
        return false;
    if (got === want)
        return true;
    return got.toUpperCase() === want.toUpperCase();
}
async function iouReceivable(client, destination, amount) {
    if (destination === amount.issuer)
        return null;
    let issuer;
    try {
        issuer = await accountInfo(client, amount.issuer);
    }
    catch {
        return fail('unavailable', 'xrpl-unavailable');
    }
    if (!issuer)
        return fail('refused', `iou-issuer-missing:${amount.issuer}`);
    const issuerFlags = flagsOf(issuer);
    if (issuerFlags & LSF_GLOBAL_FREEZE)
        return fail('refused', `iou-global-freeze:${amount.currency}:${amount.issuer}`);
    let marker;
    let line;
    try {
        do {
            const page = await client.request({
                command: 'account_lines',
                account: destination,
                peer: amount.issuer,
                ledger_index: 'validated',
                ...(marker ? { marker } : {}),
            });
            const lines = (page?.result?.lines ?? []);
            line = lines.find((l) => currencyMatches(l.currency, amount.currency));
            marker = page?.result?.marker;
        } while (!line && marker);
    }
    catch {
        return fail('unavailable', 'xrpl-unavailable');
    }
    if (!line)
        return fail('refused', `missing-trust-line:${amount.currency}:${amount.issuer}`);
    if (line.freeze === true || line.freeze_peer === true || line.deep_freeze === true || line.deep_freeze_peer === true) {
        return fail('refused', `iou-frozen:${amount.currency}:${amount.issuer}`);
    }
    if ((issuerFlags & LSF_REQUIRE_AUTH) && line.authorized !== true) {
        return fail('refused', `iou-not-authorized:${amount.currency}:${amount.issuer}`);
    }
    return null;
}
async function mptReceivable(client, destination, amount) {
    let issuer = '';
    try {
        const issuance = await client.request({
            command: 'ledger_entry',
            mpt_issuance: amount.mpt_issuance_id,
            ledger_index: 'validated',
        });
        const node = issuance?.result?.node;
        if (!node)
            return fail('refused', `mpt-issuance-missing:${amount.mpt_issuance_id}`);
        issuer = String(node.Issuer ?? '');
    }
    catch (e) {
        const code = e?.data?.error;
        if (code === 'entryNotFound')
            return fail('refused', `mpt-issuance-missing:${amount.mpt_issuance_id}`);
        return fail('unavailable', 'xrpl-unavailable');
    }
    if (destination === issuer)
        return null;
    try {
        const held = await client.request({
            command: 'ledger_entry',
            mptoken: { mpt_issuance_id: amount.mpt_issuance_id, account: destination },
            ledger_index: 'validated',
        });
        const token = held?.result?.node;
        if (!token)
            return fail('refused', `mpt-not-held:${amount.mpt_issuance_id}`);
        if (Number(token.Flags ?? 0) & LSF_MPT_LOCKED)
            return fail('refused', `mpt-locked:${amount.mpt_issuance_id}`);
    }
    catch (e) {
        const code = e?.data?.error;
        if (code === 'entryNotFound')
            return fail('refused', `mpt-not-held:${amount.mpt_issuance_id}`);
        return fail('unavailable', 'xrpl-unavailable');
    }
    return null;
}
/**
 * Re-read every escrow and destination on a fresh validated ledger.
 * Returns lastLedgerSequence for the Batch. On any doubt, ok is false.
 */
export async function inspectBatchPreflight(o) {
    const margin = Number.isFinite(o.timeMarginSec) && o.timeMarginSec >= 0
        ? o.timeMarginSec
        : BATCH_TIME_MARGIN_SEC;
    const offset = Number.isInteger(o.lastLedgerOffset) && o.lastLedgerOffset > 0
        ? o.lastLedgerOffset
        : BATCH_LAST_LEDGER_OFFSET;
    const feeCap = o.maxFeeDrops ?? DEFAULT_BATCH_FEE_CAP_DROPS;
    const fee = dropsOf(o.feeDrops);
    const cap = dropsOf(feeCap);
    if (fee == null)
        return fail('refused', 'fee-unreadable');
    if (cap == null)
        return fail('refused', 'fee-cap-unreadable');
    if (fee > cap)
        return fail('refused', 'fee-exceeds-max');
    const ledger = await readValidatedLedger(o.client);
    if (!ledger.ok)
        return ledger;
    let submitter;
    try {
        submitter = await accountInfo(o.client, o.submitter);
    }
    catch {
        return fail('unavailable', 'xrpl-unavailable');
    }
    if (!submitter)
        return fail('refused', 'submitter-account-missing');
    const balance = dropsOf(submitter.Balance);
    const ownerCount = Number(submitter.OwnerCount ?? 0);
    if (balance == null || !Number.isInteger(ownerCount) || ownerCount < 0) {
        return fail('refused', 'submitter-balance-unreadable');
    }
    const reserve = ledger.reserveBase + ledger.reserveInc * BigInt(ownerCount);
    if (balance < fee + reserve)
        return fail('refused', 'submitter-insufficient-balance-or-reserve');
    for (const intent of o.intents) {
        let node;
        try {
            node = await escrowNode(o.client, intent.owner, intent.offerSequence);
        }
        catch {
            return fail('unavailable', 'xrpl-unavailable');
        }
        if (!node)
            return fail('reconcile', 'escrow-not-found: finished, cancelled or never created; look up the owner account history');
        const mismatch = matchEscrow(node, intent);
        if (mismatch)
            return fail('refused', mismatch);
        if (intent.finishAfter !== null && ledger.closeTime <= intent.finishAfter + margin) {
            return fail('pending', 'finish-after-margin: escrow is not safely past FinishAfter on the validated ledger');
        }
        if (ledger.closeTime + margin >= intent.cancelAfter) {
            return fail('refused', 'cancel-after-too-close: validated close time is inside the safety margin before CancelAfter');
        }
        let dest;
        try {
            dest = await accountInfo(o.client, intent.destination);
        }
        catch {
            return fail('unavailable', 'xrpl-unavailable');
        }
        if (!dest)
            return fail('refused', `destination-missing:${intent.destination}`);
        const destFlags = flagsOf(dest);
        const depositAuth = (destFlags & LSF_DEPOSIT_AUTH) !== 0;
        if (o.requireDepositAuthDestination === true && !depositAuth) {
            return fail('refused', `deposit-auth-required:${intent.destination}`);
        }
        if (depositAuth && o.submitter !== intent.destination) {
            const allowed = await depositAuthorized(o.client, o.submitter, intent.destination);
            if (allowed == null)
                return fail('unavailable', 'deposit-authorized-unavailable');
            if (allowed !== true)
                return fail('refused', `destination-deposit-auth-not-preauthorized:${intent.destination}`);
        }
        const amount = settlementIntentAmount(intent);
        if (amount.asset === 'IOU') {
            const iouFail = await iouReceivable(o.client, intent.destination, amount);
            if (iouFail)
                return iouFail;
        }
        else if (amount.asset === 'MPT') {
            const mptFail = await mptReceivable(o.client, intent.destination, amount);
            if (mptFail)
                return mptFail;
        }
    }
    return {
        ok: true,
        ledgerIndex: ledger.ledgerIndex,
        closeTime: ledger.closeTime,
        lastLedgerSequence: ledger.ledgerIndex + offset,
        feeDrops: o.feeDrops,
    };
}
export async function escrowStillOpen(client, owner, seq) {
    try {
        const node = await escrowNode(client, owner, seq);
        return node != null;
    }
    catch {
        return null;
    }
}
