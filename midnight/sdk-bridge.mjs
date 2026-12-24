/**
 * CorvusZK Midnight SDK bridge.
 * Runs the same compiled Compact circuits as simulate.mjs (local, no chain, no wallet sync).
 * Optional Preprod indexer verify against deployments.preprod.json addresses.
 * Never logs seeds, Blockfrost project ids, or wallet secrets.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(import.meta.url);

function loadRuntime() {
  return import(pathToFileURL(require.resolve('@midnight-ntwrk/compact-runtime')).href);
}

function toBytes32(input) {
  if (input instanceof Uint8Array) {
    if (input.length === 32) return new Uint8Array(input);
    return new Uint8Array(crypto.createHash('sha256').update(input).digest());
  }
  if (typeof input === 'string') {
    if (/^[0-9a-fA-F]{64}$/.test(input)) return new Uint8Array(Buffer.from(input, 'hex'));
    return new Uint8Array(crypto.createHash('sha256').update(input, 'utf8').digest());
  }
  throw new Error('expected string or Uint8Array for bytes32 material');
}

function encUint32LE(n) {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(Number(n) >>> 0, 0);
  return new Uint8Array(b);
}

async function loadContract(template, managedRoot = path.join(here, 'managed')) {
  const modPath = path.join(managedRoot, template, 'contract', 'index.js');
  if (!fs.existsSync(modPath)) {
    throw new Error(`Compact contract not found at ${modPath} (run compact compile / keep midnight/managed)`);
  }
  return import(pathToFileURL(modPath).href);
}

/**
 * Execute a local Compact circuit for one of the three templates.
 * @param {object} o
 * @param {'condition'|'age_over'|'balance_above'} o.template
 * @param {object} o.publicInputs
 * @param {object} o.witness
 * @param {string} [o.managedRoot]
 * @returns {Promise<{template:string, circuit:string, commitmentHex:string, ledger:object, transcriptHex:string}>}
 */
export async function proveLocal(o) {
  const rt = await loadRuntime();
  const managedRoot = o.managedRoot ?? path.join(here, 'managed');
  const m = await loadContract(o.template, managedRoot);
  const { initialState, runCircuit } = await import('./rt-compat.mjs');
  // compact-runtime 0.21: async constructor/circuits; state comes back per contract address.
  const call = async (C, st, name) => {
    const r = await runCircuit(rt, C, st, name);
    return { context: { currentQueryContext: { state: r.state } } };
  };
  const B32 = new rt.CompactTypeBytes(32);
  const V = new rt.CompactTypeVector(2, B32);

  if (o.template === 'condition') {
    const secret = toBytes32(o.witness.secret);
    const deliveryOk = o.witness.deliveryOk !== false;
    const commit = rt.persistentHash(B32, secret);
    const escrowId = o.publicInputs?.escrowId
      ? toBytes32(o.publicInputs.escrowId)
      : new Uint8Array(32);
    const C = new m.Contract({
      attesterSecret: (c) => [c.privateState, secret],
      deliveryOk: (c) => [c.privateState, deliveryOk],
    });
    const st = await initialState(rt, C, commit, escrowId);
    const r = await call(C, st, 'attest');
    const led = m.ledger(r.context.currentQueryContext.state);
    if (!led.released) throw new Error('condition circuit did not set released');
    const commitmentHex = Buffer.from(commit).toString('hex');
    const transcriptHex = crypto
      .createHash('sha256')
      .update('condition|')
      .update(commit)
      .update(escrowId)
      .update(led.released ? '1' : '0')
      .digest('hex');
    return {
      template: 'condition',
      circuit: 'attest',
      commitmentHex,
      ledger: { released: led.released, escrowId: Buffer.from(led.escrowId).toString('hex') },
      transcriptHex,
    };
  }

  if (o.template === 'age_over') {
    const birthYear = Number(o.witness.birthYear);
    const salt = toBytes32(o.witness.salt);
    const minAge = Number(o.publicInputs.minAge);
    const asOfYear = Number(o.publicInputs.asOfYear);
    const commit = rt.persistentHash(V, [salt, encUint32LE(birthYear)]);
    const C = new m.Contract({
      birthYear: (c) => [c.privateState, BigInt(birthYear)],
      salt: (c) => [c.privateState, salt],
    });
    const st = await initialState(rt, C, BigInt(minAge), BigInt(asOfYear), commit);
    const r = await call(C, st, 'prove');
    const led = m.ledger(r.context.currentQueryContext.state);
    if (!led.proven) throw new Error('age_over circuit did not set proven');
    const commitmentHex = Buffer.from(commit).toString('hex');
    const transcriptHex = crypto
      .createHash('sha256')
      .update('age_over|')
      .update(commit)
      .update(Buffer.from([minAge & 0xff, (minAge >> 8) & 0xff]))
      .update(Buffer.from([asOfYear & 0xff, (asOfYear >> 8) & 0xff]))
      .update(led.proven ? '1' : '0')
      .digest('hex');
    return {
      template: 'age_over',
      circuit: 'prove',
      commitmentHex,
      ledger: { proven: led.proven, minAge: Number(led.minAge), asOfYear: Number(led.asOfYear) },
      transcriptHex,
    };
  }

  if (o.template === 'balance_above') {
    const balance = Number(o.witness.balance);
    const salt = toBytes32(o.witness.salt);
    const threshold = Number(o.publicInputs.threshold);
    const commit = rt.persistentHash(V, [salt, encUint32LE(balance)]);
    const C = new m.Contract({
      balance: (c) => [c.privateState, BigInt(balance)],
      salt: (c) => [c.privateState, salt],
    });
    const st = await initialState(rt, C, BigInt(threshold), commit);
    const r = await call(C, st, 'prove');
    const led = m.ledger(r.context.currentQueryContext.state);
    if (!led.proven) throw new Error('balance_above circuit did not set proven');
    const commitmentHex = Buffer.from(commit).toString('hex');
    const transcriptHex = crypto
      .createHash('sha256')
      .update('balance_above|')
      .update(commit)
      .update(Buffer.from(String(threshold)))
      .update(led.proven ? '1' : '0')
      .digest('hex');
    return {
      template: 'balance_above',
      circuit: 'prove',
      commitmentHex,
      ledger: { proven: led.proven, threshold: Number(led.threshold) },
      transcriptHex,
    };
  }

  throw new Error(`unknown template: ${o.template}`);
}

