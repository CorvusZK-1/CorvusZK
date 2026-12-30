# Self-hosted Midnight proof server (runbook)

CorvusZK's on-chain path needs a **local** proof server. Whoever runs the proof server can see private inputs for proofs it generates — that is why CorvusZK is designed for self-hosting, not a shared third-party prover for production secrets.

## Start (Docker)

```bash
docker run --rm -p 6300:6300 midnightntwrk/proof-server:9.0.2
```

Health check:

```bash
curl -s http://localhost:6300/
# expect JSON with "status":"ok"
```

Point the SDK / scripts at it:

```bash
export MIDNIGHT_PROOF_SERVER=http://localhost:6300
```

## Notes

- Version **9.0.2** (Midnight ledger 9; the scripts accept any 9.x) matches the pinned Midnight packages (Wallet SDK 2.0.1, Midnight.js 6.0.0, Compact 0.37.0, compact-runtime 0.22.0) under `midnight/package.json`.
- No paid cloud host is required for development. Do not put production private witnesses through a server you do not control.
- CorvusZK does not purchase or operate a hosted relay for you in this package.

## Without Docker (Linux, no root)

The image is a single Nix layer. Pull `docker.io/midnightntwrk/proof-server:9.0.2` anonymously from the registry API, unpack the layer, bind its `nix/` directory to `/nix` with `bwrap`, and run `midnight-proof-server -v --num-workers 1 --port 6300` with `MIDNIGHT_PP` pointing at a writable directory. The server downloads its ZK parameters on first use. It binds all interfaces, so firewall port 6300 if the host is shared.
