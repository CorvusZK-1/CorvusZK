/**
 * Live XRPL testnet Batch (XLS-56) negative cases.
 *
 *   npm run build && npm run example:batch-release-negative
 *   node examples/batch-release-negative-demo.mjs --live
 *
 * Faucet-funds throwaway testnet wallets and checks:
 *   1. a wrong revealed preimage refuses the whole batch before submit;
 *   2. a FinishAfter still in the future refuses the whole batch before submit;
 *   3. preflight refusals that send nothing: escrow already gone, CancelAfter
 *      too close, missing IOU trust line, deep-frozen IOU line, IOU RequireAuth
 *      without issuer authorization, trust-line limit below the escrow amount
 *      (and two escrows summed against one line), locked MPToken holder,
 *      unauthorized holder on a RequireAuth MPT issuance, issuance-level locked
 *      MPT, DepositAuth without preauthorization;
 *   3b. standalone EscrowFinish controls that record tecLIMIT_EXCEEDED and
 *      tecLOCKED on throwaway escrows;
 *   4. after inspection, one escrow is finished out of band so the ALLORNOTHING
 *      Batch is submitted with an inner EscrowFinish that fails on-ledger;
 *      publicFulfillments lists leftover escrows and nothing is settled;
 *   5. after that failure, a stranger cannot finish a DepositAuth destination
 *      with the leaked fulfillment (tecNO_PERMISSION); the destination can.
 *
 * The Midnight eligibility check in this demo is SIMULATED. A local StrictBackend
 * returns verified ledger state. It is not a Midnight Preview proof, not a
 * zero-knowledge check, and not for real value.
 *
 * Prints hashes, account Sequence, and whether each escrow still exists. Never
 * prints a preimage, fulfillment, or wallet seed.
 * Unaudited. Testnet only. mainnet-not-supported stays on.
 */
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';

const live = process.argv.includes('--live');
const ENDPOINTS = [
  process.env.XRPL_WSS,
  'wss://s.altnet.rippletest.net:51233',
  'wss://clio.altnet.rippletest.net',
  'wss://testnet.xrpl-labs.com',
].filter(Boolean);

function log(label, value) {
  console.log(label + ':', value ?? '');
}

async function connect() {
  let last;
  for (const url of ENDPOINTS) {
    const client = new xrpl.Client(url);
    try {
      await client.connect();
      log('XRPL endpoint', url);
      return client;
    } catch (err) {
      last = err;
      try { await client.disconnect(); } catch { /* ignore */ }
    }
  }
  throw last ?? new Error('no XRPL testnet endpoint connected');
}

