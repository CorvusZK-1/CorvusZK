# Threshold preimage release

This note describes the optional k-of-n release path in `src/shamir.ts` and `src/threshold-release.ts`. It addresses the single-party relay objection: today one policy party can hold the XRPL preimage and finish or withhold alone. Unaudited. Not for real value. The SDK still refuses mainnet release (`mainnet-not-supported`).

## What this path does

The dealer samples a 32-byte XRPL `PREIMAGE-SHA-256` preimage, writes the condition into `EscrowCreate`, splits the preimage with Shamir secret sharing over GF(256), and gives each independent verifier only its own share. No single verifier is given the preimage.

Each `ThresholdVerifier` releases its share only after it independently checks:

- the IntentV2 is well formed, registered, unexpired, and bound to the named contract;
- mainnet is refused (`mainnet-not-supported`);
- strict Midnight verification (`verifyStrict`) succeeds against the integrator's policy;
- the credential nullifier is present and not already bound to a different intent;
- the validated XRPL escrow matches the intent and is inside its finish window.

`ThresholdReleaseCoordinator` / `releaseThreshold` asks the verifiers, continues if up to `n - k` of them are offline or refuse, reconstructs the preimage from at least `k` shares, and checks `conditionFromPreimage(preimage) === intent.condition` **before** building a fulfillment or submitting `EscrowFinish`. A corrupted or foreign share is refused with `condition-mismatch` (or `reconstruct-failed`). Fewer than `k` shares is `quorum-not-met`. A settled intent is not submitted again.

Supported examples: 2-of-3 and 3-of-5. Share x-coordinates are unique integers `1..255`. Duplicate ids, out-of-range `k`/`n`, and a preimage that is not 32 bytes are rejected.

Run:

```bash
npm run build
npm run example:threshold          # offline, no network
node examples/threshold-release-demo.mjs --live   # XRPL testnet faucet; Midnight check is simulated
```

The demo prints transaction hashes and explorer links only. It does not print the preimage, the fulfillment, or share bytes.

## What threshold release improves

- Removes the single-party preimage holder as a single point of compromise or censorship for finishing the escrow.
- Fewer than `k` colluding verifiers do not learn the preimage from their shares (standard Shamir privacy).
- Up to `n - k` verifiers can be offline without blocking release.
- A reconstructed preimage that does not open the XRPL condition is detected before any ledger submit.

## What still remains

This is a **k-of-n threshold trust model**. Release still needs at least `k` honest verifiers that will check the Midnight proof and the XRPL escrow, then hand over their shares.

Standard Shamir splitting assumes the initial dealer discards the preimage after creating the XRPL condition and distributing shares. If the dealer keeps a copy, that dealer can still finish the escrow alone. A dealer-less setup would need distributed preimage generation (MPC), which this module does not provide.

Native XRPL escrows still verify only a SHA-256 preimage. They do not verify Midnight ZK proofs. After the current eligibility contracts run `reveal()`, the preimage is public on Midnight, as on the existing bound path. Threshold sharing does not change that contract behaviour.

The coordinator that reconstructs the preimage briefly holds the secret in memory in order to build the fulfillment. Verifiers are trusted to release shares only after their own checks, and not to pool shares for an early finish.

Replay protection is the same local policy registry as strict release, plus XRPL consuming an escrow once. There is still no global cross-contract nullifier set.

## Disclaimers

Unaudited. Test networks only. `mainnet-not-supported` stays on. Not for real value. The demo eligibility issuer remains insecure (see [SECURITY-NOTICE.md](../SECURITY-NOTICE.md)). `eligibility_v3` is still awaiting outside cryptographic review.

Back to the [README](../README.md) and the [security model](security-model.md).
