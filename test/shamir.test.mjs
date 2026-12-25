// Shamir secret sharing over GF(256) for 32-byte XRPL preimages. Offline. No network.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import * as k from '../dist/index.js';

function allSubsets(shares, size) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === size) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < shares.length; i++) {
      acc.push(shares[i]);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

test('GF(256): AES multiply matches the FIPS-197 example 0x57 * 0x83 = 0xc1', () => {
  assert.equal(k.gfMul(0x57, 0x83), 0xc1);
  assert.equal(k.gfMul(0x57, 0x13), 0xfe);
  assert.equal(k.gfMul(0x00, 0x83), 0x00);
  assert.equal(k.gfInv(0x01), 0x01);
  assert.equal(k.gfMul(0x53, k.gfInv(0x53)), 0x01);
});

for (const preimage of [new Uint8Array(32), crypto.randomBytes(32), Buffer.alloc(32, 0xff)]) {
  const label = Buffer.from(preimage).toString('hex').slice(0, 8);
  test(`shamir 2-of-3 reconstructs every 2-subset (${label}…)`, () => {
    const shares = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
    assert.equal(shares.length, 3);
    const want = k.conditionFromPreimage(preimage);
    for (const subset of allSubsets(shares, 2)) {
      const got = k.reconstructPreimage(subset, 2);
      assert.equal(k.bytesEqual(got, preimage), true);
      assert.equal(k.conditionFromPreimage(got), want);
      got.fill(0);
    }
    k.zeroizeShares(shares);
  });

  test(`shamir 3-of-5 reconstructs every 3-subset (${label}…)`, () => {
    const shares = k.splitPreimage(preimage, { threshold: 3, shares: 5 });
    const want = k.conditionFromPreimage(preimage);
    for (const subset of allSubsets(shares, 3)) {
      const got = k.reconstructPreimage(subset, 3);
      assert.equal(k.conditionFromPreimage(got), want);
      got.fill(0);
    }
    k.zeroizeShares(shares);
  });
}

test('shamir: any k-1 shares fail to open the condition', () => {
  const preimage = crypto.randomBytes(32);
  const want = k.conditionFromPreimage(preimage);
  const shares23 = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
  for (const s of shares23) {
    assert.throws(() => k.reconstructPreimage([s], 2), /not enough shares/);
  }
  // Interpolating a 2-of-3 sharing as if the threshold were 1 is rejected (threshold min is 2).
  // Use 3-of-5: two shares reconstructed at threshold 2 must not open the original condition.
  const shares35 = k.splitPreimage(preimage, { threshold: 3, shares: 5 });
  for (const subset of allSubsets(shares35, 2)) {
    const got = k.reconstructPreimage(subset, 2);
    assert.notEqual(k.conditionFromPreimage(got), want);
    got.fill(0);
  }
  k.zeroizeShares(shares23);
  k.zeroizeShares(shares35);
});

test('shamir: tampered share fails the condition check after reconstruction', () => {
  const preimage = crypto.randomBytes(32);
  const want = k.conditionFromPreimage(preimage);
  const shares = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
  shares[0].y[0] ^= 0xff;
  const got = k.reconstructPreimage(shares.slice(0, 2), 2);
  assert.notEqual(k.conditionFromPreimage(got), want);
  got.fill(0);
  k.zeroizeShares(shares);
});

test('shamir: duplicate share ids, out-of-range k/n, and wrong preimage length are rejected', () => {
  const preimage = crypto.randomBytes(32);
  assert.throws(() => k.splitPreimage(preimage, { threshold: 1, shares: 3 }), /threshold/);
  assert.throws(() => k.splitPreimage(preimage, { threshold: 4, shares: 3 }), /threshold/);
  assert.throws(() => k.splitPreimage(preimage, { threshold: 2, shares: 256 }), /threshold/);
  assert.throws(() => k.splitPreimage(preimage, { threshold: 2.5, shares: 3 }), /integers/);
  assert.throws(() => k.splitPreimage(new Uint8Array(16), { threshold: 2, shares: 3 }), /32 bytes/);
  assert.throws(() => k.splitPreimage(new Uint8Array(0), { threshold: 2, shares: 3 }), /32 bytes/);
  const shares = k.splitPreimage(preimage, { threshold: 2, shares: 3 });
  assert.throws(() => k.reconstructPreimage([shares[0], { x: shares[0].x, y: shares[1].y }], 2), /duplicate/);
  assert.throws(() => k.reconstructPreimage([{ x: 0, y: shares[0].y }, shares[1]], 2), /1\.\.255/);
  assert.throws(() => k.reconstructPreimage([{ x: 256, y: shares[0].y }, shares[1]], 2), /1\.\.255/);
  assert.throws(() => k.reconstructPreimage([shares[0], { x: 2, y: new Uint8Array(16) }], 2), /consistent|32 bytes/);
  k.zeroizeShares(shares);
});
