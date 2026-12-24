# Phase 3 C1: BFireMadEscrow compile and verification spike

This spike compiles the BFire v0.2 mutually-assured-destruction escrow as an Arkade Language contract and checks the resulting scripts, addresses, and unsigned Arkade transactions against the installed SDK. It does not wire the contract into `Trade.tsx` or `AppState.tsx`.

Network for every live read in this report: **Mutinynet**. Operator: `https://mutinynet.arkade.sh`.

## What was installed and inspected

| Package | Version used | Notes |
| --- | --- | --- |
| `@arkade-os/sdk` | `0.5.25` (`sdkVersion` = `ts-sdk/0.5.25`) | Latest published SDK at spike time. |
| `@arkade-os/compiler` | `0.2.0` (exact pin) | Optional peer of SDK `0.5.25`. Peer range is `^0.1.0 \|\| ^0.2.0`. |
| `@arkade-os/compiler` latest on npm | `0.3.1` | Published, but outside the SDK `0.5.25` peer range. See gaps below. |

Published Arkade docs used:

- [Escrow](https://docs.arkadeos.com/vaults/reference/escrow): `ScriptPubKey` as `{ program, version }`, `checkTime`, `checkSigFromStack`, collaborative functions plus a 2-of-2 exit.
- [Your first contract](https://docs.arkadeos.com/learn/first-contract.md): `compile` from `@arkade-os/sdk/compiler`, `Arkade.connect`, `client.contract`, `.from().to().build()`, witness version `1n` for an Arkade address.
- [Compiler](https://docs.arkadeos.com/learn/concepts/compiler.md): Arkade Language, artifact, `unsigned-spend-path`.
- [Exit](https://docs.arkadeos.com/vaults/exit.md): `unilateral` with `older(operatorExitDelay)` and N-of-N `checkMultisig`.
- [Emulator](https://docs.arkadeos.com/learn/concepts/emulator.md): opcode bytes.

Introspection opcodes **are** published in `@arkade-os/sdk@0.5.25` under the `arkade` namespace (`arkade.ARKADE_OP`), not as top-level package exports:

| Opcode | Byte |
| --- | --- |
| `OP_CHECKSIGFROMSTACK` | `0xcc` (204) |
| `OP_INSPECTOUTPUTVALUE` | `0xcf` (207) |
| `OP_INSPECTOUTPUTSCRIPTPUBKEY` | `0xd1` (209) |
| `OP_CHECKTIME` | `0xdc` (220) |

`OP_CHECKSIGFROMSTACK` exists. This escrow does not use it: close, cancel, and split are authorized by tapscript signatures, and timeout forfeit is authorized by `OP_CHECKTIME` plus a pinned destination.

## Contract

Source: `contracts/BFireMadEscrow.ark`  
Builder / verifier: `src/ark/madEscrow.ts`  
Tests: `src/ark/madEscrow.test.ts`  
Read-only Mutinynet CLI: `scripts/verify-mad-escrow-mutinynet.mjs`

`total = price + 2 * bond`. Fixture used throughout: `price = 10_000`, `bond = 5_000`, `total = 20_000`.

| Function | Who signs the tapscript | Pinned payout |
| --- | --- | --- |
| `close` | buyer + operator key tweaked by `close` | seller `price + bond`, buyer `bond` |
| `cancel` | seller + operator key tweaked by `cancel` | buyer `price + bond`, seller `bond` |
| `split` | buyer + seller + operator key tweaked by `split` | seller `sellerAmount`, buyer `buyerAmount`, both positive and summing to `total` |
| `forfeit` | operator key tweaked by `forfeit` only | full `total` to the pinned forfeit `ScriptPubKey`, and only after `timeoutAt` |
| `unilateral` | buyer + seller after `operatorExitDelay` | exit path; no Arkade Script |

Collaborative offchain spends add the Arkade extension output and the anchor output. The compiled covenants therefore require `tx.numOutputs == 4` for the two-payout paths and `tx.numOutputs == 3` for forfeit. Payout scripts are constructor `ScriptPubKey` values: `program = ArkAddress.vtxoTaprootKey`, `version = 1n`. `ArkAddress.version` is the address-encoding byte `0` and is not the witness version.

The forfeit destination is never hardcoded. Mutinynet reads a `tark1...` parameter or `BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS`. Mainnet stays unset until Phase 3 C2.

`termsHash` is `SHA-256` of the canonical terms string (`bfire-mad-escrow-v0.2` plus pubkeys, amounts, `timeoutAt`, payout addresses, forfeit address, network). The covenant asserts `size(termsHash) == 32` so the hash is committed in the address. Buyer and seller derive the same address from the same terms.

## Compile result on `@arkade-os/compiler@0.2.0`

`compile({ entry, files })` from `@arkade-os/sdk/compiler` succeeded.

- Artifact contract: `BFireMadEscrow`
- Compiler stamp: `{ name: "arkadec", version: "0.2.0", options: { optimize: true } }`
- Functions: `close`, `cancel`, `split`, `forfeit`, `unilateral`
- Diagnostic: warning `unsigned-spend-path` on `forfeit` (`contracts/BFireMadEscrow.ark:69`). The compiler reports that the spending path has no transaction signature, so the other conditions alone authorize the spend. That is intentional: after `timeoutAt`, anyone may submit the pinned forfeit, and the operator still has to cosign.

Compiled Arkade Script includes the real introspection opcodes:

- `close` / `cancel` / `split`: `OP_INSPECTNUMINPUTS`, `OP_INSPECTNUMOUTPUTS`, `OP_INSPECTINPUTVALUE`, `OP_INSPECTOUTPUTVALUE`, `OP_INSPECTOUTPUTSCRIPTPUBKEY`
- `forfeit`: those inspectors plus `OP_CHECKTIME`

Compiled tapscripts:

```
close:       <buyerPk> OP_CHECKSIGVERIFY <OPERATOR_KEY:close> OP_CHECKSIG
cancel:      <sellerPk> OP_CHECKSIGVERIFY <OPERATOR_KEY:cancel> OP_CHECKSIG
split:       <buyerPk> OP_CHECKSIGVERIFY <sellerPk> OP_CHECKSIGVERIFY <OPERATOR_KEY:split> OP_CHECKSIG
forfeit:     <OPERATOR_KEY:forfeit> OP_CHECKSIG
unilateral:  <OPERATOR_EXIT_DELAY> OP_CHECKSEQUENCEVERIFY OP_DROP <buyerPk> OP_CHECKSIGVERIFY <sellerPk> OP_CHECKSIG
```

## Live Mutinynet read

`ArkProvider` is a deprecated **type** alias of `OperatorProvider`. It is not a runtime constructor (`typeof ArkProvider === "undefined"`). The live class is `RestOperatorProvider`; `RestArkProvider` is the deprecated runtime alias of that class and still has `getInfo()`.

`new RestArkProvider("https://mutinynet.arkade.sh").getInfo()` on 2026-12-24 returned:

| Field | Value |
| --- | --- |
| `network` | `mutinynet` |
| `signerPubkey` | `03301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a` |
| `forfeitPubkey` | `02dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0b` |
| `unilateralExitDelay` | `2048` |
| `vtxoMinAmount` | `1` |
| `checkpointTapscript` | `03080040b27520dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0bac` |
| deprecated signer | `03f823b9b2febc81f4af967e77aed2f541cbd3397c6d8f5a72e32eb7b471af889a` (cutoff `0`) |

New contracts use the current operator `signerPubkey`. The standalone emulator host `https://emulator.mutinynet.arkade.sh` is not required for this spike: when the emulator key is the operator key, the operator runs Arkade Script.

CLI fixture derivation (buyer `11…11`, seller `22…22`, forfeit fixture `33…33`, `timeoutAt = 1800000000`) produced:

- address `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84fgvr4jl2qqnr90t2kv5yq5ztzwj4yrfsnzmv8xnknqfkhl22dpezhlcg0`
- pkScript `5120a50c1d65f50013195eb5599420282589d2a906984c5b61cd3b4c09b5fea53439`
- termsHash `1a9c52328a5ac4ba57fe83ffb251e1c15d271b1935fc4613864d6e89fea70980`

`BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS` was unset, so the CLI used a derived fixture `tark1` for read-only script checks only. No wallet secret was present. No funded spend was submitted.

## What the unit tests proved

`src/ark/madEscrow.test.ts` talks to the live Mutinynet operator for `getInfo()` and contract instantiation. `.build()` uses a synthetic previous transaction passed as `sourceTx`, so the indexer does not need a funded escrow coin.

Proven:

1. Compiler `0.2.0` emits the five functions above, with `OP_INSPECTOUTPUTSCRIPTPUBKEY` on `close` and `OP_CHECKTIME` on `forfeit`.
2. Two independent `Arkade.connect` clients derive the same `tark1` address, pkScript, and `termsHash` from the same terms.
3. Changing `timeoutAt` or the pinned forfeit script changes the address.
4. `close`, `cancel`, `split(7000, 13000)`, and `forfeit` (at `timeoutAt`) build unsigned Arkade transactions whose payout outputs match the pinned scripts and amounts.
5. Buyer `SingleKey.sign` fills the `close` tapscript; seller signs `cancel`; buyer then seller sign `split` (two `tapScriptSig` entries).
6. Split `7000 / 12000` is rejected because the amounts do not sum to `price + 2 * bond`. A close coin whose value is not `total` is rejected.
7. Forfeit before `timeoutAt` is rejected by the builder. Forfeit to a different `tark1` than the pinned address is rejected.
8. Close / cancel verifier rejects amounts that are not `price + bond` / `bond`.
9. Mutinynet forfeit resolution requires `BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS` or an explicit parameter. Mainnet resolution throws until Phase 3 C2.
10. Live `RestArkProvider.getInfo()` returns `network: mutinynet`, and a contract derived against that signer is a `tark1` address.

## Exact SDK / compiler gaps

1. **SDK peer vs latest compiler.** `@arkade-os/sdk@0.5.25` declares optional peer `@arkade-os/compiler: ^0.1.0 || ^0.2.0`. npm latest is `0.3.1`. This PR pins `0.2.0`.
2. **Compiler `0.3.1` pragma.** Compiling `contracts/BFireMadEscrow.ark` with `0.3.1` fails: `pragma requires arkade ^0.2.0, but this compiler is version 0.3.1`. The same source with `pragma arkade ^0.3.0` compiles on `0.3.1` and emits the same five function names. That `0.3.1` run reported **zero** diagnostics, including no `unsigned-spend-path` warning on `forfeit`. SDK `0.5.25` was not re-tested against a `0.3.1` artifact.
3. **`ArkProvider` is not a runtime client.** Callers must use `RestOperatorProvider` or the deprecated `RestArkProvider` alias. `getInfo()` lives on those classes.
4. **`programFromArtifact` is on the `arkade` namespace**, not a top-level SDK export. This spike uses `compile()` from `@arkade-os/sdk/compiler`, which calls `programFromArtifact` internally.
5. **Covenant `.build()` needs an indexer and the previous transaction.** Without `sourceTx`, the SDK raises `PrevTxUnavailableError` when the synthetic coin is not on the indexer. Tests pass `sourceTx`.
6. **`OP_CHECKTIME` is the operator enclave clock.** Unit tests reject an early forfeit in the TypeScript builder (`now < timeoutAt`). They do **not** execute Arkade Script on the operator. A live spend is required to prove the operator rejects `forfeit` before `timeoutAt` and rejects a wrong destination.
7. **No funded Mutinynet spend in this spike.** The CLI stays read-only unless a later change adds a funded path. No secrets are stored in git.
8. **`unilateral` is an exit path, not an offchain collaborative spend.** The SDK builder for offchain `.build()` is for functions with Arkade Script. This spike inspects the CSV 2-of-2 leaf; it does not unroll a virtual output onchain.
9. **Phase 1 escrow remains separate.** `src/protocol/madEscrow.ts` is still the Multisig / CLTV / CSV `VtxoScript` used by the current app. Output pinning there is a client check. This C1 contract is the Arkade Script successor and is not wired into trade UI.
10. **Mainnet forfeit Arkade address is unset.** Phase 3 C2 must pin it. Mutinynet forfeit must be supplied by parameter or `BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS`.

## How to re-run

```bash
npm test
npx tsc -b
npm run build
node scripts/verify-mad-escrow-mutinynet.mjs
```

Optional Mutinynet forfeit pin for the CLI:

```bash
BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS=tark1... node scripts/verify-mad-escrow-mutinynet.mjs
```