/** Load deployments.preprod.json (or custom path). Does not touch secrets files. */
// Preview uses deployments.preview.json (MIDNIGHT_NETWORK=preview); everything else keeps deployments.preprod.json.
const NET_FILE = (process.env.MIDNIGHT_NETWORK ?? '').toLowerCase() === 'preview' ? 'preview' : 'preprod';
export function loadDeployments(deploymentsPath = path.join(here, `deployments.${NET_FILE}.json`)) {
  if (!fs.existsSync(deploymentsPath)) return null;
  return JSON.parse(fs.readFileSync(deploymentsPath, 'utf8'));
}

/**
 * Read public ledger flag for a deployed Preprod contract via indexer.
 * Requires midnight/node_modules and a Blockfrost-backed config (token never logged).
 */
export async function verifyOnChainLedger(o) {
  const { indexerPublicDataProvider } = await import(
    '@midnight-ntwrk/midnight-js-indexer-public-data-provider'
  );
  const m = await loadContract(o.template, o.managedRoot ?? path.join(here, 'managed'));
  const st = await indexerPublicDataProvider(o.indexerHttpUrl, o.indexerWsUrl).queryContractState(
    o.contractAddress
  );
  if (!st) return { found: false, ok: false };
  const led = m.ledger(await decodeContractState(st));
  const ok =
    o.template === 'condition'
      ? led.released === true
      : o.template === 'eligibility'
        ? led.proven === true && led.preimageRevealed === true
        : led.proven === true;
  return { found: true, ok, ledger: led };
}

const STRICT_CIRCUITS = {
  condition: ['attest'],
  age_over: ['prove'],
  balance_above: ['prove'],
  eligibility: ['prove', 'reveal'],
  eligibility_v2: ['prove', 'reveal'],
  eligibility_v3: ['prove', 'reveal'],
};

/** Ledger object -> plain JSON values (bigint -> decimal string, bytes -> hex). */
export function plainLedger(raw) {
  const out = {};
  for (const [key, val] of Object.entries(raw)) out[key] = plainValue(val);
  return out;
}

/**
 * Artifact id for IntentV2.circuitArtifactId: sha256 over "corvuszk:artifact:v1", the template
 * name, and each circuit name + verifier key bytes, in STRICT_CIRCUITS order.
 */
