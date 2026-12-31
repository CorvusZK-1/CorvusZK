/**
 * Live XRPL testnet Batch (XLS-56) multi-escrow release.
 *
 *   npm run build && npm run example:batch-release
 *   node examples/batch-release-demo.mjs --live
 *
 * Faucet-funds throwaway testnet wallets, creates two XRP crypto-condition escrows
 * (and one IOU TokenEscrow when the issuer flag can be set), then releases them in
 * one ALLORNOTHING Batch.
 *
 * The Midnight eligibility check in this demo is SIMULATED. A local StrictBackend
 * returns verified ledger state with the revealed preimage. It is not a Midnight
 * Preview proof, not a zero-knowledge check, and not for real value.
 *
 * Prints the outer Batch hash and each inner EscrowFinish hash, result, and
 * ParentBatchID. Never prints a preimage, fulfillment, or wallet seed.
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

function makeIntent({ owner, destination, offerSequence, condition, cancelAfter, artifact, amountDrops, intentId }) {
  const now = Math.floor(Date.now() / 1000);
  return k.normalizeIntentV2({
    protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
    owner, offerSequence, destination, destinationTag: null,
    asset: 'XRP', amountDrops, condition, finishAfter: null, cancelAfter,
    midnightNetwork: 'preview', circuitArtifactId: artifact,
    policyId: 'corvuszk-batch-demo', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(now),
    intentId, issuedAt: now, expiresAt: now + 1800,
  });
}

async function tryTokenEscrow(client, issuer, payer, destination) {
  try {
    const set = await client.submitAndWait(
      { TransactionType: 'AccountSet', Account: issuer.address, SetFlag: 17 },
      { wallet: issuer },
    );
    const setCode = set.result.meta.TransactionResult;
    if (setCode !== 'tesSUCCESS') return { ok: false, reason: 'issuer-flag:' + setCode };
    const support = await k.checkIssuerTokenEscrowSupport(client, issuer.address);
    if (!support.supported) return { ok: false, reason: support.reason };
    for (const wallet of [payer, destination]) {
      const trust = await client.submitAndWait(
        {
          TransactionType: 'TrustSet',
          Account: wallet.address,
          LimitAmount: { currency: 'USD', issuer: issuer.address, value: '1000' },
        },
        { wallet },
      );
      if (trust.result.meta.TransactionResult !== 'tesSUCCESS') {
        return { ok: false, reason: 'trustset:' + trust.result.meta.TransactionResult };
      }
    }
    const pay = await client.submitAndWait(
      {
        TransactionType: 'Payment',
        Account: issuer.address,
        Destination: payer.address,
        Amount: { currency: 'USD', issuer: issuer.address, value: '25' },
      },
      { wallet: issuer },
    );
    if (pay.result.meta.TransactionResult !== 'tesSUCCESS') {
      return { ok: false, reason: 'issuer-payment:' + pay.result.meta.TransactionResult };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function runLive() {
  console.log('SIMULATED Midnight eligibility: this demo does not run a Compact proof or talk to Midnight.');
  console.log('LocalSimulationBackend-style stub: a local StrictBackend returns verified state. Not ZK. Testnet only.');

  const client = await connect();
  const fund = () => client.fundWallet(null, { faucetHost: 'faucet.altnet.rippletest.net' });
  const { wallet: payer } = await fund();
  const { wallet: destination } = await fund();
  const { wallet: issuer } = await fund();
  log('payer', payer.address);
  log('destination', destination.address);

  const artifact = crypto.randomBytes(32).toString('hex');
  const created = [];

  for (let i = 0; i < 2; i++) {
    const sampled = k.createCryptoCondition();
    const preimage = k.preimageFromFulfillment(sampled.fulfillment);
    const esc = await k.createEscrow(client, payer, {
      destination: destination.address,
      amountXrp: '5',
      condition: sampled.condition,
      cancelAfterSec: 3600,
    });
    if (esc.result !== 'tesSUCCESS') throw new Error('EscrowCreate failed: ' + esc.result);
    log(`XRP EscrowCreate ${i + 1}`, `${esc.hash} seq=${esc.offerSequence}`);
    created.push({
      kind: 'XRP',
      hash: esc.hash,
      offerSequence: esc.offerSequence,
      condition: sampled.condition,
      preimage,
      cancelAfter: null,
      amountDrops: xrpl.xrpToDrops('5'),
    });
  }

  const tokenReady = await tryTokenEscrow(client, issuer, payer, destination);
  if (tokenReady.ok) {
    const sampled = k.createCryptoCondition();
    const preimage = k.preimageFromFulfillment(sampled.fulfillment);
    try {
      const esc = await k.createEscrow(client, payer, {
        destination: destination.address,
        amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value: '10' },
        condition: sampled.condition,
        cancelAfterSec: 3600,
      });
      if (esc.result === 'tesSUCCESS') {
        log('IOU EscrowCreate', `${esc.hash} seq=${esc.offerSequence}`);
        created.push({
          kind: 'IOU',
          hash: esc.hash,
          offerSequence: esc.offerSequence,
          condition: sampled.condition,
          preimage,
          amount: { asset: 'IOU', currency: 'USD', issuer: issuer.address, value: '10' },
        });
      } else {
        log('IOU EscrowCreate skipped', esc.result);
      }
    } catch (err) {
      log('IOU EscrowCreate skipped', err instanceof Error ? err.message : String(err));
    }
  } else {
    log('IOU TokenEscrow skipped', tokenReady.reason);
  }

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
    const intentId = 'batch-demo-' + crypto.randomUUID();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    let intent;
    if (item.kind === 'IOU') {
      const now = Math.floor(Date.now() / 1000);
      intent = k.normalizeIntentV3({
        protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
        owner: payer.address, offerSequence: item.offerSequence, destination: destination.address, destinationTag: null,
        amount: item.amount, condition: item.condition, finishAfter: null, cancelAfter: node.CancelAfter,
        midnightNetwork: 'preview', circuitArtifactId: artifact,
        policyId: 'corvuszk-batch-demo', policyVersion: 1,
        issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(now),
        intentId, issuedAt: now, expiresAt: now + 1800,
      });
    } else {
      intent = makeIntent({
        owner: payer.address,
        destination: destination.address,
        offerSequence: item.offerSequence,
        condition: item.condition,
        cancelAfter: node.CancelAfter,
        artifact,
        amountDrops: item.amountDrops,
        intentId,
      });
    }
    const hash = k.settlementIntentHash(intent);
    registry.registerIntent(intent.intentId, hash);
    registry.bindContract(intent.intentId, contractAddress);
    const nullifier = crypto.randomBytes(32).toString('hex');
    backendEntries.push({
      artifact,
      contractAddress,
      ledger: {
        proven: true,
        preimageRevealed: true,
        revealedPreimage: Buffer.from(item.preimage).toString('hex'),
        credentialNullifier: nullifier,
        intentHash: hash,
      },
    });
    requests.push({ intent, contractAddress, contractTemplate: 'eligibility_v2' });
    item.preimage.fill(0);
  }

  const backend = simulatedBackend(backendEntries);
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

  log('batch status', `${released.status} ${released.reason}`);
  log('outer Batch hash', released.batchHash);
  log('outer Batch result', released.batchResult);
  log('outer Batch fee drops', released.feeDrops);
  if (released.batchHash) log('outer explorer', k.explorerTx(released.batchHash));
  for (const outcome of released.outcomes) {
    console.log('--- inner ---');
    log('intentId', outcome.intentId);
    log('inner EscrowFinish hash', outcome.innerHash);
    log('inner status', outcome.status);
    log('inner TransactionResult', outcome.transactionResult);
    log('inner validated', outcome.validated);
    log('ParentBatchID', outcome.parentBatchId);
    if (outcome.innerHash) log('inner explorer', k.explorerTx(outcome.innerHash));
  }

  await client.disconnect();
  if (released.status !== 'settled') {
    throw new Error(`batch release ${released.status}: ${released.reason}`);
  }
}

if (!live) {
  console.log('Opt-in live demo. Re-run with --live (or npm run example:batch-release).');
  console.log('Uses XRPL testnet faucet wallets only. Midnight eligibility is simulated.');
  process.exit(0);
}

await runLive();
