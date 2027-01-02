/**
 * Fresh validated-ledger preflight for `releaseBatch`.
 *
 * Reads the current validated ledger immediately before signing. On any doubt
 * the whole batch is refused and nothing is submitted. This reduces races; it
 * cannot close the window between the read and ledger close.
 *
 * Token checks follow rippled 3.5.0 EscrowFinish:
 * - IOU RequireAuth: destination must be issuer-authorized (`peer_authorized`
 *   on the destination's `account_lines`).
 * - IOU finish fails on deep freeze only. Regular freeze and global freeze
 *   still allow EscrowFinish.
 * - IOU trust-line limit is enforced only when the submitter is not the
 *   destination. Multiple finishes to the same line are summed.
 * - MPT: `lsfMPTLocked` is 0x00000001 on both MPToken and MPTokenIssuance;
 *   `lsfMPTAuthorized` is 0x00000002. Issuance `lsfMPTRequireAuth` requires
 *   the holder to be authorized.
 *
 * Never log a preimage, fulfillment, or share bytes.
 */
import * as xrpl from 'xrpl';
import { escrowAmountsEqual, normalizeCurrency, toXrplAmount, type EscrowAmount } from './escrow-amount.js';
import { settlementIntentAmount, type SettlementIntent } from './intent.js';

export const LSF_DEPOSIT_AUTH = 0x01000000;
export const LSF_REQUIRE_AUTH = 0x00040000;
export const LSF_GLOBAL_FREEZE = 0x00400000;
/** MPToken and MPTokenIssuance: locked / frozen. */
export const LSF_MPT_LOCKED = 0x00000001;
/** MPToken: issuer authorized this holder. */
export const LSF_MPT_AUTHORIZED = 0x00000002;
/** MPTokenIssuance: holders must be authorized. */
export const LSF_MPT_REQUIRE_AUTH = 0x00000004;
/** Seconds of slack after FinishAfter and before CancelAfter, using validated close time. */
export const BATCH_TIME_MARGIN_SEC = 60;
/** LastLedgerSequence = validated ledger index + this offset. */
export const BATCH_LAST_LEDGER_OFFSET = 8;
/** Default fee cap: 1 XRP. Callers may set a tighter `maxFeeDrops`. */
export const DEFAULT_BATCH_FEE_CAP_DROPS = '1000000';
/** rippled default MPT MaximumAmount when the issuance omits the field. */
const MPT_DEFAULT_MAX = 0x7fffffffffffffffn;

export type BatchPreflightClient = {
  request: (r: any) => Promise<any>;
};

export type BatchPreflightOk = {
  ok: true;
  ledgerIndex: number;
  closeTime: number;
  lastLedgerSequence: number;
  feeDrops: string;
};

export type BatchPreflightFail = {
  ok: false;
  status: 'refused' | 'unavailable' | 'pending' | 'reconcile';
  reason: string;
};

export type BatchPreflightResult = BatchPreflightOk | BatchPreflightFail;

export type BatchPreflightOpts = {
  client: BatchPreflightClient;
  submitter: string;
  intents: SettlementIntent[];
  feeDrops: string;
  requireDepositAuthDestination?: boolean;
  maxFeeDrops?: string;
  timeMarginSec?: number;
  lastLedgerOffset?: number;
};

export const PUBLIC_FULFILLMENT_GUIDANCE =
  'fulfillment-public: this escrow is not settled. Finish it promptly with an authorized EscrowFinish, or wait until CancelAfter and submit EscrowCancel. Funds can only go to the fixed destination or back to the payer.';

function fail(status: BatchPreflightFail['status'], reason: string): BatchPreflightFail {
  return { ok: false, status, reason };
}

