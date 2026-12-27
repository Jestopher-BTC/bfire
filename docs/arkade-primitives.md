# Arkade escrow primitives

These modules let BFire construct, verify, fund, and settle real Arkade virtual outputs. Live trade screens call `src/ark` when Live mode is on. The in-app guide is [Arkade Escrow, Settlement & Limitations](https://bfire.org/docs/arkade).

## Network

- Default: Bitcoin mainnet, operator `https://arkade.computer`, addresses `ark1`, Lightning via the pinned mainnet `beta-solver` card (335–400,000 sats per swap, ~35 bps, 330-sat dust floor)
- Optional developer network: `VITE_ARKADE_NETWORK=mutinynet`, operator `https://mutinynet.arkade.sh`, addresses `tark1`
- Demo / offline: `VITE_ARKADE_MODE=demo` keeps operator and Lightning swaps offline. Live mode does not silently fall back to mock swaps.

## Modules

| Module | Role |
| --- | --- |
| `src/ark/config.ts` | Network, operator URL, live/demo mode |
| `src/ark/keys.ts` / `tradeKeys.ts` | Per-trade secp256k1 keys and NIP-44 backup |
| `src/ark/madVtxo.ts` | 3-leaf `MadEscrowVtxo` and `verifyEscrowContract` |
| `src/ark/madEscrow.ts` | Compiled `BFireMadEscrow` covenant, terms hash, forfeit tweak |
| `src/ark/funding.ts` / `liveTrade.ts` / `liveEscrow.ts` | Atomic 2-input funding and live share exchange |
| `src/ark/settle.ts` / `settlement.ts` | Cooperative `close` / `cancel` / `partial` / `rollover` |
| `src/ark/forfeit.ts` | Timeout forfeit and unilateral CSV exit builder |
| `src/ark/swap.ts` / `swapInProgress.ts` / `invoiceExpiry.ts` | Lightning ↔ Arkade adapter and invoice expiry |
| `src/ark/lnurlPay.ts` / `payoutSweep.ts` / `partialPayout.ts` / `partialFill.ts` | Lightning Address invoices, fill chunks, payout sweeps |
| `src/ark/solverLimits.ts` | Mainnet `beta-solver` min/max/fee |
| `src/ark/coinLife.ts` | Funding-coin expiry vs `timeoutAt + 48h` |
| `src/ark/recoveryStore.ts` / `vaultPersist.ts` | Pending swaps, trade-key backups, vault reseal |
| `src/ark/verifyLive.ts` / `health.ts` | Operator confirmation and reachability |
| `src/ark/liveTerms.ts` | Live price, bond, timeout, and split guards |

## MadEscrowVtxo leaves

1. `settle`: buyer + seller + operator. Happy close, two-way partial refund, rollover, and mutual cancel use this leaf.
2. `forfeit`: operator key tweaked by the compiled timeout Arkade Script. After `timeoutAt`, `outputs[0]` must pay the pinned destination. Mainnet default is `bfire@ambosspay.com` → `ark1…flame`.
3. `unilateral`: CSV exit delay + buyer + seller

`timeoutAt` must be at least 48 hours before the live batch expiry. The escrow inherits the earliest expiry of the coins that fund it. Before either device signs, it reads the expiry of every funding coin from the operator and refuses coins that expire too soon.

The compiled contract `contracts/BFireMadEscrow.ark` also names `close`, `cancel`, and `split`. Live cooperative spends still use the shared `settle` leaf. Timeout forfeit uses the compiled covenant leaf.

## Live vs constructed

Unit tests derive scripts against the live mainnet operator, sign funding and settlement PSBTs, and check independent buyer verification. They do not submit every funded spend.

Lightning uses `@arkade-os/swap` 0.1.27, which matches SDK 0.5.25. Mainnet Lightning pins the documented `beta-solver` card because the public mainnet registry does not list that solver yet. Mutinynet Lightning uses the public solver registry.

User-facing Live trade timing, withdraw-now guidance, Lightning Address payout compatibility, and the pinned maintainer forfeit address are in [live-mainnet.md](live-mainnet.md). Proof checks are in the in-app [Proofs](https://bfire.org/docs/proofs) guide.
