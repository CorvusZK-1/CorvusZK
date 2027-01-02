// Offline Batch (XLS-56) multi-escrow release. Mocked XRPL client. No network.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';

const RIPPLE_EPOCH = 946684800;
const OWNER = xrpl.encodeAccountID(Buffer.alloc(20, 0x11));
const DEST = xrpl.encodeAccountID(Buffer.alloc(20, 0x22));
const ARTIFACT = 'ab'.repeat(32);
const nowSec = () => Math.floor(Date.now() / 1000);

function makeIntent(over = {}) {
  const preimage = over.preimage ?? crypto.randomBytes(32);
  const opened = k.preimageSha256(preimage);
  const seq = over.offerSequence ?? 17;
  const intent = {
    protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
    owner: OWNER, offerSequence: seq, destination: DEST, destinationTag: null,
    asset: 'XRP', amountDrops: '25000000', condition: opened.condition,
    finishAfter: null, cancelAfter: nowSec() - RIPPLE_EPOCH + 86400,
    midnightNetwork: 'preview', circuitArtifactId: ARTIFACT,
    policyId: 'corvuszk-batch-test', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec()),
    intentId: over.intentId ?? 'intent-' + crypto.randomUUID(), issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    ...(over.intent ?? {}),
  };
  return { intent, preimage, opened, contractAddress: over.contractAddress ?? crypto.randomBytes(32).toString('hex') };
}

function ledgerFor(s, over = {}) {
  return {
    proven: true,
    preimageRevealed: true,
    revealedPreimage: Buffer.from(s.preimage).toString('hex'),
    credentialNullifier: over.nullifier ?? crypto.randomBytes(32).toString('hex'),
    intentHash: k.settlementIntentHash(s.intent),
    ...over.ledger,
  };
}

function backendFor(entries) {
  const byAddr = new Map(entries.map((e) => [e.contractAddress, e]));
  return {
    circuitArtifactId: async () => ARTIFACT,
    verifyStrict: async (_proof, policy) => {
      const e = byAddr.get(policy.contractAddress);
      if (!e) return { status: 'rejected', reason: 'contract-not-found' };
      if (e.reject) return { status: 'rejected', reason: e.reject };
      for (const [key, want] of Object.entries(policy.publicParams ?? {})) {
        if (String(e.ledger[key] ?? '') !== String(want) && key !== 'issuerX' && key !== 'issuerY' && key !== 'credentialType' && key !== 'escrowOwner' && key !== 'escrowDestination') {
          // The stub ledger stores intentHash; other public params are accepted when present on the policy.
        }
      }
      if (policy.publicParams?.intentHash && e.ledger.intentHash !== policy.publicParams.intentHash) {
        return { status: 'rejected', reason: 'public-param-mismatch:intentHash' };
      }
      return {
        status: 'verified',
        reason: 'ok',
        evidence: {
          kind: 'verified-chain-evidence',
          network: policy.network,
          template: policy.template,
          contractAddress: policy.contractAddress,
          ledger: e.ledger,
          checkedAt: Date.now(),
        },
      };
    },
  };
}

function rippleNow() {
  return Math.floor(Date.now() / 1000) - RIPPLE_EPOCH;
}