function flagsOf(accountData: Record<string, unknown> | undefined): number {
  const flags = accountData?.Flags;
  if (typeof flags === 'number' && Number.isFinite(flags)) return flags;
  const n = Number(flags ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function dropsOf(v: unknown): bigint | null {
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) return BigInt(v);
  return null;
}

type Decimal = { n: bigint; scale: number };

function parseDecimal(v: unknown): Decimal | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v);
  const m = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(s);
  if (!m) return null;
  const frac = m[3] ?? '';
  const n = BigInt(m[2] + frac) * (m[1] === '-' ? -1n : 1n);
  return { n, scale: frac.length };
}

function align(a: Decimal, b: Decimal): { a: bigint; b: bigint; scale: number } {
  const scale = Math.max(a.scale, b.scale);
  return {
    a: a.n * 10n ** BigInt(scale - a.scale),
    b: b.n * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

function addDecimal(a: Decimal, b: Decimal): Decimal {
  const x = align(a, b);
  return { n: x.a + x.b, scale: x.scale };
}

function cmpDecimal(a: Decimal, b: Decimal): number {
  const x = align(a, b);
  if (x.a < x.b) return -1;
  if (x.a > x.b) return 1;
  return 0;
}

async function readValidatedLedger(client: BatchPreflightClient): Promise<
  { ok: true; ledgerIndex: number; closeTime: number; reserveBase: bigint; reserveInc: bigint } | BatchPreflightFail
> {
  try {
    const led = await client.request({ command: 'ledger', ledger_index: 'validated' });
    const ledger = led?.result?.ledger ?? led?.result ?? {};
    const ledgerIndex = Number(led?.result?.ledger_index ?? ledger.ledger_index);
    const closeTime = Number(ledger.close_time ?? led?.result?.close_time);
    if (!Number.isInteger(ledgerIndex) || ledgerIndex < 1) return fail('unavailable', 'validated-ledger-unavailable');
    if (!Number.isInteger(closeTime) || closeTime < 1) return fail('unavailable', 'validated-close-time-unavailable');
    if (led?.result?.validated === false) return fail('unavailable', 'validated-ledger-unavailable');

    const info = await client.request({ command: 'server_info' });
    const vl = info?.result?.info?.validated_ledger ?? {};
    const baseXrp = vl.reserve_base_xrp ?? info?.result?.info?.reserve_base_xrp;
    const incXrp = vl.reserve_inc_xrp ?? info?.result?.info?.reserve_inc_xrp;
    if (baseXrp == null || incXrp == null) return fail('unavailable', 'reserve-unavailable');
    const reserveBase = BigInt(xrpl.xrpToDrops(String(baseXrp)));
    const reserveInc = BigInt(xrpl.xrpToDrops(String(incXrp)));
    return { ok: true, ledgerIndex, closeTime, reserveBase, reserveInc };
  } catch {
    return fail('unavailable', 'xrpl-unavailable');
  }
}

async function accountInfo(client: BatchPreflightClient, account: string): Promise<Record<string, unknown> | null> {
  const info = await client.request({ command: 'account_info', account, ledger_index: 'validated' });
  return (info?.result?.account_data as Record<string, unknown> | undefined) ?? null;
}

async function escrowNode(client: BatchPreflightClient, owner: string, seq: number): Promise<Record<string, unknown> | null> {
  try {
    const le = await client.request({
      command: 'ledger_entry',
      escrow: { owner, seq },
      ledger_index: 'validated',
    });
    if (!le?.result?.node || le?.result?.validated === false) return null;
    return le.result.node as Record<string, unknown>;
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code === 'entryNotFound') return null;
    throw e;
  }
}

function matchEscrow(node: Record<string, unknown>, intent: SettlementIntent): string | null {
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
    if (got !== v) return `escrow-mismatch:${key}`;
  }
  if (!escrowAmountsEqual(node.Amount, toXrplAmount(settlementIntentAmount(intent)))) {
    return 'escrow-mismatch:Amount';
  }
  return null;
}

