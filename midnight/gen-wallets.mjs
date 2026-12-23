// Generates throwaway Midnight test wallets (Wallet SDK 2) for MIDNIGHT_NETWORK=preprod (default) or preview.
// Seeds go to <MN_WALLET_DIR or midnight/>/.wallets.<network>.json (mode 600). Names: GEN_NAMES (default deployer,user).
// Prints PUBLIC addresses only. Existing seeds are kept.
import crypto from 'node:crypto'; import fs from 'node:fs';
import { WalletSeeds } from '@midnight-ntwrk/testkit-js';
import { createKeystore, NetworkId, DustAddress } from '@midnightntwrk/wallet-sdk';
import { DustSecretKey } from '@midnightntwrk/ledger-v9';
const net = (process.env.MIDNIGHT_NETWORK ?? 'preprod').toLowerCase();
if (net !== 'preprod' && net !== 'preview') throw new Error('MIDNIGHT_NETWORK must be preprod or preview');
const file = process.env.MN_WALLET_DIR ? new URL(`file://${process.env.MN_WALLET_DIR}/.wallets.${net}.json`) : new URL(`./.wallets.${net}.json`, import.meta.url);
const store = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
const out = {};
for (const name of (process.env.GEN_NAMES ?? 'deployer,user').split(',')) {
  store[name] ??= crypto.randomBytes(32).toString('hex');
  const s = WalletSeeds.fromMasterSeed(store[name]);
  const night = createKeystore({ kind: 'schnorr', secret: s.unshielded }, net === 'preview' ? NetworkId.NetworkId.Preview : NetworkId.NetworkId.PreProd).getBech32Address().asString();
  let dust = 'n/a';
  try { dust = DustAddress.encodePublicKey(net, DustSecretKey.fromSeed(s.dust).publicKey); } catch (e) { dust = 'derive error: ' + e.message; }
  out[name] = { night, dust };
}
fs.writeFileSync(file, JSON.stringify(store), { mode: 0o600 });
console.log(JSON.stringify(out, null, 1));
