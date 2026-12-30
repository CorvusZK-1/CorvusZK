// compact-runtime 0.22 helpers (Compact toolchain 0.37.0 output): constructors and circuits are async,
// circuit contexts take an options object, createCircuitContext rejects an invalid contract address,
// and the new ledger state sits in context.queryContexts[canonical address].
function circuitAddress(rt, addr) {
  return typeof rt.canonicalContractAddress === 'function' ? rt.canonicalContractAddress(addr) : addr;
}
export async function initialState(rt, C, ...args) {
  const r = await C.initialState(rt.createConstructorContext({}, '0'.repeat(64)), ...args);
  return r.currentContractState;
}
export async function runCircuit(rt, C, contractState, name, ...args) {
  const addr = circuitAddress(rt, rt.dummyContractAddress());
  const ctx = rt.createCircuitContext({ circuitId: name, contractAddress: addr, coinPublicKeyOrZswapState: '0'.repeat(64), contractState, privateState: {} });
  const r = await C.circuits[name](ctx, ...args);
  return { result: r.result, state: r.context.queryContexts[addr].state };
}
