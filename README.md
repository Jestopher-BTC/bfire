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

## Beginner demo

The default screens are written for people who know a Lightning Address and have never used Nostr. Open **My Trades** or the home-page demo card, then walk a pretend trade with **Viewing as: Buyer / Seller** and one **Next Step** button. A slim banner on every page shows whether you are in **Practice mode** (simulated payments, no real sats) or **Live Nostr mode** (real relays, Arkade Mutinynet, Lightning still simulated in this build). Practice stays on unless you switch modes from the banner or **Settings**.

If a trade has not locked yet, either person can cancel with one tap and get a full refund. After both deposits are locked, either person can propose a **Partial Refund** (buyer: Ask for a Partial Refund; seller: Offer a Partial Refund). The other person can **Agree & Close Trade** or **Decline**. A partial refund is a cooperative settle: both deposits return in full, the buyer gets the discount back, and the seller keeps the rest of the item price. Either person can also **Ask to Cancel (Full Refund)**. The other person can **Agree & Refund Everyone** or **Keep Trade Going**. A mutual cancel is a cooperative settle that returns the buyer's full payment and the seller's deposit. Timeout forfeit stays a separate last resort if someone stops responding.

Live countdown timers show how long both sides have to lock deposits, then how long remains before the trade deadline. Low-timer warnings stay on this phone: an in-app banner, optional browser alerts, and a calendar reminder file for locked trades. The demo bar can jump the timer so you can preview those warnings without waiting.

## What is real vs simulated

- Real: `nostr-tools` listing events (`kind 30402`), `NIP-17` gift wrap / unwrap, `NIP-44` wallet backup, `NIP-19` naddr links, `NIP-40` expiration, `NIP-89` handler metadata, and `@arkade-os/sdk` `MadEscrowVtxo` tapscript + Mutinynet address derivation. Public listings stay unprotected so open relays can accept and mirror them.
- Simulated in sandbox: Lightning invoice payment, Ark boarding credit, operator co-signatures, and `lud16` auto-sweep.
- Live Mutinynet: Settings can open an ephemeral Arkade wallet against `https://mutinynet.arkade.sh`. Unfunded wallets still derive an address. Live Nostr mode does not move mainnet sats.

### MadEscrowVtxo leaves

1. `settle`: Buyer + Seller + Server. Happy close, two-way partial refund, rollover, and mutual cancel (full refund) all use this leaf.
2. `forfeit`: CLTV `timeoutAt` + Server. The client refuses a forfeit unless `outputs[0]` pays the configured donation script.
3. `unilateral`: CSV exit delay + Buyer + Seller

Arkade operator policy currently accepts a fixed set of tapscript shapes. Output pinning is enforced by the BFire client and recorded in the contract params. A later Arkade Script covenant can pin `outputs[0]` on the operator path.

## Protocol defaults

- Bond ratio `1.0x`
- Forfeit / donation: `opensats@npub.cash`
- Relays: Primal, Damus, nos.lol, Ditto, bitcoiner.social, offchain.pub
- Share links: `/item/:naddr`

## License

MIT. See [LICENSE](LICENSE).
