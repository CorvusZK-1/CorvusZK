# Changelog

All dates are Pacific time. Unaudited. Not for real value. The full eligibility + XRPL escrow release path has been proven on Midnight Preprod + XRPL testnet and on Midnight Preview + XRPL testnet only.

## Unreleased / 1.6.0-candidate

- Upgraded the Midnight stack to the 4 Dec 2026 support matrix: Compact toolchain 0.37.0 (language 0.29.0), `@midnight-ntwrk/compact-runtime` 0.22.0, `@midnightntwrk/compact-js` 6.1.0, `@midnightntwrk/platform-js` 4.0.0, Midnight.js 6.0.0 (`@midnightntwrk/midnight-js*`), testkit-js 6.0.0, Wallet SDK 2.0.1, `@midnightntwrk/ledger-v9` 1.0.2, `@midnightntwrk/onchain-runtime-v4` 4.0.2, `@midnightntwrk/zkir-v3` 3.2.1, and proof server 9.0.2. Midnight.js 6 and Compact JS moved to the `@midnightntwrk` npm scope; compact-runtime keeps the `@midnight-ntwrk` name because compiled contracts import it.
- Recompiled all six contracts (`condition`, `age_over`, `balance_above`, `eligibility`, `eligibility_v2`, `eligibility_v3`) with Compact 0.37.0 and committed the regenerated `midnight/managed/**` artifacts. Midnight.js 6 refuses artifacts compiled with Compact 0.36.0 (`EraMismatchError`, `unknown-artifact-runtime-version`).
- Recompile note: a recompile can change circuit artifact IDs. Pending intents from earlier versions must settle on the old version or be redeployed. This 0.37.0 recompile left the committed verifier keys for these six contracts unchanged, so the current `circuitArtifactId` values match 1.5.0. Existing on-chain deployments still need the 0.37.0 artifacts before Midnight.js 6 will attach.
- Compact 0.37.0 / compact-runtime 0.22.0 breaking changes checked against these contracts: constructors that rely on initialized ledger state, stricter sealed-field checks, `sha512` opaque rejection, `createCircuitContext` rejecting invalid contract addresses, and `canonicalContractAddress`. The six contracts compiled without source changes. Local circuit helpers now canonicalize the dummy contract address before `createCircuitContext`.
- Midnight.js 6 import paths in `midnight/*.mjs` now use `@midnightntwrk/midnight-js`, `@midnightntwrk/compact-js`, and `@midnightntwrk/testkit-js`. Package version stays 1.5.0 until a later release. No npm publish and no git tag in this change.
- Live Preview + XRPL testnet command (not run in CI): `npm run build && MIDNIGHT_NETWORK=preview node midnight/live-eligibility-v3.mjs`. Also `MIDNIGHT_NETWORK=preview npm run live:eligibility`.
- Unaudited. Testnet only. Not for real value. The SDK still refuses mainnet release (`mainnet-not-supported`). Trusted-party release, with optional k-of-n threshold release. XRPL still checks only the SHA-256 preimage.

## 1.5.0 — 26 Dec 2026