function simulatedBackend(entries) {
  const byAddr = new Map(entries.map((e) => [e.contractAddress, e]));
  return {
    circuitArtifactId: async () => entries[0].artifact,
    verifyStrict: async (_proof, policy) => {
      const e = byAddr.get(policy.contractAddress);
      if (!e) return { status: 'rejected', reason: 'simulated-contract-missing' };
      if (policy.publicParams?.intentHash && e.ledger.intentHash !== policy.publicParams.intentHash) {
        return { status: 'rejected', reason: 'public-param-mismatch:intentHash' };
      }
      return {
        status: 'verified',
        reason: 'simulated-eligibility',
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

function makeIntent({ owner, destination, offerSequence, condition, cancelAfter, finishAfter, artifact, amountDrops, intentId }) {
  const now = Math.floor(Date.now() / 1000);
  return k.normalizeIntentV2({
    protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
    owner, offerSequence, destination, destinationTag: null,
    asset: 'XRP', amountDrops, condition, finishAfter: finishAfter ?? null, cancelAfter,
    midnightNetwork: 'preview', circuitArtifactId: artifact,
    policyId: 'corvuszk-batch-negative', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(now),
    intentId, issuedAt: now, expiresAt: now + 1800,
  });
}

async function accountSequence(client, address) {
  const info = await client.request({ command: 'account_info', account: address, ledger_index: 'validated' });
  return Number(info.result.account_data.Sequence);
}

async function accountHasBatch(client, address) {
  const hist = await client.request({
    command: 'account_tx',
    account: address,
    ledger_index_min: -1,
    ledger_index_max: -1,
    limit: 50,
  });
  return hist.result.transactions.some((t) => (t.tx_json ?? t.tx).TransactionType === 'Batch');
}

async function escrowExists(client, owner, seq) {
  try {
    const le = await client.request({
      command: 'ledger_entry',
      escrow: { owner, seq },
      ledger_index: 'validated',
    });
    return Boolean(le.result.node);
  } catch (e) {
    if (e?.data?.error === 'entryNotFound') return false;
    throw e;
  }
}

async function lookupTx(client, hash) {
  try {
    const tx = await client.request({ command: 'tx', transaction: hash });
    const r = tx.result ?? tx;
    return {
      found: true,
      validated: r.validated === true,
      result: r.meta?.TransactionResult ?? r.TransactionResult ?? 'unknown',
      parentBatchId: r.meta?.ParentBatchID ?? r.ParentBatchID ?? null,
      type: r.tx_json?.TransactionType ?? r.TransactionType,
    };
  } catch (e) {
    const code = e?.data?.error ?? e?.error;
    if (code === 'txnNotFound') return { found: false };
    throw e;
  }
}

async function createXrpEscrow(client, payer, destination, { finishAfterSec, cancelAfterSec } = {}) {
  const sampled = k.createCryptoCondition();
  const preimage = Buffer.from(k.preimageFromFulfillment(sampled.fulfillment));
  if (finishAfterSec == null) {
    const esc = await k.createEscrow(client, payer, {
      destination,
      amountXrp: '5',
      condition: sampled.condition,
      cancelAfterSec: cancelAfterSec ?? 3600,
    });
    if (esc.result !== 'tesSUCCESS') throw new Error('EscrowCreate failed: ' + esc.result);
    log('EscrowCreate', `${esc.hash} seq=${esc.offerSequence}`);
    const createdNode = await client.request({
      command: 'ledger_entry',
      escrow: { owner: payer.address, seq: esc.offerSequence },
      ledger_index: 'validated',
    });
    return {
      hash: esc.hash,
      offerSequence: esc.offerSequence,
      condition: sampled.condition,
      fulfillment: sampled.fulfillment,
      preimage,
      finishAfter: null,
      cancelAfter: createdNode.result.node.CancelAfter,
    };
  }
  const nowRipple = xrpl.isoTimeToRippleTime(new Date().toISOString());
  const finishAfter = nowRipple + finishAfterSec;
  const cancelAfter = nowRipple + 3600;
  const submitted = await client.submitAndWait({
    TransactionType: 'EscrowCreate',
    Account: payer.address,
    Destination: destination,
    Amount: xrpl.xrpToDrops('5'),
    Condition: sampled.condition,
    FinishAfter: finishAfter,
    CancelAfter: cancelAfter,
  }, { wallet: payer });
  const result = submitted.result.meta.TransactionResult;
  if (result !== 'tesSUCCESS') throw new Error('EscrowCreate FinishAfter failed: ' + result);
  const seq = submitted.result.tx_json?.Sequence ?? submitted.result.Sequence;
  log('EscrowCreate FinishAfter', `${submitted.result.hash} seq=${seq} FinishAfter=${finishAfter}`);
  return {
    hash: submitted.result.hash,
    offerSequence: seq,
    condition: sampled.condition,
    fulfillment: sampled.fulfillment,
    preimage,
    finishAfter,
    cancelAfter,
  };
}

async function buildRequests(client, payer, destination, created, artifact, { wrongPreimageIndex } = {}) {
  const registry = new k.MemoryPolicyRegistry();
  const requests = [];
  const backendEntries = [];
  for (let i = 0; i < created.length; i++) {
    const item = created[i];
    let node = { CancelAfter: item.cancelAfter, FinishAfter: item.finishAfter ?? undefined };
    try {
      const le = await client.request({
        command: 'ledger_entry',
        escrow: { owner: payer.address, seq: item.offerSequence },
        ledger_index: 'validated',
      });
      node = le.result.node;
    } catch (e) {
      if (e?.data?.error !== 'entryNotFound') throw e;
    }
    const intentId = 'batch-neg-' + crypto.randomUUID();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    const intent = makeIntent({
      owner: payer.address,
      destination: destination.address,
      offerSequence: item.offerSequence,
      condition: item.condition,
      cancelAfter: node.CancelAfter ?? item.cancelAfter,
      finishAfter: node.FinishAfter ?? item.finishAfter ?? null,
      artifact,
      amountDrops: xrpl.xrpToDrops('5'),
      intentId,
    });
    const hash = k.settlementIntentHash(intent);
    registry.registerIntent(intent.intentId, hash);
    registry.bindContract(intent.intentId, contractAddress);
    const revealed = wrongPreimageIndex === i
      ? crypto.randomBytes(32).toString('hex')
      : Buffer.from(item.preimage).toString('hex');
    backendEntries.push({
      artifact,
      contractAddress,
      ledger: {
        proven: true,
        preimageRevealed: true,
        revealedPreimage: revealed,
        credentialNullifier: crypto.randomBytes(32).toString('hex'),
        intentHash: hash,
      },
    });
    requests.push({ intent, contractAddress, contractTemplate: 'eligibility_v2' });
  }
  return { registry, requests, backend: simulatedBackend(backendEntries) };
}

function wipeCreated(created) {
  for (const item of created) {
    item.preimage.fill(0);
    item.fulfillment = '';
  }
}

function assertPrecheck(title, released, registry, requests, beforeSeq, afterSeq, batchSeen, escrowsRemain) {
  log(title + ' status', `${released.status} ${released.reason}`);
  log(title + ' batchHash', released.batchHash ?? '(none)');
  log(title + ' Sequence before', beforeSeq);
  log(title + ' Sequence after', afterSeq);
  if (released.batchHash) throw new Error(title + ': Batch hash present after pre-check refusal');
  if (beforeSeq !== afterSeq) throw new Error(title + ': submitter Sequence changed');
  if (batchSeen) throw new Error(title + ': Batch found in submitter history');
  if (!escrowsRemain) throw new Error(title + ': an escrow disappeared');
  for (const outcome of released.outcomes) {
    log(title + ' outcome', `${outcome.intentId} ${outcome.status} ${outcome.reason}`);
    if (outcome.status === 'settled') throw new Error(title + ': outcome marked settled');
  }
  for (const req of requests) {
    const state = registry.get(req.intent.intentId)?.state;
    log(title + ' registry', `${req.intent.intentId} ${state}`);
    if (state === 'settled') throw new Error(title + ': registry marked settled');
  }
}

async function runPrecheckCase(client, title, created, payer, destination, artifact, opts) {
  console.log('\n==== ' + title + ' ====');
  const beforeSeq = await accountSequence(client, destination.address);
  const { registry, requests, backend } = await buildRequests(client, payer, destination, created, artifact, opts);
  const released = await k.releaseBatch({
    client,
    submitter: destination,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
  });
  const afterSeq = await accountSequence(client, destination.address);
  const batchSeen = await accountHasBatch(client, destination.address);
  let escrowsRemain = true;
  for (const item of created) {
    const exists = await escrowExists(client, payer.address, item.offerSequence);
    log('escrow still exists seq ' + item.offerSequence, String(exists));
    if (!exists) escrowsRemain = false;
  }
  assertPrecheck(title, released, registry, requests, beforeSeq, afterSeq, batchSeen, escrowsRemain);
}

async function runOnLedgerInnerFailure(client, payer, destination, artifact, createdOpt) {
  console.log('\n==== ALLORNOTHING inner failure after out-of-band finish ====');
  const created = createdOpt ?? [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address),
  ];
  const { registry, requests, backend } = await buildRequests(client, payer, destination, created, artifact);
  const target = created[0];
  let escrowReads = 0;
  let finishedOutOfBand = null;
  // Finish after preflight re-reads and before nextSequence, so the Batch Sequence stays current.
  const finishOutOfBand = async () => {
    if (finishedOutOfBand) return;
    const finish = await client.submitAndWait({
      TransactionType: 'EscrowFinish',
      Account: destination.address,
      Owner: payer.address,
      OfferSequence: target.offerSequence,
      Condition: target.condition,
      Fulfillment: target.fulfillment,
    }, { wallet: destination });
    finishedOutOfBand = {
      hash: finish.result.hash,
      result: finish.result.meta.TransactionResult,
      validated: finish.result.validated === true,
    };
    log('out-of-band EscrowFinish', `${finishedOutOfBand.hash} ${finishedOutOfBand.result}`);
    if (finishedOutOfBand.result !== 'tesSUCCESS') {
      throw new Error('out-of-band EscrowFinish failed: ' + finishedOutOfBand.result);
    }
  };
  const wrapped = {
    request: async (req) => {
      if (!finishedOutOfBand && escrowReads >= 4 && req?.command === 'account_info' && req.account === destination.address) {
        await finishOutOfBand();
      }
      const res = await client.request(req);
      if (req?.command === 'ledger_entry' && req.escrow) escrowReads += 1;
      return res;
    },
    autofill: (...args) => client.autofill(...args),
    submitAndWait: async (tx, opts) => {
      try {
        return await client.submitAndWait(tx, opts);
      } catch (err) {
        log('submitAndWait error', err?.data?.error ?? err?.message ?? String(err));
        throw err;
      }
    },
  };

  const released = await k.releaseBatch({
    client: wrapped,
    submitter: destination,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
    requireDepositAuthDestination: false,
  });

  log('batch status', `${released.status} ${released.reason}`);
  log('outer Batch hash', released.batchHash ?? '(none)');
  log('outer Batch result', released.batchResult ?? '(none)');
  if (!released.batchHash) throw new Error('inner-failure case: outer Batch was not submitted');

  const outer = await lookupTx(client, released.batchHash);
  log('outer lookup validated', String(outer.validated));
  log('outer lookup result', outer.result);
  log('outer lookup type', outer.type);
  if (!outer.found || outer.validated !== true) throw new Error('inner-failure case: outer Batch not validated');

  for (const outcome of released.outcomes) {
    console.log('--- inner ---');
    log('intentId', outcome.intentId);
    log('inner EscrowFinish hash', outcome.innerHash);
    log('inner status', outcome.status);
    log('inner reason', outcome.reason);
    log('inner TransactionResult', outcome.transactionResult);
    log('ParentBatchID', outcome.parentBatchId);
    if (outcome.status === 'settled') throw new Error('inner-failure case: releaseBatch reported settled');
    if (outcome.innerHash) {
      const inner = await lookupTx(client, outcome.innerHash);
      if (!inner.found) {
        log('inner lookup', 'txnNotFound');
      } else {
        log('inner lookup result', inner.result);
        log('inner lookup validated', String(inner.validated));
        log('inner lookup ParentBatchID', inner.parentBatchId);
        if (inner.result === 'tesSUCCESS' && inner.parentBatchId === released.batchHash) {
          throw new Error('inner-failure case: inner EscrowFinish applied with ParentBatchID');
        }
      }
    }
  }
  for (const req of requests) {
    const state = registry.get(req.intent.intentId)?.state;
    log('registry', `${req.intent.intentId} ${state}`);
    if (state === 'settled') throw new Error('inner-failure case: registry marked settled');
  }

  const firstGone = !(await escrowExists(client, payer.address, created[0].offerSequence));
  const secondRemains = await escrowExists(client, payer.address, created[1].offerSequence);
  log('out-of-band escrow gone', String(firstGone));
  log('other escrow still exists', String(secondRemains));
  if (!firstGone) throw new Error('inner-failure case: out-of-band escrow still present');
  if (!secondRemains) throw new Error('inner-failure case: ALLORNOTHING applied the other inner finish');

  const pubs = released.publicFulfillments ?? [];
  log('publicFulfillments', String(pubs.length));
  if (pubs.length < 1) throw new Error('inner-failure case: publicFulfillments missing');
  for (const item of pubs) {
    log('public fulfillment escrow', `${item.owner}:${item.offerSequence} open=${item.escrowStillOpen} settled-forbidden`);
    if (!item.guidance) throw new Error('inner-failure case: missing guidance');
  }
  if (released.outcomes.some((o) => o.status === 'settled')) {
    throw new Error('inner-failure case: public fulfillment report marked settled');
  }

  const leftover = {
    offerSequence: created[1].offerSequence,
    condition: created[1].condition,
  };
  wipeCreated(created);
  return { released, finishedOutOfBand, outer, leftover, payer, destination };
}

async function fulfillmentFromBatch(client, batchHash, offerSequence) {
  const tx = await client.request({ command: 'tx', transaction: batchHash });
  const raw = tx.result.tx_json?.RawTransactions ?? tx.result.RawTransactions ?? [];
  for (const item of raw) {
    const inner = item.RawTransaction ?? item;
    if (Number(inner.OfferSequence) === Number(offerSequence) && inner.Fulfillment) return inner.Fulfillment;
  }
  throw new Error('batch RawTransactions did not contain the leftover fulfillment');
}

async function runGoneEscrowPreflight(client, payer, destination, artifact) {
  console.log('\n==== preflight: escrow already gone ====');
  const created = [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address),
  ];
  const finish = await client.submitAndWait({
    TransactionType: 'EscrowFinish',
    Account: destination.address,
    Owner: payer.address,
    OfferSequence: created[0].offerSequence,
    Condition: created[0].condition,
    Fulfillment: created[0].fulfillment,
  }, { wallet: destination });
  log('pre-finish', `${finish.result.hash} ${finish.result.meta.TransactionResult}`);
  const beforeSeq = await accountSequence(client, destination.address);
  const { registry, requests, backend } = await buildRequests(client, payer, destination, created, artifact);
  const released = await k.releaseBatch({
    client,
    submitter: destination,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
  });
  const afterSeq = await accountSequence(client, destination.address);
  log('escrow already gone status', `${released.status} ${released.reason}`);
  if (released.batchHash) throw new Error('escrow already gone: Batch hash present');
  if (beforeSeq !== afterSeq) throw new Error('escrow already gone: Sequence changed');
  if (await accountHasBatch(client, destination.address)) throw new Error('escrow already gone: Batch found');
  if (released.outcomes.some((o) => o.status === 'settled')) throw new Error('escrow already gone: marked settled');
  if (!(await escrowExists(client, payer.address, created[1].offerSequence))) {
    throw new Error('escrow already gone: remaining escrow disappeared');
  }
  wipeCreated(created);
}

async function runCloseCancelPreflight(client, payer, destination, artifact) {
  console.log('\n==== preflight: CancelAfter too close ====');
  const created = [
    await createXrpEscrow(client, payer, destination.address, { cancelAfterSec: 30 }),
    await createXrpEscrow(client, payer, destination.address, { cancelAfterSec: 30 }),
  ];
  await runPrecheckCase(client, 'CancelAfter too close', created, payer, destination, artifact, {});
  wipeCreated(created);
}

async function submitOk(client, tx, wallet, label) {
  const r = await client.submitAndWait(tx, { wallet });
  const code = r.result.meta.TransactionResult;
  log(label, `${r.result.hash} ${code}`);
  if (code !== 'tesSUCCESS') throw new Error(label + ' failed: ' + code);
  return r;
}

async function tryTokenSetup(client, issuer, payer, destination) {
  await submitOk(client, { TransactionType: 'AccountSet', Account: issuer.address, SetFlag: 17 }, issuer, 'issuer AllowTrustLineLocking');
  for (const wallet of [payer, destination]) {
    await submitOk(client, {
      TransactionType: 'TrustSet',
      Account: wallet.address,
      LimitAmount: { currency: 'USD', issuer: issuer.address, value: '1000' },
    }, wallet, 'TrustSet');
  }
  await submitOk(client, {
    TransactionType: 'Payment',
    Account: issuer.address,
    Destination: payer.address,
    Amount: { currency: 'USD', issuer: issuer.address, value: '200' },
  }, issuer, 'issuer payment');
}

async function createIouEscrowAmount(client, payer, destination, issuer, value) {
  const sampled = k.createCryptoCondition();
  const preimage = Buffer.from(k.preimageFromFulfillment(sampled.fulfillment));
  const esc = await k.createEscrow(client, payer, {
    destination,
    amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value },
    condition: sampled.condition,
    cancelAfterSec: 3600,
  });
  if (esc.result !== 'tesSUCCESS') throw new Error('IOU EscrowCreate failed: ' + esc.result);
  log('IOU EscrowCreate', `${esc.hash} seq=${esc.offerSequence} value=${value}`);
  return {
    hash: esc.hash,
    offerSequence: esc.offerSequence,
    condition: sampled.condition,
    fulfillment: sampled.fulfillment,
    preimage,
    finishAfter: null,
    amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value },
  };
}

