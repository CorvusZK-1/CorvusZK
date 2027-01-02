# Getting started with CorvusZK

Five-minute path for a TypeScript developer who wants **proof-gated XRPL escrow** without touching mainnet money. Node 22.18+ is required for the local Compact circuits and tests (Node 24 in CI). The SDK alone can run on Node 20+.

## What this is

CorvusZK is a **developer toolkit**, not a bank product and not a custodial wallet. Your app (or your user’s wallet) creates a normal XRPL crypto-condition escrow. CorvusZK proves a private claim on Midnight (age over N, balance above X, or a condition met), then your app finishes the escrow only if that proof verifies.

Funds never sit with CorvusZK. Secrets and fulfillments stay with the caller.

Current version: `corvuszk@1.7.2` (1 Jan 2027). Previous version: `corvuszk@1.7.1` (1 Jan 2027). 1.7.2 hardens Batch preflight token checks: MPT lock/auth flags, IOU `peer_authorized`, trust-line limits, MPT RequireAuth and issuance lock, deep-freeze-only IOU finish checks, and `publicFulfillments` when a validated outer Batch is not `tesSUCCESS`. Previous 1.7.1 is a Batch security fix: a failed ALLORNOTHING batch publishes inner fulfillments, so leftover escrows could later be finished individually. Funds can only go to the fixed destination or back to the payer. Threshold preimages became public early. `releaseBatch` now runs a fresh validated-ledger preflight, optional `requireDepositAuthDestination`, threshold opt-in `acknowledgeThresholdBatch`, and a `publicFulfillments` report. Fulfillments are still public after a failed batch; DepositAuth mode only limits who can use them. Previous 1.7.0 added XRPL Batch release (XLS-56, BatchV1_1 + fixBatchV1_2): `releaseBatch` / `BatchReleaseCoordinator` finish 2–8 escrows in one ALLORNOTHING `Batch` after per-escrow eligibility proofs ([batch-release.md](batch-release.md), `npm run example:batch-release`, `npm run example:batch-release-negative`). Limits: 2–8 escrows per batch; single account only (no `BatchSigners`); each escrow needs its own eligibility proof; all-or-nothing atomicity is on the XRPL side only (Midnight eligibility stays off-ledger); Midnight eligibility is simulated in the batch demos; testnet only; unaudited; mainnet refused (`mainnet-not-supported`). Live testnet hashes: outer Batch [`ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4`](https://testnet.xrpl.org/transactions/ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4); inner EscrowFinish [`94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C`](https://testnet.xrpl.org/transactions/94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C) (XRP), [`E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52`](https://testnet.xrpl.org/transactions/E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52) (XRP), [`273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8`](https://testnet.xrpl.org/transactions/273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8) (IOU). Previous 1.6.0 upgrades Compact toolchain 0.37.0 (language 0.29.0), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0, Ledger 9, and proof server 9.0.2, matching the [Midnight support matrix](https://docs.midnight.network/relnotes/support-matrix), and ships recompiled artifacts. Midnight.js 6 refuses contracts compiled with Compact 0.36.0. A recompile can change circuit artifact IDs in general, but this 0.37.0 recompile left the committed verifier keys for all six contracts unchanged, so `circuitArtifactId` values match 1.5.0. Existing on-chain deployments still need the 0.37.0 artifacts before Midnight.js 6 will attach. Previous 1.5.0 added XLS-85 TokenEscrow amounts (IOU / MPT), IntentV3 binding, and `eligibility_v3` `allowReveal: false` for threshold-only release ([eligibility-v3-spec.md](eligibility-v3-spec.md), `npm run example:token-escrow`). 1.4.0 added optional k-of-n threshold preimage release ([threshold-release.md](threshold-release.md), `npm run example:threshold`). This remains a k-of-n threshold trust model. All four original Compact contracts are live on Midnight mainnet (13 Nov 2026). Unaudited. Not for real value. The SDK refuses mainnet release (`mainnet-not-supported`). The eligibility contract already deployed on Midnight mainnet uses the insecure demo issuer and must not be used with real value ([SECURITY-NOTICE.md](../SECURITY-NOTICE.md)). `eligibility_v3` is on `main` and shipped in 1.3.0; it is unaudited and awaiting outside cryptographic review. The full eligibility prove → reveal → XRPL EscrowFinish path has been proven on Midnight Preview + XRPL testnet (29 Dec 2026; Preview contract `60ab8468028df161dec16b348c18cf3e5367abcadc20d6d9d25696f266d11f00`, XRPL EscrowFinish `B4E5C3CF3D83A11587D271D6D870C43B235201FDABB83CB453B1471EC820B120`), earlier on 23 Dec 2026 with merged `eligibility_v3`, and, earlier still, on Midnight Preprod + XRPL testnet. Addresses and explorer links are in the [README deployed-contracts table](../README.md#deployed-contracts).

## Before you use Midnight

- **You need NIGHT.** An XRPL builder who runs the Midnight half must hold some NIGHT so a wallet can generate DUST, which pays Midnight fees. There is no pay-with-XRP option. The offline backend needs none of this.
- **Network stage.** Per IO, Midnight mainnet is in a federated phase (checked 27 Nov 2026; re-check). Do not read it as a statement about how decentralized the network is.
- **XRPL privacy today.** XRPL Confidential Transfers exist but do not work with escrows and were not enabled on mainnet as of 27 Nov 2026.

## Pick a backend

| Backend | ZK? | Needs | Use for |
|---|---|---|---|
| `LocalSimulationBackend` | No (signed attestation) | Just `npm install` | Learning the API, unit tests, offline demos |
| `MidnightBackend` `local-circuits` | Yes (Compact circuits) | `cd midnight && npm ci` | Real circuit prove/verify on your machine |
| `MidnightBackend` `preview` + `submitOnChain` | Yes + on-chain callTx | `MIDNIGHT_NETWORK=preview` (Midnight-hosted endpoints, no token), proof server 9.0.2, funded synced wallet with DUST | Posting a new attest/prove against already-deployed Preview contracts |

## Step 1 — install and prove offline (no money, no network)

```bash
npm install && npm run build
npm run demo:offline
(cd midnight && npm ci)   # threshold demo loads midnight/eligibility.mjs
npm run example:threshold
```

Or copy [examples/escrow-offline.mjs](../examples/escrow-offline.mjs). The threshold demo is [examples/threshold-release-demo.mjs](../examples/threshold-release-demo.mjs). It needs the Midnight runtime packages from `midnight/package.json` (`(cd midnight && npm ci)`), including for `--live`.

## Step 2 — unit + XRPL testnet escrow

```bash
npm test
```

One test creates and finishes a real XRPL **testnet** escrow after a simulation proof. No mainnet, no paid faucets.

## Step 3 — real Compact circuits locally

This step needs the full repository, not the npm package. The npm package is lean (about 1.7 MB): it leaves out the Midnight proving keys (`*.prover`, about 200 MB) and `midnight/package.json`. The small verifier keys are included. To run real circuits or prove on Midnight:

```bash
git clone https://github.com/CorvusZK-1/CorvusZK && cd CorvusZK
npm ci && (cd midnight && npm ci)
npm run simulate
```

The proving keys are in `midnight/managed/*/keys/` in the repository. You can also regenerate them with `compact update 0.37.0 && npm run compile:contracts` (needs the Compact toolchain 0.37.0).

Then in code:

```ts
import { MidnightBackend, proveAgeOver } from 'corvuszk';

const backend = new MidnightBackend({
  mode: 'preview', // Midnight-hosted Preview endpoints; no Blockfrost token
});
const proof = await proveAgeOver(backend, 1990, 18, 2026, 'dev-salt');
```

## Step 4 — on-chain Preview submit (optional)

See [on-chain-submit.md](on-chain-submit.md), [proof-server.md](proof-server.md), and [networks-and-endpoints.md](networks-and-endpoints.md). Set `MIDNIGHT_NETWORK=preview`. Fresh **new** contract deploys still go through `midnight/deploy.mjs` / `ensure-pipeline.sh`, not the SDK. Blockfrost closes Midnight Preprod on 30 Dec 2026; historical Preprod receipts stay valid.

## Commitment caveat (read once)

- Simulation `commit()` uses **SHA-256**.
- Compact templates use **`persistentHash`**.
- Those commitments are **not interchangeable**. `MidnightBackend` rewrites `Proof.claim.commitment` to the Compact commitment for circuit proofs.

`age_over` and `balance_above` still do not check an issuer. `npm run example:eligibility` runs a labeled mock issuer and a one-time escrow nullifier locally. It is not a regulated credential and not a live Preview deployment. The README security model states the remaining trust assumptions. This is a trusted-party release model.

## Next docs

- [templates.md](templates.md) — the four Compact contracts in plain words  
- [xrpl-escrow-flow.md](xrpl-escrow-flow.md) — lock → prove → release  
- [threshold-release.md](threshold-release.md) — optional k-of-n preimage shares; still a threshold trust model  
- [batch-release.md](batch-release.md) — optional XRPL Batch release of 2..8 escrows; each escrow needs its own eligibility proof  
- [../WHAT-YOU-GET.md](../WHAT-YOU-GET.md) — honest included / not-included list  
