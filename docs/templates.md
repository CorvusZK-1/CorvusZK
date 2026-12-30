# The four Compact contracts, in plain words

Each contract is a small Midnight smart contract written in Compact 0.37.0 (`contracts/*.compact`; language 0.29.0, compact-runtime 0.22.0).
The pattern is always the same:

1. **Set up (public):** someone deploys the contract with a public rule (for example "18 or older as of 2026") and a *commitment*, a fingerprint of the private fact made with a random salt. The fingerprint reveals nothing by itself.
2. **Prove (private):** the person who knows the fact runs the circuit on their own machine. Their private data (birth year, balance, secret) is fed in as a *witness* and never leaves the machine. The local proof server turns it into a zero-knowledge proof.
3. **Check (public):** the Midnight network accepts the transaction only if the proof is valid. The contract then flips a public flag (`proven` or `released`) that anyone, including an XRPL app, can read.

| Template | Public on chain | Stays private | Fails when |
|---|---|---|---|
| `condition` | `attesterCommit`, `escrowId`, `released` | the attester's secret, the "delivered?" answer | wrong secret, condition not met, already released |
| `age_over` | `minAge`, `asOfYear`, `birthCommit`, `proven` | birth year, salt | birth year doesn't match the commitment, or under age |
| `balance_above` | `threshold`, `balanceCommit`, `proven` | balance, salt | balance doesn't match the commitment, or not above threshold |

## condition — "the agreed thing happened"
Use it to gate a payment on a private yes/no from a named attester (a courier, an inspector, an oracle).
- Constructor: `(commit = persistentHash(attesterSecret), escrowId)`. `escrowId` ties the contract to one XRPL escrow (Owner + OfferSequence).
- Circuit `attest()`: checks the caller knows the secret behind `commit`, checks `deliveryOk()` is true, sets `released = true`. It can only succeed once.

## age_over — "I'm at least N years old"
- Constructor: `(minAge, asOfYear, birthCommit = persistentHash([salt, birthYear]))`.
- Circuit `prove()`: checks the private birth year matches the commitment, then `birthYear + minAge <= asOfYear`. Sets `proven = true`.
- Use: age-gated sales, KYC-light onboarding, without storing dates of birth.

## balance_above — "I hold more than X"
- Constructor: `(threshold, balanceCommit = persistentHash([salt, balance]))`.
- Circuit `prove()`: checks the private balance matches the commitment and is `> threshold`. Sets `proven = true`.
- Use: proof of funds for a deal, allow-lists, credit-style checks, without showing the real number.

## eligibility — mock issuer, one escrow
`contracts/eligibility.compact` is separate from the three templates above. A labeled in-process issuer signs a commitment to a holder secret with Schnorr on Compact's embedded curve (written for toolchain 0.31.1, now compiled with Compact 0.37.0; 96-bit demo scalars). The circuit checks that signature and `expiry >= asOf`, then records one use. The public nullifier is bound to the holder secret, credential type, XRPL owner, offer sequence, destination, and the preimage commitment. `reveal()` writes the XRPL preimage only after `prove()` has succeeded once.

`contracts/eligibility_v3.compact` is the 1.3.0 replacement path: Compact standard library JubJub Schnorr (CZ-005) and a one-day block-time proof window (CZ-007). 1.5.0 adds immutable `allowReveal`; when false, `reveal()` is refused. Spec: [eligibility-v3-spec.md](eligibility-v3-spec.md). It is merged on `main`, unaudited, and awaiting outside cryptographic review. The demo v1/v2 issuer remains insecure.

This is not an XRPL CredentialCreate, not Ed25519, and not a regulated KYC check. The holder secret and subject commitment are not ledger fields. The nullifier is public and links the same inputs if they are reused on a fresh contract. A fresh contract starts unused. There is no global nullifier set.

## Limits to know
- A commitment only proves the number is the one *committed to*. `age_over` and `balance_above` still do not check an issuer signature. `eligibility` checks a mock issuer signature over a subject commitment. A bank, exchange, or ID issuer is not integrated.
- `asOfYear` is set at deploy time, not read from a clock.
- The JS `LocalSimulationBackend` uses SHA-256 commitments; the Compact templates use `persistentHash`. They are not interchangeable yet.
- The four original contracts are live on Midnight mainnet (13 Nov 2026) and on Midnight Preview (2 Dec 2026). Historical Preprod deploys remain on chain. Unaudited. Not for real value. The SDK refuses mainnet release (`mainnet-not-supported`). The mainnet eligibility contract uses the insecure demo issuer and must not be used with real value ([SECURITY-NOTICE.md](../SECURITY-NOTICE.md)). That instance had no real XRPL escrow and no `reveal`. The full prove → reveal → XRPL EscrowFinish path has been proven on Midnight Preview + XRPL testnet (including merged `eligibility_v3` on 23 Dec 2026) and, earlier, on Preprod + XRPL testnet.

## Try them with no chain and no money
```bash
cd midnight && npm ci && node simulate.mjs
```
This runs the real compiled circuits locally and shows a valid case passing and bad cases being rejected.
