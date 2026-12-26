// XLS-85 TokenEscrow amounts, IntentV3 binding, issuer flag preflight, and
// eligibility_v3 allowReveal / requireThresholdOnly. Offline. No network.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as xrpl from 'xrpl';
import * as k from '../dist/index.js';

const v2 = JSON.parse(fs.readFileSync(new URL('./vectors/intent-v2.json', import.meta.url)));
const v3 = JSON.parse(fs.readFileSync(new URL('./vectors/intent-v3.json', import.meta.url)));
const OWNER = xrpl.encodeAccountID(Buffer.alloc(20, 0x11));
const DEST = xrpl.encodeAccountID(Buffer.alloc(20, 0x22));
const ISSUER = xrpl.encodeAccountID(Buffer.alloc(20, 0x44));
const RIPPLE_EPOCH = 946684800;
const nowSec = () => Math.floor(Date.now() / 1000);

test('IntentV2 XRP hashes stay unchanged', () => {
  for (const v of v2.vectors) {
    assert.equal(k.intentHashV2(v.intent), v.intentHash, v.name);
    assert.equal(k.settlementIntentHash(v.intent), v.intentHash, v.name);
  }
});

test('IntentV3: canonical encoding matches the committed test vectors', () => {
  for (const v of v3.vectors) {
    assert.equal(k.intentHashV3(v.intent), v.intentHash, v.name);
    assert.equal(k.encodeIntentV3(v.intent).toString('hex'), v.encodingHex, v.name);
    assert.equal(k.settlementIntentHash(v.intent), v.intentHash, v.name);
  }
});