export function circuitArtifactId(template, managedRoot = path.join(here, 'managed')) {
  const circuits = STRICT_CIRCUITS[template];
  if (!circuits) throw new Error(`circuitArtifactId: unknown template ${template}`);
  const h = crypto.createHash('sha256').update('corvuszk:artifact:v1|').update(template);
  for (const c of circuits) {
    h.update('|' + c + '|');
    h.update(fs.readFileSync(path.join(managedRoot, template, 'keys', `${c}.verifier`)));
  }
  return h.digest('hex');
}

function plainValue(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  return v;
}

/**
 * Strict chain read for MidnightBackend.verifyStrict (CZ-002).
 * Returns { found:false } when the indexer has no state at that address, otherwise
 * { found:true, ledger, artifactMatch } where artifactMatch is true only if every circuit's
 * on-chain verifier key equals the local compiled verifier key, false on any difference, and
 * null when the on-chain state does not expose a key. Unknown state shapes throw: there is no
 * test-double pass-through here. Errors propagate; the caller maps them to `unavailable`.
 * @param {{template:string, contractAddress:string, indexerHttpUrl?:string, indexerWsUrl?:string, managedRoot?:string, deps?:object}} o
 */
export async function readContractEvidence(o) {
  const deps = o.deps ?? {};
  const circuits = STRICT_CIRCUITS[o.template];
  if (!circuits) throw new Error(`readContractEvidence: unknown template ${o.template}`);
  const managedRoot = o.managedRoot ?? path.join(here, 'managed');
  const m = await (deps.loadContract ?? loadContract)(o.template, managedRoot);
  const query =
    deps.queryContractState ??
    (async (address) => {
      if (!o.indexerHttpUrl || !o.indexerWsUrl) throw new Error('readContractEvidence: indexer URLs are required');
      const { indexerPublicDataProvider } = await import('@midnight-ntwrk/midnight-js-indexer-public-data-provider');
      return indexerPublicDataProvider(o.indexerHttpUrl, o.indexerWsUrl).queryContractState(address);
    });
  const read = await query(o.contractAddress);
  if (!read) return { found: false };
  if (!read?.contractState?.deserialize) throw new Error('readContractEvidence: unrecognized contract state shape');
  const rt = deps.runtime ?? (await loadRuntime());
  const cs = read.contractState.deserialize({ v9: rt?.ContractState });
  const ledger = plainLedger(m.ledger(cs.data));
  let artifactMatch = true;
  for (const c of circuits) {
    const onChain = typeof cs.operation === 'function' ? cs.operation(c)?.verifierKey : undefined;
    if (!onChain) { artifactMatch = null; break; }
    const local = fs.readFileSync(path.join(managedRoot, o.template, 'keys', `${c}.verifier`));
    if (!Buffer.from(onChain).equals(local)) { artifactMatch = false; break; }
  }
  return { found: true, ledger, artifactMatch };
}

/** Midnight.js 5 returns era-tagged serialized state; older shapes and test doubles pass through. */
export async function decodeContractState(read) {
  if (read?.contractState?.deserialize) {
    const rt = await loadRuntime();
    return read.contractState.deserialize({ v9: rt.ContractState }).data;
  }
  return read?.data ?? read;
}

export const defaultManagedRoot = path.join(here, 'managed');
export const defaultDeploymentsPath = path.join(here, `deployments.${NET_FILE}.json`);

/**
 * Build Compact witness factories from plain private inputs (caller-supplied; never logged).
 * @param {'condition'|'age_over'|'balance_above'} template
 * @param {object} witness plain values
 */
export function witnessesFor(template, witness) {
  if (template === 'condition') {
    const secret = toBytes32(witness.secret);
    const deliveryOk = witness.deliveryOk !== false;
    return {
      attesterSecret: (c) => [c.privateState, secret],
      deliveryOk: (c) => [c.privateState, deliveryOk],
    };
  }
  if (template === 'age_over') {
    const birthYear = Number(witness.birthYear);
    const salt = toBytes32(witness.salt);
    return {
      birthYear: (c) => [c.privateState, BigInt(birthYear)],
      salt: (c) => [c.privateState, salt],
    };
  }
  if (template === 'balance_above') {
    const balance = Number(witness.balance);
    const salt = toBytes32(witness.salt);
    return {
      balance: (c) => [c.privateState, BigInt(balance)],
      salt: (c) => [c.privateState, salt],
    };
  }
  if (template === 'eligibility' || template === 'eligibility_v2' || template === 'eligibility_v3') return eligibilityWitnesses(() => witness);
  throw new Error(`unknown template: ${template}`);
}

