// Threshold preimage release: independent verifiers, quorum, condition check, replay.
// Midnight and XRPL are local fakes. No network. Never prints preimage or share bytes.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';

let elig, bridge;
try {
  elig = await import('../midnight/eligibility.mjs');
  bridge = await import('../midnight/sdk-bridge.mjs');
} catch (err) {
  if (process.env.CORVUSZK_REQUIRE_MIDNIGHT) throw err;
  test('threshold release suite', { skip: `midnight runtime missing (${err.message})` }, () => {});
}

const RIPPLE_EPOCH = 946684800;
const nowSec = () => Math.floor(Date.now() / 1000);

function fakeXrpl(intent, over = {}) {
  const sent = [];
  const node = {
    LedgerEntryType: 'Escrow',
    Account: intent.owner,
    Destination: intent.destination,
    Amount: intent.amountDrops,
    Condition: intent.condition,
    CancelAfter: intent.cancelAfter,
    ...(over.node ?? {}),
  };
  return {
    sent,
    request: async (r) => {
      if (r.command === 'server_info') return { result: { info: { network_id: over.networkId ?? 1 } } };
      if (r.command === 'ledger_entry') {
        if (over.notFound) {
          const e = new Error('entryNotFound');
          e.data = { error: 'entryNotFound' };
          throw e;
        }
        return { result: { node, validated: true } };
      }
      throw new Error('unexpected ' + r.command);
    },
    submitAndWait: async (tx) => {
      sent.push({ TransactionType: tx.TransactionType, OfferSequence: tx.OfferSequence, Condition: tx.Condition });
      if (over.rejectFulfillment) {
        return { result: { hash: 'E'.repeat(64), validated: true, meta: { TransactionResult: 'tecCRYPTOCONDITION_ERROR' } } };
      }
      if (!k.validateFulfillment(tx.Fulfillment, intent.condition)) {
        return { result: { hash: 'E'.repeat(64), validated: true, meta: { TransactionResult: 'tecCRYPTOCONDITION_ERROR' } } };
      }
      return { result: { hash: 'F'.repeat(64), validated: true, meta: { TransactionResult: 'tesSUCCESS' } } };
    },
  };
}

