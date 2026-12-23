/**
 * Midnight provider config (indexer GraphQL + WS, node RPC + WS, proof server).
 *
 * Every URL can come from env, so the SDK is not tied to one provider:
 *   MIDNIGHT_INDEXER_HTTP_URL, MIDNIGHT_INDEXER_WS_URL, MIDNIGHT_NODE_URL, MIDNIGHT_NODE_WS_URL, MIDNIGHT_PROOF_SERVER
 * Network: MIDNIGHT_NETWORK = `preprod` (default) | `preview`.
 *   - preprod without endpoint env: Blockfrost, needs BLOCKFROST_MIDNIGHT_PREPROD (never logged).
 *   - preview without endpoint env: Midnight-hosted public endpoints (/api/v4/graphql), no token.
 * Setting MIDNIGHT_INDEXER_HTTP_URL means "self-provided endpoints": no Blockfrost token is required.
 */
export type MidnightNetworkName = 'preprod' | 'preview';
export type MidnightEndpointOverrides = {
    indexerHttpUrl?: string;
    indexerWsUrl?: string;
    nodeRpcUrl?: string;
    nodeWsUrl?: string;
    proofServerUrl?: string;
};
export type MidnightConfig = {
    networkId: MidnightNetworkName;
    /** Name of the Wallet SDK NetworkId enum member (NetworkId.NetworkId[walletNetworkId]). */
    walletNetworkId: 'PreProd' | 'Preview';
    indexerHttpUrl: string;
    indexerWsUrl: string;
    nodeRpcUrl: string;
    nodeWsUrl: string;
    proofServerUrl: string;
    faucetUrl: string;
    /** True when the Blockfrost default endpoints are in use (a project token is attached). */
    usesBlockfrost: boolean;
};
type Env = Record<string, string | undefined>;
export declare const PREVIEW_DEFAULTS: {
    readonly indexerHttpUrl: 'https://indexer.preview.midnight.network/api/v4/graphql';
    readonly indexerWsUrl: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws';
    readonly nodeRpcUrl: 'https://rpc.preview.midnight.network';
    readonly nodeWsUrl: 'wss://rpc.preview.midnight.network';
};
export declare const PREVIEW_FAUCET_URL = "https://faucet.preview.midnight.network/";
export declare const PREPROD_FAUCET_URL = "https://midnight-tmnight-preprod.nethermind.dev/";
/** Endpoint overrides taken from env (explicit opts win over these). */
export declare function endpointOverridesFromEnv(env?: Env): MidnightEndpointOverrides;
/**
 * Resolve the config for a network. `overrides` (explicit) win over env, which win over defaults.
 * Throws when preprod would use Blockfrost without a token.
 */
export declare function midnightConfig(env?: Env, opts?: {
    network?: MidnightNetworkName;
    overrides?: MidnightEndpointOverrides;
    blockfrostProjectId?: string;
}): MidnightConfig;
/** Backward compatible: Preprod config (Blockfrost unless endpoint env is set). Ignores MIDNIGHT_NETWORK. */
export declare function preprodConfig(env?: Env): {
    /** Name of the Wallet SDK NetworkId enum member (NetworkId.NetworkId[walletNetworkId]). */
    walletNetworkId: 'PreProd' | 'Preview';
    indexerHttpUrl: string;
    indexerWsUrl: string;
    nodeRpcUrl: string;
    nodeWsUrl: string;
    proofServerUrl: string;
    faucetUrl: string;
    /** True when the Blockfrost default endpoints are in use (a project token is attached). */
    usesBlockfrost: boolean;
    networkId: 'preprod';
};
/** Preview config (Midnight-hosted public endpoints unless endpoint env is set). */
export declare function previewConfig(env?: Env): MidnightConfig;
/** Redacts the token from any URL before display. */
export declare const redact: (u: string) => string;
export {};
