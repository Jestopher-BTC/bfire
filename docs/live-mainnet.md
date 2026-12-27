# Live mainnet trades: what to expect

This is the plain-English guide for a real trade on [https://bfire.org](https://bfire.org) in **Live mode**. Practice mode still simulates payments. The in-app copy of this guide is [Live mainnet trades](https://bfire.org/docs/live).

Save your recovery key (and optional vault passphrase) before you fund live sats. ₿Fire is built for active trades. After a trade finishes, withdraw settled funds to your Lightning Address right away.

## How a trade works

Goods listings use a 3× MAD bond. The minimum listing price is **1,000 sats**.

| Who | What they lock | Example: 1,000 sat item |
| --- | --- | --- |
| Buyer | 2× item price (price + deposit) | 2,000 sats |
| Seller | 1× item price (deposit) | 1,000 sats |
| Lockbox total | 3× item price | 3,000 sats |

Both deposits come back when the trade finishes cleanly. The buyer’s extra lock is the item price plus the same deposit the seller posts.

After the seller accepts, both people have a **10-minute lock window**. Each side pays a Lightning invoice (or uses sats already in the embedded wallet), then the 2-of-2 escrow locks.

Realistic timing once both parties act:

1. Funding takes about **10–30 seconds** after you pay the BOLT11 invoice.
2. Locking the 2-of-2 escrow takes about **3–10 seconds**.
3. Cooperative **Release** takes about **3–10 seconds** while both parties are online, or once both reopen the trade.
4. Lightning withdrawal takes about **5–15 seconds**.

If one side closes the browser mid-swap, reopen ₿Fire. Pending swaps recover automatically.

## Withdraw immediately

Settled funds land in your temporary embedded Arkade wallet first. That way a failed Lightning payout never loses your sats.

Withdraw those sats to your Lightning Address as soon as the trade finishes. Arkade VTXOs have a **~30-day refresh/expiry window**, so ₿Fire is built for active trades and short holds around a trade.

Open **Payout**, confirm the Lightning Address, and tap withdraw. Auto-withdraw can run while the app stays open. Keep the page open until your Lightning wallet shows the payment.

## Lightning Address payouts

Any Lightning wallet can **pay** the in-trade BOLT11 QR to fund a trade.

**Receiving payouts** through a Lightning Address is stricter. The mainnet `beta-solver` needs LNURL-pay invoices with a standard expiry of about **10 minutes or longer**.

These Lightning Addresses work smoothly for payouts:

- Cash App (`cashtag@cash.app`)
- Primal
- Phoenix
- Zeus
- Wallet of Satoshi
- Ambosspay

Strike’s Lightning Address (`@strike.me`) currently issues invoices that expire in about **60 seconds**. Those invoices can expire before the swap settles. If a payout fails for short expiry, the sats stay in your ₿Fire wallet. Save another Lightning Address, or paste a longer-lived BOLT11 invoice, and withdraw again.

## Swap limits, fees, and partial fills

Mainnet Lightning swaps use the pinned `beta-solver` card:

- **335–400,000 sats** per swap chunk
- about **35 bps** solver fee
- **330-sat** dust floor (leftover wallet change must be 0 or at least 330 sats)

Larger lockups, or a moment of tight Lightning liquidity, use **partial-fill funding**: ₿Fire can show more than one smaller Lightning invoice until the lockup target is reached.

Withdrawals use **partial-payout chunking**: ₿Fire splits a withdrawal into dust-safe chunks that stay inside the solver min/max.

## Forfeit beneficiary and self-custody recovery

If a locked trade times out and nobody agrees on a fix, the locked sats go to the listing’s forfeit destination.

The verified mainnet default is **₿Fire Protocol Maintainers** (`bfire@ambosspay.com`), backed by this pinned vanity Arkade address:

`ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame`

That address ends in `ark1…flame`.

OpenSats and Brink will be enabled in Live mode once they publish their own pinned `ark1` addresses.

Before you fund live sats:

1. Save your recovery key offline.
2. Save the optional vault passphrase if you set one.
3. Keep both on a device you control. ₿Fire cannot reset them for you.

Power users can expand **Protocol & Sync** details on a trade to inspect relay, txid, and swap status when troubleshooting.