function fakeBatchXrpl(escrows, over = {}) {
  const sent = [];
  const nodes = new Map(escrows.map((s) => [`${s.intent.owner}:${s.intent.offerSequence}`, {
    LedgerEntryType: 'Escrow',
    Account: s.intent.owner,
    Destination: s.intent.destination,
    Amount: s.intent.amountDrops ?? (s.intent.amount ? undefined : '25000000'),
    Condition: s.intent.condition,
    CancelAfter: s.intent.cancelAfter,
    FinishAfter: s.intent.finishAfter ?? undefined,
    DestinationTag: s.intent.destinationTag ?? undefined,
    ...(over.node ?? {}),
  }]));
  if (over.amounts) {
    for (const s of escrows) {
      const node = nodes.get(`${s.intent.owner}:${s.intent.offerSequence}`);
      if (node && over.amounts[s.intent.offerSequence] != null) node.Amount = over.amounts[s.intent.offerSequence];
    }
  }
  const innerByHash = new Map();
  let failSubmit = over.failSubmit === true;
  let escrowReads = 0;
  const accounts = over.accounts ?? {};
  return {
    sent,
    innerByHash,
    nodes,
    request: async (r) => {
      if (r.command === 'server_info') {
        return {
          result: {
            info: {
              network_id: over.networkId ?? 1,
              validated_ledger: { reserve_base_xrp: 1, reserve_inc_xrp: 0.2, seq: over.ledgerIndex ?? 100 },
            },
          },
        };
      }
      if (r.command === 'ledger') {
        return {
          result: {
            validated: true,
            ledger_index: over.ledgerIndex ?? 100,
            ledger: { ledger_index: over.ledgerIndex ?? 100, close_time: over.closeTime ?? rippleNow() },
          },
        };
      }
      if (r.command === 'fee') return { result: { drops: { base_fee: '10', open_ledger_fee: '10' } } };
      if (r.command === 'account_info') {
        const extra = accounts[r.account] ?? {};
        return {
          result: {
            account_data: {
              Sequence: over.sequence ?? 5,
              Balance: extra.Balance ?? over.balance ?? '100000000',
              OwnerCount: extra.OwnerCount ?? 0,
              Flags: extra.Flags ?? 0,
              Account: r.account,
            },
          },
        };
      }
      if (r.command === 'deposit_authorized') {
        const allowed = over.depositAuthorized?.[`${r.source_account}:${r.destination_account}`];
        return { result: { deposit_authorized: allowed !== false && over.depositAuthorizedDefault !== false } };
      }
      if (r.command === 'account_lines') {
        const lines = typeof over.linesFor === 'function' ? over.linesFor(r) : (over.lines ?? []);
        return { result: { lines } };
      }
      if (r.command === 'ledger_entry') {
        if (r.mpt_issuance) {
          const node = over.mptIssuance?.[r.mpt_issuance] ?? over.mptIssuanceDefault;
          if (!node) {
            const e = new Error('entryNotFound');
            e.data = { error: 'entryNotFound' };
            throw e;
          }
          return { result: { node, validated: true } };
        }
        if (r.mptoken) {
          const key = `${r.mptoken.mpt_issuance_id}:${r.mptoken.account}`;
          const node = over.mptoken?.[key] ?? over.mptokenDefault;
          if (!node) {
            const e = new Error('entryNotFound');
            e.data = { error: 'entryNotFound' };
            throw e;
          }
          return { result: { node, validated: true } };
        }
        if (r.escrow) {
          escrowReads += 1;
          if (typeof over.dropEscrowAfterReads === 'number' && escrowReads > over.dropEscrowAfterReads) {
            const e = new Error('entryNotFound');
            e.data = { error: 'entryNotFound' };
            throw e;
          }
          const node = nodes.get(`${r.escrow.owner}:${r.escrow.seq}`);
          if (!node) {
            const e = new Error('entryNotFound');
            e.data = { error: 'entryNotFound' };
            throw e;
          }
          return { result: { node, validated: true } };
        }
        const e = new Error('entryNotFound');
        e.data = { error: 'entryNotFound' };
        throw e;
      }
      if (r.command === 'tx') {
        const rec = innerByHash.get(String(r.transaction).toUpperCase()) ?? innerByHash.get(r.transaction);
        if (!rec) {
          const e = new Error('txnNotFound');
          e.data = { error: 'txnNotFound', searched_all: over.searchedAll !== false };
          throw e;
        }
        return { result: rec };
      }
      throw new Error('unexpected ' + r.command);
    },
    submitAndWait: async (tx) => {
      if (failSubmit) throw new Error('socket closed');
      sent.push(tx);
      const batchHash = over.batchHash ?? 'B'.repeat(64);
      const inners = (tx.RawTransactions ?? []).map((r) => r.RawTransaction);
      inners.forEach((inner, i) => {
        const hash = k.hashInnerTransaction(inner);
        const planned = over.innerResults?.[i] ?? { result: 'tesSUCCESS', validated: true, parentBatchId: batchHash, omit: false };
        if (planned.omit) return;
        innerByHash.set(hash, {
          hash,
          validated: planned.validated !== false,
          ParentBatchID: planned.parentBatchId,
          meta: {
            TransactionResult: planned.result ?? 'tesSUCCESS',
            ParentBatchID: planned.parentBatchId === undefined ? batchHash : planned.parentBatchId,
          },
        });
      });
      return {
        result: {
          hash: batchHash,
          validated: over.batchValidated !== false,
          ledger_index: over.ledgerIndex ?? 100,
          Fee: tx.Fee,
          meta: { TransactionResult: over.batchResult ?? 'tesSUCCESS' },
        },
      };
    },
  };
}

function registerAll(registry, setups) {
  for (const s of setups) {
    registry.registerIntent(s.intent.intentId, k.settlementIntentHash(s.intent));
    registry.bindContract(s.intent.intentId, s.contractAddress);
  }
}

async function release(setups, over = {}) {
  const registry = over.registry ?? new k.MemoryPolicyRegistry();
  if (!over.skipRegister) registerAll(registry, setups);
  const entries = setups.map((s, i) => ({
    contractAddress: s.contractAddress,
    ledger: over.ledgers?.[i] ?? ledgerFor(s, { nullifier: over.nullifiers?.[i] }),
    reject: over.rejectIndex === i ? 'midnight-down' : undefined,
  }));
  if (over.rejectIndex != null) entries[over.rejectIndex].reject = over.rejectReason ?? 'not-proven';
  const client = over.client ?? fakeBatchXrpl(setups, over.xrpl);
  const r = await k.releaseBatch({
    client,
    submitter: { address: DEST },
    backend: over.backend ?? backendFor(entries),
    registry,
    requests: setups.map((s) => ({ intent: s.intent, contractAddress: s.contractAddress })),
    trustMode: over.trustMode ?? 'trusted-policy-party',
    mode: over.mode,
    requireDepositAuthDestination: over.requireDepositAuthDestination,
    acknowledgeThresholdBatch: over.acknowledgeThresholdBatch,
    maxFeeDrops: over.maxFeeDrops,
    timeMarginSec: over.timeMarginSec,
  });
  return { r, client, registry };
}

test('inner EscrowFinish shape: Fee 0, empty SigningPubKey, tfInnerBatchTxn, Sequence', () => {
  const fulfillment = k.preimageSha256(Buffer.alloc(32, 7)).fulfillment;
  const tx = k.innerEscrowFinishTx({
    account: DEST, owner: OWNER, offerSequence: 17, condition: 'A0258020' + '11'.repeat(32) + '810120',
    fulfillment, sequence: 9,
  });
  assert.equal(tx.TransactionType, 'EscrowFinish');
  assert.equal(tx.Fee, '0');
  assert.equal(tx.SigningPubKey, '');
  assert.equal(tx.Flags, k.TF_INNER_BATCH_TXN);
  assert.equal(tx.Sequence, 9);
  assert.equal(tx.TxnSignature, undefined);
  const ticketed = k.innerEscrowFinishTx({
    account: DEST, owner: OWNER, offerSequence: 18, condition: 'A0258020' + '11'.repeat(32) + '810120',
    fulfillment, ticketSequence: 42,
  });
  assert.equal(ticketed.Sequence, 0);
  assert.equal(ticketed.TicketSequence, 42);
});

