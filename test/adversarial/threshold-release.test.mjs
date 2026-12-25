// Adversarial threshold-release checks. Local fakes only. Never prints shares or preimages.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../../dist/index.js';

let elig, bridge;
try {
  elig = await import('../../midnight/eligibility.mjs');
  bridge = await import('../../midnight/sdk-bridge.mjs');
} catch (err) {
  if (process.env.CORVUSZK_REQUIRE_MIDNIGHT) throw err;
  test('threshold adversarial suite', { skip: `midnight runtime missing (${err.message})` }, () => {});
}

if (elig) {
  const issuer = elig.createMockIssuer();
  const nowSec = () => Math.floor(Date.now() / 1000);
  const asOf = BigInt(nowSec());
  const OWNER = xrpl.encodeAccountID(Buffer.alloc(20, 0x11));
  const DEST = xrpl.encodeAccountID(Buffer.alloc(20, 0x22));
  const RIPPLE_EPOCH = 946684800;

  async function deal() {
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const credential = elig.issueMockCredential(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n });
    const preimage = new Uint8Array(crypto.randomBytes(32));
    const opened = k.preimageSha256(preimage);
    const intent = {
      protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: 17, destination: DEST, destinationTag: null,
      asset: 'XRP', amountDrops: '25000000', condition: opened.condition,
      finishAfter: null, cancelAfter: nowSec() - RIPPLE_EPOCH + 86400,
      midnightNetwork: 'preprod', circuitArtifactId: bridge.circuitArtifactId('eligibility_v2'),
      policyId: 'corvuszk-threshold-adv', policyVersion: 1,
      issuerX: issuer.publicKey.x.toString(16), issuerY: issuer.publicKey.y.toString(16),
      credentialType: 'kyc-pass', asOf: asOf.toString(),
      intentId: 'intent-' + crypto.randomUUID(), issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    };
    const run = await elig.runEligibility({
      contractVersion: 2, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
      issuer, credential, holderSecret, asOf, preimageCommit: elig.preimageCommit(preimage),
      escrow: { owner: OWNER, offerSequence: 17, destination: DEST },
      reveal: true, releasePreimage: preimage,
    });
    return { intent, run, preimage, contractAddress: crypto.randomBytes(32).toString('hex') };
  }

  function backend(run, over = {}) {
    return new k.MidnightBackend({
      blockfrostProjectId: 'nightpreprod-test-placeholder', mode: 'preprod',
      bridge: {
        proveLocal: async () => { throw new Error('unused'); },
        circuitArtifactId: bridge.circuitArtifactId,
        readContractEvidence: over.read ?? (async () => ({ found: true, ledger: bridge.plainLedger(run.rawLedger), artifactMatch: true })),
      },
    });
  }

  function client(intent) {
    const sent = [];
    return {
      sent,
      request: async (r) => {
        if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
        if (r.command === 'ledger_entry') {
          return { result: { validated: true, node: { Account: intent.owner, Destination: intent.destination, Amount: intent.amountDrops, Condition: intent.condition, CancelAfter: intent.cancelAfter } } };
        }
        throw new Error('unexpected');
      },
      submitAndWait: async (tx) => {
        sent.push(tx.TransactionType);
        return { result: { hash: 'A'.repeat(64), validated: true, meta: { TransactionResult: 'tesSUCCESS' } } };
      },
    };
  }

  test('adversarial: honest verifier refuses to release a share when Midnight evidence is rejected', async () => {
    const d = await deal();
    const registry = new k.MemoryPolicyRegistry();
    registry.registerIntent(d.intent.intentId, k.intentHashV2(d.intent));
    registry.bindContract(d.intent.intentId, d.contractAddress);
    const shares = k.splitPreimage(d.preimage, { threshold: 2, shares: 3 });
    const v = new k.ThresholdVerifier({
      share: shares[0], threshold: 2, totalShares: 3, intentId: d.intent.intentId, condition: d.intent.condition,
    });
    const released = await v.releaseShare({
      client: client(d.intent),
      backend: backend(d.run, { read: async () => ({ found: true, ledger: { proven: false }, artifactMatch: true }) }),
      registry, intent: d.intent, contractAddress: d.contractAddress, trustMode: 'trusted-policy-party',
    });
    assert.equal(released.ok, false);
    assert.match(released.reason, /midnight:/);
    k.zeroizeShares(shares);
    v.wipe();
  });

  test('adversarial: coordinator never submits when reconstructed bytes miss the condition', async () => {
    const d = await deal();
    const registry = new k.MemoryPolicyRegistry();
    registry.registerIntent(d.intent.intentId, k.intentHashV2(d.intent));
    registry.bindContract(d.intent.intentId, d.contractAddress);
    const other = k.splitPreimage(crypto.randomBytes(32), { threshold: 2, shares: 3 });
    const verifiers = other.map((share) => new k.ThresholdVerifier({
      share, threshold: 2, totalShares: 3, intentId: d.intent.intentId, condition: d.intent.condition,
    }));
    const c = client(d.intent);
    const r = await k.releaseThreshold({
      client: c, submitter: { address: DEST }, backend: backend(d.run), registry, intent: d.intent,
      contractAddress: d.contractAddress, trustMode: 'trusted-policy-party', verifiers, threshold: 2,
    });
    assert.equal(r.status, 'refused');
    assert.equal(r.reason, 'condition-mismatch');
    assert.equal(c.sent.length, 0);
    for (const v of verifiers) v.wipe();
    k.zeroizeShares(other);
  });
}
