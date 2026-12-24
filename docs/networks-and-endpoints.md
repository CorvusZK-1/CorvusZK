# Networks and endpoints (Preprod, Preview, your own)

Blockfrost, the public Midnight Preprod indexer and RPC provider, closes Preprod on 30 December 2026. CorvusZK can target:

| Network | Endpoints | Token | Notes |
| --- | --- | --- | --- |
| `preview` (recommended for new test runs) | Midnight-hosted: indexer `https://indexer.preview.midnight.network/api/v4/graphql` (+ `wss://.../api/v4/graphql/ws`), node `https://rpc.preview.midnight.network` (+ `wss://`) | none | Relaunched 7 Nov 2026 as a fresh chain. Faucet: https://faucet.preview.midnight.network/ (or https://midnight-tmnight-preview.nethermind.dev/). |
| `preprod` via Blockfrost | `https://midnight-preprod.blockfrost.io/api/v0` etc. | `BLOCKFROST_MIDNIGHT_PREPROD` | Ends 30 Dec 2026. Historical Preprod receipts stay valid on chain and in explorers. |
| any network via your own endpoints | the five env variables below | none | Self-hosted node + indexer, or another provider. |

## Environment variables

| Variable | Meaning | Default |
| --- | --- | --- |
| `MIDNIGHT_NETWORK` | `preprod` or `preview` | `preprod` |
| `MIDNIGHT_INDEXER_HTTP_URL` | Indexer GraphQL over HTTP | network default |
| `MIDNIGHT_INDEXER_WS_URL` | Indexer GraphQL over WebSocket | network default, or derived from the HTTP URL |
| `MIDNIGHT_NODE_URL` | Node JSON-RPC over HTTP | network default |
| `MIDNIGHT_NODE_WS_URL` | Node JSON-RPC over WebSocket | network default |
| `MIDNIGHT_PROOF_SERVER` | Proof server | `http://localhost:6300` |
| `BLOCKFROST_MIDNIGHT_PREPROD` | Only for the Blockfrost Preprod defaults | none |

Setting `MIDNIGHT_INDEXER_HTTP_URL` means "my own endpoints": no Blockfrost token is required.

```js
new MidnightBackend({ mode: 'preview' });                       // Midnight-hosted Preview, no token
new MidnightBackend({ mode: 'preprod', endpoints: { indexerHttpUrl, indexerWsUrl, nodeRpcUrl, nodeWsUrl } });
```

Wallet seeds: `midnight/.wallets.<network>.json` (or `MN_WALLET_DIR`). Deployments: `midnight/deployments.<network>.json`. Generate a throwaway Preview wallet with `MIDNIGHT_NETWORK=preview node midnight/gen-wallets.mjs` (prints public addresses only).

## Preview checklist

1. Generate a wallet (above) and copy the public `mn_addr_preview1...` address.
2. Request tNIGHT at the Preview faucet (captcha; 5,000 tNIGHT per request, rate limited).
3. Start a proof server 9.0.2 (see [proof-server.md](proof-server.md)).
4. `MIDNIGHT_NETWORK=preview node midnight/deploy.mjs` (syncs the wallet, registers tNIGHT for DUST, deploys the templates) or `MIDNIGHT_NETWORK=preview npm run live:eligibility` for the full eligibility flow (`midnight/live-eligibility.mjs`). The `eligibility_v3` live run is `npm run build && MIDNIGHT_NETWORK=preview node midnight/live-eligibility-v3.mjs`.
5. Intents use `midnightNetwork: 'preview'`; the strict verifier rejects a network that does not match the backend.

Preview deployments and receipts from 2 Dec 2026: [`midnight/deployments.preview.json`](../midnight/deployments.preview.json), [receipts/preview-2026-12-02.md](../receipts/preview-2026-12-02.md). The live `eligibility_v3` run from merged `main` on 23 Dec 2026: [receipts/preview-2026-12-23-v3.md](../receipts/preview-2026-12-23-v3.md). The earlier Preprod receipts are kept as history.