async function depositAuthorized(client: BatchPreflightClient, source: string, destination: string): Promise<boolean | null> {
  try {
    const r = await client.request({
      command: 'deposit_authorized',
      source_account: source,
      destination_account: destination,
      ledger_index: 'validated',
    });
    if (typeof r?.result?.deposit_authorized === 'boolean') return r.result.deposit_authorized;
    return null;
  } catch {
    return null;
  }
}

function currencyMatches(got: unknown, want: string): boolean {
  if (typeof got !== 'string') return false;
  if (got === want) return true;
  try {
    return normalizeCurrency(got) === normalizeCurrency(want);
  } catch {
    return got.toUpperCase() === want.toUpperCase();
  }
}

function destCanCoverNewHolding(
  dest: Record<string, unknown>,
  reserveBase: bigint,
  reserveInc: bigint,
  extraOwnerCount: number,
): boolean {
  const balance = dropsOf(dest.Balance);
  const ownerCount = Number(dest.OwnerCount ?? 0);
  if (balance == null || !Number.isInteger(ownerCount) || ownerCount < 0) return false;
  const need = reserveBase + reserveInc * BigInt(ownerCount + extraOwnerCount);
  return balance >= need;
}

type IouLineNeed = {
  destination: string;
  issuer: string;
  currency: string;
  amount: Decimal;
  limit: Decimal;
  balance: Decimal;
};

type MptHoldNeed = {
  destination: string;
  issuanceId: string;
  amount: bigint;
  held: bigint;
  max: bigint;
};

async function iouReceivable(
  client: BatchPreflightClient,
  destination: string,
  destData: Record<string, unknown>,
  amount: Extract<EscrowAmount, { asset: 'IOU' }>,
  submitter: string,
  reserveBase: bigint,
  reserveInc: bigint,
  newHoldings: Map<string, number>,
): Promise<{ fail: BatchPreflightFail } | { fail: null; line: IouLineNeed | null }> {
  if (destination === amount.issuer) return { fail: null, line: null };
  let issuer: Record<string, unknown> | null;
  try {
    issuer = await accountInfo(client, amount.issuer);
  } catch {
    return { fail: fail('unavailable', 'xrpl-unavailable') };
  }
  if (!issuer) return { fail: fail('refused', `iou-issuer-missing:${amount.issuer}`) };
  const issuerFlags = flagsOf(issuer);

  let marker: unknown;
  let line: Record<string, unknown> | undefined;
  try {
    do {
      const page = await client.request({
        command: 'account_lines',
        account: destination,
        peer: amount.issuer,
        ledger_index: 'validated',
        ...(marker ? { marker } : {}),
      });
      const lines = (page?.result?.lines ?? []) as Array<Record<string, unknown>>;
      line = lines.find((l) => currencyMatches(l.currency, amount.currency));
      marker = page?.result?.marker;
    } while (!line && marker);
  } catch {
    return { fail: fail('unavailable', 'xrpl-unavailable') };
  }

  const destIsSubmitter = submitter === destination;
  if (!line) {
    if (!destIsSubmitter) return { fail: fail('refused', `missing-trust-line:${amount.currency}:${amount.issuer}`) };
    const extra = (newHoldings.get(destination) ?? 0) + 1;
    if (!destCanCoverNewHolding(destData, reserveBase, reserveInc, extra)) {
      return { fail: fail('refused', `iou-line-reserve:${amount.currency}:${amount.issuer}`) };
    }
    newHoldings.set(destination, extra);
    if ((issuerFlags & LSF_REQUIRE_AUTH) !== 0) {
      return { fail: fail('refused', `iou-not-authorized:${amount.currency}:${amount.issuer}`) };
    }
    return { fail: null, line: null };
  }

  if (line.deep_freeze === true || line.deep_freeze_peer === true) {
    return { fail: fail('refused', `iou-deep-frozen:${amount.currency}:${amount.issuer}`) };
  }
  // Destination account_lines: `authorized` is the destination's own auth flag;
  // issuer approval of the destination is `peer_authorized`.
  if ((issuerFlags & LSF_REQUIRE_AUTH) !== 0 && line.peer_authorized !== true) {
    return { fail: fail('refused', `iou-not-authorized:${amount.currency}:${amount.issuer}`) };
  }

  const parsedAmount = parseDecimal(amount.value);
  const limit = parseDecimal(line.limit);
  const balance = parseDecimal(line.balance);
  if (!parsedAmount || !limit || !balance) {
    return { fail: fail('refused', `iou-line-unreadable:${amount.currency}:${amount.issuer}`) };
  }
  if (destIsSubmitter) return { fail: null, line: null };
  return {
    fail: null,
    line: {
      destination,
      issuer: amount.issuer,
      currency: amount.currency,
      amount: parsedAmount,
      limit,
      balance,
    },
  };
}

