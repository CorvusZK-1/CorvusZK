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

## Eligibility stays off-ledger; each escrow needs its own proof

Each `SettlementIntent` binds exactly one XRPL owner, offer sequence, and destination, and one Midnight contract. The intent model has no multi-escrow proof. `releaseBatch` therefore runs the strict policy inspection and `verifyStrict` for each escrow request. Each escrow needs its own eligibility proof. One Midnight proof cannot cover several escrows.

For each request the SDK runs the same gates as the existing strict path:

- well-formed registered intent, matching intent hash, bound contract, unexpired;
- `mainnet-not-supported` if `environment` or `midnightNetwork` is `mainnet`;
- circuit artifact id match and `verifyStrict`;
- revealed preimage opens the intent condition, unless the request carries a `threshold` quorum, in which case `proven` is required and `k` shares reconstruct the preimage (same reconstruction check as `releaseThreshold`);
- credential nullifier available for this intent;
- validated XRPL escrow matches the intent and is inside its finish window.

If any gate fails, the whole batch is refused and nothing is submitted. Credentials are claimed only after every escrow has passed inspection and the fresh preflight below.

## Fresh validated-ledger preflight

Immediately before signing, `releaseBatch` re-reads the current validated ledger and refuses the whole batch, sending nothing, on any doubt:

- each escrow still exists and matches owner, destination, amount, condition, and time bounds;
- the escrow is finishable now and should stay so: validated close time is at least 60 seconds after `FinishAfter` (when set) and at least 60 seconds before `CancelAfter`;
- each destination account exists and can receive: if `lsfDepositAuth` is set, the submitter must be the destination or deposit-preauthorized; IOU destinations need a trust line that is not deep-frozen, issuer authorization (`peer_authorized` on the destination's `account_lines`) when `lsfRequireAuth` is set, and remaining trust-line limit when the submitter is not the destination (several escrows to the same line are summed against limit minus balance); MPT destinations must hold an unlocked (`lsfMPTLocked` = `0x00000001`) and, when the issuance has `lsfMPTRequireAuth`, authorized (`lsfMPTAuthorized` = `0x00000002`) MPToken unless they are the issuer, and the issuance itself must not be locked;
- the submitter balance covers the batch fee plus the current base and owner reserve;
- the fee is within `maxFeeDrops` (default 1 XRP) and `client.maxFeeXRP` when that limit is set.

The Batch `LastLedgerSequence` is the validated ledger index plus 8.

This preflight reduces races. It cannot close the window between the validated read and ledger close. A later on-ledger failure can still publish fulfillments.

## Failed Batch publishes fulfillments

A `Batch` returns `tesSUCCESS` on the outer transaction even when inner transactions fail. rippled `Batch::doApply` always returns `tesSUCCESS`; inner results are applied afterwards. Under `tfAllOrNothing`, a failed inner rolls the successful inners back, but the outer transaction stays in the ledger. `RawTransactions` then contains every inner `EscrowFinish`, including `Fulfillment`.

Anyone who can submit `EscrowFinish` can copy a published fulfillment and finish a leftover escrow. Funds still go only to the destination fixed in `EscrowCreate`, or back to the payer after `CancelAfter`. This is a delayed partial payout, not a redirect. Testnet Batch [`876CDF2B0219452825237535E7C56A890F6EDB3C08B6C82BF6E874A957F4D3F1`](https://testnet.xrpl.org/transactions/876CDF2B0219452825237535E7C56A890F6EDB3C08B6C82BF6E874A957F4D3F1) validated `tesSUCCESS` with both inner fulfillments in `RawTransactions`; one leftover escrow stayed open through its cancel window.

When a validated Batch leaves any escrow unsettled, `releaseBatch` returns `publicFulfillments`: intent id, owner, offer sequence, destination, inner hash, whether the escrow is still open, and guidance to finish or cancel promptly. Those escrows are never reported as settled. The report does not include fulfillment bytes. A validated outer Batch publishes `RawTransactions` even when the outer result is not `tesSUCCESS`. Inner finishes are applied only after outer `tesSUCCESS`. If the Batch is validated on-ledger, the report lists every inner whose finish was not applied.

## DepositAuth mode

On current rippled, including testnet 3.5.0, `EscrowFinish` to a destination with `lsfDepositAuth` must be submitted by the destination or by a deposit-preauthorized account. A stranger's finish returns `tecNO_PERMISSION` and the escrow stays. The destination can still finish.

Pass `requireDepositAuthDestination: true` to refuse the batch unless every destination has DepositAuth and the submitter is that destination or preauthorized. Recommended when leftover fulfillments must not be usable by strangers. DepositAuth does not hide the fulfillment; it limits who can use it. Without this mode, a failed batch still publishes fulfillments that any account can submit.

`requireDepositAuthDestination` stops strangers. The destination itself can still finish its own leftover escrows, and the destination can turn DepositAuth off later.

## Threshold path

A threshold request reconstructs a k-of-n preimage. Putting that fulfillment in a Batch publishes it even if the inner finish fails, earlier than a successful single `releaseThreshold`. Threshold requests are refused unless `acknowledgeThresholdBatch: true`.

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

- 2–8 escrows per batch (XRPL minimum is 2).
- Single account only (no `BatchSigners`).
- Each escrow needs its own eligibility proof (`inspectStrictReleasePolicy` and `verifyStrict` per request).
- All-or-nothing atomicity is on the XRPL side only. Midnight eligibility stays off-ledger.
- Outer `tesSUCCESS` is not proof that every escrow finished.
- A failed or partial Batch still publishes every inner fulfillment in `RawTransactions`. Leftover escrows can then be finished one at a time; DepositAuth mode only limits who can finish them.
- Preflight reduces races and cannot prevent every on-ledger failure.
- Threshold-path releases are excluded from batches unless `acknowledgeThresholdBatch: true`.
- Midnight eligibility is simulated in the batch demos.
- Unaudited. Testnet only. Mainnet refused (`mainnet-not-supported`).

## Demo

```bash
npm run build
npm run example:batch-release
npm run example:batch-release-negative
```

`examples/batch-release-demo.mjs --live` faucet-funds XRPL testnet wallets and creates one XRP crypto-condition escrow, one IOU TokenEscrow from a RequireAuth issuer whose destination is `peer_authorized`, and one MPT TokenEscrow from a RequireAuth issuance with an authorized holder. The Midnight check in that demo is **simulated**: a local stub `StrictBackend` returns verified state. It is not a Midnight Preview proof. The script prints the outer Batch hash and each inner EscrowFinish hash, result, and `ParentBatchID`. It does not print preimages, fulfillments, or seeds.

`examples/batch-release-negative-demo.mjs --live` is the opt-in negative path. It checks that a wrong preimage, a future `FinishAfter`, a missing escrow, a close `CancelAfter`, a missing or deep-frozen IOU trust line, an IOU RequireAuth destination the issuer has not authorized, a trust-line limit below the escrow amount (including two escrows summed against one line), a locked MPToken holder, an unauthorized holder on a RequireAuth MPT issuance, an issuance-level locked MPT, and DepositAuth without preauthorization refuse before submit. Standalone EscrowFinish controls record the on-ledger `tecLIMIT_EXCEEDED` and `tecLOCKED` results. It also forces an ALLORNOTHING inner failure, checks that `publicFulfillments` lists the leftover escrow and that nothing is reported settled, then checks that a stranger cannot finish a DepositAuth destination with the leaked fulfillment (`tecNO_PERMISSION`) and that the destination still can.

Live XRPL testnet run on merged `fd12f05`, 31 Dec 2026, simulated eligibility, ALLORNOTHING, two XRP escrows and one IOU TokenEscrow:

| Transaction | Hash | Result | ParentBatchID |
|---|---|---|---|
| Outer Batch | [`ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4`](https://testnet.xrpl.org/transactions/ECBDE3116F4F66A3ED6A854CD903884F3BB476E257E6955C72B44BC5CC3B0FA4) | tesSUCCESS | — |
| Inner EscrowFinish (XRP) | [`94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C`](https://testnet.xrpl.org/transactions/94327C345670E17F20BD0BE3997CFCB970B3ED90EA170C0C70B571C6AD51458C) | tesSUCCESS | outer hash |
| Inner EscrowFinish (XRP) | [`E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52`](https://testnet.xrpl.org/transactions/E93DD70CDEE28F53E9284F3DE0BDFB93DEE227F708F6E06BE79E401A64129D52) | tesSUCCESS | outer hash |
| Inner EscrowFinish (IOU) | [`273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8`](https://testnet.xrpl.org/transactions/273ED6A9728D3EB3DA4B47ECD67F7B339ACB6F0C3C9DA139593143416CA5E8A8) | tesSUCCESS | outer hash |

Negative live run, same day: wrong preimage and future `FinishAfter` refused before submit (no Batch sent). ALLORNOTHING inner failure after an out-of-band finish: outer Batch [`876CDF2B0219452825237535E7C56A890F6EDB3C08B6C82BF6E874A957F4D3F1`](https://testnet.xrpl.org/transactions/876CDF2B0219452825237535E7C56A890F6EDB3C08B6C82BF6E874A957F4D3F1) validated `tesSUCCESS`; inner hashes [`79E1446CE74991011125E54ADC5EFA314594C701D8DF7461AD7F5F204C123133`](https://testnet.xrpl.org/transactions/79E1446CE74991011125E54ADC5EFA314594C701D8DF7461AD7F5F204C123133) and [`2F0FE54EF0239AD52FA0693238ED57FC6E03048E1ED11CCDA91E814FF2DBD5F3`](https://testnet.xrpl.org/transactions/2F0FE54EF0239AD52FA0693238ED57FC6E03048E1ED11CCDA91E814FF2DBD5F3) were not applied (`txnNotFound`); `releaseBatch` reported no escrow settled. Both inner fulfillments are in that Batch's `RawTransactions`.

Live XRPL testnet run on this branch, 1 Jan 2027, simulated eligibility, ALLORNOTHING, two XRP escrows and one IOU TokenEscrow:

| Transaction | Hash | Result | ParentBatchID |
|---|---|---|---|
| Outer Batch | [`D97E1B98C0A33F34E134C2FDFFAC41E8996EB8A29EB41DBFF30C46219E88779F`](https://testnet.xrpl.org/transactions/D97E1B98C0A33F34E134C2FDFFAC41E8996EB8A29EB41DBFF30C46219E88779F) | tesSUCCESS | — |
| Inner EscrowFinish (XRP) | [`98268961A9228A325D0205BB47463CA4B0610B5F630CFBE751543AAA928044F0`](https://testnet.xrpl.org/transactions/98268961A9228A325D0205BB47463CA4B0610B5F630CFBE751543AAA928044F0) | tesSUCCESS | outer hash |
| Inner EscrowFinish (XRP) | [`60E38E03ED16047CA6F5B8555A1E3C3A2655E445D2C2A4AC90FC265C727CEA8C`](https://testnet.xrpl.org/transactions/60E38E03ED16047CA6F5B8555A1E3C3A2655E445D2C2A4AC90FC265C727CEA8C) | tesSUCCESS | outer hash |
| Inner EscrowFinish (IOU) | [`BED5FA9785B4CC61D5084DBC8EA7FD7FA4D11B457DBCDC48CD455370CFADB3D0`](https://testnet.xrpl.org/transactions/BED5FA9785B4CC61D5084DBC8EA7FD7FA4D11B457DBCDC48CD455370CFADB3D0) | tesSUCCESS | outer hash |

Negative live run, same day: wrong preimage, future `FinishAfter`, missing escrow, close `CancelAfter`, missing IOU trust line, frozen IOU line, and DepositAuth without preauthorization refused before submit (no Batch sent). Forced ALLORNOTHING failure: outer Batch [`E5D44BDB273151D13B2ACB6DB38AA3355F5B993279DC10F89187CB2AA6DD4618`](https://testnet.xrpl.org/transactions/E5D44BDB273151D13B2ACB6DB38AA3355F5B993279DC10F89187CB2AA6DD4618) validated `tesSUCCESS`; inner hashes `3D9013FBC6EAB86FA61E7F9B437D031C4A93213C0304050B0B5247454D528170` and `CF540D11643607281D3B84DA7F658E9660FA518D9F096D1612E69D2068EFB51C` were `txnNotFound`; `publicFulfillments` listed both escrows and none were settled. DepositAuth leftover finish: stranger [`F1DEC1713DA310134EA880C559514645AD0C2A148B5B2A750065B0A922684F23`](https://testnet.xrpl.org/transactions/F1DEC1713DA310134EA880C559514645AD0C2A148B5B2A750065B0A922684F23) `tecNO_PERMISSION`; destination [`31FEBA25F92687FE1B8220155E5C9F96F51E7FD3B0A888C0FABB32CFB17B0473`](https://testnet.xrpl.org/transactions/31FEBA25F92687FE1B8220155E5C9F96F51E7FD3B0A888C0FABB32CFB17B0473) `tesSUCCESS`.

Live XRPL testnet run on this branch, 2 Jan 2027, simulated eligibility, ALLORNOTHING, one XRP escrow, one RequireAuth IOU escrow whose destination was `peer_authorized` (`authorized` was false), and one RequireAuth MPT escrow with an authorized holder:

| Transaction | Hash | Result | ParentBatchID |
|---|---|---|---|
| Outer Batch | [`F77B538B6C0E339804390C5B95CD2EA671EB9548AF6A72DDBDA6FF3723563CBE`](https://testnet.xrpl.org/transactions/F77B538B6C0E339804390C5B95CD2EA671EB9548AF6A72DDBDA6FF3723563CBE) | tesSUCCESS | — |
| Inner EscrowFinish (XRP) | [`D8EB314E325DEAB675F20D264E307B987F19C40FA67DEECD676EA26B14520F59`](https://testnet.xrpl.org/transactions/D8EB314E325DEAB675F20D264E307B987F19C40FA67DEECD676EA26B14520F59) | tesSUCCESS | outer hash |
| Inner EscrowFinish (IOU) | [`453883A86A773AEE38CA3784948B36B572817FC8E09D990C0888C55736AD35D3`](https://testnet.xrpl.org/transactions/453883A86A773AEE38CA3784948B36B572817FC8E09D990C0888C55736AD35D3) | tesSUCCESS | outer hash |
| Inner EscrowFinish (MPT) | [`5A4EA0F92BEED7EBED2124837BE04CF088680C77D52E4D021D279297B5D307AE`](https://testnet.xrpl.org/transactions/5A4EA0F92BEED7EBED2124837BE04CF088680C77D52E4D021D279297B5D307AE) | tesSUCCESS | outer hash |

Negative live run, same day: locked MPToken holder, unauthorized RequireAuth MPT holder, issuance-level locked MPT, IOU RequireAuth destination not authorized, trust-line limit below the escrow amount, and two escrows summed against one line refused before submit (no Batch sent). Standalone controls: limit [`CF4BC334A15342980D227999E1C53720AC75B5A8DB017D2A64DE820F7550C908`](https://testnet.xrpl.org/transactions/CF4BC334A15342980D227999E1C53720AC75B5A8DB017D2A64DE820F7550C908) `tecLIMIT_EXCEEDED`; locked MPT [`3A9DBA999A245DC698465CFC2231901DA3642BE46A1C37B64C9708D0DFD9674B`](https://testnet.xrpl.org/transactions/3A9DBA999A245DC698465CFC2231901DA3642BE46A1C37B64C9708D0DFD9674B) `tecLOCKED`.

Standalone EscrowFinish proofs for the loosened IOU checks, same day: individual freeze with a third-party submitter [`F2FB6D267A562AC9AE0E21115A0D75A9FD7A7F9C8820A47DA62B74431A5F9B09`](https://testnet.xrpl.org/transactions/F2FB6D267A562AC9AE0E21115A0D75A9FD7A7F9C8820A47DA62B74431A5F9B09) `tesSUCCESS`; issuer `lsfGlobalFreeze` [`4A950A64EE5CF49A7030F3BB7794E5EF538F1CDF5930505621528460E95EB6C2`](https://testnet.xrpl.org/transactions/4A950A64EE5CF49A7030F3BB7794E5EF538F1CDF5930505621528460E95EB6C2) `tesSUCCESS`; destination submit with no prior trust line [`A68EDAA0378E1FB6553291FFF51F01CE5A12564E1897994BD9157FC9F0E41C2B`](https://testnet.xrpl.org/transactions/A68EDAA0378E1FB6553291FFF51F01CE5A12564E1897994BD9157FC9F0E41C2B) `tesSUCCESS` (holding created). Deep-frozen line: preflight refused; standalone finish [`1AE7FB0E01B0D97E98FC35D5478F1430ACFC2C5A7B316B49FE8A9BD9EE852C1E`](https://testnet.xrpl.org/transactions/1AE7FB0E01B0D97E98FC35D5478F1430ACFC2C5A7B316B49FE8A9BD9EE852C1E) `tecFROZEN`.