test('fee math: EscrowFinish fulfillment cost and Batch = 2*base + inner fees + signers', () => {
  const fulfillment = k.preimageSha256(Buffer.alloc(32, 1)).fulfillment;
  assert.equal(fulfillment.length / 2, 36);
  // 10 * (33 + 36/16) = 352.5, ceil 353
  assert.equal(k.escrowFinishFeeDrops(fulfillment, 10), '353');
  assert.equal(k.batchFeeDrops({ innerFeesDrops: ['353', '353'], baseFeeDrops: 10 }), '726');
  assert.equal(k.batchFeeDrops({ innerFeesDrops: ['353', '353'], baseFeeDrops: 10, extraSignerCount: 1 }), '736');
});

test('batch refuses fewer than 2 or more than 8 inner requests', async () => {
  const a = makeIntent({ offerSequence: 17 });
  const nine = Array.from({ length: 9 }, (_, i) => makeIntent({ offerSequence: 20 + i, intentId: 'id-' + i }));
  const one = await k.releaseBatch({
    client: fakeBatchXrpl([a]), submitter: { address: DEST }, backend: backendFor([]),
    registry: new k.MemoryPolicyRegistry(), requests: [{ intent: a.intent, contractAddress: a.contractAddress }],
    trustMode: 'trusted-policy-party',
  });
  assert.equal(one.status, 'refused');
  assert.match(one.reason, /batch-too-small/);
  const many = await k.releaseBatch({
    client: fakeBatchXrpl(nine), submitter: { address: DEST }, backend: backendFor([]),
    registry: new k.MemoryPolicyRegistry(),
    requests: nine.map((s) => ({ intent: s.intent, contractAddress: s.contractAddress })),
    trustMode: 'trusted-policy-party',
  });
  assert.equal(many.status, 'refused');
  assert.match(many.reason, /batch-too-large/);
});

test('ALLORNOTHING: two gated escrows settle; inner hashes carry ParentBatchID', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client, registry } = await release([a, b]);
  assert.equal(r.status, 'settled', r.reason);
  assert.equal(r.mode, 'ALLORNOTHING');
  assert.equal(client.sent.length, 1);
  const batch = client.sent[0];
  assert.equal(batch.TransactionType, 'Batch');
  assert.equal(batch.Flags, k.BATCH_MODE_FLAGS.ALLORNOTHING);
  assert.equal(batch.RawTransactions.length, 2);
  for (const raw of batch.RawTransactions) {
    const inner = raw.RawTransaction;
    assert.equal(inner.TransactionType, 'EscrowFinish');
    assert.equal(inner.Fee, '0');
    assert.equal(inner.SigningPubKey, '');
    assert.equal(inner.Flags, k.TF_INNER_BATCH_TXN);
    assert.equal(inner.Account, DEST);
  }
  assert.equal(batch.RawTransactions[0].RawTransaction.Sequence, 6);
  assert.equal(batch.RawTransactions[1].RawTransaction.Sequence, 7);
  assert.equal(batch.Sequence, 5);
  assert.equal(r.outcomes.length, 2);
  for (const o of r.outcomes) {
    assert.equal(o.status, 'settled');
    assert.equal(o.transactionResult, 'tesSUCCESS');
    assert.equal(o.parentBatchId, r.batchHash);
    assert.equal(o.validated, true);
  }
  assert.equal(registry.get('intent-a').state, 'settled');
  assert.equal(registry.get('intent-b').state, 'settled');
});

test('per-escrow gate failure refuses the whole batch before submit', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { rejectIndex: 1, rejectReason: 'not-proven' });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /midnight:/);
  assert.equal(client.sent.length, 0);
});

test('escrow mismatch on one request refuses the whole batch', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const client = fakeBatchXrpl([a, b]);
  const orig = client.request;
  client.request = async (req) => {
    const res = await orig(req);
    if (req.command === 'ledger_entry' && req.escrow.seq === 18) {
      res.result.node = { ...res.result.node, Destination: OWNER };
    }
    return res;
  };
  const { r } = await release([a, b], { client });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /escrow-mismatch:Destination/);
  assert.equal(client.sent.length, 0);
});

test('mainnet intent in a batch is refused with mainnet-not-supported', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b', intent: { environment: 'mainnet' } });
  const { r, client } = await release([a, b]);
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /mainnet-not-supported/);
  assert.equal(client.sent.length, 0);
});

test('ParentBatchID mismatch does not mark the registry settled', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry } = await release([a, b], {
    xrpl: { innerResults: [{ result: 'tesSUCCESS' }, { result: 'tesSUCCESS', parentBatchId: 'C'.repeat(64) }] },
  });
  assert.equal(r.status, 'reconcile');
  assert.equal(r.outcomes[1].reason, 'parent-batch-id-mismatch');
  assert.notEqual(registry.get('intent-b').state, 'settled');
  assert.equal(registry.get('intent-a').state, 'settled');
});

test('outer tesSUCCESS with ALLORNOTHING inner failure leaves both not-applied', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry } = await release([a, b], {
    mode: 'ALLORNOTHING',
    xrpl: { innerResults: [{ omit: true }, { omit: true }] },
  });
  assert.equal(r.batchResult, 'tesSUCCESS');
  assert.equal(r.outcomes[0].status, 'not-applied');
  assert.equal(r.outcomes[1].status, 'not-applied');
  assert.notEqual(registry.get('intent-a').state, 'settled');
  assert.notEqual(registry.get('intent-b').state, 'settled');
  assert.equal(r.publicFulfillments.length, 2);
  assert.equal(r.publicFulfillments.every((p) => p.escrowStillOpen === true), true);
  assert.match(r.reason, /fulfillments-public/);
  assert.equal(r.outcomes.every((o) => o.status !== 'settled'), true);
});