async function buildTokenRequests(client, payer, destination, created, artifact, prefix) {
  const registry = new k.MemoryPolicyRegistry();
  const requests = [];
  const backendEntries = [];
  for (const item of created) {
    const le = await client.request({
      command: 'ledger_entry',
      escrow: { owner: payer.address, seq: item.offerSequence },
      ledger_index: 'validated',
    });
    const node = le.result.node;
    const intentId = prefix + crypto.randomUUID();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    const now = Math.floor(Date.now() / 1000);
    const intent = k.normalizeIntentV3({
      protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
      owner: payer.address, offerSequence: item.offerSequence, destination: destination.address, destinationTag: null,
      amount: item.amount, condition: item.condition, finishAfter: null, cancelAfter: node.CancelAfter,
      midnightNetwork: 'preview', circuitArtifactId: artifact,
      policyId: 'corvuszk-batch-negative', policyVersion: 1,
      issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(now),
      intentId, issuedAt: now, expiresAt: now + 1800,
    });
    const hash = k.settlementIntentHash(intent);
    registry.registerIntent(intent.intentId, hash);
    registry.bindContract(intent.intentId, contractAddress);
    backendEntries.push({
      artifact,
      contractAddress,
      ledger: {
        proven: true,
        preimageRevealed: true,
        revealedPreimage: Buffer.from(item.preimage).toString('hex'),
        credentialNullifier: crypto.randomBytes(32).toString('hex'),
        intentHash: hash,
      },
    });
    requests.push({ intent, contractAddress, contractTemplate: 'eligibility_v2' });
  }
  return { registry, requests, backend: simulatedBackend(backendEntries) };
}