- XLS-85 `TokenEscrow` amounts in the TypeScript SDK. `createEscrow` still accepts `amountXrp` and also accepts a typed `EscrowAmount`: native XRP (`{ asset: 'XRP', drops }`), trust-line IOU (`{ asset: 'IOU', currency, issuer, value }`), or MPT (`{ asset: 'MPT', mpt_issuance_id, value }`). Condition / fulfillment stay PREIMAGE-SHA-256.
- `checkIssuerTokenEscrowSupport` reads the IOU issuer `account_info` flags for `lsfAllowTrustLineLocking` (`0x40000000`, AccountSet `asfAllowTrustLineLocking` / SetFlag 17). IOU `createEscrow` runs that preflight unless `skipIssuerPreflight` is set. The error names RLUSD and other IOU issuers honestly: this SDK does not assume any issuer has enabled the flag. MPT create checks `lsfMPTCanEscrow` on the issuance.
- IntentV2 XRP encoding and hashes are unchanged. IntentV3 (`corvuszk:intent:v3`) commits to the typed asset and amount. Strict release and XRPL escrow inspection accept IntentV2 or IntentV3. Mainnet stays refused (`mainnet-not-supported`).
- `eligibility_v3` gains an immutable constructor/ledger flag `allowReveal`. When false, `reveal()` fails on-chain (`reveal disabled`), closing the 1.4.0 bypass where a separate `reveal()` published the preimage and skipped a k-of-n quorum. SDK deploy defaults `allowReveal` to true so the trusted-party reveal path still works. Threshold verifiers accept `requireThresholdOnly: true` and refuse with `threshold-only-required:*` if reveal is still allowed, the flag is missing (pre-1.5.0 deployments), or the preimage is already public.
- Recompile note: `eligibility_v3` constructor now takes `allowReveal`. CI recompiles with Compact 0.36.0 and checks `midnight/managed/eligibility_v3`. Existing Preview deployments from 1.3.0/1.4.0 keep the old constructor and still expose `reveal()`.
- Artifact ID: adding immutable `allowReveal` changes the compiled `eligibility_v3` reveal verifier key and therefore `circuitArtifactId('eligibility_v3')`. `eligibility_v3` is unaudited and testnet-only; this package does not ship the 1.4.0 prover/verifier keys. A pending testnet intent registered under 1.4.x must settle on 1.4.x or be redeployed under 1.5.0. `requireThresholdOnly: true` refuses those legacy contracts regardless.
- Auditor spec: [docs/eligibility-v3-spec.md](docs/eligibility-v3-spec.md). Offline demo: `npm run example:token-escrow`.
- Unaudited. Testnet only. Not for real value. Trusted-party release, with optional k-of-n threshold release. XRPL still checks only the SHA-256 preimage.

## 1.4.0 — 25 Dec 2026