if (elig) {
  const issuer = elig.createMockIssuer();
  const asOf = BigInt(nowSec());
  const OWNER = xrpl.encodeAccountID(Buffer.alloc(20, 0x11));
  const DEST = xrpl.encodeAccountID(Buffer.alloc(20, 0x22));

  async function setup(over = {}) {
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const credential = elig.issueMockCredential(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n });
    const preimage = over.preimage ?? new Uint8Array(crypto.randomBytes(32));
    const opened = k.preimageSha256(preimage);
    const seq = over.offerSequence ?? 17;
    const intent = {
      protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: seq, destination: DEST, destinationTag: null,
      asset: 'XRP', amountDrops: '25000000', condition: opened.condition,
      finishAfter: null, cancelAfter: nowSec() - RIPPLE_EPOCH + 86400,
      midnightNetwork: 'preprod', circuitArtifactId: bridge.circuitArtifactId('eligibility_v2'),
      policyId: 'corvuszk-threshold-test', policyVersion: 1,
      issuerX: issuer.publicKey.x.toString(16), issuerY: issuer.publicKey.y.toString(16),
      credentialType: 'kyc-pass', asOf: asOf.toString(),
      intentId: over.intentId ?? 'intent-' + crypto.randomUUID(), issuedAt: nowSec(), expiresAt: nowSec() + 3600,
      ...(over.intent ?? {}),
    };
    const run = await elig.runEligibility({
      contractVersion: 2, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
      issuer, credential, holderSecret, asOf,
      preimageCommit: elig.preimageCommit ? elig.preimageCommit(preimage) : undefined,
      escrow: { owner: OWNER, offerSequence: seq, destination: DEST },
      reveal: over.reveal !== false,
      releasePreimage: over.reveal === false ? undefined : preimage,
    });
    const contractAddress = crypto.randomBytes(32).toString('hex');
    return { holderSecret, credential, intent, run, contractAddress, preimage, opened };
  }

  function backendFor(run, over = {}) {
    return new k.MidnightBackend({
      blockfrostProjectId: 'nightpreprod-test-placeholder', mode: 'preprod',
      bridge: {
        proveLocal: async () => { throw new Error('unused'); },
        circuitArtifactId: bridge.circuitArtifactId,
        readContractEvidence: over.read ?? (async () => ({ found: true, ledger: bridge.plainLedger(run.rawLedger), artifactMatch: true })),
      },
    });
  }

  function makeVerifiers(shares, intent, threshold, over = {}) {
    return shares.map((share, i) => {
      if (over.offline?.includes(i)) {
        return { id: `offline-${i}`, releaseShare: async () => { throw new Error('offline'); } };
      }
      if (over.corrupt?.includes(i)) {
        const bad = { x: share.x, y: Uint8Array.from(share.y) };
        bad.y[0] ^= 0xa5;
        return new k.ThresholdVerifier({
          id: `corrupt-${i}`, share: bad, threshold, totalShares: shares.length,
          intentId: intent.intentId, condition: intent.condition,
        });
      }
      return new k.ThresholdVerifier({
        share, threshold, totalShares: shares.length,
        intentId: intent.intentId, condition: intent.condition,
      });
    });
  }

  async function release(s, over = {}) {
    const registry = over.registry ?? new k.MemoryPolicyRegistry();
    if (!over.skipRegister) {
      registry.registerIntent(s.intent.intentId, k.intentHashV2(s.intent));
      registry.bindContract(s.intent.intentId, over.boundAddress ?? s.contractAddress);
    }
    const client = over.client ?? fakeXrpl(s.intent, over.xrpl);
    const shares = over.shares ?? k.splitPreimage(s.preimage, { threshold: over.threshold ?? 2, shares: over.n ?? 3 });
    const verifiers = over.verifiers ?? makeVerifiers(shares, s.intent, over.threshold ?? 2, over);
    const r = await k.releaseThreshold({
      client, submitter: { address: DEST }, backend: over.backend ?? backendFor(s.run, over.midnight),
      registry, intent: over.intent ?? s.intent, contractAddress: s.contractAddress,
      trustMode: over.trustMode ?? 'trusted-policy-party', verifiers, threshold: over.threshold ?? 2,
    });
    return { r, client, registry, shares, verifiers };
  }

  test('threshold 2-of-3: all three honest verifiers settle the escrow', async () => {
    const s = await setup();
    const { r, client, registry } = await release(s);
    assert.equal(r.status, 'settled', r.reason);
    assert.equal(client.sent.length, 1);
    assert.equal(client.sent[0].TransactionType, 'EscrowFinish');
    assert.equal(registry.get(s.intent.intentId).state, 'settled');
    const again = await k.releaseThreshold({
      client, submitter: { address: DEST }, backend: backendFor(s.run), registry, intent: s.intent,
      contractAddress: s.contractAddress, trustMode: 'trusted-policy-party',
      verifiers: [], threshold: 2,
    });
    assert.equal(again.status, 'already-settled');
    assert.equal(client.sent.length, 1);
  });

  test('threshold 2-of-3: succeeds when one verifier is offline', async () => {
    const s = await setup();
    const { r, client } = await release(s, { offline: [2] });
    assert.equal(r.status, 'settled', r.reason);
    assert.equal(r.sharesCollected, 2);
    assert.equal(client.sent.length, 1);
  });

  test('threshold 2-of-3: refuses with only one verifier (quorum-not-met)', async () => {
    const s = await setup();
    const { r, client } = await release(s, { offline: [1, 2] });
    assert.equal(r.status, 'refused');
    assert.equal(r.reason, 'quorum-not-met');
    assert.equal(client.sent.length, 0);
  });

  test('threshold 3-of-5: succeeds with three honest verifiers when two are offline', async () => {
    const s = await setup();
    const { r, client } = await release(s, { threshold: 3, n: 5, offline: [3, 4] });
    assert.equal(r.status, 'settled', r.reason);
    assert.equal(r.sharesCollected, 3);
    assert.equal(client.sent.length, 1);
  });

  test('threshold: a corrupted share is caught by the condition check and never submitted', async () => {
    const s = await setup();
    const shares = k.splitPreimage(s.preimage, { threshold: 2, shares: 3 });
    const { r, client } = await release(s, { shares, corrupt: [0], offline: [2] });
    assert.equal(r.status, 'refused');
    assert.match(r.reason, /condition-mismatch|reconstruct-failed/);
    assert.equal(client.sent.length, 0);
  });

  test('threshold: extra honest shares recover when one collected share is corrupted', async () => {
    const s = await setup();
    const shares = k.splitPreimage(s.preimage, { threshold: 2, shares: 3 });
    const { r, client } = await release(s, { shares, corrupt: [0] });
    assert.equal(r.status, 'settled', r.reason);
    assert.equal(client.sent.length, 1);
  });

  test('threshold: invalid Midnight proof causes honest verifiers to refuse; nothing is submitted', async () => {
    const s = await setup({ reveal: false });
    const { r, client } = await release(s);
    assert.notEqual(r.status, 'settled');
    assert.match(r.reason, /midnight:|pending|predicate-not-proven/);
    assert.equal(client.sent.length, 0);
  });

  test('threshold: mainnet intent is refused with mainnet-not-supported', async () => {
    const s = await setup();
    const { r, client } = await release(s, { intent: { ...s.intent, environment: 'mainnet' } });
    assert.equal(r.status, 'refused');
    assert.match(r.reason, /mainnet-not-supported/);
    assert.equal(client.sent.length, 0);
    const s2 = await setup();
    const r2 = await release(s2, { intent: { ...s2.intent, midnightNetwork: 'mainnet' } });
    assert.match(r2.r.reason, /mainnet-not-supported/);
    assert.equal(r2.client.sent.length, 0);
  });

  test('threshold: replay / double-claim is refused', async () => {
    const registry = new k.MemoryPolicyRegistry();
    const first = await setup();
    assert.equal((await release(first, { registry })).r.status, 'settled');
    const second = await setup({ offerSequence: 18 });
    // Same credential nullifier path: reuse holder secret by reconstructing a second deal with the first secret.
    const holderSecret = first.holderSecret;
    const credential = first.credential;
    const preimage = new Uint8Array(crypto.randomBytes(32));
    const opened = k.preimageSha256(preimage);
    const intent = {
      ...second.intent,
      condition: opened.condition,
      offerSequence: 18,
      intentId: 'intent-' + crypto.randomUUID(),
    };
    const run = await elig.runEligibility({
      contractVersion: 2, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
      issuer, credential, holderSecret, asOf,
      preimageCommit: elig.preimageCommit(preimage),
      escrow: { owner: OWNER, offerSequence: 18, destination: DEST },
      reveal: true, releasePreimage: preimage,
    });
    const contractAddress = crypto.randomBytes(32).toString('hex');
    registry.registerIntent(intent.intentId, k.intentHashV2(intent));
    registry.bindContract(intent.intentId, contractAddress);
    const client = fakeXrpl(intent);
    const shares = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
    const verifiers = makeVerifiers(shares, intent, 2);
    const r = await k.releaseThreshold({
      client, submitter: { address: DEST }, backend: backendFor(run), registry, intent,
      contractAddress, trustMode: 'trusted-policy-party', verifiers, threshold: 2,
    });
    assert.equal(r.status, 'refused');
    assert.match(r.reason, /credential-already-used|quorum-not-met/);
    assert.equal(client.sent.length, 0);
  });
}
