# CorvusZK security model

This section answers four questions as the code behaves today. There are two release paths. They do not give the same guarantee.

## 1. How are Midnight proofs connected to XRPL escrow conditions?

**Bound path.** `samplePreimage(role)` in `midnight/eligibility.mjs` samples 32 random bytes. The XRPL condition is the PREIMAGE-SHA-256 crypto-condition of those bytes (`src/crypto-condition.ts`, node:crypto only). The Compact constructor stores `persistentHash("corvuszk:preimage:v1" || preimage)`, the escrow owner, the offer sequence, and the destination. It does not store the preimage. Owner and destination are the 20-byte XRPL account id in the first 20 bytes of a 32-byte value, with the rest zero. Sequence is a `Uint<32>`.

Who samples the preimage is a mode:

| Mode | Who may hold the preimage before `reveal()` | Who must be trusted not to finish early |
|---|---|---|
| `payer` (`createBoundPreimage()`, `samplePreimage()` / `samplePreimage('payer')`, the default of `npm run live:eligibility`) | The payer. `publicTerms` still omits the preimage, but the payer's `holder` object has it. | The payer. The destination cannot finish until reveal, unless the payer shares the preimage. |
| `destination` (`samplePreimage('destination')`, `PREIMAGE_MODE=destination`; used for the recorded 12 Nov run) | The destination (policy party). `payerFacingTerms()` returns only the condition and the commitment. | The destination. The payer cannot finish early, because they never receive the preimage. |

In both modes the sampler can submit `EscrowFinish` before any Midnight proof. XRPL will accept a correct preimage. After `reveal()`, the preimage is public and anyone can finish; the destination is still the one fixed in `EscrowCreate`. The machine that submits `reveal()` also sees the preimage as a witness, which is after `prove()` has succeeded.

`prove()` checks the credential. `reveal()` then checks that hash and writes the preimage into `revealedPreimage`. `fulfillmentFromRevealedLedger` rebuilds the fulfillment from that field and checks that the caller names the same owner, sequence, destination, and condition. The fulfillment opens exactly one XRPL condition: SHA-256 of that preimage.

**Legacy path.** `createCryptoCondition()` returns both the condition and the fulfillment to the caller immediately. `verifyAndReleaseEscrow` submits that caller-supplied fulfillment after an application-side `backend.verify`. The deployed `condition` template stores an `escrowId` and a `released` flag. It does not hold or reveal the XRPL preimage. The Preprod end-to-end script used this shape: check Midnight, then submit a fulfillment the script already had.

XRPL links the two systems only through the crypto-condition. A Midnight contract address is not an XRPL condition.

## 2. How is verification handled?

| Check | Who verifies it | Where |
|---|---|---|
| Mock Schnorr credential, expiry, and non-zero escrow accounts | Compact circuit `eligibility.prove` | In-circuit (written for toolchain 0.31.1, now compiled with 0.37.0). Locally this is `compact-runtime`. On Preview (or historical Preprod), `MidnightBackend.callEligibility({ circuit: 'prove' })` asks the local proof server to prove it and the node accepts the tx only if that proof verifies. |
| Preimage matches the commitment | Compact circuit `eligibility.reveal` | Same split: local runtime, or `callEligibility({ circuit: 'reveal' })` on Preview. |
| Owner, sequence, destination, condition | `fulfillmentFromRevealedLedger` | TypeScript, against the ledger object the circuit returned. |
| Original three predicates | `MidnightBackend` via compiled circuits, or `LocalSimulationBackend` via an Ed25519 signature | Application. `submitOnChain` can also post a Preview call for those three. |
| EscrowFinish fulfillment | XRPL | The ledger checks the preimage against the condition. It does not read Midnight. |

The v1/v2 eligibility signature is Schnorr on Compact's embedded curve, 96-bit scalars, challenge = first 12 bytes of `persistentHash` over the credential type, subject commitment, expiry, nonce point, and issuer point. It is not an XRPL transaction signature and not an XLS-70 credential signature. **This signature is not secure:** a holder of one credential can recover the issuer key. Do not use it with real value. The eligibility contract already deployed on Midnight mainnet (13 Nov 2026) uses this insecure demo issuer. See [SECURITY-NOTICE.md](../SECURITY-NOTICE.md).