function eligibilityWitnesses(getWitness) {
  const freshZeros = () => new Uint8Array(32);
  return {
    holderSecret: (c) => {
      const w = getWitness() ?? {};
      return [c.privateState, w.holderSecret ? toBytes32(w.holderSecret) : freshZeros()];
    },
    expiry: (c) => {
      const w = getWitness() ?? {};
      return [c.privateState, w.expiry != null ? BigInt(w.expiry) : 0n];
    },
    nonceX: (c) => {
      const sig = getWitness()?.signature ?? {};
      return [c.privateState, sig.nonceX != null ? BigInt(sig.nonceX) : 0n];
    },
    nonceY: (c) => {
      const sig = getWitness()?.signature ?? {};
      return [c.privateState, sig.nonceY != null ? BigInt(sig.nonceY) : 0n];
    },
    sigS: (c) => {
      const sig = getWitness()?.signature ?? {};
      return [c.privateState, sig.s != null ? BigInt(sig.s) : 0n];
    },
    // eligibility_v3 (CZ-005): stdlib JubJub Schnorr signature from issueCredentialV3.
    signature: (c) => {
      const sig = getWitness()?.signature ?? {};
      return [
        c.privateState,
        {
          announcement: { x: sig.announcementX != null ? BigInt(sig.announcementX) : 0n, y: sig.announcementY != null ? BigInt(sig.announcementY) : 0n },
          response: sig.response != null ? BigInt(sig.response) : 0n,
        },
      ];
    },
    releasePreimage: (c) => {
      const w = getWitness() ?? {};
      return [c.privateState, w.releasePreimage ? toBytes32(w.releasePreimage) : freshZeros()];
    },
  };
}

export function circuitFor(template, witness) {
  if (template.startsWith('eligibility')) return witness?.circuit === 'reveal' ? 'reveal' : 'prove';
  return template === 'condition' ? 'attest' : 'prove';
}

export function txReceipt(pub, extra = {}) {
  const fees = pub?.fees;
  return {
    ...extra,
    txId: String(pub?.txId ?? ''),
    txHash: String(pub?.txHash ?? ''),
    blockHeight: pub?.blockHeight,
    fees: {
      paidFees: fees?.paidFees != null ? String(fees.paidFees) : null,
      estimatedFees: fees?.estimatedFees != null ? String(fees.estimatedFees) : null,
    },
  };
}

/**
 * Submit an on-chain callTx (attest/prove) against an already-deployed Preprod contract.
 * Reuses wallet helpers; does NOT redeploy and does NOT wait for DUST registration.
 *
 * @param {object} o
 * @param {'condition'|'age_over'|'balance_above'} o.template
 * @param {string} o.contractAddress
 * @param {object} o.witness plain private inputs (caller-owned; never logged)
 * @param {string} [o.managedRoot]
 * @param {string} [o.walletName]
 * @param {number} [o.syncTimeoutMs]
 * @param {object} [o.deps] injectable for unit tests: { openSyncedWallet, makeProvidersFactory, assertProofServer, findDeployedContract, CompiledContract, loadContract }
 * @returns {Promise<{template:string, circuit:string, contractAddress:string, txId:string, txHash:string, blockHeight:number|undefined}>}
 */
