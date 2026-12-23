import test from 'node:test';
import assert from 'node:assert/strict';
import { midnightConfig, preprodConfig, previewConfig, endpointOverridesFromEnv, redact, MidnightBackend } from '../dist/index.js';

const TOKEN = 'nightpreprodTESTTOKEN123';
const ENV_KEYS = ['MIDNIGHT_NETWORK', 'MIDNIGHT_INDEXER_HTTP_URL', 'MIDNIGHT_INDEXER_WS_URL', 'MIDNIGHT_NODE_URL', 'MIDNIGHT_NODE_WS_URL', 'MIDNIGHT_PROOF_SERVER', 'BLOCKFROST_MIDNIGHT_PREPROD'];
async function withCleanEnv(fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  try { return await fn(); } finally { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}

test('preprod default: Blockfrost URLs with token, unchanged from before', () => {
  const c = preprodConfig({ BLOCKFROST_MIDNIGHT_PREPROD: TOKEN });
  assert.equal(c.networkId, 'preprod');
  assert.equal(c.walletNetworkId, 'PreProd');
  assert.equal(c.indexerHttpUrl, `https://midnight-preprod.blockfrost.io/api/v0?project_id=${TOKEN}`);
  assert.equal(c.indexerWsUrl, `wss://midnight-preprod.blockfrost.io/api/v0/ws?project_id=${TOKEN}`);
  assert.equal(c.nodeRpcUrl, `https://rpc.midnight-preprod.blockfrost.io?project_id=${TOKEN}`);
  assert.equal(c.nodeWsUrl, `wss://rpc.midnight-preprod.blockfrost.io?project_id=${TOKEN}`);
  assert.equal(c.proofServerUrl, 'http://localhost:6300');
  assert.equal(c.usesBlockfrost, true);
  assert.ok(!redact(c.indexerHttpUrl).includes(TOKEN));
});

test('preprod without token or endpoint env throws and names the options', () => {
  assert.throws(() => preprodConfig({}), /BLOCKFROST_MIDNIGHT_PREPROD.*MIDNIGHT_INDEXER_HTTP_URL.*preview/s);
});

test('preprod with endpoint env needs no token and uses exactly those URLs', () => {
  const c = preprodConfig({
    MIDNIGHT_INDEXER_HTTP_URL: 'http://127.0.0.1:8088/api/v4/graphql',
    MIDNIGHT_INDEXER_WS_URL: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
    MIDNIGHT_NODE_URL: 'http://127.0.0.1:9944',
    MIDNIGHT_NODE_WS_URL: 'ws://127.0.0.1:9944',
    MIDNIGHT_PROOF_SERVER: 'http://10.0.0.5:6300',
  });
  assert.equal(c.indexerHttpUrl, 'http://127.0.0.1:8088/api/v4/graphql');
  assert.equal(c.indexerWsUrl, 'ws://127.0.0.1:8088/api/v4/graphql/ws');
  assert.equal(c.nodeRpcUrl, 'http://127.0.0.1:9944');
  assert.equal(c.nodeWsUrl, 'ws://127.0.0.1:9944');
  assert.equal(c.proofServerUrl, 'http://10.0.0.5:6300');
  assert.equal(c.usesBlockfrost, false);
});

test('preprod partial override keeps Blockfrost defaults for the rest', () => {
  const c = preprodConfig({ BLOCKFROST_MIDNIGHT_PREPROD: TOKEN, MIDNIGHT_NODE_WS_URL: 'ws://127.0.0.1:9944' });
  assert.equal(c.nodeWsUrl, 'ws://127.0.0.1:9944');
  assert.match(c.indexerHttpUrl, /midnight-preprod\.blockfrost\.io\/api\/v0\?project_id=/);
  assert.equal(c.usesBlockfrost, true);
});

test('preview defaults: Midnight-hosted v4 endpoints, no token', () => {
  const c = previewConfig({});
  assert.equal(c.networkId, 'preview');
  assert.equal(c.walletNetworkId, 'Preview');
  assert.equal(c.indexerHttpUrl, 'https://indexer.preview.midnight.network/api/v4/graphql');
  assert.equal(c.indexerWsUrl, 'wss://indexer.preview.midnight.network/api/v4/graphql/ws');
  assert.equal(c.nodeRpcUrl, 'https://rpc.preview.midnight.network');
  assert.equal(c.nodeWsUrl, 'wss://rpc.preview.midnight.network');
  assert.equal(c.usesBlockfrost, false);
});

test('MIDNIGHT_NETWORK selects the network; unknown values are rejected', () => {
  assert.equal(midnightConfig({ MIDNIGHT_NETWORK: 'Preview' }).networkId, 'preview');
  assert.equal(midnightConfig({ BLOCKFROST_MIDNIGHT_PREPROD: TOKEN }).networkId, 'preprod');
  assert.throws(() => midnightConfig({ MIDNIGHT_NETWORK: 'mainnet' }), /must be "preprod" or "preview"/);
});

test('explicit overrides win over env; blank env values are ignored', () => {
  const c = midnightConfig({ MIDNIGHT_NETWORK: 'preview', MIDNIGHT_NODE_URL: 'http://env-node', MIDNIGHT_NODE_WS_URL: '  ' },
    { overrides: { nodeRpcUrl: 'http://opt-node' } });
  assert.equal(c.nodeRpcUrl, 'http://opt-node');
  assert.equal(c.nodeWsUrl, 'wss://rpc.preview.midnight.network');
  assert.equal(endpointOverridesFromEnv({ MIDNIGHT_NODE_WS_URL: ' ' }).nodeWsUrl, undefined);
});

test('indexer WS is derived from a custom indexer HTTP URL when only that is set', () => {
  const c = midnightConfig({ MIDNIGHT_NETWORK: 'preview', MIDNIGHT_INDEXER_HTTP_URL: 'https://idx.example/api/v4/graphql' });
  assert.equal(c.indexerWsUrl, 'wss://idx.example/api/v4/graphql/ws');
});

test('MidnightBackend: explicit {} stays unconfigured even if the env token exists (unchanged)', () => withCleanEnv(async () => {
  process.env.BLOCKFROST_MIDNIGHT_PREPROD = TOKEN;
  const b = new MidnightBackend({});
  assert.equal((await b.verifyStrict(null, { network: 'preprod', template: 'condition', contractAddress: 'x' })).reason, 'not-configured');
}));

test('MidnightBackend: no-arg constructor reads the env token (unchanged)', () => withCleanEnv(() => {
  process.env.BLOCKFROST_MIDNIGHT_PREPROD = TOKEN;
  assert.equal(new MidnightBackend().opts.blockfrostProjectId, TOKEN);
}));

test('MidnightBackend: preview needs no token and is configured', () => withCleanEnv(async () => {
  const b = new MidnightBackend({ mode: 'preview' });
  assert.equal(b.network, 'preview');
  assert.equal(process.env.MIDNIGHT_NETWORK, 'preview'); // mirrored for the bridge
  // not-configured is NOT the answer: with a bridge that lacks readContractEvidence we get no-chain-reader
  const b2 = new MidnightBackend({ mode: 'preview', bridge: {} });
  const r = await b2.verifyStrict(null, { network: 'preview', template: 'condition', contractAddress: 'x' });
  assert.equal(r.reason, 'no-chain-reader');
}));

test('MidnightBackend: endpoint opts configure preprod without a token and reach the bridge', () => withCleanEnv(async () => {
  let seen;
  const bridge = { readContractEvidence: async (o) => { seen = o; return { found: false }; } };
  const b = new MidnightBackend({ mode: 'preprod', endpoints: { indexerHttpUrl: 'http://127.0.0.1:8088/api/v4/graphql', indexerWsUrl: 'ws://127.0.0.1:8088/api/v4/graphql/ws' }, bridge });
  const r = await b.verifyStrict(null, { network: 'preprod', template: 'condition', contractAddress: 'x' });
  assert.equal(r.reason, 'contract-not-found');
  assert.equal(seen.indexerHttpUrl, 'http://127.0.0.1:8088/api/v4/graphql');
  assert.equal(seen.indexerWsUrl, 'ws://127.0.0.1:8088/api/v4/graphql/ws');
}));

test('MidnightBackend: network-mismatch is judged against the backend network', () => withCleanEnv(async () => {
  const b = new MidnightBackend({ mode: 'preview', bridge: { readContractEvidence: async () => ({ found: false }) } });
  assert.equal((await b.verifyStrict(null, { network: 'preprod', template: 'condition', contractAddress: 'x' })).reason, 'network-mismatch');
}));

test('MidnightBackend: conflicting MIDNIGHT_NETWORK is an error', () => withCleanEnv(() => {
  process.env.MIDNIGHT_NETWORK = 'preprod';
  assert.throws(() => new MidnightBackend({ network: 'preview' }), /conflicts with MIDNIGHT_NETWORK/);
}));