async function mptReceivable(
  client: BatchPreflightClient,
  destination: string,
  destData: Record<string, unknown>,
  amount: Extract<EscrowAmount, { asset: 'MPT' }>,
  submitter: string,
  reserveBase: bigint,
  reserveInc: bigint,
  newHoldings: Map<string, number>,
): Promise<{ fail: BatchPreflightFail } | { fail: null; hold: MptHoldNeed | null }> {
  let issuer = '';
  let issuanceFlags = 0;
  let max = MPT_DEFAULT_MAX;
  try {
    const issuance = await client.request({
      command: 'ledger_entry',
      mpt_issuance: amount.mpt_issuance_id,
      ledger_index: 'validated',
    });
    const node = issuance?.result?.node as Record<string, unknown> | undefined;
    if (!node) return { fail: fail('refused', `mpt-issuance-missing:${amount.mpt_issuance_id}`) };
    issuer = String(node.Issuer ?? '');
    issuanceFlags = flagsOf(node);
    if (node.MaximumAmount != null) {
      const parsed = dropsOf(node.MaximumAmount);
      if (parsed == null) return { fail: fail('refused', `mpt-issuance-unreadable:${amount.mpt_issuance_id}`) };
      max = parsed;
    }
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code === 'entryNotFound') return { fail: fail('refused', `mpt-issuance-missing:${amount.mpt_issuance_id}`) };
    return { fail: fail('unavailable', 'xrpl-unavailable') };
  }
  if (destination === issuer) return { fail: null, hold: null };
  if ((issuanceFlags & LSF_MPT_LOCKED) !== 0) {
    return { fail: fail('refused', `mpt-issuance-locked:${amount.mpt_issuance_id}`) };
  }

  let token: Record<string, unknown> | undefined;
  try {
    const held = await client.request({
      command: 'ledger_entry',
      mptoken: { mpt_issuance_id: amount.mpt_issuance_id, account: destination },
      ledger_index: 'validated',
    });
    token = held?.result?.node as Record<string, unknown> | undefined;
  } catch (e) {
    const code = (e as { data?: { error?: string } })?.data?.error;
    if (code !== 'entryNotFound') return { fail: fail('unavailable', 'xrpl-unavailable') };
  }

  const destIsSubmitter = submitter === destination;
  const requireAuth = (issuanceFlags & LSF_MPT_REQUIRE_AUTH) !== 0;
  if (!token) {
    if (requireAuth) return { fail: fail('refused', `mpt-not-authorized:${amount.mpt_issuance_id}`) };
    if (!destIsSubmitter) return { fail: fail('refused', `mpt-not-held:${amount.mpt_issuance_id}`) };
    const extra = (newHoldings.get(destination) ?? 0) + 1;
    if (!destCanCoverNewHolding(destData, reserveBase, reserveInc, extra)) {
      return { fail: fail('refused', `mpt-reserve:${amount.mpt_issuance_id}`) };
    }
    newHoldings.set(destination, extra);
    const add = dropsOf(amount.value);
    if (add == null) return { fail: fail('refused', `mpt-amount-unreadable:${amount.mpt_issuance_id}`) };
    return {
      fail: null,
      hold: { destination, issuanceId: amount.mpt_issuance_id, amount: add, held: 0n, max },
    };
  }

  const tokenFlags = flagsOf(token);
  if ((tokenFlags & LSF_MPT_LOCKED) !== 0) {
    return { fail: fail('refused', `mpt-locked:${amount.mpt_issuance_id}`) };
  }
  if (requireAuth && (tokenFlags & LSF_MPT_AUTHORIZED) === 0) {
    return { fail: fail('refused', `mpt-not-authorized:${amount.mpt_issuance_id}`) };
  }
  const add = dropsOf(amount.value);
  const heldAmt = dropsOf(token.MPTAmount ?? '0');
  if (add == null || heldAmt == null) {
    return { fail: fail('refused', `mpt-amount-unreadable:${amount.mpt_issuance_id}`) };
  }
  return {
    fail: null,
    hold: { destination, issuanceId: amount.mpt_issuance_id, amount: add, held: heldAmt, max },
  };
}