export async function submitCallTx(o) {
  if (!o?.template) throw new Error('submitCallTx: template is required');
  if (!o?.contractAddress) throw new Error('submitCallTx: contractAddress is required (from deployments.preprod.json or caller)');
  if (!o?.witness) throw new Error('submitCallTx: witness is required (caller-supplied private inputs; SDK does not store them)');

  const deps = o.deps ?? {};
  const managedRoot = o.managedRoot ?? path.join(here, 'managed');
  const circuit = o.circuit ?? circuitFor(o.template, o.witness);

  // Lazy-load heavy modules unless injected (keeps unit tests offline).
  const openSyncedWallet =
    deps.openSyncedWallet ?? (await import('./providers.mjs')).openSyncedWallet;
  const makeProvidersFactory =
    deps.makeProvidersFactory ?? (await import('./providers.mjs')).makeProvidersFactory;
  const assertProofServer =
    deps.assertProofServer ?? (await import('./providers.mjs')).assertProofServer;
  const findDeployedContract =
    deps.findDeployedContract ??
    (await import('@midnight-ntwrk/midnight-js/contracts')).findDeployedContract;
  const CompiledContract =
    deps.CompiledContract ?? (await import('@midnight-ntwrk/compact-js')).CompiledContract;
  const loadContractFn = deps.loadContract ?? loadContract;

  await assertProofServer();

  const { ctx, wallet, state } = await openSyncedWallet({
    walletName: o.walletName ?? 'deployer',
    syncTimeoutMs: o.syncTimeoutMs,
  });

  try {
    const m = await loadContractFn(o.template, managedRoot);
    const w = witnessesFor(o.template, o.witness);
    const cc = CompiledContract.make(o.template, m.Contract).pipe(
      CompiledContract.withWitnesses(w),
      CompiledContract.withCompiledFileAssets(path.join(managedRoot, o.template))
    );
    const providers = makeProvidersFactory(ctx, wallet, state)(o.template);
    const found = await findDeployedContract(providers, {
      compiledContract: cc,
      contractAddress: o.contractAddress,
      privateStateId: o.template,
      initialPrivateState: {},
    });
    if (typeof found.callTx?.[circuit] !== 'function') {
      throw new Error(`submitCallTx: circuit "${circuit}" not available on found contract`);
    }
    const r = await found.callTx[circuit]();
    const pub = r.public ?? r;
    return txReceipt(pub, {
      template: o.template,
      circuit,
      contractAddress: o.contractAddress,
    });
  } finally {
    try {
      await wallet.stop();
    } catch {
      /* ignore */
    }
  }
}

/** In-process contracts whose witness box can be updated for prove then reveal. */
const eligibilitySessions = new Map();

async function eligibilityDeps(o) {
  const deps = o.deps ?? {};
  return {
    deps,
    managedRoot: o.managedRoot ?? path.join(here, 'managed'),
    openSyncedWallet: deps.openSyncedWallet ?? (await import('./providers.mjs')).openSyncedWallet,
    makeProvidersFactory: deps.makeProvidersFactory ?? (await import('./providers.mjs')).makeProvidersFactory,
    assertProofServer: deps.assertProofServer ?? (await import('./providers.mjs')).assertProofServer,
    deployContract: deps.deployContract ?? (await import('@midnight-ntwrk/midnight-js/contracts')).deployContract,
    findDeployedContract:
      deps.findDeployedContract ?? (await import('@midnight-ntwrk/midnight-js/contracts')).findDeployedContract,
    CompiledContract: deps.CompiledContract ?? (await import('@midnight-ntwrk/compact-js')).CompiledContract,
    loadContractFn: deps.loadContract ?? loadContract,
  };
}

/**
 * Deploy contracts/eligibility.compact. Does not log the preimage, issuer secret, or Blockfrost id.
 * Keeps the wallet open so a later callEligibility in this process can prove and reveal
 * without a second sync. Call closeEligibilitySession when finished.
 */
