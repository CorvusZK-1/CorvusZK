/**
 * Threshold preimage release demo.
 *
 * Default (offline): in-memory XRPL + simulated Midnight verification. No network.
 *   node examples/threshold-release-demo.mjs
 *   npm run example:threshold
 *
 * Live XRPL testnet (public faucet; Midnight verification is still local/simulated):
 *   node examples/threshold-release-demo.mjs --live
 *
 * Prints tx hashes and explorer links only. Never prints a preimage, fulfillment, or share bytes.
 * The Midnight run proves eligibility and does not call reveal, so the preimage stays off the
 * public ledger. k-of-n threshold trust model. Unaudited. Testnet only. mainnet-not-supported stays on.
 */
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';
import * as elig from '../midnight/eligibility.mjs';
import * as bridge from '../midnight/sdk-bridge.mjs';

const live = process.argv.includes('--live');
const TEMPLATE = 'eligibility_v2';

function log(label, value) {
  console.log(label + ':', value ?? '');
}

function fakeLedger() {
  const accounts = new Map();
  const escrows = new Map();
  const acct = (a) => {
    if (!accounts.has(a)) accounts.set(a, { seq: 1 });
    return accounts.get(a);
  };
  const done = (tx, code) => {
    const hash = crypto.createHash('sha256').update(JSON.stringify({ t: tx.TransactionType, seq: tx.Sequence, n: escrows.size })).digest('hex').toUpperCase();
    return { result: { hash, validated: true, tx_json: tx, meta: { TransactionResult: code } } };
  };
  return {
    request: async (r) => {
      if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
      if (r.command === 'ledger_entry') {
        const node = escrows.get(`${r.escrow.owner}:${r.escrow.seq}`);
        if (!node) {
          const e = new Error('entryNotFound');
          e.data = { error: 'entryNotFound' };
          throw e;
        }
        return { result: { node: { ...node }, validated: true } };
      }
      throw new Error('unexpected ' + r.command);
    },
    submitAndWait: async (tx, { wallet }) => {
      if (wallet?.address !== tx.Account) throw new Error('wallet mismatch');
      const a = acct(tx.Account);
      tx = { ...tx, Sequence: a.seq };
      a.seq += 1;
      if (tx.TransactionType === 'EscrowCreate') {
        escrows.set(`${tx.Account}:${tx.Sequence}`, {
          Account: tx.Account, Destination: tx.Destination, Amount: String(tx.Amount),
          Condition: tx.Condition, CancelAfter: tx.CancelAfter,
        });
        return done(tx, 'tesSUCCESS');
      }
      if (tx.TransactionType === 'EscrowFinish') {
        const key = `${tx.Owner}:${tx.OfferSequence}`;
        const node = escrows.get(key);
        if (!node) return done(tx, 'tecNO_TARGET');
        if (!k.validateFulfillment(tx.Fulfillment, node.Condition)) return done(tx, 'tecCRYPTOCONDITION_ERROR');
        escrows.delete(key);
        return done(tx, 'tesSUCCESS');
      }
      return done(tx, 'temUNKNOWN');
    },
  };
}