test('failed ALLORNOTHING batch: the submitted outer transaction carries every valid fulfillment', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], {
    xrpl: { innerResults: [{ omit: true }, { omit: true }] },
  });
  assert.equal(r.batchResult, 'tesSUCCESS');
  assert.equal(r.outcomes.every((o) => o.status === 'not-applied'), true);
  // Round-trip through the XRPL binary format. Mocked client: this checks what the SDK submits.
  const outer = xrpl.decode(xrpl.encode(client.sent[0]));
  assert.equal(outer.RawTransactions.length, 2);
  for (const [i, s] of [a, b].entries()) {
    const inner = outer.RawTransactions[i].RawTransaction;
    assert.equal(inner.OfferSequence, s.intent.offerSequence);
    assert.equal(inner.Condition, s.intent.condition);
    assert.equal(k.validateFulfillment(inner.Fulfillment, s.intent.condition), true);
  }
});

test('ONLYONE: first success settles; later inner is not-applied', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry, client } = await release([a, b], {
    mode: 'ONLYONE',
    xrpl: { innerResults: [{ result: 'tesSUCCESS' }, { omit: true }] },
  });
  assert.equal(client.sent[0].Flags, k.BATCH_MODE_FLAGS.ONLYONE);
  assert.equal(r.status, 'partial');
  assert.equal(r.outcomes[0].status, 'settled');
  assert.equal(r.outcomes[1].status, 'not-applied');
  assert.equal(registry.get('intent-a').state, 'settled');
  assert.notEqual(registry.get('intent-b').state, 'settled');
});

test('UNTILFAILURE: success then tec failure; later skipped', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const c = makeIntent({ offerSequence: 19, intentId: 'intent-c' });
  const { r, registry } = await release([a, b, c], {
    mode: 'UNTILFAILURE',
    xrpl: { innerResults: [{ result: 'tesSUCCESS' }, { result: 'tecCRYPTOCONDITION_ERROR' }, { omit: true }] },
  });
  assert.equal(r.status, 'partial');
  assert.equal(r.outcomes[0].status, 'settled');
  assert.equal(r.outcomes[1].status, 'failed');
  assert.equal(r.outcomes[1].transactionResult, 'tecCRYPTOCONDITION_ERROR');
  assert.equal(r.outcomes[2].status, 'not-applied');
  assert.equal(registry.get('intent-a').state, 'settled');
  assert.equal(registry.get('intent-b').state, 'failed');
});

test('INDEPENDENT: mixed tesSUCCESS and tec results settle only the successful inner', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry, client } = await release([a, b], {
    mode: 'INDEPENDENT',
    xrpl: { innerResults: [{ result: 'tesSUCCESS' }, { result: 'tecNO_TARGET' }] },
  });
  assert.equal(client.sent[0].Flags, k.BATCH_MODE_FLAGS.INDEPENDENT);
  assert.equal(r.status, 'partial');
  assert.equal(r.outcomes[0].status, 'settled');
  assert.equal(r.outcomes[1].status, 'failed');
  assert.equal(registry.get('intent-a').state, 'settled');
  assert.equal(registry.get('intent-b').state, 'failed');
});

test('submit failure returns reconcile and submitted-unknown', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry } = await release([a, b], { xrpl: { failSubmit: true } });
  assert.equal(r.status, 'reconcile');
  assert.match(r.reason, /submit-outcome-unknown/);
  assert.equal(registry.get('intent-a').state, 'submitted-unknown');
});

test('trust mode is required', async () => {
  const a = makeIntent({ offerSequence: 17 });
  const b = makeIntent({ offerSequence: 18 });
  const r = await k.releaseBatch({
    client: fakeBatchXrpl([a, b]), submitter: { address: DEST }, backend: backendFor([]),
    registry: new k.MemoryPolicyRegistry(),
    requests: [{ intent: a.intent, contractAddress: a.contractAddress }, { intent: b.intent, contractAddress: b.contractAddress }],
    trustMode: 'nope',
  });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /trust-mode-required/);
});

test('txnNotFound without searched_all stays reconcile', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry } = await release([a, b], {
    xrpl: { innerResults: [{ omit: true }, { omit: true }], searchedAll: false },
  });
  assert.equal(r.status, 'reconcile');
  assert.equal(r.outcomes[0].reason, 'inner-lookup-incomplete');
  assert.equal(registry.get('intent-a').state, 'submitted-unknown');
});

test('fee above maxFeeXRP is refused before submit', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const client = fakeBatchXrpl([a, b]);
  client.maxFeeXRP = '0.000001';
  const { r } = await release([a, b], { client });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /fee-exceeds-max/);
  assert.equal(client.sent.length, 0);
});

