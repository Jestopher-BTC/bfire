# BFire

**BFire** ([bfire.org](https://bfire.org)) is a zero-server, zero-arbiter peer-to-peer physical commerce PWA on Nostr and Arkade.

Discovery and messaging use Nostr (`NIP-99`, `NIP-40`, `NIP-17`, `NIP-44`, `NIP-89`). Settlement uses an Arkade 2-of-2 MAD Escrow. Users pay with Lightning invoices and `lud16` Lightning Addresses; VTXOs stay in the background.

## Live mainnet: what to expect

This section is the short guide for a real trade on [https://bfire.org](https://bfire.org). The longer user guide is [docs/live-mainnet.md](docs/live-mainnet.md) and the in-app page [Live mainnet trades](https://bfire.org/docs/live).

Save your recovery key, and the optional vault passphrase if you set one, **before** you fund live sats.

### How a trade works

Goods listings use a 3× MAD bond. The minimum listing price is **1,000 sats**.

- Buyer locks **2×** the item price (price + deposit).
- Seller locks **1×** the item price (deposit).
- Example: a 1,000 sat listing locks 2,000 sats from the buyer and 1,000 sats from the seller.

After the seller accepts, both sides need to lock within the **12-hour lock window**. Once both parties act:

- Funding takes about **10–30 seconds** after paying the BOLT11 invoice.
- Locking the 2-of-2 escrow takes about **3–10 seconds**.
- Cooperative **Release** takes about **3–10 seconds** while both parties are online, or once both reopen the trade.
- Lightning withdrawal takes about **5–15 seconds**.

If one side closes the browser mid-swap, reopen ₿Fire. Pending swaps recover automatically.

### v0.3 trades

The **v0.3 trades** switch is off by default. Turn it on in **You → Advanced → For experts → Turn on v0.3 trades**. On mainnet, a link with `?v03Trades=1` does not turn it on. In-app docs and Gavin’s woodcut tutorial show the v0.3 screens only while that switch is on.

With the switch on, a goods trade uses these screens:

1. Buyer taps **Review my offer**, checks **You put in**, **Price**, and **Your deposit**, then **Send offer**.
2. Seller taps **Accept the offer** or **Decline**. If the seller answers late, the buyer taps **Yes, start the trade**.
3. Both apps stay open for the lock. If one side cannot lock, nothing is taken. Every other step can happen at different times.
4. After the lock, tap **Save a copy**. **Trades → Copies and restore** can **Find my trades online**. Keep BFire open, then tap **Finish restore**.
5. Buyer taps **It is good, pay the seller**, then **Pay the seller**. Withdraw settled sats to your Lightning Address right away.

After the lock, **I need something changed** opens **More time**, **A different price**, **Cancel and refund**, and **End it and split the money**. The seller taps **Refund the buyer** for a full refund. The buyer’s app approves that full refund by itself and shows **The seller refunded you in full. No action needed.** A split still asks.

A higher price can come **From the deposit**: at most half of the first deposit, and 25% of the new price must stay as deposit. Inside that cap, the buyer can choose **Paid to the seller now**. Past the cap, **The buyer adds money** only when both apps support it; the buyer taps **Add** after both agree. Otherwise the seller can **Ask to start again**. The refund is sent only after the buyer taps **End and get my money back**.

The header **connection light** is a ring of message servers. Confirmation dots fill as relays take a send. **✓ sent to relays** and **✓✓ seen by the other side** mark delivery. If the other person is slow, the trade can say **Still waiting for the other person**. **Trade notifications** is one switch for offers, answers, and last days while BFire is open.

Buyer and seller can act at different times except for the lock.

### Withdraw immediately

Settled funds land in your temporary embedded Arkade wallet first, so a failed Lightning payout never loses your sats. Withdraw them to your Lightning Address right away after a trade finishes.

Arkade is a programmable extension of Bitcoin, not a Layer 2, sidechain, or rollup. Every Arkade output is a Bitcoin output. The operator cosigns a spend only when the spending conditions are met. If the operator is unavailable, the exit path still lets the owners spend after a delay. Virtual outputs expire with their batch, about 30 days, unless the wallet renews them. ₿Fire is built for active trades and the short hold around a trade. See [docs.arkadeos.com](https://docs.arkadeos.com).

### Lightning Address payouts

Any Lightning wallet can **pay** the in-trade BOLT11 QR to fund a trade.

BFire attempts any valid Lightning Address, including `@strike.me`. If the Lightning solver rejects the invoice, for example with `invoice_expired`, BFire shows that solver error and suggests pasting a BOLT11 invoice or trying another Lightning Address.

If a payout fails, the sats stay in your ₿Fire wallet. Paste a BOLT11 invoice or try another Lightning Address, then withdraw again.

Some Lightning Address hosts omit browser CORS headers. BFire tries a direct LNURL-pay fetch first, then falls back to same-origin `GET /api/lnurlp?address=...&amountSats=...` when that request fails. The optional helper in `server/lnurlp-proxy.mjs` performs that lookup with SSRF checks. The browser still parses the returned BOLT11 invoice and requires an exact `amountSats` match.

### Swap limits, fees, and partial fills

Mainnet Lightning swaps use the pinned `beta-solver` card: **335–400,000 sats** per chunk, about **35 bps** solver fee, and a **330-sat** dust floor.

Larger lockups, or tight Lightning liquidity, use **partial-fill funding** (more than one smaller Lightning invoice toward the lockup target). Withdrawals use **partial-payout chunking** (dust-safe chunks inside the solver min/max).

### Forfeit beneficiary and recovery

The verified mainnet forfeit default is **₿Fire Protocol Maintainers** (`bfire@ambosspay.com`), backed by the pinned vanity Arkade address:

`ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame`

(`ark1…flame`). OpenSats and Brink will be enabled in Live mode once they publish their own pinned `ark1` addresses.

Power users can expand **Protocol & Sync Log** on a trade to inspect relay, txid, and swap status when troubleshooting.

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

To fund a Mutinynet wallet during developer testing, send faucet coins from [https://faucet.mutinynet.com](https://faucet.mutinynet.com) to the wallet boarding address shown on **Wallet** in Live mode. The running wallet settles confirmed boarding deposits on its own.

## Beginner demo

The default screens are written for people who know a Lightning Address and have never used Nostr. Open **About** for the 60-second demo, then walk a pretend trade with **Viewing as: Buyer / Seller** and one next step at a time. Four tabs hold the whole app: **Market** (goods and Bitcoin offers), **Trades**, **Wallet**, and **You**. A label at the top of every page shows whether you are in **Practice mode** (simulated payments, no real sats) or **Live mode** (real Arkade wallet on the configured network, with Lightning swap-in and swap-out). Practice stays on unless you tap that label and switch modes.

If a trade has not locked yet, either person can cancel with one tap and nothing moves. After both deposits are locked, either person can propose a **Partial Refund** under **Something is wrong**. The other person can approve or decline. A partial refund is a cooperative settle: both deposits return in full, the buyer gets the discount back, and the seller keeps the rest of the item price. Settled funds land in each person's embedded BFire wallet first. Withdraw them to the saved Lightning Address from Wallet as soon as the trade finishes. Either person can also **Ask for a full refund**. The other person can accept or decline. A mutual cancel is a cooperative settle that returns the buyer's full payment and the seller's deposit to those embedded wallets. Timeout forfeit stays a separate last resort if someone stops responding.

Live countdown timers show how long both sides have to lock deposits, then how long remains before the trade deadline. Low-timer warnings stay on this phone: an in-app banner, optional browser alerts, and a calendar reminder file for locked trades. The demo bar can jump the timer so you can preview those warnings without waiting.

## What is real vs simulated

- Real: `nostr-tools` listing events (`kind 30402`), `NIP-17` gift wrap / unwrap, `NIP-44` wallet backup, `NIP-19` naddr links, `NIP-40` expiration, `NIP-89` handler metadata, and `@arkade-os/sdk` MAD escrow tapscripts. Public listings stay unprotected so open relays can accept and mirror them.
- Live mode: a persistent Arkade wallet opens from the local session key. **Wallet** shows the Arkade address, boarding address, available balance, real sends, and MAD escrow funding plus a live escrow virtual-output balance check.
- Simulated in Practice mode: Lightning invoice payment, Ark boarding credit, operator co-signatures, trade settlement, and `lud16` auto-sweep. Practice mode never opens the real wallet or sends sats.
- Live trades publish and receive `NIP-17` gift-wrapped (`kind 1059`) BFire trade updates so a buyer on one device and a seller on another can see the same trade in **My Trades**. Practice / demo trades stay on this device and never publish or subscribe.
- Arkade primitives in `src/ark` construct, verify, fund, and settle the 2-of-2 MAD escrow, including NIP-44 trade-key backup and a Lightning swap adapter. See `docs/arkade-primitives.md`. Live funded mainnet spends still need coins in both wallets.

### MadEscrowVtxo leaves

1. `settle`: Buyer + Seller + Server. Happy close, two-way partial refund, rollover, and mutual cancel (full refund) all use this leaf.
2. `forfeit`: Server key tweaked by an Arkade Script covenant. The operator signs only after `timeoutAt`, and only when `outputs[0]` pays the pinned address.
3. `unilateral`: CSV exit delay + Buyer + Seller

Practice mode and the wallet's escrow inspector use a simpler script (`src/protocol/madEscrow.ts`) with a plain server key on the forfeit leaf. Do not send sats to an address from that inspector.

## Security model

- **Co-signing is consent.** A device adds its settle signature without a new tap only for a payout its user already chose: a release that pays the seller, a cancel this user requested, or a split at the exact amounts this user proposed. See `src/protocol/settlementPolicy.ts`.
- **Peer messages are claims.** `trade.fund_finalize` and `ark.settle` completions change nothing important until the Arkade operator confirms them. The trade screen blocks shipping and delivery details until the escrow check passes. See `src/ark/verifyLive.ts`.
- **Listings are untrusted.** Prices, deposits, and timeouts are checked at parse time and again before sats lock. See `src/ark/liveTerms.ts`.
- **Keys live in `localStorage`.** Any script that runs on this origin can read them. Keep the Content-Security-Policy in `public/_headers`, and confirm that your host serves it.

## Tests

`npm test` runs offline against recorded operator data. `BFIRE_LIVE_TESTS=1 npm test` uses the real operators and Lightning solver.

## Protocol defaults

- Bond ratio `1.0x` for goods listings; BTC / fiat offers default to `0.15x` and can be set from `5%` to `100%`
- BTC offers publish as `kind 30402` with `t` tags `bfire`, `bfire-btc`, and the payment rail (`zelle` by default)
- Default network: Bitcoin mainnet (`https://arkade.computer`) with Lightning swaps. Mutinynet remains available with `VITE_ARKADE_NETWORK=mutinynet`.
- Forfeit / donation: mainnet defaults to the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`, with Live escrow using the pinned vanity address `ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame` (`ark1…flame`) unless `VITE_BFIRE_MAINTAINER_FORFEIT_ARK` overrides it. OpenSats (`opensats@npub.cash`) and Brink will be enabled in Live mode once they publish their own pinned `ark1` addresses. A custom Lightning Address remains available. Mutinynet uses the faucet return address `refund@lnurl.mutinynet.com`
- Relays: Primal, nos.lol, Ditto, bitcoiner.social, offchain.pub
- Share links: `/l/:pubkey/:dTag` (legacy `/item/:naddr` still opens)
- Listing Open Graph previews: `packages/bfire-og` serves crawler HTML and 1200×630 PNG cards. See `deploy/Caddyfile.bfire-og.snippet`.

## License

MIT. See [LICENSE](LICENSE).