async function runTokenPreflight(client, title, payer, destination, created, artifact, submitter) {
  console.log('\n==== preflight: ' + title + ' ====');
  const beforeSeq = await accountSequence(client, submitter.address);
  const { registry, requests, backend } = await buildTokenRequests(client, payer, destination, created, artifact, 'batch-neg-tok-');
  const released = await k.releaseBatch({
    client,
    submitter,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
  });
  const afterSeq = await accountSequence(client, submitter.address);
  const batchSeen = await accountHasBatch(client, submitter.address);
  let escrowsRemain = true;
  for (const item of created) {
    if (!(await escrowExists(client, payer.address, item.offerSequence))) escrowsRemain = false;
  }
  assertPrecheck(title, released, registry, requests, beforeSeq, afterSeq, batchSeen, escrowsRemain);
}

async function createMptEscrow(client, payer, destination, issuanceId, value) {
  const sampled = k.createCryptoCondition();
  const preimage = Buffer.from(k.preimageFromFulfillment(sampled.fulfillment));
  const esc = await k.createEscrow(client, payer, {
    destination,
    amount: { asset: 'MPT', mpt_issuance_id: issuanceId, value },
    condition: sampled.condition,
    cancelAfterSec: 3600,
  });
  if (esc.result !== 'tesSUCCESS') throw new Error('MPT EscrowCreate failed: ' + esc.result);
  log('MPT EscrowCreate', `${esc.hash} seq=${esc.offerSequence}`);
  return {
    hash: esc.hash,
    offerSequence: esc.offerSequence,
    condition: sampled.condition,
    fulfillment: sampled.fulfillment,
    preimage,
    finishAfter: null,
    amount: { asset: 'MPT', mpt_issuance_id: issuanceId, value },
  };
}