test('threshold collector ignores an invalid share and finishes on a matching quorum', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const sharesA = k.splitPreimage(a.preimage, { threshold: 2, shares: 3 });
  const sharesB = k.splitPreimage(b.preimage, { threshold: 2, shares: 3 });
  const holder = (share, delayMs = 0) => ({
    id: 'v' + share.x,
    releaseShare: async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { ok: true, share };
    },
  });
  const registry = new k.MemoryPolicyRegistry();
  registerAll(registry, [a, b]);
  const backend = backendFor([a, b].map((s) => ({
    contractAddress: s.contractAddress,
    ledger: ledgerFor(s, { ledger: { preimageRevealed: false, revealedPreimage: undefined } }),
  })));
  // Threshold path still needs proven + credential nullifier; inspect uses requirePreimageRevealed false.
  const client = fakeBatchXrpl([a, b]);
  const started = Date.now();
  const r = await k.releaseBatch({
    client,
    submitter: { address: DEST },
    backend,
    registry,
    trustMode: 'trusted-policy-party',
    acknowledgeThresholdBatch: true,
    requests: [
      {
        intent: a.intent,
        contractAddress: a.contractAddress,
        threshold: {
          threshold: 2,
          verifierTimeoutMs: 1000,
          verifiers: [
            { id: 'bad', releaseShare: async () => ({ ok: true, share: { x: 1, y: new Uint8Array(0) } }) },
            holder(sharesA[0]),
            holder(sharesA[1]),
            holder(sharesA[2], 800),
          ],
        },
      },
      {
        intent: b.intent,
        contractAddress: b.contractAddress,
        threshold: {
          threshold: 2,
          verifierTimeoutMs: 1000,
          verifiers: [holder(sharesB[0]), holder(sharesB[1]), holder(sharesB[2], 800)],
        },
      },
    ],
  });
  assert.equal(r.status, 'settled', r.reason);
  assert.ok(Date.now() - started < 500, 'collection should finish before the slow verifier');
});

test('releaseBatch calls autofill and submitAndWait bound to the client', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const inner = fakeBatchXrpl([a, b]);
  // xrpl.js Client methods read `this` (autofill uses this.networkID). An unbound copy throws.
  const client = {
    marker: 'xrpl-client',
    sent: inner.sent,
    async request(req) {
      if (this?.marker !== 'xrpl-client') throw new Error('unbound request');
      return inner.request(req);
    },
    async autofill(tx) {
      if (this?.marker !== 'xrpl-client') {
        throw new TypeError("Cannot read properties of undefined (reading 'networkID')");
      }
      return { ...tx, Fee: tx.Fee ?? '726', LastLedgerSequence: 200 };
    },
    async submitAndWait(tx, opts) {
      if (this?.marker !== 'xrpl-client') throw new Error('unbound submitAndWait');
      return inner.submitAndWait(tx, opts);
    },
  };
  const { r } = await release([a, b], { client });
  assert.equal(r.status, 'settled', r.reason);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].TransactionType, 'Batch');
  assert.equal(client.sent[0].Fee, '726');
});

test('wrong revealed preimage refuses the whole batch before submit', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client, registry } = await release([a, b], {
    ledgers: [
      ledgerFor(a),
      ledgerFor(b, { ledger: { revealedPreimage: '11'.repeat(32) } }),
    ],
  });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /revealed-preimage-does-not-open-condition/);
  assert.equal(client.sent.length, 0);
  assert.equal(r.outcomes.every((o) => o.status === 'not-applied'), true);
  assert.notEqual(registry.get('intent-a').state, 'settled');
  assert.notEqual(registry.get('intent-b').state, 'settled');
});

test('FinishAfter in the future refuses the whole batch before submit', async () => {
  const future = nowSec() - RIPPLE_EPOCH + 1800;
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b', intent: { finishAfter: future } });
  const client = fakeBatchXrpl([a, b]);
  const orig = client.request;
  client.request = async (req) => {
    const res = await orig(req);
    if (req.command === 'ledger_entry' && req.escrow.seq === 18) {
      res.result.node = { ...res.result.node, FinishAfter: future };
    }
    return res;
  };
  const { r, registry } = await release([a, b], { client });
  assert.equal(r.status, 'pending');
  assert.match(r.reason, /finish-after-not-reached/);
  assert.equal(client.sent.length, 0);
  assert.equal(r.outcomes.every((o) => o.status === 'not-applied'), true);
  assert.notEqual(registry.get('intent-a').state, 'settled');
  assert.notEqual(registry.get('intent-b').state, 'settled');
});

test('successful batch sets a tight LastLedgerSequence from the validated ledger', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { xrpl: { ledgerIndex: 100 } });
  assert.equal(r.status, 'settled', r.reason);
  assert.equal(client.sent[0].LastLedgerSequence, 108);
  assert.equal(r.lastLedgerSequence, 108);
});

test('preflight refuses when an escrow disappears after inspection and sends nothing', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { xrpl: { dropEscrowAfterReads: 2 } });
  assert.equal(r.status, 'reconcile');
  assert.match(r.reason, /escrow-not-found/);
  assert.equal(client.sent.length, 0);
});

test('preflight refuses CancelAfter inside the safety margin and sends nothing', async () => {
  const close = nowSec() - RIPPLE_EPOCH + 10;
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a', intent: { cancelAfter: close } });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b', intent: { cancelAfter: close } });
  const client = fakeBatchXrpl([a, b], { closeTime: nowSec() - RIPPLE_EPOCH });
  const { r } = await release([a, b], { client });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /cancel-after-too-close/);
  assert.equal(client.sent.length, 0);
});

test('preflight refuses a missing IOU trust line and sends nothing', async () => {
  const issuer = xrpl.encodeAccountID(Buffer.alloc(20, 0x33));
  const iou = (seq, id) => {
    const s = makeIntent({ offerSequence: seq, intentId: id });
    const intent = k.normalizeIntentV3({
      protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: seq, destination: DEST, destinationTag: null,
      amount: { asset: 'IOU', currency: 'USD', issuer, value: '10' },
      condition: s.intent.condition, finishAfter: null, cancelAfter: s.intent.cancelAfter,
      midnightNetwork: 'preview', circuitArtifactId: ARTIFACT,
      policyId: 'corvuszk-batch-test', policyVersion: 1,
      issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec()),
      intentId: id, issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    });
    return { ...s, intent };
  };
  const a = iou(17, 'intent-a');
  const b = iou(18, 'intent-b');
  const amount = { currency: 'USD', issuer, value: '10' };
  const client = fakeBatchXrpl([a, b], { amounts: { 17: amount, 18: amount }, lines: [] });
  const registry = new k.MemoryPolicyRegistry();
  registerAll(registry, [a, b]);
  const r = await k.releaseBatch({
    client,
    submitter: { address: OWNER },
    backend: backendFor([a, b].map((s) => ({ contractAddress: s.contractAddress, ledger: ledgerFor(s) }))),
    registry,
    requests: [a, b].map((s) => ({ intent: s.intent, contractAddress: s.contractAddress })),
    trustMode: 'trusted-policy-party',
  });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /missing-trust-line/);
  assert.equal(client.sent.length, 0);
});