- Optional k-of-n threshold preimage release (pull request #30): Shamir sharing over GF(256) in `src/shamir.ts` with no new runtime dependencies, and independent verifiers in `src/threshold-release.ts`. The dealer splits the 32-byte XRPL `PREIMAGE-SHA-256` preimage; each verifier holds only its own share.
- Threshold verification checks Midnight proof eligibility (`proven`) without requiring public on-chain preimage revelation (`preimageRevealed`). Each verifier claims the credential nullifier for this intent before releasing a share. `releaseStrict` is unchanged and still requires the revealed preimage.
- `ThresholdReleaseCoordinator` / `releaseThreshold` collects a quorum concurrently, with a per-verifier timeout, and proceeds as soon as `k` valid shares reconstruct a preimage. Reconstruction checks the XRPL condition with `preimageSha256` (which also builds the fulfillment) and `releaseThreshold` re-checks with `conditionFromPreimage` before `EscrowFinish` is submitted. A retry after `submitted-unknown` still returns `reconcile` when the XRPL escrow is already gone, matching `releaseStrict`.
- Offline demo: `npm run example:threshold` (`examples/threshold-release-demo.mjs`; needs `(cd midnight && npm ci)`). Guide: [docs/threshold-release.md](docs/threshold-release.md).
- This remains a k-of-n threshold trust model. The dealer must discard the preimage after splitting. `k` colluding verifiers, or a separate on-chain `reveal()` call, still reveal the preimage. Unaudited. Testnet only. `mainnet-not-supported` stays on. Not for real value.

## 1.3.0 — 23 Dec 2026

- `eligibility_v3` (pull request #15) is now on `main`. The demo credential signature is replaced with the Compact standard library's JubJub Schnorr verifier and compact-runtime's signer (CZ-005). v3 also ties expiry to Midnight block time through a one-day proof window (CZ-007).
- Strict release, SDK deploy, and the payment lifecycle tests accept `eligibility_v3`. The live v3 script (`npm run live:eligibility-v3`) follows `MIDNIGHT_NETWORK` (`preprod` or `preview`) and the per-network wallet files. Review fixes: a per-run policy registry file, a proof-server check before the XRPL testnet escrow is created, and a corrected `MIDNIGHT_NETWORK=preview` usage comment.
- Added the live `eligibility_v3` receipts from 23 Dec 2026 on Midnight Preview + XRPL testnet ([receipts/preview-2026-12-23-v3.md](receipts/preview-2026-12-23-v3.md)). The earlier Preview and Preprod receipts are kept as history.
- `eligibility_v3` is still unaudited and for test networks only. Mainnet release stays refused (`mainnet-not-supported`). Unaudited. Not for real value. Plan: [docs/cz-005-issuer-replacement.md](docs/cz-005-issuer-replacement.md).

## 1.2.0 — 22 Dec 2026

- Midnight Preview switch. Midnight endpoints are configurable from env (`MIDNIGHT_NETWORK`, `MIDNIGHT_INDEXER_HTTP_URL`, `MIDNIGHT_INDEXER_WS_URL`, `MIDNIGHT_NODE_URL`, `MIDNIGHT_NODE_WS_URL`, `MIDNIGHT_PROOF_SERVER`). `blockfrostProjectId` is optional. First-class `preview` network (Midnight-hosted endpoints, no token). Preprod via Blockfrost is unchanged when none of this is set. Blockfrost closes Midnight Preprod on 30 Dec 2026.
- IntentV2 accepts `midnightNetwork: 'preview'`; `verifyStrict` checks the expected network against the backend's network (still `preprod` by default).
- Added the Midnight Preview deployments from 2 Dec 2026 (`midnight/deployments.preview.json`) and the Preview receipt (`receipts/preview-2026-12-02.md`). The earlier Preprod receipts and deployments are kept as history. The Preview `eligibility_v3` run in that receipt used the draft contract from the unmerged issuer-v3 work (PR #15), which is not part of this release.
- New guide: `docs/networks-and-endpoints.md`. Proof server docs updated for 9.0.2 and running without Docker.
- Unaudited. Not for real value.

## 1.1.1 — 27 Nov 2026

- Lean npm package: the Midnight proving keys (`midnight/managed/*/keys/*.prover`, about 200 MB) and `midnight/package.json` are no longer published (the tiny `.verifier` keys stay). The package drops from 51.9 MB packed / 206.9 MB unpacked to 1.7 MB packed / 2.7 MB unpacked, and installs 17 dependency packages. The offline backend, offline example and offline tests need none of them. To run real Midnight circuits or proving, clone the GitHub repository and run `npm ci && (cd midnight && npm ci)` (see `docs/getting-started.md`).
- Docs accuracy: `released` becomes true when the attester key holder says so (the delivery check is a witness the caller supplies, so the proof does not show delivery objectively happened); XRPL privacy wording softened (Confidential Transfers exist but do not work with escrows and were not enabled on mainnet as of 27 Nov 2026); added that an XRPL builder using Midnight must hold some NIGHT so a wallet can generate DUST for fees; noted Midnight mainnet is in a federated phase per IO and never described it as decentralized; new wording-guard test.
- Removed the `five-bells-condition` dependency. PREIMAGE-SHA-256 conditions are now built in (`src/crypto-condition.ts`, node:crypto only) and checked against committed reference vectors and a live XRPL testnet escrow. This drops 10 transitive packages from installs, including an unmaintained native add-on (`ed25519@0.0.4`) with a `node-gyp` install script.

## 1.1.0 — 27 Nov 2026

- Security fixes from the engineering review (CZ-001 to CZ-004, CZ-008): strict release in trusted policy party mode only, explicit evidence kinds, signed claims, strict Midnight verification, intent binding (IntentV2), one credential per escrow, payer-side default preimage holder. The SDK refuses mainnet release while the demo issuer is in use.
- [Security notice](SECURITY-NOTICE.md): the demo eligibility issuer is not secure (CZ-005); the mainnet `eligibility` instance must not be used with real value.
- End-to-end payment lifecycle tests (create, fund, prove, release, refund, timeout), run in CI.
- Unaudited. Not for real value.

## Earlier (Buildathon Wave 3) — Midnight Buildathon Wave 3 (Nov 2026)

- **27 Nov (draft, not reviewed, not deployed):** `eligibility_v3` replaces the demo credential signature with the Compact standard library's JubJub Schnorr verifier and compact-runtime's signer (CZ-005). v3 also fixes CZ-007 (expiry tied to block time through a one-day proof window), is wired into strict release and the SDK, and runs through the payment lifecycle tests. Plan: [docs/cz-005-issuer-replacement.md](docs/cz-005-issuer-replacement.md).
- **27 Nov:** End-to-end payment lifecycle tests (`test/lifecycle/`, `npm run test:lifecycle`, also part of `test:offline` and CI): create, fund, prove, release, refund and timeout paths. They use the real SDK, the compiled `eligibility_v2` circuit and real XRPL crypto-conditions against an in-memory XRPL ledger and a local Midnight read. No network and no real funds.
- **26 Nov:** [Security notice](SECURITY-NOTICE.md): the demo eligibility issuer's signature is not secure (a holder of one credential can recover the issuer key). The eligibility contract already deployed on Midnight mainnet (13 Nov 2026) uses that issuer and must not be used with real value. There is no known real-value use.
- **26 Nov:** P0 hardening for test networks: trusted policy party release mode, explicit evidence kinds (local runs no longer claim a zero-knowledge proof), signed claims, strict verification, intent binding, one credential per escrow, and a payer-side default preimage holder. The SDK refuses mainnet release while the demo issuer is in use.
- **13 Nov:** All four Compact contracts deployed on Midnight mainnet, each with one proof or attest call. The mainnet `eligibility` instance used the insecure demo issuer (placeholder XRPL accounts, no real escrow, no `reveal`) and must not be used with real value. Addresses and explorer links are in the README and in [`midnight/deployments.mainnet.json`](midnight/deployments.mainnet.json). Unaudited. Not for real value.
- **12 Nov:** GitHub Actions CI: installs Compact 0.36.0, compiles all four contracts and checks the committed `midnight/managed/` artifacts match, builds the SDK, type-checks witnesses, runs the offline tests and local circuit runs; live XRPL testnet test as a best-effort job.
- **12 Nov:** Contract simulator tests (`test/templates.test.mjs`) for `condition`, `age_over`, `balance_above` (pass and refuse cases) and eligibility `prove`/`reveal` through typed witnesses.
- **12 Nov:** `midnight/witnesses.ts`: typed witness implementations for all four contracts.
- **12 Nov:** Full eligibility flow ran live on Preprod ledger 9 with an XRPL testnet escrow release ([receipts](receipts/ledger9-preprod-2026-11-12.md)); corvuszk.com/demo replay page and 72-second video.
- **12 Nov:** README rebuilt for reviewers (quick-start, contract table, architecture diagram, private vs public state). Security model moved to [docs/security-model.md](docs/security-model.md); alternatives and costs to [docs/alternatives-and-costs.md](docs/alternatives-and-costs.md).
- **11 Nov:** Upgraded to Midnight Preprod ledger 9 (Compact 0.36.0, Midnight.js 5.0.0, Wallet SDK 2.0.0, proof server 9.0.0); redeployed the three templates with one proof call each ([receipts](receipts/ledger9-preprod-2026-11-11.md)).
- **6 Nov:** `eligibility` contract (mock-issuer Schnorr check, one-time escrow-bound nullifier, prove → reveal); first live run on ledger 8 ([docs/live-run.md](docs/live-run.md)).

## 1.0.1 — 5 Nov 2026

- First public release: TypeScript SDK, `condition` / `age_over` / `balance_above` Compact templates, XRPL escrow helpers, Preprod deployments, landing page.