function checkSummedIouLimits(lines: IouLineNeed[]): BatchPreflightFail | null {
  const groups = new Map<string, { sum: Decimal; limit: Decimal; balance: Decimal; currency: string; issuer: string }>();
  for (const line of lines) {
    const key = `${line.destination}:${line.issuer}:${line.currency}`;
    const prev = groups.get(key);
    if (!prev) {
      groups.set(key, {
        sum: line.amount,
        limit: line.limit,
        balance: line.balance,
        currency: line.currency,
        issuer: line.issuer,
      });
    } else {
      prev.sum = addDecimal(prev.sum, line.amount);
    }
  }
  for (const g of groups.values()) {
    const next = addDecimal(g.balance, g.sum);
    if (cmpDecimal(next, g.limit) > 0) {
      return fail('refused', `iou-limit-exceeded:${g.currency}:${g.issuer}`);
    }
  }
  return null;
}

function checkSummedMptCaps(holds: MptHoldNeed[]): BatchPreflightFail | null {
  const groups = new Map<string, { sum: bigint; held: bigint; max: bigint; issuanceId: string }>();
  for (const hold of holds) {
    const key = `${hold.destination}:${hold.issuanceId}`;
    const prev = groups.get(key);
    if (!prev) {
      groups.set(key, { sum: hold.amount, held: hold.held, max: hold.max, issuanceId: hold.issuanceId });
    } else {
      prev.sum += hold.amount;
    }
  }
  for (const g of groups.values()) {
    if (g.held + g.sum > g.max) return fail('refused', `mpt-max-exceeded:${g.issuanceId}`);
  }
  return null;
}

/**
 * Re-read every escrow and destination on a fresh validated ledger.
 * Returns lastLedgerSequence for the Batch. On any doubt, ok is false.
 */
