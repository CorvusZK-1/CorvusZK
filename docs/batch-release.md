# Batch multi-escrow release (XLS-56)

This note describes `releaseBatch` / `BatchReleaseCoordinator` in `src/batch-release.ts`. After the same per-escrow gates as `releaseStrict`, the SDK can finish 2 to 8 XRPL escrows in one `Batch` transaction. Unaudited. Test networks only. The SDK still refuses mainnet release (`mainnet-not-supported`). Not for real value.

## What XRPL allows

Confirmed 31 Dec 2026 against:

- [Batch transactions](https://xrpl.org/docs/concepts/transactions/batch-transactions) and the [Batch transaction type](https://xrpl.org/docs/references/protocol/transactions/types/batch) (BatchV1_1).
- [XLS-0056](https://xls.xrpl.org/xls/XLS-0056-batch.html) §2.2.4.1: inner `temINVALID_INNER_BATCH` applies to nested `Batch` and, before `LendingProtocolV1_2`, to Vault and Loan types. `EscrowFinish` and `EscrowCreate` are not on that list.
- rippled `Batch.h` `kDisabledTxTypes` (Vault / Loan) and `Batch.cpp` preflight, which rejects nested `Batch` and those disabled types only.
- xrpl.js 5.4.0, which models `Batch`, autofills inner `Fee: "0"` and empty `SigningPubKey`, and prices `EscrowFinish` fulfillments.

`EscrowFinish` and `EscrowCreate`, including XLS-85 IOU / MPT TokenEscrow amounts, are allowed as Batch inner transactions when their own amendments are enabled. Testnet and devnet currently enable `BatchV1_1`, `fixBatchV1_2`, and `TokenEscrow`. The old `Batch` amendment is not used.

A `Batch` must contain 2 to 8 inner transactions. One inner transaction is rejected (`temARRAY_EMPTY`). This SDK therefore accepts 2..8 escrow release requests, not 1.

## Eligibility stays off-ledger, one check per escrow

Each `SettlementIntent` binds exactly one XRPL owner, offer sequence, and destination, and one Midnight contract. The intent model has no multi-escrow proof. `releaseBatch` therefore runs one eligibility / registry / escrow inspection per request. One Midnight proof cannot cover several escrows.

For each request the SDK runs the same gates as the existing strict path:

- well-formed registered intent, matching intent hash, bound contract, unexpired;
- `mainnet-not-supported` if `environment` or `midnightNetwork` is `mainnet`;
- circuit artifact id match and `verifyStrict`;
- revealed preimage opens the intent condition, unless the request carries a `threshold` quorum, in which case `proven` is required and `k` shares reconstruct the preimage (same reconstruction check as `releaseThreshold`);
- credential nullifier available for this intent;
- validated XRPL escrow matches the intent and is inside its finish window.

If any gate fails, the whole batch is refused and nothing is submitted. Credentials are claimed only after every escrow has passed inspection.

## Transaction shape

Default mode is `ALLORNOTHING` (`tfAllOrNothing`, 65536). Callers may pass `ONLYONE`, `UNTILFAILURE`, or `INDEPENDENT`.

Each inner `EscrowFinish`:

- `Flags`: `tfInnerBatchTxn` (`0x40000000`);
- `Fee`: `"0"`;
- `SigningPubKey`: `""`;
- no `TxnSignature` / `Signers`;
- `Sequence` greater than zero, or `TicketSequence` with `Sequence` 0.

Inner sequences for a single account start at the outer `Batch` sequence plus one. The outer fee is `(base fee × 2) + sum of inner base fees + (base fee × extra signatures)`. `EscrowFinish` with a fulfillment costs more than a plain 10-drop payment; the SDK uses the same formula as xrpl.js autofill. If the connected client exposes `autofill`, that helper fills the outer fee so `client.maxFeeXRP` still applies. Without autofill, the SDK computes the same fee and refuses a value above `maxFeeXRP` when that limit is set.

This release builds **single-account** batches only: every inner `Account` is the submitter. Multi-account `BatchSigners` is not implemented.

## Outer tesSUCCESS is not inner success

The outer `Batch` can validate as `tesSUCCESS` even when inner transactions fail or are skipped. After submit, the SDK looks up every inner hash and checks:

- the inner transaction is present and `validated`;
- its own `TransactionResult`;
- `ParentBatchID` equals the outer Batch hash.

An inner hash is treated as `not-applied` only when the `tx` lookup reports `searched_all: true` for the outer Batch ledger. If the server cannot confirm that search, the escrow stays `reconcile`.

Per-escrow outcomes are `settled`, `failed` (with the inner code), `not-applied` (not committed, which is normal for skipped or rolled-back inners), or `reconcile`. The registry is marked `settled` only when that inner `EscrowFinish` succeeded. A submit whose outcome is unknown marks each intent `submitted-unknown` and returns `reconcile`, matching the single-release path. A retry re-reads each escrow before submitting again.

Batch atomicity is an XRPL ledger property of the chosen mode. It does not make the Midnight check on-ledger, and it does not change the trusted-policy-party release model.

## Limits

- 2..8 inner transactions (XRPL minimum is 2).
- Single-account only.
- One eligibility check per escrow.
- Outer `tesSUCCESS` is not proof that every escrow finished.
- Eligibility remains off-ledger.
- Unaudited. Testnet only. `mainnet-not-supported` stays on.

## Demo

```bash
npm run build
npm run example:batch-release
```

`examples/batch-release-demo.mjs --live` faucet-funds XRPL testnet wallets, creates at least two XRP crypto-condition escrows, and tries one IOU TokenEscrow when the issuer flag can be set. The Midnight check in that demo is **simulated**: a local stub `StrictBackend` returns verified state. It is not a Midnight Preview proof. The script prints the outer Batch hash and each inner EscrowFinish hash, result, and `ParentBatchID`. It does not print preimages, fulfillments, or seeds.

Live XRPL testnet run, 31 Dec 2026, simulated eligibility, ALLORNOTHING, two XRP escrows and one IOU TokenEscrow, all in ledger 934613:

| Transaction | Hash | Result | ParentBatchID |
|---|---|---|---|
| Outer Batch | [`1D3A75C8F1EAE90682062C19C2E85638683B01AF3ABF018D8642ED0C0B6D096F`](https://testnet.xrpl.org/transactions/1D3A75C8F1EAE90682062C19C2E85638683B01AF3ABF018D8642ED0C0B6D096F) | tesSUCCESS | — |
| Inner EscrowFinish | [`25B930E87B88EFB67105D4D8152B6952636FC40DA7347A81326B5F1E9856D1B0`](https://testnet.xrpl.org/transactions/25B930E87B88EFB67105D4D8152B6952636FC40DA7347A81326B5F1E9856D1B0) | tesSUCCESS | outer hash |
| Inner EscrowFinish | [`98933E1D36ECC3BFEEE32408EFB6C1D108AD003A22D1C49D96162F6701FBDE97`](https://testnet.xrpl.org/transactions/98933E1D36ECC3BFEEE32408EFB6C1D108AD003A22D1C49D96162F6701FBDE97) | tesSUCCESS | outer hash |
| Inner EscrowFinish | [`6721D53D307783F8EE8A1C2BCEABA4456797B69746B693700B43A35FD33B8CCA`](https://testnet.xrpl.org/transactions/6721D53D307783F8EE8A1C2BCEABA4456797B69746B693700B43A35FD33B8CCA) | tesSUCCESS | outer hash |
