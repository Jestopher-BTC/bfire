# Arkade escrow primitives

These modules let BFire construct, verify, fund, and settle real Arkade virtual outputs. UI pages are unchanged; trade screens can call `src/ark` when live mode is on.

## Network

- Default: Bitcoin mainnet, operator `https://arkade.computer`, addresses `ark1`, Lightning via the pinned mainnet `beta-solver` card (335–400,000 sats per swap, ~35 bps, 330-sat dust floor)
- Optional developer network: `VITE_ARKADE_NETWORK=mutinynet`, operator `https://mutinynet.arkade.sh`, addresses `tark1`
- Demo / offline: `VITE_ARKADE_MODE=demo` keeps operator and Lightning swaps offline. Live mode does not silently fall back to mock swaps.

## Modules

| Module | Role |
| --- | --- |
| `src/ark/config.ts` | Network, operator URL, live/demo mode |
| `src/ark/keys.ts` | Per-trade secp256k1 keys and NIP-44 backup |
| `src/ark/madVtxo.ts` | 3-leaf `MadEscrowVtxo` and `verifyEscrowContract` |
| `src/ark/funding.ts` | Atomic 2-input funding Ark transaction |
| `src/ark/settle.ts` | Cooperative `close` / `cancel` / `partial` / `rollover` |
| `src/ark/forfeit.ts` | Timeout forfeit and unilateral CSV exit builder |
| `src/ark/swap.ts` | Lightning ↔ Arkade adapter (`@arkade-os/swap`, mainnet solver card by default) |
| `src/ark/health.ts` | Operator and Lightning solver reachability |

## MadEscrowVtxo leaves

1. `settle`: buyer + seller + operator
2. `forfeit`: CLTV `timeoutAt` + operator. The client refuses any forfeit whose first output is not the pinned destination.
3. `unilateral`: CSV exit delay + buyer + seller

`timeoutAt` must be at least 48 hours before the live batch expiry. The escrow inherits the earliest expiry of the coins that fund it. Before either device signs, it reads the expiry of every funding coin from the operator and refuses coins that expire too soon.

## Live vs constructed

Unit tests derive scripts against the live mainnet operator, sign funding and settlement PSBTs, and check independent buyer verification. They do not submit funded spends.

Lightning uses `@arkade-os/swap` 0.1.27, which matches SDK 0.5.25. Mainnet Lightning pins the documented `beta-solver` card because the public mainnet registry does not list that solver yet. Mutinynet Lightning uses the public solver registry.

User-facing Live trade timing, withdraw-now guidance, Lightning Address payout compatibility, and the pinned maintainer forfeit address are in [live-mainnet.md](live-mainnet.md).
