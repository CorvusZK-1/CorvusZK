export const PREVIEW_DEFAULTS = {
    indexerHttpUrl: 'https://indexer.preview.midnight.network/api/v4/graphql',
    indexerWsUrl: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
    nodeRpcUrl: 'https://rpc.preview.midnight.network',
    nodeWsUrl: 'wss://rpc.preview.midnight.network',
};
export const PREVIEW_FAUCET_URL = 'https://faucet.preview.midnight.network/';
export const PREPROD_FAUCET_URL = 'https://midnight-tmnight-preprod.nethermind.dev/';
const clean = (v) => (v && v.trim() ? v.trim() : undefined);
/** Endpoint overrides taken from env (explicit opts win over these). */
export function endpointOverridesFromEnv(env = process.env) {
    return {
        indexerHttpUrl: clean(env.MIDNIGHT_INDEXER_HTTP_URL),
        indexerWsUrl: clean(env.MIDNIGHT_INDEXER_WS_URL),
        nodeRpcUrl: clean(env.MIDNIGHT_NODE_URL),
        nodeWsUrl: clean(env.MIDNIGHT_NODE_WS_URL),
        proofServerUrl: clean(env.MIDNIGHT_PROOF_SERVER),
    };
}
/** Derive the ws:// form of an http(s):// URL (used when only the HTTP URL is given). */
const toWs = (u) => u.replace(/^http/i, 'ws');
/**
 * Resolve the config for a network. `overrides` (explicit) win over env, which win over defaults.
 * Throws when preprod would use Blockfrost without a token.
 */
export function midnightConfig(env = process.env, opts = {}) {
    const rawNet = (opts.network ?? clean(env.MIDNIGHT_NETWORK) ?? 'preprod').toLowerCase();
    if (rawNet !== 'preprod' && rawNet !== 'preview') {
        throw new Error(`MIDNIGHT_NETWORK must be "preprod" or "preview" (got "${rawNet}")`);
    }
    const networkId = rawNet;
    const ov = { ...endpointOverridesFromEnv(env), ...Object.fromEntries(Object.entries(opts.overrides ?? {}).filter(([, v]) => clean(v))) };
    const proofServerUrl = ov.proofServerUrl ?? 'http://localhost:6300';
    const selfProvided = !!ov.indexerHttpUrl;
    if (networkId === 'preview') {
        const indexerHttpUrl = ov.indexerHttpUrl ?? PREVIEW_DEFAULTS.indexerHttpUrl;
        return {
            networkId, walletNetworkId: 'Preview',
            indexerHttpUrl,
            indexerWsUrl: ov.indexerWsUrl ?? (selfProvided ? toWs(indexerHttpUrl) + (indexerHttpUrl.endsWith('/graphql') ? '/ws' : '') : PREVIEW_DEFAULTS.indexerWsUrl),
            nodeRpcUrl: ov.nodeRpcUrl ?? PREVIEW_DEFAULTS.nodeRpcUrl,
            nodeWsUrl: ov.nodeWsUrl ?? PREVIEW_DEFAULTS.nodeWsUrl,
            proofServerUrl, faucetUrl: PREVIEW_FAUCET_URL, usesBlockfrost: false,
        };
    }
    const t = clean(opts.blockfrostProjectId) ?? clean(env.BLOCKFROST_MIDNIGHT_PREPROD);
    const allOverridden = !!(ov.indexerHttpUrl && ov.indexerWsUrl && ov.nodeRpcUrl && ov.nodeWsUrl);
    if (!t && !selfProvided) {
        throw new Error('Set BLOCKFROST_MIDNIGHT_PREPROD (Blockfrost Midnight Preprod project id), or MIDNIGHT_INDEXER_HTTP_URL (+ _WS_URL, MIDNIGHT_NODE_URL, MIDNIGHT_NODE_WS_URL) for your own endpoints, or MIDNIGHT_NETWORK=preview');
    }
    const q = t ? `?project_id=${encodeURIComponent(t)}` : '';
    return {
        networkId, walletNetworkId: 'PreProd',
        indexerHttpUrl: ov.indexerHttpUrl ?? `https://midnight-preprod.blockfrost.io/api/v0${q}`,
        indexerWsUrl: ov.indexerWsUrl ?? `wss://midnight-preprod.blockfrost.io/api/v0/ws${q}`,
        nodeRpcUrl: ov.nodeRpcUrl ?? `https://rpc.midnight-preprod.blockfrost.io${q}`,
        nodeWsUrl: ov.nodeWsUrl ?? `wss://rpc.midnight-preprod.blockfrost.io${q}`,
        proofServerUrl, faucetUrl: PREPROD_FAUCET_URL, usesBlockfrost: !allOverridden && !!t,
    };
}
/** Backward compatible: Preprod config (Blockfrost unless endpoint env is set). Ignores MIDNIGHT_NETWORK. */
export function preprodConfig(env = process.env) {
    const c = midnightConfig(env, { network: 'preprod' });
    return { ...c, networkId: 'preprod' };
}
/** Preview config (Midnight-hosted public endpoints unless endpoint env is set). */
export function previewConfig(env = process.env) {
    return midnightConfig(env, { network: 'preview' });
}
/** Redacts the token from any URL before display. */
export const redact = (u) => u.replace(/project_id=[^&]+/, 'project_id=***');
