# Live eligibility flow (Preview + XRPL testnet)

`npm run live:eligibility` does one fresh run. Midnight Preview is the live test network. The recorded 12 Nov 2026 Preprod run is history. Current stack: Compact 0.37.0, compact-runtime 0.22.0, Midnight.js 6.0.0, Ledger 9, proof server 9.0.2.

1. The payer-side policy party samples the XRPL preimage (`PREIMAGE_MODE=destination` selects the destination instead, as in the recorded 12 Nov run).
2. The payer submits XRPL testnet `EscrowCreate` with that condition.
3. `MidnightBackend.deployEligibility` deploys `contracts/eligibility.compact` on Midnight Preview when `MIDNIGHT_NETWORK=preview`.
4. `callEligibility({ circuit: 'prove' })` then `callEligibility({ circuit: 'reveal' })`.
5. `readEligibilityState` waits until the indexer shows `preimageRevealed`.
6. The destination submits `EscrowFinish` using the preimage read from that state.

The script prints transaction hashes, explorer links, and fee fields copied from the XRPL and Midnight receipts. It does not print seeds, tokens, the preimage, or the holder secret. It does not write wallets or `deployments.preview.json`. For the merged `eligibility_v3` flow, use `npm run live:eligibility-v3` with `MIDNIGHT_NETWORK=preview`.

This command is for a machine you control. It is not run by the unit tests.

## Prerequisites

1. Node 22.18+ (Node 24 in CI). The SDK alone can run on Node 20+.
2. From the repo root: `npm ci`. From `midnight/`: `npm ci`.
3. A local proof server on port 6300:

```bash
docker run --rm -p 6300:6300 midnightntwrk/proof-server:9.0.2
```

Health check: `curl -s http://localhost:6300/` should return JSON with `"status":"ok"`. See [proof-server.md](proof-server.md). Whoever runs this server sees the prove and reveal witnesses, including the preimage at reveal time. That is after `prove()` has succeeded.

4. Preview (recommended): `MIDNIGHT_NETWORK=preview`, no token. Midnight-hosted indexer and node endpoints. See [networks-and-endpoints.md](networks-and-endpoints.md). Blockfrost closes Midnight Preprod on 30 Dec 2026.
5. `midnight/.wallets.<network>.json` (gitignored; `.wallets.preview.json` for Preview), the same deployer wallet `midnight/deploy.mjs` uses, with NIGHT registered for DUST. This script does not register DUST and does not wait for a faucet. If DUST is 0 it stops.
6. Outbound access to the XRPL testnet faucet (`faucet.altnet.rippletest.net`) and `wss://s.altnet.rippletest.net` or `XRPL_TESTNET_WSS`. The script funds two throwaway testnet accounts in memory and discards the seeds.

## Command

```bash
export MIDNIGHT_NETWORK=preview
export MIDNIGHT_PROOF_SERVER=http://localhost:6300   # optional; this is the default
# optional:
# export PREIMAGE_MODE=destination     # default is payer. destination reproduces the recorded 12 Nov run.
# export MN_SYNC_TIMEOUT_MS=90000
# export ELIGIBILITY_INDEXER_WAIT_MS=180000
# export XRPL_ESCROW_XRP=20
npm run live:eligibility
# merged eligibility_v3:
# npm run build && MIDNIGHT_NETWORK=preview node midnight/live-eligibility-v3.mjs
```

`npm run live:eligibility` builds `dist/` and then runs `midnight/live-eligibility.mjs`. The `eligibility_v3` live command is `npm run build && MIDNIGHT_NETWORK=preview node midnight/live-eligibility-v3.mjs` (or `npm run live:eligibility-v3` with `MIDNIGHT_NETWORK=preview`). These commands need a funded Preview wallet, DUST, and a local proof server 9.0.2. They are not run in CI.

## What the fees mean

XRPL `feeDrops` / `feeXrp` are the `Fee` field on that submit receipt, when the receipt includes it. Midnight `fees.paidFees` and `fees.estimatedFees` are the strings on the Midnight finalization receipt, when that object includes `fees`. A null field means the receipt did not carry it. These are not a savings comparison.

## Trust for this command

`PREIMAGE_MODE=payer` (default): trust the payer-side policy party to release only after the proof. Early release pays the fixed destination; withholding ends in a refund after `CancelAfter`. The destination cannot finish, unless the preimage is shared. `PREIMAGE_MODE=destination`: trust the destination not to finish before the proof (it could pay itself without one). Details are in the README security model.
