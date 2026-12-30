# eligibility_v3 cryptographic specification

Auditor-facing summary of `contracts/eligibility_v3.compact` as compiled with Compact 0.37.0 (language 0.29.0, compact-runtime 0.22.0). Unaudited. Test networks only. The SDK refuses mainnet release (`mainnet-not-supported`). XRPL still checks only a SHA-256 preimage. This is a trusted-party or k-of-n threshold release, not a claim that XRPL verifies the Midnight proof.

## Ledger, witnesses, constructor, circuits

**Public ledger (immutable after constructor except circuit writes):** `issuerX`, `issuerY` (`Field`); `credentialType`, `preimageCommit`, `escrowOwner`, `escrowDestination`, `intentHash` (`Bytes<32>`); `asOf` (`Uint<64>`); `offerSequence` (`Uint<32>`); `allowReveal` (`Boolean`, constructor); `proven`, `preimageRevealed` (`Boolean`); `nullifier`, `revealedPreimage`, `credentialNullifier` (`Bytes<32>`).

**Witnesses (private):** `holderSecret(): Bytes<32>`; `expiry(): Uint<64>`; `signature(): JubjubSchnorrSignature`; `releasePreimage(): Bytes<32>`.

**Constructor** `(ix, iy, ctype, asOf_, pCommit, owner, seq, dest, iHash, allowReveal_)` discloses those arguments, sets `proven = false`, `preimageRevealed = false`, and zero-pads the three 32-byte outputs. `allowReveal` cannot change later.

**`prove()`:** requires `!proven`, non-zero owner/destination, non-zero `intentHash`. CZ-007: `blockTimeGte(asOf)`, `blockTimeLt(asOf + 86400)`, `expiry >= asOf + 86400`. Checks `jubjubSchnorrVerify<1>(credentialMessage(credentialType, subjectCommit(secret), expiry), signature, issuerKey)`. Writes `proven`, `nullifier = escrowNullifier(secret)`, `credentialNullifier = credNullifier(secret)`.

**`reveal()`:** requires `allowReveal`, `proven`, `!preimageRevealed`, and `persistentHash(["corvuszk:preimage:v1", p]) == preimageCommit`. Discloses `p`. If `allowReveal` is false the circuit always fails (`reveal disabled`).

Pure helpers: `proofWindowSeconds() = 86400`; `subjectCommit`; `credentialMessage`.

## Domain-separated `persistentHash` inputs

Compact `pad(32, s)` is the UTF-8 domain string in a 32-byte value.

| Circuit use | Domain string | Other inputs |
|---|---|---|
| `subjectCommit` | `corvuszk:subject:v1` | `holderSecret` |
| `credentialMessage` | `corvuszk:elig:v3` | `credentialType`, subject commitment, `expiry` as `Field` then `Bytes<32>` |
| `escrowNullifier` | `corvuszk:escrow-null:v2` | secret, `credentialType`, owner, sequence, destination, `preimageCommit`, `intentHash` |
| `credNullifier` | `corvuszk:cred-null:v2` | secret, `credentialType`, `issuerX`, `issuerY` as `Bytes<32>` |
| `reveal` commitment | `corvuszk:preimage:v1` | release preimage |

`credentialMessage` returns one `Field`: `degradeToTransient` of that hash. The issuer signs exactly that message off-chain.

Intent binding is **not** hashed in-circuit beyond storing `intentHash`. IntentV2 (`corvuszk:intent:v2`, XRP, hashes unchanged) and IntentV3 (`corvuszk:intent:v3`, typed XRP/IOU/MPT amount) are SHA-256 of a length-prefixed encoding in `src/intent.ts`. The deployer writes that digest into `intentHash`.

## Nullifiers and uniqueness

`escrowNullifier` hashes the holder secret with this instance’s credential type, XRPL owner, sequence, destination, preimage commitment, and intent hash. Changing any of those changes the nullifier. `prove()` may run once per instance (`already proven`).

`credentialNullifier` hashes the holder secret with credential type and issuer point. The TypeScript policy registry (`src/registry.ts`) refuses a second intent that presents the same credential nullifier. There is still **no** global cross-contract nullifier set on Midnight: a second deployment starts with `proven = false`. Uniqueness across escrows is the registry plus XRPL consuming an escrow once, not an on-chain set.

One credential cannot prove twice on the same instance. Replaying the same credential on another instance is a policy-registry concern. `preimageSha256` derives the XRPL `Condition` only from the preimage, so the same fulfillment opens every escrow that reused that condition. A fulfillment fails on another XRPL escrow only when that other escrow has a different `Condition`. Each escrow needs a fresh preimage. Registry checks and escrow identity (owner, sequence, destination) do not make a fulfillment escrow-specific on XRPL.

## Non-canonical `s + n` JubJub Schnorr response

The Compact standard-library verifier takes the response as a `Field` and does not require `s < n` (JubJub subgroup order). `(R, s + n)` therefore also verifies. RFC 8032-style canonical-S checks would reject it.

This does **not** allow nullifier grinding or credential forgery here: both nullifiers are `persistentHash` of `holderSecret` (and public binding fields), not of signature bytes. A second accepting encoding of the same signature still proves the same holder secret, so the same nullifiers are written. An auditor should verify: (1) the stdlib verify equation; (2) that no identifier, registry key, or XRPL condition is derived from `s`; (3) the existing KNOWN test in `test/adversarial/cz005-v3-signature.test.mjs`. Issuers and registries must not use signature bytes as an identifier.

## Threat model

**Trusted-party release (`allowReveal` true, `releaseStrict`).** The party that sampled the preimage can finish the XRPL escrow without Midnight, or withhold until `CancelAfter` refunds the payer. After `reveal()`, the preimage is public.

**k-of-n threshold release.** The dealer Shamir-splits the 32-byte preimage. Each verifier releases a share only after independent checks. `k` shares reconstruct the preimage. Fewer than `k` shares do not. If the dealer keeps the preimage, that dealer can still finish alone. If `k` verifiers collude, they can finish.

**`allowReveal: false`.** `reveal()` cannot publish the preimage, which closes the 1.4.0 bypass where a separate on-chain `reveal()` made the quorum unnecessary. TypeScript `requireThresholdOnly: true` refuses share release unless the ledger shows `allowReveal === false` and `preimageRevealed === false`. Contracts deployed before this constructor argument have no `allowReveal` field and fail that check.

Adding immutable `allowReveal` changes the compiled `eligibility_v3` reveal verifier key and therefore the template artifact ID. `eligibility_v3` is unaudited and testnet-only; this package does not ship the 1.4.0 prover/verifier keys. A pending testnet intent registered under 1.4.x must settle on 1.4.x or be redeployed under 1.5.0. `requireThresholdOnly: true` refuses those legacy contracts regardless.

**XRPL.** `EscrowFinish` checks the PREIMAGE-SHA-256 fulfillment, destination, and time bounds. It does not read Midnight, the credential, or the nullifier. TokenEscrow (XLS-85) uses the same condition type for IOU and MPT amounts.

Dealer assumption, verifier honesty, indexer honesty for `verifyStrict`, and issuer key custody remain. Do not treat this design as removing those trusted roles.

## Roadmap (not implemented)

**Issuer key rotation.** Replace the single constructor issuer point with a bounded active key set or an issuer Merkle/root commitment, with an in-circuit membership check and a documented retirement delay.

**Credential revocation.** Keep the CZ-007 one-day proof window so credentials are short-lived, and add an epoch revocation root the prover must show non-membership against. Until then, revocation is operational: stop issuing, wait out expiry, and refuse the credential in the policy registry.