test('preflight refuses a deep-frozen IOU trust line and sends nothing', async () => {
  const issuer = xrpl.encodeAccountID(Buffer.alloc(20, 0x33));
  const iou = (seq, id) => {
    const s = makeIntent({ offerSequence: seq, intentId: id });
    const intent = k.normalizeIntentV3({
      protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: seq, destination: DEST, destinationTag: null,
      amount: { asset: 'IOU', currency: 'USD', issuer, value: '10' },
      condition: s.intent.condition, finishAfter: null, cancelAfter: s.intent.cancelAfter,
      midnightNetwork: 'preview', circuitArtifactId: ARTIFACT,
      policyId: 'corvuszk-batch-test', policyVersion: 1,
      issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec()),
      intentId: id, issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    });
    return { ...s, intent };
  };
  const a = iou(17, 'intent-a');
  const b = iou(18, 'intent-b');
  const amount = { currency: 'USD', issuer, value: '10' };
  const client = fakeBatchXrpl([a, b], {
    amounts: { 17: amount, 18: amount },
    lines: [{ currency: 'USD', account: issuer, freeze_peer: true, deep_freeze_peer: true, limit: '1000', balance: '0' }],
  });
  const { r } = await release([a, b], { client });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /iou-deep-frozen/);
  assert.equal(client.sent.length, 0);
});

test('preflight refuses DepositAuth destination when submitter is not preauthorized', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const client = fakeBatchXrpl([a, b], {
    accounts: { [DEST]: { Flags: k.LSF_DEPOSIT_AUTH } },
    depositAuthorizedDefault: false,
  });
  const registry = new k.MemoryPolicyRegistry();
  registerAll(registry, [a, b]);
  const r = await k.releaseBatch({
    client,
    submitter: { address: OWNER },
    backend: backendFor([a, b].map((s) => ({ contractAddress: s.contractAddress, ledger: ledgerFor(s) }))),
    registry,
    requests: [a, b].map((s) => ({ intent: s.intent, contractAddress: s.contractAddress })),
    trustMode: 'trusted-policy-party',
  });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /destination-deposit-auth-not-preauthorized/);
  assert.equal(client.sent.length, 0);
});

test('requireDepositAuthDestination refuses a destination without DepositAuth', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { requireDepositAuthDestination: true });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /deposit-auth-required/);
  assert.equal(client.sent.length, 0);
});

test('requireDepositAuthDestination allows the destination submitter', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const client = fakeBatchXrpl([a, b], { accounts: { [DEST]: { Flags: k.LSF_DEPOSIT_AUTH } } });
  const { r } = await release([a, b], { client, requireDepositAuthDestination: true });
  assert.equal(r.status, 'settled', r.reason);
  assert.equal(client.sent.length, 1);
});

test('threshold batch is refused without acknowledgeThresholdBatch', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const r = await k.releaseBatch({
    client: fakeBatchXrpl([a, b]),
    submitter: { address: DEST },
    backend: backendFor([]),
    registry: new k.MemoryPolicyRegistry(),
    trustMode: 'trusted-policy-party',
    requests: [
      { intent: a.intent, contractAddress: a.contractAddress, threshold: { threshold: 2, verifiers: [] } },
      { intent: b.intent, contractAddress: b.contractAddress, threshold: { threshold: 2, verifiers: [] } },
    ],
  });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /threshold-batch-opt-in-required/);
});

test('preflight refuses insufficient submitter balance and sends nothing', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { xrpl: { balance: '1' } });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /submitter-insufficient-balance-or-reserve/);
  assert.equal(client.sent.length, 0);
});

test('preflight refuses a fee above the cap and sends nothing', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, client } = await release([a, b], { maxFeeDrops: '1' });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /fee-exceeds-max/);
  assert.equal(client.sent.length, 0);
});

const ISSUER = xrpl.encodeAccountID(Buffer.alloc(20, 0x33));
const MPT_ID = '00000004' + 'AB'.repeat(20);
const STRANGER = xrpl.encodeAccountID(Buffer.alloc(20, 0x44));

function iouIntent(seq, id, over = {}) {
  const s = makeIntent({ offerSequence: seq, intentId: id });
  const intent = k.normalizeIntentV3({
    protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
    owner: OWNER, offerSequence: seq, destination: over.destination ?? DEST, destinationTag: null,
    amount: over.amount ?? { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: over.value ?? '10' },
    condition: s.intent.condition, finishAfter: null, cancelAfter: s.intent.cancelAfter,
    midnightNetwork: 'preview', circuitArtifactId: ARTIFACT,
    policyId: 'corvuszk-batch-test', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec()),
    intentId: id, issuedAt: nowSec(), expiresAt: nowSec() + 3600,
  });
  return { ...s, intent };
}