async function setupMptIssuance(client, issuer, holder, { requireAuth }) {
  const flags = {
    tfMPTCanLock: true,
    tfMPTCanEscrow: true,
    tfMPTCanTransfer: true,
  };
  if (requireAuth) flags.tfMPTRequireAuth = true;
  const created = await submitOk(client, {
    TransactionType: 'MPTokenIssuanceCreate',
    Account: issuer.address,
    Flags: flags,
  }, issuer, 'MPTokenIssuanceCreate');
  const issuanceId = created.result.meta?.mpt_issuance_id;
  if (!issuanceId) throw new Error('missing mpt_issuance_id');
  await submitOk(client, {
    TransactionType: 'MPTokenAuthorize',
    Account: holder.address,
    MPTokenIssuanceID: issuanceId,
  }, holder, 'holder MPTokenAuthorize');
  return issuanceId;
}

async function createIouEscrow(client, payer, destination, issuer) {
  const sampled = k.createCryptoCondition();
  const preimage = Buffer.from(k.preimageFromFulfillment(sampled.fulfillment));
  const esc = await k.createEscrow(client, payer, {
    destination,
    amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value: '10' },
    condition: sampled.condition,
    cancelAfterSec: 3600,
  });
  if (esc.result !== 'tesSUCCESS') throw new Error('IOU EscrowCreate failed: ' + esc.result);
  log('IOU EscrowCreate', `${esc.hash} seq=${esc.offerSequence}`);
  return {
    hash: esc.hash,
    offerSequence: esc.offerSequence,
    condition: sampled.condition,
    fulfillment: sampled.fulfillment,
    preimage,
    finishAfter: null,
    amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value: '10' },
  };
}

async function buildIouRequests(client, payer, destination, created, artifact) {
  const registry = new k.MemoryPolicyRegistry();
  const requests = [];
  const backendEntries = [];
  for (const item of created) {
    const le = await client.request({
      command: 'ledger_entry',
      escrow: { owner: payer.address, seq: item.offerSequence },
      ledger_index: 'validated',
    });
    const node = le.result.node;
    const intentId = 'batch-neg-iou-' + crypto.randomUUID();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    const now = Math.floor(Date.now() / 1000);
    const intent = k.normalizeIntentV3({
      protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
      owner: payer.address, offerSequence: item.offerSequence, destination: destination.address, destinationTag: null,
      amount: item.amount, condition: item.condition, finishAfter: null, cancelAfter: node.CancelAfter,
      midnightNetwork: 'preview', circuitArtifactId: artifact,
      policyId: 'corvuszk-batch-negative', policyVersion: 1,
      issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(now),
      intentId, issuedAt: now, expiresAt: now + 1800,
    });
    const hash = k.settlementIntentHash(intent);
    registry.registerIntent(intent.intentId, hash);
    registry.bindContract(intent.intentId, contractAddress);
    backendEntries.push({
      artifact,
      contractAddress,
      ledger: {
        proven: true,
        preimageRevealed: true,
        revealedPreimage: Buffer.from(item.preimage).toString('hex'),
        credentialNullifier: crypto.randomBytes(32).toString('hex'),
        intentHash: hash,
      },
    });
    requests.push({ intent, contractAddress, contractTemplate: 'eligibility_v2' });
  }
  return { registry, requests, backend: simulatedBackend(backendEntries) };
}

async function runIouPreflight(client, title, payer, destination, issuer, artifact, mutate, submitter = destination) {
  console.log('\n==== preflight: ' + title + ' ====');
  const created = [
    await createIouEscrow(client, payer, destination.address, issuer),
    await createIouEscrow(client, payer, destination.address, issuer),
  ];
  await mutate();
  const beforeSeq = await accountSequence(client, submitter.address);
  const { registry, requests, backend } = await buildIouRequests(client, payer, destination, created, artifact);
  const released = await k.releaseBatch({
    client,
    submitter,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
  });
  const afterSeq = await accountSequence(client, submitter.address);
  const batchSeen = await accountHasBatch(client, submitter.address);
  let escrowsRemain = true;
  for (const item of created) {
    const exists = await escrowExists(client, payer.address, item.offerSequence);
    if (!exists) escrowsRemain = false;
  }
  assertPrecheck(title, released, registry, requests, beforeSeq, afterSeq, batchSeen, escrowsRemain);
  wipeCreated(created);
}

