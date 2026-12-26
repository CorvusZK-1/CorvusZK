/**
 * Offline TokenEscrow demo: IOU / stablecoin amount, issuer flag preflight,
 * IntentV3 binding, and Midnight eligibility_v3 proof verification.
 *
 *   npm run build && npm run example:token-escrow
 *   node examples/token-escrow-demo.mjs
 *
 * Optional live XRPL testnet guidance (does not submit unless the issuer flag is set):
 *   node examples/token-escrow-demo.mjs --live
 *
 * Unaudited. Test networks only. mainnet-not-supported stays on. Not for real value.
 * RLUSD and every other IOU issuer must set asfAllowTrustLineLocking themselves.
 */
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';

const live = process.argv.includes('--live');

function log(label, value) {
  console.log(label + ':', value ?? '');
}

function mockIssuerClient({ locking }) {
  const flags = locking ? k.LSF_ALLOW_TRUST_LINE_LOCKING : 0;
  return {
    request: async (r) => {
      if (r.command === 'account_info') {
        return { result: { account_data: { Account: r.account, Flags: flags }, account_flags: { allowTrustLineLocking: locking } } };
      }
      throw new Error('unexpected ' + r.command);
    },
  };
}

async function offline() {
  const issuer = xrpl.Wallet.generate();
  const payer = xrpl.Wallet.generate();
  const destination = xrpl.Wallet.generate();
  const iou = k.normalizeEscrowAmount({
    asset: 'IOU', currency: 'RLUSD', issuer: issuer.address, value: '25.5',
  });
  log('Typed IOU amount', JSON.stringify(iou));
  log('XRPL Amount', JSON.stringify(k.toXrplAmount(iou)));

  const denied = await k.checkIssuerTokenEscrowSupport(mockIssuerClient({ locking: false }), issuer.address);
  log('Issuer without lsfAllowTrustLineLocking', denied.reason);
  const allowed = await k.checkIssuerTokenEscrowSupport(mockIssuerClient({ locking: true }), issuer.address);
  log('Issuer with lsfAllowTrustLineLocking', allowed.supported ? 'supported' : allowed.reason);

  const opened = k.createCryptoCondition();
  const nowSec = Math.floor(Date.now() / 1000);
  const intent = k.normalizeIntentV3({
    protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
    owner: payer.address, offerSequence: 17, destination: destination.address, destinationTag: null,
    amount: iou, condition: opened.condition, finishAfter: null,
    cancelAfter: nowSec - 946684800 + 3600,
    midnightNetwork: 'preview', circuitArtifactId: '00'.repeat(32),
    policyId: 'corvuszk-token-escrow-demo', policyVersion: 1,
    issuerX: '1', issuerY: '2', credentialType: 'kyc-pass', asOf: String(nowSec),
    intentId: 'demo-' + crypto.randomUUID(), issuedAt: nowSec, expiresAt: nowSec + 1800,
  });
  const hash = k.intentHashV3(intent);
  log('IntentV3 hash (commits to asset + amount)', hash);
  const mutated = k.intentHashV3({ ...intent, amount: { ...iou, value: '25.6' } });
  log('Hash after changing IOU value', mutated);
  if (hash === mutated) throw new Error('intent hash did not bind the token amount');

  const mpt = k.normalizeEscrowAmount({
    asset: 'MPT', mpt_issuance_id: '00000004A407AF5856CCF3C42619DAA925813FC955C72983', value: '1000',
  });
  log('Typed MPT amount', JSON.stringify(mpt));

  let elig, bridge;
  try {
    elig = await import('../midnight/eligibility.mjs');
    bridge = await import('../midnight/sdk-bridge.mjs');
  } catch (err) {
    if (process.env.CORVUSZK_REQUIRE_MIDNIGHT) throw err;
    console.log('\nMidnight runtime not installed; skipped circuit verification.');
    console.log('Install with: (cd midnight && npm ci)');
    console.log(err.message);
    return;
  }

  const v3Issuer = elig.createIssuerV3();
  const holderSecret = new Uint8Array(crypto.randomBytes(32));
  const asOf = BigInt(nowSec);
  const credential = await elig.issueCredentialV3(v3Issuer, {
    holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n,
  });
  const sampled = elig.samplePreimage('payer');
  const boundIntent = k.normalizeIntentV3({
    ...intent,
    condition: sampled.publicTerms.condition,
    circuitArtifactId: bridge.circuitArtifactId('eligibility_v3'),
    issuerX: v3Issuer.publicKey.x.toString(16),
    issuerY: v3Issuer.publicKey.y.toString(16),
  });
  const intentHash = k.intentHashV3(boundIntent);
  const proved = await elig.runEligibility({
    contractVersion: 3, allowReveal: false, intentHash: Buffer.from(intentHash, 'hex'),
    issuer: v3Issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
    preimageCommit: sampled.publicTerms.preimageCommit,
    escrow: { owner: payer.address, offerSequence: 17, destination: destination.address },
    reveal: false,
  });
  log('Midnight prove', `proven=${proved.ledger.proven} allowReveal=${proved.ledger.allowReveal} preimageRevealed=${proved.ledger.preimageRevealed}`);
  if (proved.ledger.proven !== true) throw new Error('eligibility_v3 prove failed');
  if (proved.ledger.allowReveal !== false) throw new Error('expected threshold-only allowReveal false');
  try {
    await elig.runEligibility({
      contractVersion: 3, allowReveal: false, intentHash: Buffer.from(intentHash, 'hex'),
      issuer: v3Issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: sampled.publicTerms.preimageCommit,
      escrow: { owner: payer.address, offerSequence: 17, destination: destination.address },
      reveal: true, releasePreimage: sampled.holder.preimage,
    });
    throw new Error('reveal should have been refused');
  } catch (err) {
    if (!/reveal disabled/.test(err.message)) throw err;
    log('Midnight reveal', 'refused (allowReveal false)');
  }

  const denial = k.thresholdOnlyDenial('eligibility_v3', proved.ledger);
  log('requireThresholdOnly check', denial ?? 'ok');
  holderSecret.fill(0);
  sampled.holder.preimage.fill(0);

  console.log('\nOffline TokenEscrow + Midnight verification finished.');
  console.log('This is a trusted-party / threshold trust model. XRPL still checks only the SHA-256 preimage.');
  console.log('Unaudited. Testnet only. Not for real value.');
}

function liveGuidance() {
  console.log('Live XRPL testnet TokenEscrow (--live) is guidance only in this demo.');
  console.log('Requirements before a live IOU EscrowCreate:');
  console.log('  1. TokenEscrow amendment enabled (XRPL testnet / mainnet as of Feb 2026).');
  console.log('  2. The IOU issuer (including any RLUSD issuer you use) has submitted');
  console.log('     AccountSet with SetFlag asfAllowTrustLineLocking (17).');
  console.log('  3. Confirm with checkIssuerTokenEscrowSupport(client, issuer) — look for');
  console.log('     lsfAllowTrustLineLocking (0x40000000) on account_info.');
  console.log('  4. Payer and destination hold the trust line; payer has a positive balance.');
  console.log('  5. For MPT: issuance Flags include lsfMPTCanEscrow (tfMPTCanEscrow at create).');
  console.log('  6. Then createEscrow(client, payer, { destination, amount: { asset:"IOU", ... }, condition }).');
  console.log('This repository still refuses mainnet release (mainnet-not-supported).');
  console.log('Connect with XRPL_TESTNET_WSS after those flags exist; this demo does not fund wallets.');
}

if (live) liveGuidance();
else await offline();
