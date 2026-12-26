# BFire

**BFire** ([bfire.org](https://bfire.org)) is a zero-server, zero-arbiter peer-to-peer physical commerce PWA on Nostr and Arkade.

Discovery and messaging use Nostr (`NIP-99`, `NIP-40`, `NIP-17`, `NIP-44`, `NIP-89`). Settlement uses an Arkade 2-of-2 MAD Escrow. Users pay with Lightning invoices and `lud16` Lightning Addresses; VTXOs stay in the background.

## Local development

```bash
npm install
npm run dev
npm run build
```

`npm run preview` serves the production build locally.

### Arkade network

Set `VITE_ARKADE_NETWORK` before `npm run dev` or `npm run build`:

- `bitcoin` (default): operator `https://arkade.computer`, addresses start with `ark1`, minimum send 330 sats. Timeout forfeit / donation defaults to the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`. Live Lightning boarding and sweeps use the mainnet Arkade swap solver.
- `mutinynet`: optional developer network. Operator `https://mutinynet.arkade.sh`, addresses start with `tark1`, minimum send 1 sat. Timeout forfeit / burn defaults to the Mutinynet faucet return address `refund@lnurl.mutinynet.com`.

These minima match the operator `vtxoMinAmount` advertised at `/v1/info`.

To fund a Mutinynet wallet during developer testing, send faucet coins from [https://faucet.mutinynet.com](https://faucet.mutinynet.com) to the wallet boarding address shown on **Payout** in Live mode. The running wallet settles confirmed boarding deposits on its own.

## Beginner demo

The default screens are written for people who know a Lightning Address and have never used Nostr. Open **About** for the 60-second demo, then walk a pretend trade with **Viewing as: Buyer / Seller** and one **Next Step** button. Use the left sidebar on desktop, or the menu on a phone, to move between About, Listings, Buy/Sell BTC, Your Trades, and Settings. A slim banner on every page shows whether you are in **Practice mode** (simulated payments, no real sats) or **Live mode** (real Arkade wallet on the configured network, with Lightning swap-in and swap-out). Practice stays on unless you switch modes from the banner or **Settings**.

If a trade has not locked yet, either person can cancel with one tap and nothing moves. After both deposits are locked, either person can propose a **Partial Refund** (buyer: Ask for a Partial Refund; seller: Offer a Partial Refund). The other person can **Agree & Close Trade** or **Decline**. A partial refund is a cooperative settle: both deposits return in full, the buyer gets the discount back, and the seller keeps the rest of the item price. Settled funds land in each person's embedded BFire wallet; withdraw or auto-withdraw to the saved Lightning Address from Payout. Either person can also **Ask to Cancel (Full Refund)**. The other person can **Agree & Refund Everyone** or **Keep Trade Going**. A mutual cancel is a cooperative settle that returns the buyer's full payment and the seller's deposit to those embedded wallets. Timeout forfeit stays a separate last resort if someone stops responding.

Live countdown timers show how long both sides have to lock deposits, then how long remains before the trade deadline. Low-timer warnings stay on this phone: an in-app banner, optional browser alerts, and a calendar reminder file for locked trades. The demo bar can jump the timer so you can preview those warnings without waiting.

## What is real vs simulated

- Real: `nostr-tools` listing events (`kind 30402`), `NIP-17` gift wrap / unwrap, `NIP-44` wallet backup, `NIP-19` naddr links, `NIP-40` expiration, `NIP-89` handler metadata, and `@arkade-os/sdk` MAD escrow tapscripts. Public listings stay unprotected so open relays can accept and mirror them.
- Live mode: a persistent Arkade wallet opens from the local session key. **Payout** shows the Arkade address, boarding address, available balance, real sends, and MAD escrow funding plus a live escrow virtual-output balance check.
- Simulated in Practice mode: Lightning invoice payment, Ark boarding credit, operator co-signatures, trade settlement, and `lud16` auto-sweep. Practice mode never opens the real wallet or sends sats.
- Live trades publish and receive `NIP-17` gift-wrapped (`kind 1059`) BFire trade updates so a buyer on one device and a seller on another can see the same trade in **My Trades**. Practice / demo trades stay on this device and never publish or subscribe.
- Arkade primitives in `src/ark` construct, verify, fund, and settle the 2-of-2 MAD escrow, including NIP-44 trade-key backup and a Lightning swap adapter. See `docs/arkade-primitives.md`. Live funded mainnet spends still need coins in both wallets.

### MadEscrowVtxo leaves

1. `settle`: Buyer + Seller + Server. Happy close, two-way partial refund, rollover, and mutual cancel (full refund) all use this leaf.
2. `forfeit`: CLTV `timeoutAt` + Server. The client refuses a forfeit unless `outputs[0]` pays the configured donation script.
3. `unilateral`: CSV exit delay + Buyer + Seller

Arkade operator policy currently accepts a fixed set of tapscript shapes. Output pinning is enforced by the BFire client and recorded in the contract params. A later Arkade Script covenant can pin `outputs[0]` on the operator path.

## Protocol defaults

- Bond ratio `1.0x` for goods listings; BTC / fiat offers default to `0.15x` and can be set from `5%` to `100%`
- BTC offers publish as `kind 30402` with `t` tags `bfire`, `bfire-btc`, and the payment rail (`zelle` by default)
- Default network: Bitcoin mainnet (`https://arkade.computer`) with Lightning swaps. Mutinynet remains available with `VITE_ARKADE_NETWORK=mutinynet`.
- Forfeit / donation: mainnet defaults to the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`, with Live escrow using the pinned `ark1…flame` forfeit address unless `VITE_BFIRE_MAINTAINER_FORFEIT_ARK` overrides it. OpenSats (`opensats@npub.cash`) and Brink remain awaiting their own Live `ark1` pins. A custom Lightning Address remains available. Mutinynet uses the faucet return address `refund@lnurl.mutinynet.com`
- Relays: Primal, Damus, nos.lol, Ditto, bitcoiner.social, offchain.pub
- Share links: `/item/:naddr`

## License

MIT. See [LICENSE](LICENSE).