function mptIntent(seq, id, over = {}) {
  const s = makeIntent({ offerSequence: seq, intentId: id });
  const intent = k.normalizeIntentV3({
    protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
    owner: OWNER, offerSequence: seq, destination: over.destination ?? DEST, destinationTag: null,
    amount: { asset: 'MPT', mpt_issuance_id: MPT_ID, value: over.value ?? '10' },
    condition: s.intent.condition, finishAfter: null, cancelAfter: s.intent.cancelAfter,
    midnightNetwork: 'preview', circuitArtifactId: ARTIFACT,
    policyId: 'corvuszk-batch-test', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec()),
    intentId: id, issuedAt: nowSec(), expiresAt: nowSec() + 3600,
  });
  return { ...s, intent };
}

function tokenAmount(setup) {
  const amt = k.settlementIntentAmount(setup.intent);
  return k.toXrplAmount(amt);
}

async function preflight(setups, over = {}) {
  const amounts = Object.fromEntries(setups.map((s) => [s.intent.offerSequence, tokenAmount(s)]));
  const client = over.client ?? fakeBatchXrpl(setups, { amounts, ...over.xrpl });
  const r = await k.inspectBatchPreflight({
    client,
    submitter: over.submitter ?? DEST,
    intents: setups.map((s) => s.intent),
    feeDrops: over.feeDrops ?? '1000',
  });
  return { r, client };
}

test('preflight constants match rippled 3.5.0 ledger flags', () => {
  assert.equal(k.LSF_REQUIRE_AUTH, 0x00040000);
  assert.equal(k.LSF_GLOBAL_FREEZE, 0x00400000);
  assert.equal(k.LSF_DEPOSIT_AUTH, 0x01000000);
  assert.equal(k.LSF_MPT_LOCKED, 0x00000001);
  assert.equal(k.LSF_MPT_AUTHORIZED, 0x00000002);
  assert.equal(k.LSF_MPT_REQUIRE_AUTH, 0x00000004);
});

test('IOU RequireAuth refuses when issuer has not authorized; peer_authorized passes', async () => {
  const a = iouIntent(17, 'intent-a');
  const b = iouIntent(18, 'intent-b');
  const denied = await preflight([a, b], {
    xrpl: {
      accounts: { [ISSUER]: { Flags: k.LSF_REQUIRE_AUTH } },
      lines: [{ currency: 'USD', account: ISSUER, authorized: true, limit: '1000', balance: '0' }],
    },
  });
  assert.equal(denied.r.ok, false);
  assert.match(denied.r.reason, /iou-not-authorized/);

  const allowed = await preflight([a, b], {
    xrpl: {
      accounts: { [ISSUER]: { Flags: k.LSF_REQUIRE_AUTH } },
      lines: [{ currency: 'USD', account: ISSUER, peer_authorized: true, limit: '1000', balance: '0' }],
    },
  });
  assert.equal(allowed.r.ok, true, allowed.r.reason);
});

test('IOU regular freeze and global freeze still allow finish; deep freeze refuses', async () => {
  const a = iouIntent(17, 'intent-a');
  const b = iouIntent(18, 'intent-b');
  const frozen = await preflight([a, b], {
    xrpl: {
      accounts: { [ISSUER]: { Flags: k.LSF_GLOBAL_FREEZE } },
      lines: [{ currency: 'USD', account: ISSUER, freeze: true, freeze_peer: true, limit: '1000', balance: '0' }],
    },
  });
  assert.equal(frozen.r.ok, true, frozen.r.reason);

  const deep = await preflight([a, b], {
    xrpl: {
      lines: [{ currency: 'USD', account: ISSUER, deep_freeze_peer: true, limit: '1000', balance: '0' }],
    },
  });
  assert.equal(deep.r.ok, false);
  assert.match(deep.r.reason, /iou-deep-frozen/);
});

test('IOU no_ripple does not refuse a finish', async () => {
  const a = iouIntent(17, 'intent-a');
  const b = iouIntent(18, 'intent-b');
  const { r } = await preflight([a, b], {
    xrpl: { lines: [{ currency: 'USD', account: ISSUER, no_ripple: true, no_ripple_peer: true, limit: '1000', balance: '0' }] },
  });
  assert.equal(r.ok, true, r.reason);
});

test('IOU limit is enforced when submitter is not destination; destination submitter bypasses', async () => {
  const a = iouIntent(17, 'intent-a');
  const b = iouIntent(18, 'intent-b');
  const lines = [{ currency: 'USD', account: ISSUER, limit: '15', balance: '10' }];
  const stranger = await preflight([a, b], { submitter: STRANGER, xrpl: { lines } });
  assert.equal(stranger.r.ok, false);
  assert.match(stranger.r.reason, /iou-limit-exceeded/);

  const dest = await preflight([a, b], { submitter: DEST, xrpl: { lines } });
  assert.equal(dest.r.ok, true, dest.r.reason);
});

test('two IOU escrows to one line are summed against remaining limit', async () => {
  const a = iouIntent(17, 'intent-a', { value: '10' });
  const b = iouIntent(18, 'intent-b', { value: '10' });
  const lines = [{ currency: 'USD', account: ISSUER, limit: '25', balance: '10' }];
  const summed = await preflight([a, b], { submitter: STRANGER, xrpl: { lines } });
  assert.equal(summed.r.ok, false);
  assert.match(summed.r.reason, /iou-limit-exceeded/);

  const one = iouIntent(17, 'intent-a', { value: '10' });
  const two = iouIntent(18, 'intent-b', { value: '4' });
  const ok = await preflight([one, two], { submitter: STRANGER, xrpl: { lines } });
  assert.equal(ok.r.ok, true, ok.r.reason);
});

test('IOU issuer destination skips trust-line checks', async () => {
  const a = iouIntent(17, 'intent-a', { destination: ISSUER });
  const b = iouIntent(18, 'intent-b', { destination: ISSUER });
  const { r } = await preflight([a, b], {
    submitter: STRANGER,
    xrpl: { accounts: { [ISSUER]: { Flags: k.LSF_REQUIRE_AUTH | k.LSF_GLOBAL_FREEZE } }, lines: [] },
  });
  assert.equal(r.ok, true, r.reason);
});