async function runDemo(client) {
  const threshold = 2;
  const n = 3;
  const dealerPreimage = new Uint8Array(crypto.randomBytes(32));
  const opened = k.preimageSha256(dealerPreimage);
  const shares = k.splitPreimage(dealerPreimage, { threshold, shares: n });

  const issuer = elig.createMockIssuer();
  const holderSecret = new Uint8Array(crypto.randomBytes(32));
  const asOf = BigInt(Math.floor(Date.now() / 1000));
  const credential = elig.issueMockCredential(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n });

  let payer;
  let destination;
  let submitter;
  let created;

  if (live) {
    const fw = () => client.fundWallet(null, { faucetHost: 'faucet.altnet.rippletest.net' });
    ({ wallet: payer } = await fw());
    ({ wallet: destination } = await fw());
    ({ wallet: submitter } = await fw());
    created = await k.createEscrow(client, payer, {
      destination: destination.address, amountXrp: '12', condition: opened.condition, cancelAfterSec: 3600,
    });
    if (created.result !== 'tesSUCCESS') throw new Error('EscrowCreate failed: ' + created.result);
    log('EscrowCreate', created.hash);
    log('Explorer', k.explorerTx(created.hash));
  } else {
    payer = xrpl.Wallet.generate();
    destination = xrpl.Wallet.generate();
    submitter = xrpl.Wallet.generate();
    created = await k.createEscrow(client, payer, {
      destination: destination.address, amountXrp: '12', condition: opened.condition, cancelAfterSec: 3600,
    });
    log('EscrowCreate (simulated)', created.hash);
  }

  const node = (await client.request({
    command: 'ledger_entry',
    escrow: { owner: payer.address, seq: created.offerSequence },
    ledger_index: 'validated',
  })).result.node;

  const nowSec = Math.floor(Date.now() / 1000);
  const artifact = bridge.circuitArtifactId(TEMPLATE);
  const intent = {
    protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
    owner: payer.address, offerSequence: created.offerSequence, destination: destination.address, destinationTag: null,
    asset: 'XRP', amountDrops: String(node.Amount), condition: opened.condition,
    finishAfter: null, cancelAfter: node.CancelAfter,
    midnightNetwork: 'preprod', circuitArtifactId: artifact,
    policyId: 'corvuszk-threshold-demo', policyVersion: 1,
    issuerX: issuer.publicKey.x.toString(16), issuerY: issuer.publicKey.y.toString(16),
    credentialType: 'kyc-pass', asOf: asOf.toString(),
    intentId: 'demo-' + crypto.randomUUID(), issuedAt: nowSec, expiresAt: nowSec + 1800,
  };

  const run = await elig.runEligibility({
    contractVersion: 2, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
    issuer, credential, holderSecret, asOf, preimageCommit: elig.preimageCommit(dealerPreimage),
    escrow: { owner: payer.address, offerSequence: created.offerSequence, destination: destination.address },
    reveal: false,
  });
  dealerPreimage.fill(0);
  holderSecret.fill(0);

  const midnightLedger = bridge.plainLedger(run.rawLedger);
  if (midnightLedger.preimageRevealed === true) {
    throw new Error('demo refused: preimage was revealed on the Midnight ledger');
  }
  log('Midnight', 'prove only; preimage not revealed');

  const contractAddress = crypto.randomBytes(32).toString('hex');
  const registry = new k.MemoryPolicyRegistry();
  registry.registerIntent(intent.intentId, k.intentHashV2(intent));
  registry.bindContract(intent.intentId, contractAddress);

  const backend = new k.MidnightBackend({
    blockfrostProjectId: 'nightpreprod-test-placeholder',
    mode: 'preprod',
    bridge: {
      proveLocal: async () => { throw new Error('unused'); },
      circuitArtifactId: async () => artifact,
      readContractEvidence: async () => ({ found: true, ledger: midnightLedger, artifactMatch: true }),
    },
  });

  const verifiers = shares.map((share, i) => new k.ThresholdVerifier({
    id: `verifier-${i + 1}`,
    share, threshold, totalShares: n,
    intentId: intent.intentId, condition: intent.condition,
  }));
  k.zeroizeShares(shares);

  const online = [
    verifiers[0],
    verifiers[1],
    { id: 'verifier-3-offline', releaseShare: async () => { throw new Error('offline'); } },
  ];
  log('Verifiers', '3 created; verifier 3 held offline; quorum is 2');

  const released = await new k.ThresholdReleaseCoordinator().release({
    client, submitter, backend, registry, intent, contractAddress,
    trustMode: 'trusted-policy-party', verifiers: online, threshold,
    contractTemplate: TEMPLATE,
  });

  log('Release status', released.status);
  log('Release reason', released.reason);
  if (released.txHash) {
    log('EscrowFinish', released.txHash);
    if (live) log('Explorer', k.explorerTx(released.txHash));
  }
  log('Shares collected', String(released.sharesCollected ?? 0));

  for (const v of verifiers) v.wipe();

  if (released.status !== 'settled') {
    throw new Error('threshold demo did not settle: ' + released.reason);
  }
  console.log('\nSettled with 2-of-3 shares while one verifier was offline.');
  console.log('This remains a k-of-n threshold trust model. XRPL still checks only the SHA-256 preimage.');
}

async function main() {
  console.log('CorvusZK threshold preimage release demo');
  console.log(live
    ? 'Mode: live XRPL testnet (Midnight verification is simulated locally)'
    : 'Mode: offline simulated XRPL + simulated Midnight verification');
  console.log('Trust model: 2-of-3 threshold. Unaudited. Not for real value. Mainnet refused.\n');

  if (live) {
    const client = new xrpl.Client(k.XRPL_TESTNET_WSS);
    await client.connect();
    try {
      await runDemo(client);
    } finally {
      await client.disconnect();
    }
    return;
  }
  await runDemo(fakeLedger());
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