`eligibility_v3` (merged on `main` in pull request #15, shipped in `corvuszk@1.3.0`) uses the Compact standard library JubJub Schnorr verifier and a one-day block-time proof window (CZ-007). It is unaudited and awaiting outside cryptographic review, including the known non-canonical `s + n` response and issuer key custody, rotation, and revocation. The SDK still refuses mainnet release (`mainnet-not-supported`). This remains a trusted-party release model.

`LocalSimulationBackend` sets `zk: false`. Treat a local eligibility run the same way for evidence: the constraints ran, a zero-knowledge proof was not produced.

## 3. How are replay attacks prevented?

On one eligibility contract instance:

- `prove()` requires `proven == false`, then sets `proven` and writes the nullifier. A second `prove()` on that state fails with `already proven`.
- `reveal()` requires `proven` and `preimageRevealed == false`. A second reveal fails.
- The nullifier is `persistentHash("corvuszk:escrow-null:v1", holderSecret, credentialType, owner, sequence, destination, preimageCommit)`. Changing the owner, sequence, destination, or preimage commitment changes the nullifier.
- `fulfillmentFromRevealedLedger` rejects a different owner, sequence, destination, or condition, including a blank nullifier.
- XRPL accepts `EscrowFinish` for a given owner and offer sequence once. The escrow is consumed.
- The revealed preimage satisfies only the condition created from that preimage.

What this does not do:

- There is no cross-contract nullifier set. A second deployment starts with `proven = false`. The same mock credential can be proved there. A different preimage commitment is a different XRPL condition, so that second proof does not finish the first escrow.
- Replaying a fulfillment against another escrow fails XRPL's condition check. Replaying it against the same escrow fails because the escrow is already finished or the sequence does not match.
- The legacy path has none of the eligibility nullifier. The caller already holds the fulfillment. `verifyAndReleaseEscrow` will not submit if its own backend rejects the proof, and any other submitter who has the fulfillment can finish the escrow anyway.

## 4. How are funds kept from release without the required proof?

On the bound path, a party who was not given the preimage cannot build a valid fulfillment until `reveal()` writes it, and `reveal()` requires a successful `prove()`. The helper will not return a fulfillment from an unrevealed ledger.

That is not XRPL-enforced proof verification. The sampler described in the table above already possesses a valid fulfillment and can submit `EscrowFinish` with no Midnight transaction. XRPL will accept a correct preimage. The XRP can still go only to the destination fixed in `EscrowCreate`, or back to the payer after `CancelAfter`.

An optional k-of-n threshold path (`src/threshold-release.ts`) splits that preimage so no single verifier holds it. Threshold verification requires a successful Midnight eligibility proof (`proven`) and does not require `preimageRevealed`, so the preimage can stay off the public ledger while `k` verifiers release shares. `eligibility_v3` in 1.5.0 takes an immutable `allowReveal` constructor flag. When it is false, `reveal()` fails and `requireThresholdOnly: true` makes verifiers refuse a ledger that still allows reveal. Pre-1.5.0 deployments still expose `reveal()`. `releaseStrict` still requires the revealed preimage. This is still a threshold trust model: XRPL still checks only the SHA-256 preimage, and the dealer must discard the preimage after splitting. See [threshold-release.md](threshold-release.md) and [eligibility-v3-spec.md](eligibility-v3-spec.md).

An optional XRPL Batch path (`src/batch-release.ts`) can finish 2 to 8 escrows in one outer transaction after the same per-escrow gates. XRPL Batch atomicity applies only to the inner ledger transactions. `releaseBatch` runs the strict policy inspection and `verifyStrict` for each escrow request, so each escrow needs its own eligibility proof. A threshold request also asks each verifier independently. A validated Batch publishes every inner fulfillment in `RawTransactions`, including when ALLORNOTHING rolls the finishes back. Anyone can then finish a leftover escrow unless the destination has DepositAuth and has not preauthorized that submitter. Funds still go only to the fixed destination or back to the payer after `CancelAfter`. `requireDepositAuthDestination: true` is the recommended mode when strangers must not be able to use a leaked fulfillment. That mode stops strangers. The destination itself can still finish its own leftover escrows and can turn DepositAuth off later. Threshold-path releases stay out of batches unless `acknowledgeThresholdBatch: true`. See [batch-release.md](batch-release.md).

`MidnightBackend.deployEligibility`, `callEligibility`, and `readEligibilityState` are the Preview (and historical Preprod) counterparts of the original templates' deploy and `callTx` path. `npm run live:eligibility` and `npm run live:eligibility-v3` run EscrowCreate, deploy, prove, reveal, an indexer read, and EscrowFinish. The checked-in tests do not execute that live flow. Prerequisites are in [docs/live-eligibility.md](live-eligibility.md).

On the legacy path, the SDK's proof check is in the submitting application. It is not a rule of the XRPL escrow. Possession of the fulfillment is enough to finish.

No path in this repository hides the XRPL amount, the payer account, or the destination account. Those fields are native escrow fields. The eligibility contract stores owner, sequence, and destination in public ledger state as well.

## What stays private, and what does not

| Stays off the public ledger until noted | Public |
|---|---|
| Holder secret | Issuer curve point, credential type, `asOf` |
| Subject commitment | Escrow owner, offer sequence, destination |
| Expiry, Schnorr nonce, scalar `s` | Preimage commitment, `proven`, nullifier |
| Release preimage | Release preimage after `reveal`, or once an XRPL `EscrowFinish` or `Batch` carries it |
| | XRPL amount, payer, destination, condition, finish time |

The nullifier does not publish the holder secret. It is stable for the same secret, credential type, escrow, and preimage commitment, so repeats of those inputs are linkable.


Back to the [README](../README.md).