test('EscrowAmount: XRP, IOU and MPT normalize; malformed amounts are rejected', () => {
  assert.deepEqual(k.normalizeEscrowAmount({ asset: 'XRP', drops: '25000000' }), { asset: 'XRP', drops: '25000000' });
  const iou = k.normalizeEscrowAmount({ asset: 'IOU', currency: 'RLUSD', issuer: ISSUER, value: '100.5' });
  assert.equal(iou.asset, 'IOU');
  assert.equal(iou.currency, '524C555344000000000000000000000000000000');
  assert.equal(iou.value, '100.5');
  const mpt = k.normalizeEscrowAmount({
    asset: 'MPT', mpt_issuance_id: '00000004a407af5856ccf3c42619daa925813fc955c72983', value: '1000',
  });
  assert.equal(mpt.mpt_issuance_id, '00000004A407AF5856CCF3C42619DAA925813FC955C72983');
  assert.equal(k.toXrplAmount({ asset: 'XRP', drops: '12' }), '12');
  assert.deepEqual(k.fromXrplAmount('12'), { asset: 'XRP', drops: '12' });
  assert.equal(k.escrowAmountsEqual('12', { asset: 'XRP', drops: '12' }), true);

  assert.equal(k.normalizeIouValue('25.0'), '25');
  assert.equal(k.normalizeIouValue('25.10'), '25.1');
  assert.equal(k.normalizeIouValue('0.500'), '0.5');
  assert.equal(k.normalizeEscrowAmount({ asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25.0' }).value, '25');
  assert.equal(k.normalizeEscrowAmount({ asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25.10' }).value, '25.1');
  assert.equal(k.escrowAmountsEqual(
    { currency: 'USD', issuer: ISSUER, value: '25.0' },
    { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25' },
  ), true);
  assert.equal(k.escrowAmountsEqual(
    { currency: 'USD', issuer: ISSUER, value: '25.10' },
    { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25.1' },
  ), true);

  assert.equal(k.normalizeCurrency('usd'), 'usd');
  assert.equal(k.normalizeCurrency('USD'), 'USD');
  assert.notEqual(k.normalizeCurrency('usd'), k.normalizeCurrency('USD'));
  assert.equal(k.normalizeCurrency('0000000000000000000000005553440000000000'), 'USD');
  assert.equal(k.normalizeCurrency('0000000000000000000000007573640000000000'), 'usd');
  assert.equal(
    k.canonicalEscrowAmount({ asset: 'IOU', currency: '0000000000000000000000005553440000000000', issuer: ISSUER, value: '1' }),
    k.canonicalEscrowAmount({ asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '1' }),
  );
  assert.notEqual(
    k.canonicalEscrowAmount({ asset: 'IOU', currency: 'usd', issuer: ISSUER, value: '1' }),
    k.canonicalEscrowAmount({ asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '1' }),
  );

  const bad = [
    { asset: 'XRP', drops: '0' },
    { asset: 'XRP', drops: '01' },
    { asset: 'IOU', currency: 'XRP', issuer: ISSUER, value: '1' },
    { asset: 'IOU', currency: 'xrp', issuer: ISSUER, value: '1' },
    { asset: 'IOU', currency: 'USD', issuer: 'not-an-address', value: '1' },
    { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '0' },
    { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '1e2' },
    { asset: 'MPT', mpt_issuance_id: 'abcd', value: '1' },
    { asset: 'MPT', mpt_issuance_id: '00'.repeat(24), value: '0' },
    { asset: 'BTC', drops: '1' },
    { asset: 'XRP', drops: '1', extra: true },
  ];
  for (const amount of bad) assert.throws(() => k.normalizeEscrowAmount(amount), /EscrowAmount/);
});

test('IntentV3: asset type and amount are committed; IntentV2 still rejects IOU', () => {
  const xrp = v3.vectors[0].intent;
  const iou = v3.vectors[1].intent;
  const mpt = v3.vectors[2].intent;
  assert.notEqual(k.intentHashV3(xrp), k.intentHashV3(iou));
  assert.notEqual(k.intentHashV3(iou), k.intentHashV3(mpt));
  assert.notEqual(
    k.intentHashV3({ ...iou, amount: { ...iou.amount, value: '100.6' } }),
    k.intentHashV3(iou),
  );
  assert.equal(
    k.intentHashV3({ ...iou, amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25.0' } }),
    k.intentHashV3({ ...iou, amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25' } }),
  );
  assert.notEqual(
    k.intentHashV3({ ...iou, amount: { asset: 'IOU', currency: 'usd', issuer: ISSUER, value: '25' } }),
    k.intentHashV3({ ...iou, amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25' } }),
  );
  assert.throws(() => k.intentHashV2({ ...v2.vectors[0].intent, asset: 'IOU' }));
  assert.throws(() => k.normalizeIntentV3({ ...iou, amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '-1' } }));
});

function issuerClient({ flags = 0, named = false, missing = false, fail = false } = {}) {
  return {
    request: async (r) => {
      if (fail) throw new Error('down');
      if (r.command === 'account_info') {
        if (missing) {
          const e = new Error('actNotFound');
          e.data = { error: 'actNotFound' };
          throw e;
        }
        return { result: { account_data: { Flags: flags }, account_flags: { allowTrustLineLocking: named } } };
      }
      if (r.command === 'ledger_entry') {
        return { result: { node: { Flags: flags, LedgerEntryType: 'MPTokenIssuance' } } };
      }
      throw new Error('unexpected ' + r.command);
    },
  };
}

test('checkIssuerTokenEscrowSupport: lsfAllowTrustLineLocking 0x40000000', async () => {
  assert.equal(k.LSF_ALLOW_TRUST_LINE_LOCKING, 0x40000000);
  assert.equal(k.ASF_ALLOW_TRUST_LINE_LOCKING, 17);
  const ok = await k.checkIssuerTokenEscrowSupport(issuerClient({ flags: 0x40000000 }), ISSUER);
  assert.equal(ok.supported, true);
  const named = await k.checkIssuerTokenEscrowSupport(issuerClient({ flags: 0, named: true }), ISSUER);
  assert.equal(named.supported, true);
  const denied = await k.checkIssuerTokenEscrowSupport(issuerClient({ flags: 0 }), ISSUER);
  assert.equal(denied.supported, false);
  assert.match(denied.reason, /lsfAllowTrustLineLocking/);
  assert.match(denied.reason, /RLUSD/);
  assert.match(denied.reason, /asfAllowTrustLineLocking/);
  const missing = await k.checkIssuerTokenEscrowSupport(issuerClient({ missing: true }), ISSUER);
  assert.equal(missing.supported, false);
  assert.match(missing.reason, /issuer-not-found/);
});

test('checkMptTokenEscrowSupport: lsfMPTCanEscrow', async () => {
  const id = '00000004A407AF5856CCF3C42619DAA925813FC955C72983';
  const ok = await k.checkMptTokenEscrowSupport(issuerClient({ flags: 0x00000008 }), id);
  assert.equal(ok.supported, true);
  const denied = await k.checkMptTokenEscrowSupport(issuerClient({ flags: 0 }), id);
  assert.equal(denied.supported, false);
  assert.match(denied.reason, /lsfMPTCanEscrow/);
});

test('createEscrow: amountXrp stays backwards compatible; IOU preflight refuses a locked-out issuer', async () => {
  const submitted = [];
  const client = {
    request: issuerClient({ flags: 0 }).request,
    submitAndWait: async (tx) => {
      submitted.push(tx);
      return { result: { hash: 'AB'.repeat(32), meta: { TransactionResult: 'tesSUCCESS' }, tx_json: { Sequence: 7 }, Sequence: 7 } };
    },
  };
  const payer = { address: OWNER };
  const cond = k.createCryptoCondition();
  const xrp = await k.createEscrow(client, payer, { destination: DEST, amountXrp: '20', condition: cond.condition, cancelAfterSec: 60 });
  assert.equal(xrp.result, 'tesSUCCESS');
  assert.equal(submitted[0].Amount, xrpl.xrpToDrops('20'));

  await assert.rejects(
    () => k.createEscrow(client, payer, {
      destination: DEST,
      amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '10' },
      condition: cond.condition,
    }),
    /lsfAllowTrustLineLocking/,
  );

  client.request = issuerClient({ flags: 0x40000000 }).request;
  const iou = await k.createEscrow(client, payer, {
    destination: DEST,
    amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '10' },
    condition: cond.condition,
  });
  assert.equal(iou.result, 'tesSUCCESS');
  assert.deepEqual(submitted[1].Amount, { currency: 'USD', issuer: ISSUER, value: '10' });
});

test('inspectXrplEscrow: IOU and MPT amounts must match the intent', async () => {
  const iouIntent = k.normalizeIntentV3({
    ...v3.vectors[1].intent,
    owner: OWNER,
    destination: DEST,
    amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25' },
    cancelAfter: nowSec() - RIPPLE_EPOCH + 3600,
    issuedAt: nowSec(),
    expiresAt: nowSec() + 1800,
  });
  const clientFor = (Amount) => ({
    request: async (r) => {
      if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
      if (r.command === 'ledger_entry') {
        return {
          result: {
            validated: true,
            node: {
              Account: iouIntent.owner, Destination: iouIntent.destination, Amount,
              Condition: iouIntent.condition, CancelAfter: iouIntent.cancelAfter,
            },
          },
        };
      }
      throw new Error('unexpected');
    },
  });
  assert.equal(await k.inspectXrplEscrow(clientFor({ currency: 'USD', issuer: ISSUER, value: '25' }), iouIntent, nowSec()), null);
  assert.equal(await k.inspectXrplEscrow(clientFor({ currency: 'USD', issuer: ISSUER, value: '25.0' }), iouIntent, nowSec()), null);
  assert.equal(await k.inspectXrplEscrow(clientFor({ currency: '0000000000000000000000005553440000000000', issuer: ISSUER, value: '25' }), iouIntent, nowSec()), null);
  const trailing = k.normalizeIntentV3({ ...iouIntent, amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25.10' } });
  assert.equal(trailing.amount.value, '25.1');
  assert.equal(await k.inspectXrplEscrow(clientFor({ currency: 'USD', issuer: ISSUER, value: '25.1' }), trailing, nowSec()), null);
  const mismatch = await k.inspectXrplEscrow(clientFor({ currency: 'USD', issuer: ISSUER, value: '26' }), iouIntent, nowSec());
  assert.equal(mismatch.status, 'refused');
  assert.equal(mismatch.reason, 'escrow-mismatch:Amount');
  const xrpOnIou = await k.inspectXrplEscrow(clientFor('25000000'), iouIntent, nowSec());
  assert.equal(xrpOnIou.reason, 'escrow-mismatch:Amount');

  const mptIntent = k.normalizeIntentV3({
    ...v3.vectors[2].intent,
    owner: OWNER,
    destination: DEST,
    cancelAfter: nowSec() - RIPPLE_EPOCH + 3600,
    issuedAt: nowSec(),
    expiresAt: nowSec() + 1800,
  });
  const mptClient = {
    request: async (r) => {
      if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
      return {
        result: {
          validated: true,
          node: {
            Account: mptIntent.owner, Destination: mptIntent.destination,
            Amount: { mpt_issuance_id: mptIntent.amount.mpt_issuance_id, value: mptIntent.amount.value },
            Condition: mptIntent.condition, CancelAfter: mptIntent.cancelAfter,
          },
        },
      };
    },
  };
  assert.equal(await k.inspectXrplEscrow(mptClient, mptIntent, nowSec()), null);
});

test('thresholdOnlyDenial: clear error codes', () => {
  assert.match(k.thresholdOnlyDenial('eligibility_v2', { allowReveal: false }), /eligibility_v3-required/);
  assert.match(k.thresholdOnlyDenial('eligibility_v3', { allowReveal: true }), /reveal-still-allowed/);
  assert.match(k.thresholdOnlyDenial('eligibility_v3', {}), /allowReveal-missing/);
  assert.match(k.thresholdOnlyDenial('eligibility_v3', { allowReveal: false, preimageRevealed: true }), /preimage-already-revealed/);
  assert.equal(k.thresholdOnlyDenial('eligibility_v3', { allowReveal: false, preimageRevealed: false }), null);
});

let elig, bridge;
try {
  elig = await import('../midnight/eligibility.mjs');
  bridge = await import('../midnight/sdk-bridge.mjs');
} catch (err) {
  if (process.env.CORVUSZK_REQUIRE_MIDNIGHT) throw err;
  test('token-escrow midnight suite', { skip: `midnight runtime missing (${err.message})` }, () => {});
}

if (elig) {
  test('eligibility_v3 deploy args append allowReveal (default true)', () => {
    const issuer = elig.createIssuerV3();
    const base = {
      issuer, credentialType: 'kyc-pass', asOf: 1n, preimageCommit: new Uint8Array(32).fill(1),
      escrow: { owner: OWNER, offerSequence: 1, destination: DEST },
      contractVersion: 3, intentHash: new Uint8Array(32).fill(9),
    };
    const open = elig.eligibilityDeployArgs(base);
    assert.equal(open.length, 10);
    assert.equal(open[9], true);
    const closed = elig.eligibilityDeployArgs({ ...base, allowReveal: false });
    assert.equal(closed[9], false);
  });

  test('eligibility_v3: allowReveal false refuses reveal(); prove still succeeds', async () => {
    const issuer = elig.createIssuerV3();
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const asOf = 1_700_000_000n;
    const credential = await elig.issueCredentialV3(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n * 30n });
    const sampled = elig.samplePreimage('payer');
    const escrow = { owner: OWNER, offerSequence: 17, destination: DEST };
    const proved = await elig.runEligibility({
      contractVersion: 3, allowReveal: false, intentHash: crypto.randomBytes(32),
      issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: sampled.publicTerms.preimageCommit, escrow, reveal: false,
    });
    assert.equal(proved.ledger.proven, true);
    assert.equal(proved.ledger.allowReveal, false);
    assert.equal(proved.ledger.preimageRevealed, false);
    await assert.rejects(
      () => elig.runEligibility({
        contractVersion: 3, allowReveal: false, intentHash: crypto.randomBytes(32),
        issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
        preimageCommit: sampled.publicTerms.preimageCommit, escrow,
        reveal: true, releasePreimage: sampled.holder.preimage,
      }),
      /reveal disabled/,
    );
  });

  test('eligibility_v3: allowReveal true still reveals after prove', async () => {
    const issuer = elig.createIssuerV3();
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const asOf = 1_700_000_000n;
    const credential = await elig.issueCredentialV3(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n * 30n });
    const sampled = elig.samplePreimage('payer');
    const revealed = await elig.runEligibility({
      contractVersion: 3, allowReveal: true, intentHash: crypto.randomBytes(32),
      issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: sampled.publicTerms.preimageCommit,
      escrow: { owner: OWNER, offerSequence: 17, destination: DEST },
      reveal: true, releasePreimage: sampled.holder.preimage,
    });
    assert.equal(revealed.ledger.allowReveal, true);
    assert.equal(revealed.ledger.preimageRevealed, true);
  });

  test('threshold requireThresholdOnly: refuses reveal-allowed and missing allowReveal; accepts allowReveal false', async () => {
    const issuer = elig.createIssuerV3();
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const asOf = BigInt(nowSec());
    const credential = await elig.issueCredentialV3(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n });
    const preimage = new Uint8Array(crypto.randomBytes(32));
    const opened = k.preimageSha256(preimage);
    const intent = {
      protocolVersion: 2, domain: 'corvuszk:intent:v2', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: 17, destination: DEST, destinationTag: null,
      asset: 'XRP', amountDrops: '25000000', condition: opened.condition,
      finishAfter: null, cancelAfter: nowSec() - RIPPLE_EPOCH + 86400,
      midnightNetwork: 'preprod', circuitArtifactId: bridge.circuitArtifactId('eligibility_v3'),
      policyId: 'corvuszk-threshold-only', policyVersion: 1,
      issuerX: issuer.publicKey.x.toString(16), issuerY: issuer.publicKey.y.toString(16),
      credentialType: 'kyc-pass', asOf: asOf.toString(),
      intentId: 'intent-' + crypto.randomUUID(), issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    };
    const runClosed = await elig.runEligibility({
      contractVersion: 3, allowReveal: false, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
      issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: elig.preimageCommit(preimage),
      escrow: { owner: OWNER, offerSequence: 17, destination: DEST },
      reveal: false,
    });
    const runOpen = await elig.runEligibility({
      contractVersion: 3, allowReveal: true, intentHash: Buffer.from(k.intentHashV2(intent), 'hex'),
      issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: elig.preimageCommit(preimage),
      escrow: { owner: OWNER, offerSequence: 17, destination: DEST },
      reveal: false,
    });

    const registry = new k.MemoryPolicyRegistry();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    registry.registerIntent(intent.intentId, k.intentHashV2(intent));
    registry.bindContract(intent.intentId, contractAddress);

    const backendFor = (ledger) => new k.MidnightBackend({
      blockfrostProjectId: 'nightpreprod-test-placeholder', mode: 'preprod',
      bridge: {
        proveLocal: async () => { throw new Error('unused'); },
        circuitArtifactId: bridge.circuitArtifactId,
        readContractEvidence: async () => ({ found: true, ledger, artifactMatch: true }),
      },
    });
    const client = {
      request: async (r) => {
        if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
        return { result: { validated: true, node: { Account: intent.owner, Destination: intent.destination, Amount: intent.amountDrops, Condition: intent.condition, CancelAfter: intent.cancelAfter } } };
      },
      submitAndWait: async () => ({ result: { hash: 'F'.repeat(64), validated: true, meta: { TransactionResult: 'tesSUCCESS' } } }),
    };

    const closedLedger = bridge.plainLedger(runClosed.rawLedger);
    const openLedger = bridge.plainLedger(runOpen.rawLedger);
    const missingLedger = { ...closedLedger };
    delete missingLedger.allowReveal;

    const refusedOpen = await k.inspectStrictReleasePolicy({
      backend: backendFor(openLedger), registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3',
      requirePreimageRevealed: false, requireThresholdOnly: true,
    });
    assert.equal(refusedOpen.ok, false);
    assert.match(refusedOpen.result.reason, /reveal-still-allowed|public-param-mismatch:allowReveal/);

    const refusedMissing = await k.inspectStrictReleasePolicy({
      backend: backendFor(missingLedger), registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3',
      requirePreimageRevealed: false, requireThresholdOnly: true,
    });
    assert.equal(refusedMissing.ok, false);
    assert.match(refusedMissing.result.reason, /allowReveal-missing|public-param-mismatch:allowReveal/);

    const ok = await k.inspectStrictReleasePolicy({
      backend: backendFor(closedLedger), registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3',
      requirePreimageRevealed: false, requireThresholdOnly: true,
    });
    assert.equal(ok.ok, true, ok.ok ? '' : ok.result.reason);

    const shares = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
    const verifier = new k.ThresholdVerifier({
      share: shares[0], threshold: 2, totalShares: 3, intentId: intent.intentId, condition: intent.condition,
    });
    const shareDenied = await verifier.releaseShare({
      client, backend: backendFor(openLedger), registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3', requireThresholdOnly: true,
    });
    assert.equal(shareDenied.ok, false);
    const shareOk = await verifier.releaseShare({
      client, backend: backendFor(closedLedger), registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3', requireThresholdOnly: true,
    });
    assert.equal(shareOk.ok, true, shareOk.ok ? '' : shareOk.reason);
    k.zeroizeShares(shares);
    verifier.wipe();
  });

  test('strict-release IntentV3 IOU: inspect matches token amount; mainnet still refused', async () => {
    const issuer = elig.createIssuerV3();
    const holderSecret = new Uint8Array(crypto.randomBytes(32));
    const asOf = BigInt(nowSec());
    const credential = await elig.issueCredentialV3(issuer, { holderSecret, credentialType: 'kyc-pass', expiry: asOf + 86400n });
    const preimage = new Uint8Array(crypto.randomBytes(32));
    const opened = k.preimageSha256(preimage);
    const intent = k.normalizeIntentV3({
      protocolVersion: 3, domain: 'corvuszk:intent:v3', environment: 'testnet', xrplNetworkId: 1,
      owner: OWNER, offerSequence: 17, destination: DEST, destinationTag: null,
      amount: { asset: 'IOU', currency: 'USD', issuer: ISSUER, value: '25' },
      condition: opened.condition, finishAfter: null, cancelAfter: nowSec() - RIPPLE_EPOCH + 86400,
      midnightNetwork: 'preprod', circuitArtifactId: bridge.circuitArtifactId('eligibility_v3'),
      policyId: 'corvuszk-token-escrow', policyVersion: 1,
      issuerX: issuer.publicKey.x.toString(16), issuerY: issuer.publicKey.y.toString(16),
      credentialType: 'kyc-pass', asOf: asOf.toString(),
      intentId: 'intent-' + crypto.randomUUID(), issuedAt: nowSec(), expiresAt: nowSec() + 3600,
    });
    const run = await elig.runEligibility({
      contractVersion: 3, allowReveal: true, intentHash: Buffer.from(k.intentHashV3(intent), 'hex'),
      issuer, credential, holderSecret, asOf, blockTime: asOf + 60n,
      preimageCommit: elig.preimageCommit(preimage),
      escrow: { owner: OWNER, offerSequence: 17, destination: DEST },
      reveal: true, releasePreimage: preimage,
    });
    const registry = new k.MemoryPolicyRegistry();
    const contractAddress = crypto.randomBytes(32).toString('hex');
    registry.registerIntent(intent.intentId, k.intentHashV3(intent));
    registry.bindContract(intent.intentId, contractAddress);
    const backend = new k.MidnightBackend({
      blockfrostProjectId: 'nightpreprod-test-placeholder', mode: 'preprod',
      bridge: {
        proveLocal: async () => { throw new Error('unused'); },
        circuitArtifactId: bridge.circuitArtifactId,
        readContractEvidence: async () => ({ found: true, ledger: bridge.plainLedger(run.rawLedger), artifactMatch: true }),
      },
    });
    const client = {
      request: async (r) => {
        if (r.command === 'server_info') return { result: { info: { network_id: 1 } } };
        return {
          result: {
            validated: true,
            node: {
              Account: intent.owner, Destination: intent.destination,
              Amount: { currency: 'USD', issuer: ISSUER, value: '25' },
              Condition: intent.condition, CancelAfter: intent.cancelAfter,
            },
          },
        };
      },
      submitAndWait: async (tx) => {
        assert.equal(k.validateFulfillment(tx.Fulfillment, intent.condition), true);
        return { result: { hash: 'C'.repeat(64), validated: true, meta: { TransactionResult: 'tesSUCCESS' } } };
      },
    };
    const settled = await k.releaseStrict({
      client, submitter: { address: DEST }, backend, registry, intent, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3',
    });
    assert.equal(settled.status, 'settled', settled.reason);

    const mainnet = await k.releaseStrict({
      client, submitter: { address: DEST }, backend, registry,
      intent: { ...intent, environment: 'mainnet' }, contractAddress,
      trustMode: 'trusted-policy-party', contractTemplate: 'eligibility_v3',
    });
    assert.equal(mainnet.status, 'refused');
    assert.match(mainnet.reason, /mainnet-not-supported/);
  });
}
