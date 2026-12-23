# On-chain Midnight submit (Preprod)

How a staff engineer posts a **new** proof transaction (`callTx`: `attest` or `prove`) from the CorvusZK SDK.

**This path is Midnight Preprod only.** All four Compact contracts are also live on Midnight mainnet (see the README deployed-contracts table), but `submitOnChain` does not post to mainnet. Requires your own Blockfrost Preprod project, a local proof server, and a funded Preprod wallet with DUST. The SDK never stores seeds or fulfillments. `submitOnChain` covers `condition`, `age_over`, and `balance_above`. `eligibility` uses `deployEligibility`, `callEligibility`, and `readEligibilityState`. The full XRPL-plus-Preprod script is [live-eligibility.md](live-eligibility.md).

## What this does / does not do

| Does | Does not |
|---|---|
| `findDeployedContract` + `callTx` against an address in `midnight/deployments.preprod.json` | Redeploy the three templates |
| Fail fast if the wallet is not synced within `MN_SYNC_TIMEOUT_MS` (default 90s) | Multi-hour DUST wait / `ensure-pipeline.sh` |
| Fail fast if DUST is 0 or the proof server is down | Print seeds, Blockfrost ids, or contract secrets |
| Return public `txId` / `txHash` / `blockHeight` | Touch Midnight mainnet or XRPL mainnet |

## Configure (env names only)

```bash
export BLOCKFROST_MIDNIGHT_PREPROD=…   # Blockfrost "Midnight Preprod" project (closes 30 Dec 2026)
# or: export MIDNIGHT_NETWORK=preview     # Midnight-hosted Preview, no token (see networks-and-endpoints.md)
export MIDNIGHT_PROOF_SERVER=http://localhost:6300
# optional:
export MN_SYNC_TIMEOUT_MS=90000
```

Wallet seeds live only in `midnight/.wallets.preprod.json` (gitignored). Contract demo salts for the ledger 9 deploy (`deploy.mjs`, stored under `l9`) live in `midnight/.contract-secrets.preprod.json` (gitignored). Callers may pass their own witnesses instead.

## Proof server (self-hosted)

See [proof-server.md](proof-server.md). Short form:

```bash
docker run -p 6300:6300 midnightntwrk/proof-server:9.0.0 midnight-proof-server -v
```

## From the SDK

```ts
import { MidnightBackend, proveAgeOver } from 'corvuszk';

const backend = new MidnightBackend({
  blockfrostProjectId: process.env.BLOCKFROST_MIDNIGHT_PREPROD,
  mode: 'preprod',
});

// Local circuit prove/verify (no chain):
const proof = await proveAgeOver(backend, 1990, 18, 2026, 'my-salt');
await backend.verify(proof);

// On-chain callTx against the live Preprod contract (needs wallet + DUST + proof server):
const { txHash, proof: onChainProof } = await backend.submitOnChain({
  claim: proof.claim,
  witness: { kind: 'ageOver', birthYear: 1990, salt: 'my-salt' },
  // contractAddress optional — defaults to deployments.preprod.json
  syncTimeoutMs: 90_000,
});
```

**Note:** Witnesses for `submitOnChain` must match the commitment baked into that contract at deploy time. For a brand-new commitment, deploy a new contract with `midnight/deploy.mjs` first, then submit.

## CLI

```bash
cd midnight
# Dry run (no wallet open):
node submit-onchain.mjs --template age_over --dry-run

# Live submit (bounded sync):
node submit-onchain.mjs --template age_over
```

Submits need a ledger 9 deploy first (`node midnight/deploy.mjs`); the 3 Nov contracts were deployed on ledger 8 and do not match the recompiled artifacts. A `condition` contract can only be released once, so a second `attest` fails on-chain by design.

## Errors you should expect

| Message | Meaning |
|---|---|
| MidnightBackend not available | Set `BLOCKFROST_MIDNIGHT_PREPROD`, pass `blockfrostProjectId`, set `MIDNIGHT_INDEXER_HTTP_URL`, or use `mode: 'preview'` |
| proof server not reachable | Start Docker proof server on port 6300 |
| wallet did not sync within …ms | Raise `MN_SYNC_TIMEOUT_MS`, or restore/save `.wallet-state.*.preprod.json` |
| DUST balance is 0 | Register NIGHT for DUST via `deploy.mjs` / faucet path first |
| already released | Condition circuit already attested |
| commitment mismatch | Witness does not match the contract's public commitment |