async function runDepositAuthNoPreauth(client, payer, destination, stranger, artifact) {
  console.log('\n==== preflight: DepositAuth without preauth ====');
  const set = await client.submitAndWait({
    TransactionType: 'AccountSet',
    Account: destination.address,
    SetFlag: 9,
  }, { wallet: destination });
  log('AccountSet DepositAuth', `${set.result.hash} ${set.result.meta.TransactionResult}`);
  const created = [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address),
  ];
  const beforeSeq = await accountSequence(client, stranger.address);
  const { registry, requests, backend } = await buildRequests(client, payer, destination, created, artifact);
  const released = await k.releaseBatch({
    client,
    submitter: stranger,
    backend,
    registry,
    requests,
    trustMode: 'trusted-policy-party',
    mode: 'ALLORNOTHING',
    contractTemplate: 'eligibility_v2',
  });
  const afterSeq = await accountSequence(client, stranger.address);
  const batchSeen = await accountHasBatch(client, stranger.address);
  let escrowsRemain = true;
  for (const item of created) {
    if (!(await escrowExists(client, payer.address, item.offerSequence))) escrowsRemain = false;
  }
  assertPrecheck('DepositAuth without preauth', released, registry, requests, beforeSeq, afterSeq, batchSeen, escrowsRemain);
  wipeCreated(created);
}

async function runDepositAuthThirdPartyFinish(client, payer, destination, stranger, artifact) {
  console.log('\n==== DepositAuth third-party finish after failed batch ====');
  const created = [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address),
  ];
  const failed = await runOnLedgerInnerFailure(client, payer, destination, artifact, created);
  const fulfillment = await fulfillmentFromBatch(client, failed.released.batchHash, failed.leftover.offerSequence);
  const strangerFinish = await client.submitAndWait({
    TransactionType: 'EscrowFinish',
    Account: stranger.address,
    Owner: payer.address,
    OfferSequence: failed.leftover.offerSequence,
    Condition: failed.leftover.condition,
    Fulfillment: fulfillment,
  }, { wallet: stranger });
  log('stranger EscrowFinish', `${strangerFinish.result.hash} ${strangerFinish.result.meta.TransactionResult}`);
  if (strangerFinish.result.meta.TransactionResult !== 'tecNO_PERMISSION') {
    throw new Error('stranger finish was not tecNO_PERMISSION: ' + strangerFinish.result.meta.TransactionResult);
  }
  if (!(await escrowExists(client, payer.address, failed.leftover.offerSequence))) {
    throw new Error('escrow disappeared after stranger finish');
  }
  const destFinish = await client.submitAndWait({
    TransactionType: 'EscrowFinish',
    Account: destination.address,
    Owner: payer.address,
    OfferSequence: failed.leftover.offerSequence,
    Condition: failed.leftover.condition,
    Fulfillment: fulfillment,
  }, { wallet: destination });
  log('destination EscrowFinish', `${destFinish.result.hash} ${destFinish.result.meta.TransactionResult}`);
  if (destFinish.result.meta.TransactionResult !== 'tesSUCCESS') {
    throw new Error('destination finish failed: ' + destFinish.result.meta.TransactionResult);
  }
  return {
    strangerHash: strangerFinish.result.hash,
    strangerResult: strangerFinish.result.meta.TransactionResult,
    destHash: destFinish.result.hash,
    destResult: destFinish.result.meta.TransactionResult,
    batchHash: failed.released.batchHash,
  };
}

