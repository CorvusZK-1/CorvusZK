# What's included (CorvusZK)

Honest inventory of this toolkit as of **`corvuszk@1.5.0` (26 Dec 2026)**. Four original Compact contracts live on Midnight mainnet (13 Nov 2026). Midnight Preview is the live test network. Unaudited. Not for real value. The SDK refuses mainnet release (`mainnet-not-supported`). The full eligibility + XRPL escrow release path has been proven on Midnight Preview + XRPL testnet (including merged `eligibility_v3` on 23 Dec 2026) and, earlier, on Midnight Preprod + XRPL testnet. 1.5.0 adds TokenEscrow amounts and threshold-only `allowReveal: false`. 1.4.0 added optional k-of-n threshold preimage release. Apache-2.0. Not affiliated with Ripple, the XRPL Foundation, or the Midnight Foundation. Trusted-party release model, with an optional k-of-n threshold trust model.

## Included

| Item | Notes |
|---|---|
| TypeScript SDK (`src/`, builds to `dist/`) | Non-custodial. Never holds funds, keys, or fulfillments. Optional k-of-n threshold preimage release (`src/shamir.ts`, `src/threshold-release.ts`): independent verifiers hold Shamir shares, check Midnight proof eligibility without requiring public on-chain preimage revelation, claim the credential before releasing a share, and `k` shares reconstruct the preimage. Dealer/setup still matters: if the dealer keeps the preimage, or `k` verifiers collude, or `reveal()` is called, the preimage is revealed. Guide: [docs/threshold-release.md](docs/threshold-release.md). Demo: `npm run example:threshold` after `(cd midnight && npm ci)`. |
| Compact contracts | `condition`, `balance_above`, `age_over`, `eligibility`, `eligibility_v2`, and `eligibility_v3` under `contracts/` |
| Eligibility template | `contracts/eligibility.compact`: mock Schnorr issuer, one-time nullifier bound to XRPL owner, offer sequence, destination, and preimage commitment. Historical Preprod ledger 9 run with an XRPL testnet escrow release on 12 Nov 2026 ([receipts/ledger9-preprod-2026-11-12.md](receipts/ledger9-preprod-2026-11-12.md)); first live run on ledger 8, 6 Nov 2026 ([docs/live-run.md](docs/live-run.md)). `eligibility_v3` (PR #15, 1.3.0) uses Compact stdlib JubJub Schnorr and a one-day block-time proof window; live Preview run on 23 Dec 2026 ([receipts/preview-2026-12-23-v3.md](receipts/preview-2026-12-23-v3.md)). Unaudited. |
| Compiled circuit artifacts | `midnight/managed/` contract code, ZKIR, compiler info and the small verifier keys are in the npm package. The proving keys (about 200 MB) and `midnight/package.json` are **not**; get them from the GitHub repository (clone it, then `npm ci && (cd midnight && npm ci)`) for `npm run simulate` and real proving. |
| Live Midnight Preview contracts (ledger 9) | Templates deployed 2 Dec 2026 (`midnight/deployments.preview.json`, [receipts/preview-2026-12-02.md](receipts/preview-2026-12-02.md)). Merged `eligibility_v3` full flow on 23 Dec 2026 ([receipts/preview-2026-12-23-v3.md](receipts/preview-2026-12-23-v3.md)). |
| Historical Midnight Preprod contracts (ledger 9, deployed 11–12 Nov 2026) | Addresses and tx hashes in `midnight/deployments.preprod.json` and the links below; ledger 8 history (3 Nov) under `ledger8History`. Blockfrost closes Preprod on 30 Dec 2026. |
| Live Midnight **mainnet** contracts (13 Nov 2026) | All four contracts. Addresses and proof transactions in `midnight/deployments.mainnet.json` and the README deployed-contracts table. Unaudited. Not for real value. The mainnet `eligibility` instance is a demonstration only (mock issuer, no real XRPL escrow, no `reveal`). |
| **On-chain submit from the SDK** | `MidnightBackend.submitOnChain` → `midnight/sdk-bridge.mjs` `submitCallTx` (bounded wallet sync; no redeploy) |
| XRPL escrow helpers | Create crypto-condition escrow for XRP or XLS-85 IOU/MPT amounts; finish only after a proof verifies. IOU create checks `lsfAllowTrustLineLocking`. |
| eligibility_v3 spec | [docs/eligibility-v3-spec.md](docs/eligibility-v3-spec.md) — ledger, hashes, nullifiers, `s + n` note, threat model |
| Docs | `docs/getting-started.md`, `docs/templates.md`, `docs/xrpl-escrow-flow.md`, `docs/threshold-release.md`, `docs/on-chain-submit.md`, `docs/proof-server.md`, `SECURITY.md`, this file, `README.md` |
| Offline example | `examples/escrow-offline.mjs` (`npm run example:offline`) |
| Threshold release demo | `examples/threshold-release-demo.mjs` (`npm run example:threshold`) — offline 2-of-3; `--live` uses the XRPL testnet faucet with a simulated Midnight check. Needs `(cd midnight && npm ci)` so `midnight/eligibility.mjs` can load the Compact runtime. |
| Offline demo | `npm run demo:offline` — no network, no money |
| Optional web demo | `npm run demo` — uses free XRPL testnet faucet |
| Midnight scripts | Deploy / attest / e2e / `submit-onchain.mjs` / `live-eligibility-v3.mjs` under `midnight/` for Preview (`MIDNIGHT_NETWORK=preview`) |

### Ledger 9 status

**Live on Midnight Preview ledger 9.** Templates deployed 2 Dec 2026. Merged `eligibility_v3` ran prove → reveal → XRPL testnet EscrowFinish on 23 Dec 2026. Setup: `MIDNIGHT_NETWORK=preview`, Midnight-hosted endpoints, proof server 9.0.2. See [docs/networks-and-endpoints.md](docs/networks-and-endpoints.md).

**Historical: Midnight Preprod ledger 9 since 11 Nov 2026 (about 6:47–6:55 PM PT).** Code upgraded the same day to Wallet SDK 2.0.0, Midnight.js 5.0.0, Compact 0.36.0 and proof server 9.0.0. The throwaway test wallet's free test NIGHT was re-registered for DUST, the three templates were redeployed, and one ZK proof call was submitted to each; the Preprod indexer reports all three calls as SUCCESS. On **12 Nov 2026** (2:55 AM PT) the eligibility template and the XRPL escrow release were also run live on ledger 9 ([receipts](receipts/ledger9-preprod-2026-11-12.md)). The older ledger 8 records (3–6 Nov 2026) are kept under `ledger8History` in `midnight/deployments.preprod.json`.

**Live on Midnight mainnet since 13 Nov 2026.** All four contracts have a mainnet address and at least one proof or attest call. Unaudited. Not for real value. The mainnet `eligibility` instance did not run `reveal` and is not bound to a real XRPL escrow. Addresses: [`midnight/deployments.mainnet.json`](midnight/deployments.mainnet.json) and the README deployed-contracts table.

- `condition` contract: https://preprod.midnightexplorer.com/contracts/b6f78efb34e84b8809267764f0f62eaab5f375c845cc57a64a63b700dde04df3
  - deploy tx: https://preprod.midnightexplorer.com/transactions/1c24472691745fea4b864140613a44be6f588fcda8ab6d1f20e6ae73873f437c
  - `attest` (ZK proof) tx: https://preprod.midnightexplorer.com/transactions/c974a56ea2e257d09701d55c9d82cc6a9dcb7231d565a6324dd0c5b6e343847f
- `age_over` contract: https://preprod.midnightexplorer.com/contracts/838bb8f23e4413da672fdae86d29c7918da2dab8ab6e32ff9c824357127ea16f
  - deploy tx: https://preprod.midnightexplorer.com/transactions/94a06463280aa11934e4659903d28e0e54afaf830ba728489b932890d99dfa82
  - `prove` (ZK proof) tx: https://preprod.midnightexplorer.com/transactions/fb86e2539597ce7934c10cfc528ea890c4ed2513af25756e2b27218ba59ada89
- `balance_above` contract: https://preprod.midnightexplorer.com/contracts/7eab336024024dfec2787023d0ee5af56818d9199425bb76f1b756570f04284b
  - deploy tx: https://preprod.midnightexplorer.com/transactions/1aab88403471888ef9ab5ab499ca3b3f07fa9e06eb4817f3ba09a12ed60cde80
  - `prove` (ZK proof) tx: https://preprod.midnightexplorer.com/transactions/e14168707c2f48a3edd0a5f7bdaaa0aef1cf51c13da456763da1f22b28fabd4f

### Explorer links from the ledger 8 run (3–6 Nov 2026, before the 9 Nov network upgrade)

- Condition contract: https://preprod.midnightexplorer.com/contracts/45563d2ede4887717968e51405bc4d9993dd7082959c59cda72755c500cd52f5
- Attest (ZK) tx: https://preprod.midnightexplorer.com/transactions/311bfb859032f9fa5c1391eaf7055ff5e3956d418fbbdfd9fcd0e564dee17eda
- XRPL escrow released after that proof: https://testnet.xrpl.org/transactions/A289E64FA9FCB6F6CBD70AD6F86F2D3556B0444726A3425087423DF3315D40AE

## Not included

| Item | Status |
|---|---|
| Midnight **mainnet** SDK `submitOnChain` | Not shipped. Contracts are deployed on mainnet (see above); the SDK `submitOnChain` path is for test networks (Preview recommended). Mainnet release refused (`mainnet-not-supported`). Unaudited. Not for real value. |
| Hosted proof relay / monitoring SaaS | Not built. Self-host the proof server (see `docs/proof-server.md`). |
| Registered domain | **corvuszk.com** registered (Porkbun, paid through 5 Nov 2027). Trademark not filed. |
| Wallet seeds, tokens, or other secrets | Never ship in this package. Preview needs no Blockfrost token. Keep wallet files gitignored. |
| Custodial service or money movement | Deliberately out of scope. XRP stays in the payer's own XRPL escrow. |
| Regulated KYC / XRPL Credential object | Not shipped. The eligibility example is a labeled mock. |
| XRPL-enforced Midnight proof | Not shipped. XRPL checks the crypto-condition preimage only. |

## Two backends (know the difference)

- **`LocalSimulationBackend`** — signed attestation for local/dev. **Not zero-knowledge.** Fine for learning the escrow flow.
- **`MidnightBackend`** — real Compact circuits (`mode: 'local-circuits'` by default). `mode: 'preview'` attaches live Preview contract addresses. **`submitOnChain`** posts a new Preview `callTx` against the ledger 9 Preview deployments when a proof server + funded synced wallet with DUST are available (fails fast otherwise; default sync cap 90s).

## Try it in 5 minutes (no money)

Requires Node 22.18+ for the local Compact circuits and tests (Node 24 in CI). The SDK alone can run on Node 20+.

```bash
npm install && npm run build
npm run demo:offline
```

Optional next steps:

```bash
npm test                 # unit tests + one live XRPL testnet escrow test
cd midnight && npm ci && cd .. && npm run simulate   # real Compact circuits locally
```

On-chain submit (needs `MIDNIGHT_NETWORK=preview`, proof server 9.0.2, funded Preview wallet — see `docs/on-chain-submit.md`):

```bash
MIDNIGHT_NETWORK=preview node midnight/submit-onchain.mjs --template age_over --dry-run
```

## Licence

Apache-2.0. See `README.md` for dependency licences.