test('destination submitter may finish an IOU escrow with no trust line when reserve covers it', async () => {
  const a = iouIntent(17, 'intent-a');
  const b = iouIntent(18, 'intent-b');
  const { r } = await preflight([a, b], { submitter: DEST, xrpl: { lines: [] } });
  assert.equal(r.ok, true, r.reason);
});

test('MPT locked holder is refused; authorized flag 0x2 is not treated as locked', async () => {
  const a = mptIntent(17, 'intent-a');
  const b = mptIntent(18, 'intent-b');
  const issuance = { Issuer: ISSUER, Flags: 0 };
  const locked = await preflight([a, b], {
    xrpl: {
      mptIssuanceDefault: issuance,
      mptokenDefault: { Flags: k.LSF_MPT_LOCKED, MPTAmount: '0' },
    },
  });
  assert.equal(locked.r.ok, false);
  assert.match(locked.r.reason, /mpt-locked/);

  const authorizedOnly = await preflight([a, b], {
    xrpl: {
      mptIssuanceDefault: issuance,
      mptokenDefault: { Flags: k.LSF_MPT_AUTHORIZED, MPTAmount: '0' },
    },
  });
  assert.equal(authorizedOnly.r.ok, true, authorizedOnly.r.reason);
});

test('MPT RequireAuth issuance refuses an unauthorized holder and accepts an authorized holder', async () => {
  const a = mptIntent(17, 'intent-a');
  const b = mptIntent(18, 'intent-b');
  const issuance = { Issuer: ISSUER, Flags: k.LSF_MPT_REQUIRE_AUTH };
  const denied = await preflight([a, b], {
    xrpl: {
      mptIssuanceDefault: issuance,
      mptokenDefault: { Flags: 0, MPTAmount: '0' },
    },
  });
  assert.equal(denied.r.ok, false);
  assert.match(denied.r.reason, /mpt-not-authorized/);

  const allowed = await preflight([a, b], {
    xrpl: {
      mptIssuanceDefault: issuance,
      mptokenDefault: { Flags: k.LSF_MPT_AUTHORIZED, MPTAmount: '0' },
    },
  });
  assert.equal(allowed.r.ok, true, allowed.r.reason);
});

test('MPT issuance-level lock refuses finish', async () => {
  const a = mptIntent(17, 'intent-a');
  const b = mptIntent(18, 'intent-b');
  const { r } = await preflight([a, b], {
    xrpl: {
      mptIssuanceDefault: { Issuer: ISSUER, Flags: k.LSF_MPT_LOCKED },
      mptokenDefault: { Flags: 0, MPTAmount: '0' },
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /mpt-issuance-locked/);
});

test('MPT missing holder is refused for a stranger submitter and allowed when the destination submits', async () => {
  const a = mptIntent(17, 'intent-a');
  const b = mptIntent(18, 'intent-b');
  const issuance = { Issuer: ISSUER, Flags: 0 };
  const stranger = await preflight([a, b], {
    submitter: STRANGER,
    xrpl: { mptIssuanceDefault: issuance },
  });
  assert.equal(stranger.r.ok, false);
  assert.match(stranger.r.reason, /mpt-not-held/);

  const dest = await preflight([a, b], {
    submitter: DEST,
    xrpl: { mptIssuanceDefault: issuance },
  });
  assert.equal(dest.r.ok, true, dest.r.reason);
});

test('MPT issuer destination skips holder checks', async () => {
  const a = mptIntent(17, 'intent-a', { destination: ISSUER });
  const b = mptIntent(18, 'intent-b', { destination: ISSUER });
  const { r } = await preflight([a, b], {
    submitter: STRANGER,
    xrpl: { mptIssuanceDefault: { Issuer: ISSUER, Flags: k.LSF_MPT_LOCKED | k.LSF_MPT_REQUIRE_AUTH } },
  });
  assert.equal(r.ok, true, r.reason);
});

test('validated outer non-tesSUCCESS still returns publicFulfillments', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const { r, registry } = await release([a, b], {
    xrpl: { batchResult: 'tecINSUFF_FEE', innerResults: [{ omit: true }, { omit: true }] },
  });
  assert.equal(r.status, 'reconcile');
  assert.equal(r.batchResult, 'tecINSUFF_FEE');
  assert.match(r.reason, /fulfillments-public/);
  assert.equal(r.publicFulfillments.length, 2);
  assert.equal(r.outcomes.every((o) => o.status !== 'settled'), true);
  assert.notEqual(registry.get('intent-a').state, 'settled');
  assert.notEqual(registry.get('intent-b').state, 'settled');
});

test('BatchReleaseCoordinator delegates to releaseBatch', async () => {
  const a = makeIntent({ offerSequence: 17, intentId: 'intent-a' });
  const b = makeIntent({ offerSequence: 18, intentId: 'intent-b' });
  const registry = new k.MemoryPolicyRegistry();
  registerAll(registry, [a, b]);
  const entries = [a, b].map((s) => ({ contractAddress: s.contractAddress, ledger: ledgerFor(s) }));
  const coord = new k.BatchReleaseCoordinator();
  const r = await coord.release({
    client: fakeBatchXrpl([a, b]),
    submitter: { address: DEST },
    backend: backendFor(entries),
    registry,
    requests: [a, b].map((s) => ({ intent: s.intent, contractAddress: s.contractAddress })),
    trustMode: 'trusted-policy-party',
  });
  assert.equal(r.status, 'settled', r.reason);
});
