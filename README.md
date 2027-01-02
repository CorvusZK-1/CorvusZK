# CorvusZK

This project is built on the Midnight Network.

[![CI](https://github.com/CorvusZK-1/CorvusZK/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CorvusZK-1/CorvusZK/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/corvuszk.svg)](https://www.npmjs.com/package/corvuszk)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Compact 0.37.0](https://img.shields.io/badge/Compact-0.37.0-6f42c1)
![Midnight Preview ledger 9](https://img.shields.io/badge/Midnight-Preview%20ledger%209-222)
![Midnight Preprod ledger 9 (history)](https://img.shields.io/badge/Midnight-Preprod%20ledger%209%20(history)-lightgrey)
![Midnight Mainnet](https://img.shields.io/badge/Midnight-Mainnet-0a7)
![XRPL testnet](https://img.shields.io/badge/XRPL-testnet-0a7)

**Prove a private fact on Midnight, then release an XRPL escrow.** CorvusZK is an open-source TypeScript SDK plus Compact contracts that let an XRPL app hold payment in a standard XRPL escrow until a zero-knowledge check passes on Midnight: "this holder has a valid credential", "age over N", "balance above X", or "condition met". The private inputs never leave the holder's machine. CorvusZK never holds funds or keys. Escrows may lock native XRP or, with XLS-85 TokenEscrow, a trust-line IOU or MPT.

*Built on [Midnight](https://midnight.network) (Compact, Midnight.js, proof server) and the [XRP Ledger](https://xrpl.org). Midnight Buildathon Wave 3 entry.* Current version: [`corvuszk@1.7.2`](https://www.npmjs.com/package/corvuszk) (1 Jan 2027). 1.7.2 hardens Batch preflight token checks: MPT lock/auth flags, IOU `peer_authorized`, trust-line limits, MPT RequireAuth and issuance lock, deep-freeze-only IOU finish checks, and `publicFulfillments` when a validated outer Batch is not `tesSUCCESS`. Previous 1.7.1 is a Batch security fix: a failed ALLORNOTHING batch publishes inner fulfillments, so leftover escrows could later be finished individually. Funds can only go to the fixed destination or back to the payer. Threshold preimages became public early. `releaseBatch` now runs a fresh validated-ledger preflight, optional `requireDepositAuthDestination`, threshold opt-in `acknowledgeThresholdBatch`, and a `publicFulfillments` report. Fulfillments are still public after a failed batch; DepositAuth mode only limits who can use them. Previous 1.7.0 added XRPL Batch release (XLS-56, BatchV1_1 + fixBatchV1_2): `releaseBatch` / `BatchReleaseCoordinator` finish 2–8 escrows in one ALLORNOTHING `Batch` after per-escrow eligibility proofs. Limits: 2–8 escrows per batch; single account only (no `BatchSigners`); each escrow needs its own eligibility proof; all-or-nothing atomicity is on the XRPL side only (Midnight eligibility stays off-ledger); Midnight eligibility is simulated in the batch demos; testnet only; unaudited; mainnet refused (`mainnet-not-supported`). Live testnet evidence: outer Batch [`ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4`](https://testnet.xrpl.org/transactions/ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4); inner EscrowFinish [`94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C`](https://testnet.xrpl.org/transactions/94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C) (XRP), [`E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52`](https://testnet.xrpl.org/transactions/E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52) (XRP), [`273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8`](https://testnet.xrpl.org/transactions/273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8) (IOU). Previous 1.6.0 upgrades Compact 0.37.0, compact-runtime 0.22.0, Midnight.js 6.0.0, Ledger 9, and proof server 9.0.2, and ships recompiled artifacts. A recompile can change circuit artifact IDs in general, but this 0.37.0 recompile left the committed verifier keys for all six contracts unchanged, so `circuitArtifactId` values match 1.5.0. Existing on-chain deployments still need the 0.37.0 artifacts before Midnight.js 6 will attach. Previous 1.5.0 added TokenEscrow amounts (IOU / MPT), IntentV3 binding, and `eligibility_v3` `allowReveal: false` so a threshold quorum cannot be bypassed by on-chain `reveal()`. 1.4.0 added optional k-of-n threshold preimage release: independent verifiers hold Shamir shares of the XRPL `PREIMAGE-SHA-256` preimage, check Midnight proof eligibility without requiring public on-chain preimage revelation, claim the credential before releasing a share, and `k` shares reconstruct the preimage for `EscrowFinish`. This remains a k-of-n threshold trust model. All four original Compact contracts are live on Midnight mainnet (13 Nov 2026). The full eligibility + XRPL escrow release path (prove, reveal, and EscrowFinish) has been proven on Midnight Preprod + XRPL testnet (historical), on Midnight Preview + XRPL testnet with an earlier `eligibility_v3` draft (2 Dec 2026), again on Midnight Preview + XRPL testnet with `eligibility_v3` as merged on `main` (23 Dec 2026), and again on Midnight Preview + XRPL testnet on 29 Dec 2026 (Preview contract `60ab8468028df161dec16b348c18cf3e5367abcadc20d6d9d25696f266d11f00`, XRPL EscrowFinish `B4E5C3CF3D83A11587D271D6D870C43B235201FDABB83CB453B1471EC820B120`). `eligibility_v3` shipped in 1.3.0 after pull request #15; it is unaudited and awaiting outside cryptographic review. The SDK still refuses mainnet release (`mainnet-not-supported`). Midnight Preview is the live test network: `MIDNIGHT_NETWORK=preview` uses Midnight-hosted endpoints and needs no Blockfrost token. Blockfrost closes Midnight Preprod on 30 Dec 2026. Unaudited. Not for real value. Not affiliated with the Midnight Foundation, Ripple, or the XRPL Foundation.

> **Security notice (26 Nov 2026):** The eligibility contract already deployed on Midnight mainnet (13 Nov 2026) uses the insecure demo issuer and must not be used with real value. Anyone who holds one demo credential can recover the issuer's signing key. There is no known real-value use. Details: [SECURITY-NOTICE.md](SECURITY-NOTICE.md). `eligibility_v3` replaces that demo signature; it is still unaudited.

## Judge quick-start (5 minutes)

1. **See it run (1 min, nothing to install).** [corvuszk.com/demo](https://corvuszk.com/demo/) is a client-side simulated testnet sandbox for CorvusZK + Agent Ledger controls: spending limits, kill switch, hash-chained audit log, and sample compliance exports. No sign-up, no wallet, no real value. The historical 12 Nov 2026 Preprod + XRPL testnet replay (escrow locked → private `prove` → `reveal` → escrow released) is at [corvuszk.com/demo/replay](https://corvuszk.com/demo/replay/). A [72-second video](https://corvuszk.com/) is on the homepage. Later Preview runs are in the receipts below.
2. **Run the contracts locally (3 min, Node 22.18+ or 24, no wallet, no tokens).**
   ```bash
   git clone https://github.com/CorvusZK-1/CorvusZK && cd CorvusZK
   npm ci && (cd midnight && npm ci)
   npm run test:offline         # 238 offline tests: SDK units, TokenEscrow, Batch release, Shamir/threshold, eligibility circuit, simulator, adversarial, lifecycle
   npm run test:lifecycle       # payment lifecycle: create, fund, prove, release, refund, timeout (offline; v2 and v3)
   npm run simulate             # runs the compiled Compact circuits: pass and refuse cases
   npm run example:eligibility  # mock credential → prove → refusal before reveal → fulfillment from revealed state
   npm run example:threshold    # 2-of-3 threshold shares; one verifier offline; offline simulated XRPL
   npm run example:token-escrow # offline IOU/MPT TokenEscrow amounts, issuer flag check, Midnight v3 prove
   npm run example:batch-release # live XRPL testnet Batch release of 2+ escrows; Midnight check is simulated
   npm run example:batch-release-negative # live XRPL testnet Batch pre-check and inner-failure cases
   ```
3. **Recompile the contracts (1 min).** With the [Compact toolchain](https://docs.midnight.network/) installed: `compact update 0.37.0 && npm run compile:check`. It compiles all six contracts (`condition`, `age_over`, `balance_above`, `eligibility`, `eligibility_v2`, `eligibility_v3`) and checks the output matches the committed `midnight/managed/` artifacts byte for byte. [CI](https://github.com/CorvusZK-1/CorvusZK/actions/workflows/ci.yml) does the same on every push. The current stack is Compact toolchain 0.37.0 (language 0.29.0), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0, Ledger 9, and proof server 9.0.2. Midnight.js 6 refuses contracts compiled with Compact 0.36.0. A recompile can change circuit artifact IDs; pending intents from earlier versions must settle on the old version or be redeployed.
4. **Check the chain evidence.** The [deployed contracts table](#deployed-contracts) links every address and proof transaction.
5. **Read the limits.** [Security model](#security-model): what XRPL does and does not enforce, and who must be trusted.

### Where things are

| Path | What it is |
|---|---|
| [`contracts/`](contracts/) | Compact contracts: `eligibility`, `eligibility_v2`, `eligibility_v3`, `condition`, `age_over`, `balance_above` |
| [`midnight/witnesses.ts`](midnight/witnesses.ts) | Typed witness implementations (private inputs), checked against the compiler's generated types |
| [`midnight/managed/`](midnight/managed/) | Compiler output: TypeScript contract API, ZKIR circuits, proving and verifying keys (the large proving keys are in the repo only, not the npm package) |
| [`midnight/eligibility.mjs`](midnight/eligibility.mjs) | Mock issuer, Schnorr credential, XRPL preimage binding, `fulfillmentFromRevealedLedger`; v3 uses the Compact stdlib JubJub Schnorr issuer |
| [`midnight/sdk-bridge.mjs`](midnight/sdk-bridge.mjs), [`providers.mjs`](midnight/providers.mjs), [`wallet9.mjs`](midnight/wallet9.mjs) | Midnight.js provider stack: wallet, proof server, indexer, deploy, `callTx`, ledger reads |
| [`midnight/live-eligibility.mjs`](midnight/live-eligibility.mjs) | The end-to-end script behind the 12 Nov run (`npm run live:eligibility`) |
| [`midnight/live-eligibility-v3.mjs`](midnight/live-eligibility-v3.mjs) | The `eligibility_v3` live script (`npm run live:eligibility-v3`); follows `MIDNIGHT_NETWORK` |
| [`src/`](src/) | The TypeScript SDK (`MidnightBackend`, `LocalSimulationBackend`, XRPL escrow helpers, optional k-of-n threshold preimage release) |
| [`test/`](test/) | `templates.test.mjs` (contract simulator tests), `eligibility.test.mjs`, `unit.test.mjs`, `xrpl.integration.test.mjs` (live XRPL testnet), plus adversarial and lifecycle suites |
| [`docs/demo/`](docs/demo/) | The corvuszk.com/demo simulated sandbox; historical replay at [`docs/demo/replay/`](docs/demo/replay/) |

## Deployed contracts

Preview records are on **Midnight Preview, ledger 9** (testnet, free test tokens, Midnight-hosted endpoints, no Blockfrost token). The 23 Dec 2026 run used `eligibility_v3` as merged on `main`. The 2 Dec 2026 Preview records, including the earlier `eligibility_v3` draft instance, are kept as history. The Preprod records below are kept as history: they are on **Midnight Preprod, ledger 9** (testnet, free test tokens). Mainnet records are on **Midnight mainnet, ledger 9** (unaudited, not for real value). Machine-readable copies: [`midnight/deployments.preview.json`](midnight/deployments.preview.json), [`midnight/deployments.preprod.json`](midnight/deployments.preprod.json), [`midnight/deployments.mainnet.json`](midnight/deployments.mainnet.json). Receipts: [Preview v3, 23 Dec](receipts/preview-2026-12-23-v3.md); [Preview, 2 Dec](receipts/preview-2026-12-02.md); Preprod history: [11 Nov](receipts/ledger9-preprod-2026-11-11.md), [12 Nov](receipts/ledger9-preprod-2026-11-12.md).

| Network | Contract | Address | Proof transaction | Date (PT) |
|---|---|---|---|---|
| Preview | `eligibility_v3` (merged on `main` in PR #15; shipped in `corvuszk@1.3.0`; unaudited; full flow with XRPL testnet escrow release) | [`91329d016a131da53e79964ea1580e79ee7a762b853af1542b0d034329b838fb`](https://preview.midnightexplorer.com/contracts/91329d016a131da53e79964ea1580e79ee7a762b853af1542b0d034329b838fb) | [`prove`](https://preview.midnightexplorer.com/transactions/f7fae826f338d01f0a42f59400269c95712404db7dbfe90261d2bfb970c88b9c) · [`reveal`](https://preview.midnightexplorer.com/transactions/747f783a0e1c52e6ba611f91d0c644d8c68cb1129872ec2e58453b5a498618ff) | 23 Dec 2026 |
| Preview | `condition` | [`e16d37946b528ae072f86e36ce29363f14bce082f011529fb3c7abc2d526d587`](https://preview.midnightexplorer.com/contracts/e16d37946b528ae072f86e36ce29363f14bce082f011529fb3c7abc2d526d587) | [`attest`](https://preview.midnightexplorer.com/transactions/5d182bdcf60327ef1fb45afc15fc534d38e8d5017003a6d6089e92ff4c0123fa) | 2 Dec 2026 |
| Preview | `age_over` | [`28559ace6819adc272dd0f7a9fb7b63d17184adb700c447aec5589a1796c216a`](https://preview.midnightexplorer.com/contracts/28559ace6819adc272dd0f7a9fb7b63d17184adb700c447aec5589a1796c216a) | [`prove`](https://preview.midnightexplorer.com/transactions/b5d4eb5e0f9182e4294df7a8a80c9df39ae1435e5afcc998b2b1d5d4f0c58f16) | 2 Dec 2026 |
| Preview | `balance_above` | [`d423459f3e431d515956ff95728b5b356ba309d30b187bdea36caf59ef12d403`](https://preview.midnightexplorer.com/contracts/d423459f3e431d515956ff95728b5b356ba309d30b187bdea36caf59ef12d403) | [`prove`](https://preview.midnightexplorer.com/transactions/1e600ba72f642eb88f91c98f33e76f9575836f1932212e2e9e82eb68b1d374b2) | 2 Dec 2026 |
| Preview (history) | `eligibility_v3` (earlier draft used on 2 Dec; full flow with XRPL testnet escrow release) | [`21873dd75b667659f63cc23011b4dff6f2f59dc91d48ae829426941b827f6e6c`](https://preview.midnightexplorer.com/contracts/21873dd75b667659f63cc23011b4dff6f2f59dc91d48ae829426941b827f6e6c) | [`prove`](https://preview.midnightexplorer.com/transactions/8ceec0651d8da9e84a7de84d6c0fe893ce1c4834baaf20f24acae3aec212f9ad) · [`reveal`](https://preview.midnightexplorer.com/transactions/7139bba8aff6d4ff18f8f885677f217ae667e44c30d549c455c0a5ec1797e101) | 2 Dec 2026 |
| Preprod (history) | `eligibility` (one instance per escrow; this is the 12 Nov run's instance) | [`b8a7935e586c31800fc0b424c4f7e83d274c62d8dab3b63b77708d569ba0c1f2`](https://preprod.midnightexplorer.com/contracts/b8a7935e586c31800fc0b424c4f7e83d274c62d8dab3b63b77708d569ba0c1f2) | [`prove`](https://preprod.midnightexplorer.com/transactions/88a89d1df54979f400b991cf4b7e152dccacd18950cef3539af7d7f1611a3859) · [`reveal`](https://preprod.midnightexplorer.com/transactions/0cb52d18a22d6c2dccc588f7668c732efa96eb18316e4425363a71a7e382d586) | 12 Nov 2026 |
| Preprod (history) | `age_over` | [`838bb8f23e4413da672fdae86d29c7918da2dab8ab6e32ff9c824357127ea16f`](https://preprod.midnightexplorer.com/contracts/838bb8f23e4413da672fdae86d29c7918da2dab8ab6e32ff9c824357127ea16f) | [`prove` (11 Nov)](https://preprod.midnightexplorer.com/transactions/fb86e2539597ce7934c10cfc528ea890c4ed2513af25756e2b27218ba59ada89) · [`prove` (12 Nov)](https://preprod.midnightexplorer.com/transactions/cdd140eefcb38622f05de9091fd75d39331ff1143d46893aa61bfdaa91b9e455) | 11 Nov 2026 |
| Preprod (history) | `balance_above` | [`7eab336024024dfec2787023d0ee5af56818d9199425bb76f1b756570f04284b`](https://preprod.midnightexplorer.com/contracts/7eab336024024dfec2787023d0ee5af56818d9199425bb76f1b756570f04284b) | [`prove`](https://preprod.midnightexplorer.com/transactions/e14168707c2f48a3edd0a5f7bdaaa0aef1cf51c13da456763da1f22b28fabd4f) | 11 Nov 2026 |
| Preprod (history) | `condition` | [`b6f78efb34e84b8809267764f0f62eaab5f375c845cc57a64a63b700dde04df3`](https://preprod.midnightexplorer.com/contracts/b6f78efb34e84b8809267764f0f62eaab5f375c845cc57a64a63b700dde04df3) | [`attest`](https://preprod.midnightexplorer.com/transactions/c974a56ea2e257d09701d55c9d82cc6a9dcb7231d565a6324dd0c5b6e343847f) | 11 Nov 2026 |
| **Mainnet** | `condition` | [`18c57f073a57731fe6b9dac69f3604ebc7a4d0a6710ac99970d804a1ae6b470a`](https://www.midnightexplorer.com/contracts/18c57f073a57731fe6b9dac69f3604ebc7a4d0a6710ac99970d804a1ae6b470a) | [`attest`](https://www.midnightexplorer.com/transactions/53d53013bad4e36eda2531177ada92fb925b8cb86732b0de1d85def75ab633c4) | 13 Nov 2026 |
| **Mainnet** | `age_over` | [`7ac8e54d2fa8bf577bf3b6caa9e5f68de332e04264cf9f2a2a33f5fa6f785dfc`](https://www.midnightexplorer.com/contracts/7ac8e54d2fa8bf577bf3b6caa9e5f68de332e04264cf9f2a2a33f5fa6f785dfc) | [`prove`](https://www.midnightexplorer.com/transactions/83228532a1386132a1a8c8ea532b1f38d4283dd6d2ea4b437fdbf0da066e0bc0) | 13 Nov 2026 |
| **Mainnet** | `balance_above` | [`8e58143e993fad1400a409192199dd4eb742acfedec4f96e17199039049b05e0`](https://www.midnightexplorer.com/contracts/8e58143e993fad1400a409192199dd4eb742acfedec4f96e17199039049b05e0) | [`prove`](https://www.midnightexplorer.com/transactions/44e9e0c63348d309d68d8edac164a0f9b744326ccd4e42e49c887df6585c790f) | 13 Nov 2026 |
| **Mainnet** | `eligibility` (insecure demo issuer; must not be used with real value; no real XRPL escrow, no `reveal`) | [`8990d6387c095310a91d83ef47f2d3019023f6077a4f50526faf4b23aa148ad3`](https://www.midnightexplorer.com/contracts/8990d6387c095310a91d83ef47f2d3019023f6077a4f50526faf4b23aa148ad3) | [`prove`](https://www.midnightexplorer.com/transactions/222476605d263d66a7856888d1cc8dcba26315d5c7677c5b73cd248fbed0a776) | 13 Nov 2026 |

XRPL testnet side of the 23 Dec Preview `eligibility_v3` run: [`EscrowCreate`](https://testnet.xrpl.org/transactions/F5B7915F382A912BB3A51B8BD522ADA506C285EBCCE015AF3EDC9ECF4AFB17D4) and [`EscrowFinish`](https://testnet.xrpl.org/transactions/8BB56426AA37658999C44A87A6D3BECE118E6BB63D7121A8B377F74D7AC3D1BA) (`tesSUCCESS`). Midnight deploy: [`7987ae9763b1620918b9c3582750ca87ad91b2f405191adc1ca7eedc467e897b`](https://preview.midnightexplorer.com/transactions/7987ae9763b1620918b9c3582750ca87ad91b2f405191adc1ca7eedc467e897b). XRPL testnet side of the 2 Dec Preview run (earlier `eligibility_v3` draft): [`EscrowCreate`](https://testnet.xrpl.org/transactions/67C110503852967946ACF8BD68A5DF2359CC4F02E0C85EC2850DC4388288D038) and [`EscrowFinish`](https://testnet.xrpl.org/transactions/C92358FCE74FC2C187B32C26EEFBBA2CE221606890DC3DFB87B23E6B44A15F56) (`tesSUCCESS`). XRPL testnet side of the 12 Nov Preprod run (history): [`EscrowCreate`](https://testnet.xrpl.org/transactions/593F1F56ED7AD8FB7C4C4DF7D78EF2DE41AC3DE085DC476BC30B348F350FAB41) (20 test XRP) and [`EscrowFinish`](https://testnet.xrpl.org/transactions/194F5D8FD89AFF3E95ACC7A140D2ED2AB6129EA7E6A73A2C7A2A0BAE6634354C) (`tesSUCCESS`), about 88 seconds apart. Older ledger 8 records (3–6 Nov 2026) are kept under `ledger8History` in the deployments file and in [docs/live-run.md](docs/live-run.md).

## Architecture

```mermaid
flowchart LR
  subgraph XRPL["XRP Ledger (testnet)"]
    E1["EscrowCreate<br/>condition = SHA-256(preimage)<br/>XRP locked, fixed destination"]
    E2["EscrowFinish<br/>XRPL checks the preimage"]
  end
  subgraph Holder["Holder's machine (private)"]
    W["Witnesses: holder secret,<br/>credential expiry, issuer signature"]
    PS["Local proof server"]
  end
  subgraph Midnight["Midnight (Preview)"]
    C["eligibility contract<br/>public: issuer key, escrow binding,<br/>preimage commitment"]
    P["prove(): verify credential in-circuit,<br/>record proven + one-time nullifier"]
    R["reveal(): only after prove(),<br/>publish the release preimage"]
  end
  Payer["Payer wallet"] --> E1
  Policy["Payer-side policy party<br/>samples the preimage (default)"] -->|"commitment only"| C
  Policy -->|"condition only"| Payer
  W --> PS -->|"proof transaction, no private data"| P
  C --> P --> R
  R -->|"indexer read"| SDK["CorvusZK SDK<br/>fulfillmentFromRevealedLedger"]
  SDK --> E2
  E1 -.->|"same condition"| E2
```

By default the payer-side policy party samples the preimage. It can finish without Midnight, which pays the fixed destination early, or withhold, in which case the payer is refunded after `CancelAfter`. XRPL does not read Midnight: the link is the crypto-condition. This is a trusted-party release: the payer side holds the unlock code by default, and if it is never used the deal refunds to the payer after `CancelAfter`. Details: [Security model](#security-model).

An optional **k-of-n threshold release** path splits that preimage with Shamir sharing so no single verifier holds it. At least `k` verifiers must independently check that the Midnight eligibility proof succeeded (`proven`) and that the XRPL escrow matches, without requiring `reveal()` or publishing the preimage on Midnight. Deploy `eligibility_v3` with `allowReveal: false` and pass `requireThresholdOnly: true` so `reveal()` cannot publish the preimage and bypass the quorum. Pre-1.5.0 deployments still expose `reveal()`. This remains a threshold trust model. XRPL still checks only the SHA-256 preimage. See [docs/threshold-release.md](docs/threshold-release.md) and [docs/eligibility-v3-spec.md](docs/eligibility-v3-spec.md).

### Private vs public state (Midnight's two ledgers)

Midnight splits each contract into private state, kept on the user's machine and fed to circuits as witnesses, and public ledger state on chain. Only values a circuit explicitly `disclose()`s become public.

| Contract | Private (witness, stays on the holder's machine) | Public (on the Midnight ledger) |
|---|---|---|
| `eligibility` / `eligibility_v2` / `eligibility_v3` | holder secret, credential expiry, issuer signature (nonce point, scalar), release preimage until `reveal` | issuer public key, credential type, as-of date, XRPL owner / sequence / destination, preimage commitment, `proven`, nullifier, preimage after `reveal` |
| `age_over` | birth year, salt | minimum age, as-of year, birth-year commitment, `proven` |
| `balance_above` | balance, salt | threshold, balance commitment, `proven` |
| `condition` | attester secret, "delivered" flag | attester commitment, escrow id, `released` |
| XRPL escrow | — | amount, payer, destination, condition, finish time (XRPL fields are always public) |

## Status (honest)

| Part | State |
|---|---|
| Compact contracts | Compile with Compact 0.37.0 (language 0.29.0, compact-runtime 0.22.0, ledger 9). Midnight.js 6.0.0, Wallet SDK 2.0.1, and proof server 9.0.2 match the Midnight support matrix. CI recompiles them and checks the committed artifacts match. `eligibility_v3` is on `main` (shipped in 1.3.0). Previous 1.5.0 added constructor flag `allowReveal`; recompile and redeploy to use threshold-only mode. A recompile can change circuit artifact IDs in general, but this 0.37.0 recompile left the committed verifier keys for all six contracts unchanged, so `circuitArtifactId` values match 1.5.0. Existing on-chain deployments still need the 0.37.0 artifacts before Midnight.js 6 will attach. |
| Eligibility + XRPL escrow release | **Ran live on Midnight Preview + XRPL testnet on 29 Dec 2026** (Preview contract `60ab8468028df161dec16b348c18cf3e5367abcadc20d6d9d25696f266d11f00`, XRPL EscrowFinish `B4E5C3CF3D83A11587D271D6D870C43B235201FDABB83CB453B1471EC820B120`). Earlier live run on 23 Dec 2026 used merged `eligibility_v3` (receipts above). Earlier Preview run on 2 Dec 2026 used a draft of that contract. First Preprod ledger 9 run was 12 Nov 2026; first ledger 8 run was 6 Nov 2026. Preprod receipts are history. The v1/v2 issuer is a labeled **mock**, not a regulated KYC provider and not an XRPL Credential (XLS-70) object. |
| `condition`, `age_over`, `balance_above` | Deployed on Preview ledger 9 on 2 Dec 2026, one proof call each. Historical Preprod deploys: 11 Nov 2026, one proof call each (`age_over` proved again on 12 Nov). Deployed on Midnight mainnet on 13 Nov 2026, one proof call each. |
| Tests | `npm run test:offline` runs **223/223** tests (SDK units, TokenEscrow / IntentV3, Batch release, Shamir/threshold release, eligibility circuit, simulator tests, adversarial, payment lifecycle for v2 and v3). The live XRPL testnet escrow test runs as a separate best-effort CI job because it depends on the public faucet. CI does not run live Midnight transactions (that needs a funded wallet and a proof server). |
| `MidnightBackend` (SDK) | Runs the compiled circuits locally (`local-circuits`), attaches Preview or Preprod addresses (`preview` / `preprod`), posts a `callTx` (`submitOnChain`), and deploys / calls / reads eligibility instances, including `contractVersion: 3`. |
| `LocalSimulationBackend` | Ed25519-signed attestation for learning the API offline. **Not zero-knowledge.** |
| Midnight mainnet | **Live for the four original contracts** on 13 Nov 2026. `condition`, `age_over`, and `balance_above` each have one proof call. Addresses and explorer links are in the table above and in [`midnight/deployments.mainnet.json`](midnight/deployments.mainnet.json). An `eligibility` instance was deployed later the same day with one `prove` call (placeholder XRPL accounts, no real escrow, no `reveal`). **That mainnet eligibility contract uses the insecure demo issuer and must not be used with real value.** See [SECURITY-NOTICE.md](SECURITY-NOTICE.md). The SDK refuses mainnet release (`mainnet-not-supported`). Unaudited. |
| Frontend | [corvuszk.com/demo](https://corvuszk.com/demo/) is a client-side simulated testnet sandbox. The 12 Nov Preprod replay with explorer links and live XRPL lookups is at [corvuszk.com/demo/replay](https://corvuszk.com/demo/replay/). A wallet-connected live page is not built yet. |
| Users / revenue | None yet. |

## Security model

Short version. The full write-up, with tables for each check and replay case, is in [docs/security-model.md](docs/security-model.md).

- **How the chains connect.** The XRPL escrow condition is SHA-256 of a 32-byte preimage. The eligibility contract stores a commitment to that preimage (not the preimage), plus the escrow's owner, sequence and destination. `prove()` checks the issuer's signature in-circuit and records a one-time nullifier bound to that escrow. `reveal()` only works after `prove()` and only for the committed preimage. The SDK then rebuilds the XRPL fulfillment from the revealed ledger state.
- **What XRPL enforces.** Only the crypto-condition, the fixed destination and the time bounds. XRPL does not verify the Midnight proof. CorvusZK runs in **trusted policy party** mode: the party that sampled the preimage (by default the payer-side policy party) can finish without Midnight, which pays the fixed destination early, or withhold, in which case the payer is refunded after `CancelAfter`. It must be trusted to release only after the proof. In plain terms, this is a trusted-party release: the payer side holds the unlock code by default, and the deal refunds to the payer on timeout.
- **Optional threshold release.** `splitPreimage` / `ThresholdVerifier` / `releaseThreshold` split the 32-byte preimage across `n` verifiers. Threshold verification gates share release on a successful Midnight proof (`proven`) without requiring the preimage to be revealed on-chain. Any `k` honest verifiers can reconstruct it after independent checks; fewer than `k` shares cannot. On `eligibility_v3` with `allowReveal: false`, `reveal()` is refused, so the preimage cannot be published to bypass the quorum. Pass `requireThresholdOnly: true` so verifiers check that flag. Deployments from before 1.5.0 still expose `reveal()`. The dealer must discard the preimage after splitting. `releaseStrict` still requires the revealed preimage. This is a k-of-n threshold trust model. Full write-up: [docs/threshold-release.md](docs/threshold-release.md).
- **Optional Batch release.** `releaseBatch` / `BatchReleaseCoordinator` finish 2 to 8 escrows in one XRPL `Batch` (XLS-56, BatchV1_1 + fixBatchV1_2) after the same per-escrow strict gates. Default mode is ALLORNOTHING. `releaseBatch` runs the strict policy inspection and `verifyStrict` for each escrow request, so each escrow needs its own eligibility proof. The outer Batch can return `tesSUCCESS` when inner finishes fail, so each inner hash is checked. A failed Batch still publishes every inner fulfillment; DepositAuth mode (`requireDepositAuthDestination: true`) only limits who can use a published fulfillment. Threshold-path releases need `acknowledgeThresholdBatch: true`. Limits: 2–8 escrows per batch; single account only (no `BatchSigners`); all-or-nothing atomicity is on the XRPL side only (Midnight eligibility stays off-ledger); Midnight eligibility is simulated in the batch demos; testnet only; unaudited; mainnet refused (`mainnet-not-supported`). See [docs/batch-release.md](docs/batch-release.md).
- **Replay.** A second `prove()` or `reveal()` on the same contract fails. The nullifier changes with owner, sequence, destination or preimage commitment. There is no cross-contract nullifier registry.
- **Privacy limits.** XRPL amount, accounts and timing stay public. After `reveal()`, the preimage is public.
- **Other limits.** The demo issuer's signature is not secure (see [SECURITY-NOTICE.md](SECURITY-NOTICE.md)). `eligibility_v3` uses the Compact standard library JubJub Schnorr verifier (CZ-005) and a one-day block-time proof window (CZ-007). It is still unaudited and awaiting outside cryptographic review, including the known non-canonical `s + n` response and issuer key custody, rotation, and revocation. Unaudited. Not for real value. The eligibility + XRPL escrow path has been proven on testnet only. Mainnet release stays refused (`mainnet-not-supported`).

## Quantum readiness

Hash-based checks in CorvusZK use 256-bit hashes. The XRPL escrow condition is PREIMAGE-SHA-256. Off-chain intent hashes, simulation commitments, and circuit artifact IDs are SHA-256. Compact commitments and nullifiers use `persistentHash`, which Midnight documents as SHA-256. Those 256-bit hashes are generally considered resistant to known quantum attacks, because Grover's algorithm gives at most a square-root speedup. The `eligibility_v3` issuer signature challenge is Compact `transientHash` (Poseidon), which is not SHA-256.

Quantum-sensitive elliptic-curve cryptography is used both by CorvusZK and by the networks it runs on. `eligibility_v3` credentials are signed with a JubJub Schnorr issuer key; that issuer credential signature is quantum-sensitive too, and would move to a quantum-safe signature when Midnight's standard library offers one. The older eligibility mock issuer uses Schnorr on Compact's embedded curve, and the local backends sign attestations with Ed25519. XRP Ledger account signatures and Midnight's zero-knowledge proofs also use elliptic-curve cryptography. CorvusZK will adopt quantum-safe keys and proofs as XRPL and Midnight ship them.

XRPL accounts can switch to new keys without changing their address, so moving over should be straightforward. CorvusZK remains testnet-only and unaudited.

## Who it is for

TypeScript builders shipping small XRPL apps that need a private yes/no before releasing escrowed XRP: age-gated goods, proof-of-funds style checks, "condition met" attestations, without becoming a custodial wallet. Why Midnight: XRPL escrows have no private checks today. XRPL's own Confidential Transfers are a separate feature that does not work with escrows and was not enabled on mainnet as of 27 Nov 2026 ([xrpl.org](https://xrpl.org/), re-check before relying on it). Midnight's Compact contracts add private checks without moving the money off XRPL. To run the Midnight half, an XRPL builder must hold some NIGHT so a wallet can generate DUST, which pays Midnight fees. Per IO, Midnight mainnet is in a federated phase as of 23 Nov 2026 (re-check). Comparisons with XRPL Credentials, Xahau Hooks, Boundless Smart Escrows and other Midnight projects, plus fee notes, are in [docs/alternatives-and-costs.md](docs/alternatives-and-costs.md).

Docs: [security notice](SECURITY-NOTICE.md) · [getting started](docs/getting-started.md) · [networks and endpoints](docs/networks-and-endpoints.md) · [what's included](WHAT-YOU-GET.md) · [the proof templates](docs/templates.md) · [XRPL escrow flow](docs/xrpl-escrow-flow.md) · [threshold release](docs/threshold-release.md) · [batch release](docs/batch-release.md) · [eligibility_v3 spec](docs/eligibility-v3-spec.md) · [live eligibility run how-to](docs/live-eligibility.md) · [on-chain submit](docs/on-chain-submit.md) · [proof server](docs/proof-server.md) · [CZ-005 issuer replacement](docs/cz-005-issuer-replacement.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG](CHANGELOG.md)

## Use it in your app

Requires Node 20+ for the SDK (Node 22.12+ for the `midnight/` runtime, Node 24 in CI). Current version: `corvuszk@1.7.2`. Previous version: `corvuszk@1.7.1`.

```bash
npm install && npm run build
npm run demo:offline        # no network: the 3 claims, passing and refused cases
npm run example:offline     # same idea as a copy-pasteable examples/ script
npm test                    # all tests, including 1 live XRPL testnet escrow test
npm run demo                # local web demo at http://localhost:8787 using free XRPL testnet faucet wallets
npm run demo:hosted         # same testnet demo for a host like Render (PORT, /healthz, rate limits)
```

### Which backend to use
| Backend | What it is | Use when |
|---|---|---|
| `LocalSimulationBackend` | Ed25519-signed attestation. **Not ZK.** | Learning the escrow API offline / in unit tests |
| `MidnightBackend` | Real Compact circuits via `midnight/sdk-bridge.mjs`; `submitOnChain` for Preview or Preprod callTx | Circuit prove/verify locally, or post a new on-chain attest/prove when wallet + proof server + DUST are ready |

Use it in your app (simulation backend):
```ts
import * as xrpl from 'xrpl';
import { LocalSimulationBackend, createCryptoCondition, createEscrow, proveAgeOver, verifyAndReleaseEscrow, XRPL_TESTNET_WSS } from 'corvuszk';
const client = new xrpl.Client(XRPL_TESTNET_WSS); await client.connect();
const cond = createCryptoCondition();                       // payer keeps cond.fulfillment
const esc = await createEscrow(client, payer, { destination: payee.address, amountXrp: '20', condition: cond.condition });
const backend = new LocalSimulationBackend();
const proof = await proveAgeOver(backend, 1990, 18, 2026, salt);
await verifyAndReleaseEscrow(client, payee, { backend, proof, owner: esc.owner, offerSequence: esc.offerSequence, ...cond });
```

Real Compact circuits via `MidnightBackend` (local circuits; no redeploy):
```ts
import { MidnightBackend, proveAgeOver, proveBalanceAbove, proveCondition } from 'corvuszk';
const backend = new MidnightBackend({
  mode: 'preview', // Midnight-hosted Preview endpoints; no Blockfrost token
});
// Needs: cd midnight && npm ci  (Compact runtime + managed circuits)
const age = await proveAgeOver(backend, 1990, 18, 2026, 'dev-salt');
const bal = await proveBalanceAbove(backend, 5000, 1000, 'dev-salt');
const ok = await backend.verify(age); // true when the circuit accepted the witness

// Optional: post a new on-chain callTx (needs proof server + synced wallet with DUST)
// const { txHash, proof } = await backend.submitOnChain({
//   claim: age.claim,
//   witness: { kind: 'ageOver', birthYear: 1990, salt: 'dev-salt' },
//   syncTimeoutMs: 90_000,
// });
```

Docs for chain submit: [on-chain submit](docs/on-chain-submit.md) · [proof server runbook](docs/proof-server.md) · [networks and endpoints](docs/networks-and-endpoints.md)

### API
- `proveCondition(backend, secret, salt, commitment)`, `proveBalanceAbove(backend, balance, threshold, salt)`, `proveAgeOver(backend, birthYear, minAge, asOfYear, salt)` return a `Proof`, or throw if the predicate is false. Helpers pass private witnesses into `MidnightBackend` without putting them on `Proof.claim`.
- `createCryptoCondition()` returns a PREIMAGE-SHA-256 `{condition, fulfillment}`.
- `createEscrow(client, payerWallet, {destination, amountXrp, condition, cancelAfterSec})` — `amountXrp` remains the XRP path. Pass `amount: { asset: 'IOU', currency, issuer, value }` or `{ asset: 'MPT', mpt_issuance_id, value }` for TokenEscrow. IOU create calls `checkIssuerTokenEscrowSupport` unless `skipIssuerPreflight` is set.
- `checkIssuerTokenEscrowSupport(client, issuer)` — reads `lsfAllowTrustLineLocking` (`0x40000000`). RLUSD and other IOU issuers must set `asfAllowTrustLineLocking` themselves.
- `verifyAndReleaseEscrow(client, submitter, {backend, proof, owner, offerSequence, condition, fulfillment})` verifies the proof first, then submits EscrowFinish.
- `splitPreimage(preimage, { threshold, shares })` / `reconstructPreimage(shares, threshold)` — Shamir sharing over GF(256) for a 32-byte XRPL preimage.
- `ThresholdVerifier` holds one share and releases it only after independent strict checks. `releaseThreshold` / `ThresholdReleaseCoordinator` collects a k-share quorum, checks the condition, then submits EscrowFinish. Pass `requireThresholdOnly: true` to require `eligibility_v3` with `allowReveal === false`. See [docs/threshold-release.md](docs/threshold-release.md).
- `releaseBatch` / `BatchReleaseCoordinator` gates 2..8 escrows with the same strict checks, then submits one single-account XRPL `Batch` of inner `EscrowFinish` transactions. Default mode ALLORNOTHING. See [docs/batch-release.md](docs/batch-release.md).
- `commit(value, salt)` creates a hiding commitment. The simulation uses SHA-256; the Compact templates use `persistentHash`. `MidnightBackend` rewrites `Proof.claim.commitment` to the Compact commitment.
- `MidnightBackend.submitOnChain({ claim, witness, contractAddress?, syncTimeoutMs? })` submits a Preview or Preprod `callTx` and returns `{ txId, txHash, blockHeight, contractAddress, proof }`. Callers pass witnesses; the SDK persists nothing. Fails fast if the network is not configured, the proof server is down, sync fails, or DUST is missing.

### To enable real Midnight proofs (Preview recommended)
1. Pick a network: `new MidnightBackend({ mode: 'preview' })` or `MIDNIGHT_NETWORK=preview` needs no account or token (Midnight-hosted Preview endpoints: indexer `https://indexer.preview.midnight.network/api/v4/graphql`, node `https://rpc.preview.midnight.network`). Any network also works with your own endpoints via `MIDNIGHT_INDEXER_HTTP_URL`, `MIDNIGHT_INDEXER_WS_URL`, `MIDNIGHT_NODE_URL`, `MIDNIGHT_NODE_WS_URL`. Preprod through Blockfrost still works until 30 Dec 2026 with `BLOCKFROST_MIDNIGHT_PREPROD` (never commit or log it). See [docs/networks-and-endpoints.md](docs/networks-and-endpoints.md).
2. `cd midnight && npm ci` so `MidnightBackend` can load `sdk-bridge.mjs` and the managed circuits.
3. For **local circuit proofs** (SDK default): nothing else — `new MidnightBackend({ mode: 'preview' })` then `proveAgeOver` / etc.
4. For **on-chain submit** against contracts already in `midnight/deployments.preview.json`: start the proof server 9.0.2 (see [docs/proof-server.md](docs/proof-server.md)), ensure the deployer wallet has DUST, then `backend.submitOnChain(...)` or `MIDNIGHT_NETWORK=preview node midnight/submit-onchain.mjs --template age_over`. For a **fresh deploy**, use `MIDNIGHT_NETWORK=preview node midnight/deploy.mjs` (longer; registers DUST if needed). Preview faucet: https://faucet.preview.midnight.network/ (or https://midnight-tmnight-preview.nethermind.dev/). For the full `eligibility_v3` flow: `npm run build && MIDNIGHT_NETWORK=preview node midnight/live-eligibility-v3.mjs`.

## Licence
Apache-2.0. Dependencies: xrpl.js (ISC; its only runtime dependency tree), Compact/Midnight.js (Apache-2.0, optional under `midnight/`). Not affiliated with Ripple, the XRPL Foundation or the Midnight Foundation.

## Buildathon Wave 3 materials
Pitch deck, demo script, and what was built during Wave 3: [docs/buildathon/](docs/buildathon/).