export async function deployEligibility(o) {
  if (!o?.preimageCommit && !o?.publicTerms?.preimageCommit) {
    throw new Error('deployEligibility: preimageCommit is required (not the preimage)');
  }
  if (o.preimage || o.fulfillment || o.holder) {
    throw new Error('deployEligibility: pass the commitment and escrow binding, not the preimage or fulfillment');
  }
  const { eligibilityDeployArgs } = await import('./eligibility.mjs');
  const d = await eligibilityDeps(o);
  await d.assertProofServer();
  const { ctx, wallet, state } = await d.openSyncedWallet({
    walletName: o.walletName ?? 'deployer',
    syncTimeoutMs: o.syncTimeoutMs,
  });
  const box = { witness: o.witness ?? {} };
  // contractVersion 2 deploys eligibility_v2, 3 deploys eligibility_v3 (strict path; constructor also takes intentHash).
  const template = eligibilityTemplate(o.contractVersion);
  try {
    const m = await d.loadContractFn(template, d.managedRoot);
    const args = eligibilityDeployArgs(o);
    const cc = d.CompiledContract.make(template, m.Contract).pipe(
      d.CompiledContract.withWitnesses(eligibilityWitnesses(() => box.witness)),
      d.CompiledContract.withCompiledFileAssets(path.join(d.managedRoot, template))
    );
    const providers = d.makeProvidersFactory(ctx, wallet, state)(template);
    const deployed = await d.deployContract(providers, {
      compiledContract: cc,
      privateStateId: template,
      initialPrivateState: {},
      args,
    });
    const pub = deployed.deployTxData?.public ?? deployed.public ?? deployed;
    const contractAddress = String(pub.contractAddress ?? '');
    if (!contractAddress) throw new Error('deployEligibility: deploy receipt had no contractAddress');
    eligibilitySessions.set(contractAddress, { box, deployed, wallet, template });
    return txReceipt(pub, { template, circuit: 'deploy', contractAddress });
  } catch (err) {
    try {
      await wallet.stop();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Call prove or reveal on an eligibility contract.
 * Uses the in-process session from deployEligibility when present so witnesses
 * can change between the two calls. Otherwise opens a wallet and findDeployedContract.
 */
export async function callEligibility(o) {
  const circuit = o?.circuit === 'reveal' ? 'reveal' : o?.circuit === 'prove' ? 'prove' : null;
  if (!circuit) throw new Error('callEligibility: circuit must be "prove" or "reveal"');
  if (!o?.contractAddress) throw new Error('callEligibility: contractAddress is required');
  if (!o?.witness) throw new Error('callEligibility: witness is required (caller-supplied; not stored)');
  const session = eligibilitySessions.get(o.contractAddress);
  if (session) {
    session.box.witness = o.witness;
    if (typeof session.deployed.callTx?.[circuit] !== 'function') {
      throw new Error(`callEligibility: circuit "${circuit}" is not on the in-process contract`);
    }
    const r = await session.deployed.callTx[circuit]();
    const pub = r.public ?? r;
    return txReceipt(pub, { template: session.template ?? 'eligibility', circuit, contractAddress: o.contractAddress });
  }
  return submitCallTx({
    ...o,
    template: eligibilityTemplate(o.contractVersion),
    circuit,
    witness: { ...o.witness, circuit },
  });
}

export function eligibilityTemplate(contractVersion) {
  if (contractVersion === 3) return 'eligibility_v3';
  if (contractVersion === 2) return 'eligibility_v2';
  return 'eligibility';
}

export async function closeEligibilitySession(contractAddress) {
  const session = eligibilitySessions.get(contractAddress);
  if (!session) return;
  eligibilitySessions.delete(contractAddress);
  try {
    await session.wallet.stop();
  } catch {
    /* ignore */
  }
}

/**
 * Read eligibility ledger from the indexer. Polls until the preimage is revealed or waitMs elapses.
 * Returns the raw ledger for fulfillmentFromRevealedLedger. Does not print the preimage.
 */
export async function readEligibilityState(o) {
  if (!o?.contractAddress) throw new Error('readEligibilityState: contractAddress is required');
  const deps = o.deps ?? {};
  const managedRoot = o.managedRoot ?? path.join(here, 'managed');
  const waitMs = Number(o.waitMs ?? 0);
  const { publicLedger } = await import('./eligibility.mjs');
  const load = deps.loadContract ?? loadContract;
  const m = await load(eligibilityTemplate(o.contractVersion), managedRoot);
  const query =
    deps.queryContractState ??
    (async (address) => {
      const { indexerPublicDataProvider } = await import(
        '@midnight-ntwrk/midnight-js-indexer-public-data-provider'
      );
      if (!o.indexerHttpUrl || !o.indexerWsUrl) {
        throw new Error('readEligibilityState: indexerHttpUrl and indexerWsUrl are required');
      }
      return indexerPublicDataProvider(o.indexerHttpUrl, o.indexerWsUrl).queryContractState(address);
    });
  const deadline = Date.now() + waitMs;
  let last = null;
  for (;;) {
    const st = await query(o.contractAddress);
    if (st) {
      const rawLedger = m.ledger(await decodeContractState(st));
      last = {
        found: true,
        proven: rawLedger.proven === true,
        preimageRevealed: rawLedger.preimageRevealed === true,
        revealedPreimage: rawLedger.preimageRevealed ? new Uint8Array(rawLedger.revealedPreimage) : null,
        ledger: publicLedger(rawLedger),
        rawLedger,
      };
      if (last.preimageRevealed || waitMs === 0) return last;
    } else {
      last = { found: false, proven: false, preimageRevealed: false, revealedPreimage: null, ledger: null, rawLedger: null };
    }
    if (Date.now() >= deadline) return last;
    await new Promise((r) => setTimeout(r, Math.min(4000, deadline - Date.now())));
  }
}
