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

## A higher price

Tap **I need something changed**, then **A different price**. There are three ways, and the page picks the ones that are possible:

- **From the deposit.** The price rises and the buyer's deposit falls by the same amount. The app allows at most half of the first deposit, and 25% of the new price must stay as a deposit.
- **New money from the buyer.** This needs an app on both devices that can add funds. Above the deposit limit, the page chooses this way by itself. The other person agrees, then the buyer taps **Add**, and only then does the money move. The buyer can stop with **Do not add money** until that tap. The seller never holds a complete top-up.
- **Start again.** Without that support, the seller taps **Ask to start again**. The buyer gets a full refund only after the buyer taps **End and get my money back**. After the refund, the buyer's trade page has a button for a new offer at the price that the seller asks. The seller sees **This is the new price that you asked for** only for that buyer, listing and price.

## Mutinynet two-device top-up

Two devices, Mutinynet, `v03Trades` on, two wallets. Do not use mainnet funds.

1. **Lock, add money, pay.** Both balances match the new price.
2. **Add money, then refund.** Each person gets the refund of the new terms.
3. **Add money, then wait for the deadline.** The fallback of the new output pays. Neither trader should need the old output.
4. **Add money, then change the price again** with no new money. The change uses the new total.
5. **Restore after a top-up.** The restored trade shows the new terms and can still pay or refund.
6. **Old app on the other side.** No top-up starts. The seller can still start again at a new price.

## Test B: full refund

1. Lock a v0.3 trade. The seller taps **I need something changed**, **Cancel and refund**, then **Refund the buyer**.
2. The buyer's device approves a full refund by itself. The buyer never sees a question. The trade page and the Trades list show **The seller refunded you in full. No action needed.**, then **Full refund on its way. No action needed.**, then **Canceled. Your money is back**.
3. On a second trade, the seller asks for a split that pays the buyer less than the full refund. The buyer must still answer.
4. On a third trade, a refund tagged as a re-offer must still ask, unless this buyer already agreed to that trade and price.

At the deadline, all locked funds go to the fallback.

## Restore

Finish any v0.2 funding that is in progress first. Restore from the backup file, or tap **Find my trades online** with the same relays. Both are in Trades → **Copies and restore**. Keep the app open while copies are read, then tap **Finish restore**. A restored trade never starts a lock. If the funds are not locked, start a new trade.

## Not in this version

The fee wallet and the agreed payout on Bitcoin are package 4b part 2. If the contract output is already on Bitcoin, the trade screen shows a short note and no payout buttons.
