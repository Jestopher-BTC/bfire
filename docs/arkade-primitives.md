# Arkade escrow primitives

These modules let BFire construct, verify, fund, and settle real Arkade virtual outputs. UI pages are unchanged; trade screens can call `src/ark` when live mode is on.

## Network

- Default: Mutinynet, operator `https://mutinynet.arkade.sh`, addresses `tark1`
- Mainnet: `VITE_ARKADE_NETWORK=bitcoin`, operator `https://arkade.computer`, addresses `ark1`
- Demo / offline: `VITE_ARKADE_MODE=demo` keeps operator and Lightning swaps offline

## Modules

| Module | Role |
| --- | --- |
| `src/ark/config.ts` | Network, operator URL, live/demo mode |
| `src/ark/keys.ts` | Per-trade secp256k1 keys and NIP-44 backup |
| `src/ark/madVtxo.ts` | 3-leaf `MadEscrowVtxo` and `verifyEscrowContract` |
| `src/ark/funding.ts` | Atomic 2-input funding Ark transaction |
| `src/ark/settle.ts` | Cooperative `close` / `cancel` / `partial` / `rollover` |
| `src/ark/forfeit.ts` | Timeout forfeit and unilateral CSV exit builder |
| `src/ark/swap.ts` | Lightning ↔ Arkade adapter (`@arkade-os/swap`, mock fallback) |
| `src/ark/health.ts` | Operator and solver-registry reachability |

## MadEscrowVtxo leaves

1. `settle`: buyer + seller + operator
2. `forfeit`: CLTV `timeoutAt` + operator. The client refuses any forfeit whose first output is not the pinned destination.
3. `unilateral`: CSV exit delay + buyer + seller

`timeoutAt` must be at least 48 hours before the live batch expiry.

## Live vs constructed

Unit tests derive scripts against the live Mutinynet operator, sign funding and settlement PSBTs, and check independent buyer verification. They do not submit funded spends: that needs Mutinynet coins in both wallets.

`@arkade-os/boltz-swap` still depends on SDK 0.4.x, so Lightning uses `@arkade-os/swap` 0.1.27, which matches SDK 0.5.25. Mutinynet Lightning uses the public solver registry. Mainnet Lightning pins the documented beta solver card.
