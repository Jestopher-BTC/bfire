# v0.3 trades: weekend test note

This is for Jesse. The live app stays on v0.2 until you turn `v03Trades` on. Use two devices, one wallet on each device, and never the same wallet on both at once.

## Turn the switch on

The switch is off by default.

**Mainnet** (the live site):

1. Open You → Advanced → For experts → v0.3 trades
2. Read the beta warning, then turn the switch on

A link with `?v03Trades=1` does not turn the beta on for mainnet.

**Mutinynet**:

1. Use a build with `VITE_ARKADE_NETWORK=mutinynet`
2. Open that app with `?v03Trades=1` once at startup, or use the same Settings switch

Turn it off in Settings. A Mutinynet link does not turn the switch back on after you turn it off. The switch can safely be turned off. An open v0.3 trade keeps running and stays on Trades. New v0.3 offers wait until the switch is on again.

If this build has no `VITE_V03_WATCHER_URL`, **All the terms** on a locked trade says that this version has no extra guard on a server. That is information, not a trade problem. A Mutinynet build never calls the mainnet watcher.

## What you need first

- Live mode, vault unlocked, wallet funded
- The same relays on a restore as on the first device
- A listing that carries the v0.3 tags (`bf` `0.3`, `relays`, `contract`, `expiration`). With the switch on, Sell writes those tags on a new goods listing.

## A full trade

1. Seller posts a v0.3 goods listing. Buyer opens it and taps **Review my offer**. If the deadline is longer than the buyer's coins will live, the screen says the coins expire too soon. Otherwise check the lock amounts, release, refund, last safe time, deadline and operator. Then send the offer.
2. Seller opens Trades. The offer is under **Your turn**. The terms come first, and **Accept the offer** and **Decline** stay at the bottom of the screen. If the offer differs from the listing, those differences are shown.
3. Keep both apps open. The funds lock. If the seller answered after the offer expired, the buyer must check the terms again and tap **Yes, start the trade**.
4. After the lock, tap **Save a copy**. The buyer sends the address, the seller taps **I sent it**, and the buyer taps **It arrived**. Chat works from the offer on.
5. Buyer checks the item and taps **It is good, pay the seller**, then **Pay the seller**. Either person can tap **Something is wrong** or **I need something changed** to ask for more time, a different price, a refund or a split. Read the amounts before you agree. A settlement ends the trade. An amendment continues it.
6. After each lock and each change of the terms, save a new copy.

At the deadline, all locked funds go to the fallback.

## Restore

Finish any v0.2 funding that is in progress first. Restore from the backup file, or tap **Find my trades online** with the same relays. Both are in Trades → **Copies and restore**. Keep the app open while copies are read, then tap **Finish restore**. A restored trade never starts a lock. If the funds are not locked, start a new trade.

## Not in this version

The fee wallet and the agreed payout on Bitcoin are package 4b part 2. If the contract output is already on Bitcoin, the trade screen shows a short note and no payout buttons.
