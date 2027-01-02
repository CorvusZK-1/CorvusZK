# Threshold preimage release

This note describes the optional k-of-n release path in `src/shamir.ts` and `src/threshold-release.ts`. It addresses the single-party relay objection: today one policy party can hold the XRPL preimage and finish or withhold alone. Unaudited. Not for real value. The SDK still refuses mainnet release (`mainnet-not-supported`).

## What this path does

The dealer samples a 32-byte XRPL `PREIMAGE-SHA-256` preimage, writes the condition into `EscrowCreate`, splits the preimage with Shamir secret sharing over GF(256), and gives each independent verifier only its own share. No single verifier is given the preimage.

Each `ThresholdVerifier` releases its share only after it independently checks:

- the IntentV2 is well formed, registered, unexpired, and bound to the named contract;
- mainnet is refused (`mainnet-not-supported`);
- strict Midnight verification succeeds against the integrator's policy with `proven === true`. Threshold verification does **not** require `preimageRevealed === true`, so the preimage can stay off the public Midnight ledger;
- optional `requireThresholdOnly: true` requires `eligibility_v3` with immutable `allowReveal === false` and `preimageRevealed === false`. Error codes: `threshold-only-required:eligibility_v3-required`, `threshold-only-required:reveal-still-allowed`, `threshold-only-required:allowReveal-missing`, `threshold-only-required:preimage-already-revealed`;
- the credential nullifier is present, and the verifier claims it for this intent before returning the share (a different intent that already owns the nullifier is refused);
- the validated XRPL escrow matches the intent and is inside its finish window.

`releaseStrict` is unchanged: it still requires `preimageRevealed === true` and rebuilds the fulfillment from the revealed ledger field.

`ThresholdReleaseCoordinator` / `releaseThreshold` queries verifiers concurrently, each with `verifierTimeoutMs` (default 10 seconds). It continues if up to `n - k` of them are offline, refuse, or time out. As soon as `k` valid shares reconstruct a preimage that opens `intent.condition`, it proceeds without waiting on slow or hung verifiers. If the first `k` shares fail the condition check, it keeps collecting until a matching `k`-subset exists or every verifier has settled or timed out. Invalid shares (`x` outside `1..255`, wrong byte length, duplicate `x`) are discarded before subset search. Reconstruction tries `k`-subsets lazily and stops on the first match.

A reconstructed preimage is checked against `intent.condition` **before** `EscrowFinish` is submitted. Reconstruction uses `preimageSha256`, which builds the fulfillment while computing the condition; `releaseThreshold` then re-checks with `conditionFromPreimage`. A corrupted or foreign share is refused with `condition-mismatch` (or `reconstruct-failed`). Fewer than `k` valid shares is `quorum-not-met`. A settled intent is not submitted again. A retry after `submitted-unknown` re-reads the XRPL escrow first and returns `reconcile` if that escrow is already gone, matching `releaseStrict`.

Supported examples: 2-of-3 and 3-of-5. Share x-coordinates are unique integers `1..255`. Duplicate ids, out-of-range `k`/`n`, and a preimage that is not 32 bytes are rejected.

Production multi-party deployments must configure each `ThresholdVerifier` with its own independent `backend`, `xrpl`, `registry`, `now`, and `contractTemplate`. Those pinned dependencies take precedence over coordinator-supplied ones. Request-supplied dependencies are only a fallback for in-process tests and the bundled demo.

Run:

```bash
npm ci && (cd midnight && npm ci)  # threshold demo loads midnight/eligibility.mjs
npm run build
npm run example:threshold          # offline, no network; Midnight prove without reveal
node examples/threshold-release-demo.mjs --live   # XRPL testnet faucet; Midnight check is simulated
```

The demo prints transaction hashes and explorer links only. It does not print the preimage, the fulfillment, or share bytes. It proves eligibility on Midnight and does not call `reveal`.

## What threshold release improves

- Removes the single-party preimage holder as a single point of compromise or censorship for finishing the escrow.
- Gates share release on a successful Midnight eligibility proof without publishing the preimage on Midnight.
- Fewer than `k` colluding verifiers do not learn the preimage from their shares (standard Shamir privacy).
- Up to `n - k` verifiers can be offline, refuse, or hang without blocking release, within the per-verifier timeout.
- A reconstructed preimage that does not open the XRPL condition is detected before any ledger submit.

## What still remains

This is a **k-of-n threshold trust model**. Release still needs at least `k` honest verifiers that will check the Midnight proof and the XRPL escrow, then hand over their shares.

On contracts that still expose `reveal()` (eligibility_v2, and eligibility_v3 deployed with `allowReveal: true` or before 1.5.0), a separate `reveal()` call publishes the preimage on Midnight and anyone can finish the XRPL escrow. That bypasses the quorum. Deploy `eligibility_v3` with `allowReveal: false` and pass `requireThresholdOnly: true` so `reveal()` is refused on-chain and verifiers reject a ledger that still allows it. When `reveal()` cannot run, threshold release keeps the preimage private until an `EscrowFinish` or `Batch` that carries it is submitted to XRPL. From then on, treat it as public, even if the finish fails.

Do not put threshold-path releases in `releaseBatch` unless the caller passes `acknowledgeThresholdBatch: true`. A validated Batch writes every inner `Fulfillment` into public `RawTransactions`, including when ALLORNOTHING rolls the finishes back. That publishes the reconstructed preimage even if the escrow is still open, earlier than a successful single `releaseThreshold`. See [batch-release.md](batch-release.md).

Standard Shamir splitting assumes the initial dealer discards the preimage after creating the XRPL condition and distributing shares. If the dealer keeps a copy, that dealer can still finish the escrow alone. A dealer-less setup would need distributed preimage generation (MPC), which this module does not provide.

Native XRPL escrows still verify only a SHA-256 preimage. They do not verify Midnight ZK proofs.

The coordinator that reconstructs the preimage briefly holds the secret in memory in order to build the fulfillment. Verifiers are trusted to release shares only after their own checks, and not to pool shares for an early finish. If every verifier is pointed at the same coordinator-supplied backend and registry, they are not independently checking chain state.

Replay protection is the local policy registry (credential claim at share-release time), plus XRPL consuming an escrow once. There is still no global cross-contract nullifier set.

## Disclaimers

Unaudited. Test networks only. `mainnet-not-supported` stays on. Not for real value. The demo eligibility issuer remains insecure (see [SECURITY-NOTICE.md](../SECURITY-NOTICE.md)). `eligibility_v3` is still awaiting outside cryptographic review.

Back to the [README](../README.md) and the [security model](security-model.md).