export async function inspectBatchPreflight(o: BatchPreflightOpts): Promise<BatchPreflightResult> {
  const margin = Number.isFinite(o.timeMarginSec) && (o.timeMarginSec as number) >= 0
    ? (o.timeMarginSec as number)
    : BATCH_TIME_MARGIN_SEC;
  const offset = Number.isInteger(o.lastLedgerOffset) && (o.lastLedgerOffset as number) > 0
    ? (o.lastLedgerOffset as number)
    : BATCH_LAST_LEDGER_OFFSET;
  const feeCap = o.maxFeeDrops ?? DEFAULT_BATCH_FEE_CAP_DROPS;
  const fee = dropsOf(o.feeDrops);
  const cap = dropsOf(feeCap);
  if (fee == null) return fail('refused', 'fee-unreadable');
  if (cap == null) return fail('refused', 'fee-cap-unreadable');
  if (fee > cap) return fail('refused', 'fee-exceeds-max');

  const ledger = await readValidatedLedger(o.client);
  if (!ledger.ok) return ledger;

  let submitter: Record<string, unknown> | null;
  try {
    submitter = await accountInfo(o.client, o.submitter);
  } catch {
    return fail('unavailable', 'xrpl-unavailable');
  }
  if (!submitter) return fail('refused', 'submitter-account-missing');
  const balance = dropsOf(submitter.Balance);
  const ownerCount = Number(submitter.OwnerCount ?? 0);
  if (balance == null || !Number.isInteger(ownerCount) || ownerCount < 0) {
    return fail('refused', 'submitter-balance-unreadable');
  }
  const reserve = ledger.reserveBase + ledger.reserveInc * BigInt(ownerCount);
  if (balance < fee + reserve) return fail('refused', 'submitter-insufficient-balance-or-reserve');

  const iouLines: IouLineNeed[] = [];
  const mptHolds: MptHoldNeed[] = [];
  const newHoldings = new Map<string, number>();

  for (const intent of o.intents) {
    let node: Record<string, unknown> | null;
    try {
      node = await escrowNode(o.client, intent.owner, intent.offerSequence);
    } catch {
      return fail('unavailable', 'xrpl-unavailable');
    }
    if (!node) return fail('reconcile', 'escrow-not-found: finished, cancelled or never created; look up the owner account history');
    const mismatch = matchEscrow(node, intent);
    if (mismatch) return fail('refused', mismatch);

    if (intent.finishAfter !== null && ledger.closeTime <= intent.finishAfter + margin) {
      return fail('pending', 'finish-after-margin: escrow is not safely past FinishAfter on the validated ledger');
    }
    if (ledger.closeTime + margin >= intent.cancelAfter) {
      return fail('refused', 'cancel-after-too-close: validated close time is inside the safety margin before CancelAfter');
    }

    let dest: Record<string, unknown> | null;
    try {
      dest = await accountInfo(o.client, intent.destination);
    } catch {
      return fail('unavailable', 'xrpl-unavailable');
    }
    if (!dest) return fail('refused', `destination-missing:${intent.destination}`);
    const destFlags = flagsOf(dest);
    const depositAuth = (destFlags & LSF_DEPOSIT_AUTH) !== 0;
    if (o.requireDepositAuthDestination === true && !depositAuth) {
      return fail('refused', `deposit-auth-required:${intent.destination}`);
    }
    if (depositAuth && o.submitter !== intent.destination) {
      const allowed = await depositAuthorized(o.client, o.submitter, intent.destination);
      if (allowed == null) return fail('unavailable', 'deposit-authorized-unavailable');
      if (allowed !== true) return fail('refused', `destination-deposit-auth-not-preauthorized:${intent.destination}`);
    }

    const amount = settlementIntentAmount(intent);
    if (amount.asset === 'IOU') {
      const iou = await iouReceivable(
        o.client,
        intent.destination,
        dest,
        amount,
        o.submitter,
        ledger.reserveBase,
        ledger.reserveInc,
        newHoldings,
      );
      if (iou.fail) return iou.fail;
      if (iou.line) iouLines.push(iou.line);
    } else if (amount.asset === 'MPT') {
      const mpt = await mptReceivable(
        o.client,
        intent.destination,
        dest,
        amount,
        o.submitter,
        ledger.reserveBase,
        ledger.reserveInc,
        newHoldings,
      );
      if (mpt.fail) return mpt.fail;
      if (mpt.hold) mptHolds.push(mpt.hold);
    }
  }

  const limitFail = checkSummedIouLimits(iouLines);
  if (limitFail) return limitFail;
  const mptFail = checkSummedMptCaps(mptHolds);
  if (mptFail) return mptFail;

  return {
    ok: true,
    ledgerIndex: ledger.ledgerIndex,
    closeTime: ledger.closeTime,
    lastLedgerSequence: ledger.ledgerIndex + offset,
    feeDrops: o.feeDrops,
  };
}

export async function escrowStillOpen(client: BatchPreflightClient, owner: string, seq: number): Promise<boolean | null> {
  try {
    const node = await escrowNode(client, owner, seq);
    return node != null;
  } catch {
    return null;
  }
}