async function runLive() {
  console.log('SIMULATED Midnight eligibility: this demo does not run a Compact proof or talk to Midnight.');
  console.log('Local stub StrictBackend. Not ZK. Testnet only. Negative Batch cases.');

  const client = await connect();
  const fund = () => client.fundWallet(null, { faucetHost: 'faucet.altnet.rippletest.net' });
  const { wallet: payer } = await fund();
  const { wallet: destination } = await fund();
  const { wallet: stranger } = await fund();
  const { wallet: issuer } = await fund();
  const { wallet: destNoLine } = await fund();
  const { wallet: authIssuer } = await fund();
  const { wallet: limitDest } = await fund();
  const { wallet: mptIssuer } = await fund();
  const { wallet: mptDest } = await fund();
  log('payer', payer.address);
  log('destination', destination.address);
  log('stranger', stranger.address);
  log('issuer', issuer.address);
  log('destNoLine', destNoLine.address);
  log('authIssuer', authIssuer.address);
  log('limitDest', limitDest.address);
  log('mptIssuer', mptIssuer.address);
  log('mptDest', mptDest.address);
  const artifact = crypto.randomBytes(32).toString('hex');

  const wrong = [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address),
  ];
  await runPrecheckCase(client, 'wrong preimage', wrong, payer, destination, artifact, { wrongPreimageIndex: 1 });
  wipeCreated(wrong);

  const future = [
    await createXrpEscrow(client, payer, destination.address),
    await createXrpEscrow(client, payer, destination.address, { finishAfterSec: 1800 }),
  ];
  await runPrecheckCase(client, 'FinishAfter in the future', future, payer, destination, artifact, {});
  wipeCreated(future);

  await runGoneEscrowPreflight(client, payer, destination, artifact);
  await runCloseCancelPreflight(client, payer, destination, artifact);

  await tryTokenSetup(client, issuer, payer, destination);
  await runIouPreflight(client, 'missing trust line', payer, destNoLine, issuer, artifact, async () => {}, destination);
  await runIouPreflight(client, 'deep-frozen trust line', payer, destination, issuer, artifact, async () => {
    const freeze = await client.submitAndWait({
      TransactionType: 'TrustSet',
      Account: issuer.address,
      LimitAmount: { currency: 'USD', issuer: destination.address, value: '1000' },
      Flags: 0x00100000 | 0x00400000,
    }, { wallet: issuer });
    log('TrustSet deep-freeze dest', `${freeze.result.hash} ${freeze.result.meta.TransactionResult}`);
  });

  await submitOk(client, { TransactionType: 'AccountSet', Account: destination.address, SetFlag: 8 }, destination, 'dest DefaultRipple');
  await submitOk(client, { TransactionType: 'AccountSet', Account: authIssuer.address, SetFlag: 2 }, authIssuer, 'authIssuer RequireAuth');
  await submitOk(client, { TransactionType: 'AccountSet', Account: authIssuer.address, SetFlag: 17 }, authIssuer, 'authIssuer locking');
  await submitOk(client, {
    TransactionType: 'TrustSet',
    Account: payer.address,
    LimitAmount: { currency: 'USD', issuer: authIssuer.address, value: '1000' },
  }, payer, 'payer trust authIssuer');
  await submitOk(client, {
    TransactionType: 'TrustSet',
    Account: destination.address,
    LimitAmount: { currency: 'USD', issuer: authIssuer.address, value: '1000' },
  }, destination, 'dest trust authIssuer');
  await submitOk(client, {
    TransactionType: 'TrustSet',
    Account: authIssuer.address,
    LimitAmount: { currency: 'USD', issuer: payer.address, value: '0' },
    Flags: 0x00010000,
  }, authIssuer, 'authorize payer');
  await submitOk(client, {
    TransactionType: 'TrustSet',
    Account: authIssuer.address,
    LimitAmount: { currency: 'USD', issuer: destination.address, value: '0' },
    Flags: 0x00010000,
  }, authIssuer, 'authorize dest so escrow can be created');
  await submitOk(client, {
    TransactionType: 'Payment',
    Account: authIssuer.address,
    Destination: payer.address,
    Amount: { currency: 'USD', issuer: authIssuer.address, value: '40' },
  }, authIssuer, 'authIssuer payment');
  {
    const created = [
      await createIouEscrowAmount(client, payer, destination.address, authIssuer, '10'),
      await createIouEscrowAmount(client, payer, destination.address, authIssuer, '10'),
    ];
    // Issuer authorization cannot be cleared in place. Delete and recreate the
    // destination line so peer_authorized is false while the escrows stay open.
    await submitOk(client, {
      TransactionType: 'TrustSet',
      Account: destination.address,
      LimitAmount: { currency: 'USD', issuer: authIssuer.address, value: '0' },
    }, destination, 'dest delete authIssuer line');
    await submitOk(client, {
      TransactionType: 'TrustSet',
      Account: destination.address,
      LimitAmount: { currency: 'USD', issuer: authIssuer.address, value: '1000' },
    }, destination, 'dest recreate unauthorized line');
    const lines = await client.request({
      command: 'account_lines',
      account: destination.address,
      peer: authIssuer.address,
      ledger_index: 'validated',
    });
    const line = (lines.result.lines ?? []).find((l) => l.currency === 'USD');
    log('unauthorized dest peer_authorized', String(line?.peer_authorized === true));
    if (line?.peer_authorized === true) throw new Error('destination is still peer_authorized');
    await runTokenPreflight(client, 'IOU RequireAuth destination not authorized', payer, destination, created, artifact, destination);
    wipeCreated(created);
  }

  await submitOk(client, { TransactionType: 'AccountSet', Account: issuer.address, SetFlag: 17 }, issuer, 'issuer locking again');
  await submitOk(client, {
    TransactionType: 'TrustSet',
    Account: limitDest.address,
    LimitAmount: { currency: 'USD', issuer: issuer.address, value: '5' },
  }, limitDest, 'limitDest TrustSet 5');
  {
    const created = [
      await createIouEscrowAmount(client, payer, limitDest.address, issuer, '10'),
      await createIouEscrowAmount(client, payer, limitDest.address, issuer, '10'),
    ];
    await runTokenPreflight(client, 'trust line limit below escrow amount', payer, limitDest, created, artifact, stranger);

    console.log('\n==== control: standalone EscrowFinish tecLIMIT_EXCEEDED ====');
    const finish = await client.submitAndWait({
      TransactionType: 'EscrowFinish',
      Account: stranger.address,
      Owner: payer.address,
      OfferSequence: created[0].offerSequence,
      Condition: created[0].condition,
      Fulfillment: created[0].fulfillment,
    }, { wallet: stranger });
    log('limit control EscrowFinish', `${finish.result.hash} ${finish.result.meta.TransactionResult}`);
    if (finish.result.meta.TransactionResult !== 'tecLIMIT_EXCEEDED') {
      throw new Error('limit control was not tecLIMIT_EXCEEDED: ' + finish.result.meta.TransactionResult);
    }
    if (!(await escrowExists(client, payer.address, created[0].offerSequence))) {
      throw new Error('limit control escrow disappeared');
    }
    wipeCreated(created);
  }
  {
    await submitOk(client, {
      TransactionType: 'Payment',
      Account: issuer.address,
      Destination: payer.address,
      Amount: { currency: 'USD', issuer: issuer.address, value: '20' },
    }, issuer, 'issuer payment for summed limit');
    await submitOk(client, {
      TransactionType: 'TrustSet',
      Account: limitDest.address,
      LimitAmount: { currency: 'USD', issuer: issuer.address, value: '15' },
    }, limitDest, 'limitDest TrustSet 15');
    const created = [
      await createIouEscrowAmount(client, payer, limitDest.address, issuer, '10'),
      await createIouEscrowAmount(client, payer, limitDest.address, issuer, '10'),
    ];
    await runTokenPreflight(client, 'summed trust line limit', payer, limitDest, created, artifact, stranger);
    wipeCreated(created);
  }

  {
    const issuanceId = await setupMptIssuance(client, mptIssuer, payer, { requireAuth: false });
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: mptDest.address,
      MPTokenIssuanceID: issuanceId,
    }, mptDest, 'mptDest authorize');
    await submitOk(client, {
      TransactionType: 'Payment',
      Account: mptIssuer.address,
      Destination: payer.address,
      Amount: { mpt_issuance_id: issuanceId, value: '50' },
    }, mptIssuer, 'MPT payment');
    const created = [
      await createMptEscrow(client, payer, mptDest.address, issuanceId, '10'),
      await createMptEscrow(client, payer, mptDest.address, issuanceId, '10'),
    ];
    await submitOk(client, {
      TransactionType: 'MPTokenIssuanceSet',
      Account: mptIssuer.address,
      MPTokenIssuanceID: issuanceId,
      Holder: mptDest.address,
      Flags: 1,
    }, mptIssuer, 'lock mptDest');
    await runTokenPreflight(client, 'locked MPToken holder', payer, mptDest, created, artifact, mptDest);

    console.log('\n==== control: standalone EscrowFinish tecLOCKED ====');
    const finish = await client.submitAndWait({
      TransactionType: 'EscrowFinish',
      Account: mptDest.address,
      Owner: payer.address,
      OfferSequence: created[0].offerSequence,
      Condition: created[0].condition,
      Fulfillment: created[0].fulfillment,
    }, { wallet: mptDest });
    log('MPT lock control EscrowFinish', `${finish.result.hash} ${finish.result.meta.TransactionResult}`);
    if (finish.result.meta.TransactionResult !== 'tecLOCKED') {
      throw new Error('MPT lock control was not tecLOCKED: ' + finish.result.meta.TransactionResult);
    }
    wipeCreated(created);
  }

  {
    const { wallet: authMptIssuer } = await fund();
    const { wallet: unauthDest } = await fund();
    log('authMptIssuer', authMptIssuer.address);
    log('unauthDest', unauthDest.address);
    const issuanceId = await setupMptIssuance(client, authMptIssuer, payer, { requireAuth: true });
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: authMptIssuer.address,
      MPTokenIssuanceID: issuanceId,
      Holder: payer.address,
    }, authMptIssuer, 'authorize payer MPT');
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: unauthDest.address,
      MPTokenIssuanceID: issuanceId,
    }, unauthDest, 'unauthDest hold MPT');
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: authMptIssuer.address,
      MPTokenIssuanceID: issuanceId,
      Holder: unauthDest.address,
    }, authMptIssuer, 'authorize unauthDest so escrow can be created');
    await submitOk(client, {
      TransactionType: 'Payment',
      Account: authMptIssuer.address,
      Destination: payer.address,
      Amount: { mpt_issuance_id: issuanceId, value: '50' },
    }, authMptIssuer, 'RequireAuth MPT payment');
    const created = [
      await createMptEscrow(client, payer, unauthDest.address, issuanceId, '10'),
      await createMptEscrow(client, payer, unauthDest.address, issuanceId, '10'),
    ];
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: authMptIssuer.address,
      MPTokenIssuanceID: issuanceId,
      Holder: unauthDest.address,
      Flags: 1,
    }, authMptIssuer, 'unauthorize unauthDest');
    await runTokenPreflight(client, 'unauthorized RequireAuth MPT holder', payer, unauthDest, created, artifact, unauthDest);
    wipeCreated(created);
  }

  {
    const { wallet: lockIssuer } = await fund();
    const { wallet: lockDest } = await fund();
    log('lockIssuer', lockIssuer.address);
    log('lockDest', lockDest.address);
    const issuanceId = await setupMptIssuance(client, lockIssuer, payer, { requireAuth: false });
    await submitOk(client, {
      TransactionType: 'MPTokenAuthorize',
      Account: lockDest.address,
      MPTokenIssuanceID: issuanceId,
    }, lockDest, 'lockDest authorize');
    await submitOk(client, {
      TransactionType: 'Payment',
      Account: lockIssuer.address,
      Destination: payer.address,
      Amount: { mpt_issuance_id: issuanceId, value: '50' },
    }, lockIssuer, 'issuance-lock MPT payment');
    const created = [
      await createMptEscrow(client, payer, lockDest.address, issuanceId, '10'),
      await createMptEscrow(client, payer, lockDest.address, issuanceId, '10'),
    ];
    await submitOk(client, {
      TransactionType: 'MPTokenIssuanceSet',
      Account: lockIssuer.address,
      MPTokenIssuanceID: issuanceId,
      Flags: 1,
    }, lockIssuer, 'lock issuance');
    await runTokenPreflight(client, 'issuance-level locked MPT', payer, lockDest, created, artifact, lockDest);
    wipeCreated(created);
  }

  await runOnLedgerInnerFailure(client, payer, destination, artifact);
  await runDepositAuthNoPreauth(client, payer, destination, stranger, artifact);
  await runDepositAuthThirdPartyFinish(client, payer, destination, stranger, artifact);

  await client.disconnect();
  console.log('\nNegative live checks passed.');
}

if (!live) {
  console.log('Opt-in live negative demo. Re-run with --live (or npm run example:batch-release-negative).');
  console.log('Uses XRPL testnet faucet wallets only. Midnight eligibility is simulated.');
  process.exit(0);
}

await runLive();
