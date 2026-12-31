# v0.3 trades: weekend test note

This is for Jesse. The live app stays on v0.2 until you turn `v03Trades` on. Use two phones, one wallet on each phone, and never the same wallet on both at once.

## Turn the switch on

The switch is off by default. Package 5 (PR #160) adds the Settings toggle. Merge that first.

**Mainnet** (the live site):

1. Open `https://bfire.org/?v03Trades=1`
2. Or, after #160, open You → For experts → v0.3 trades

**Mutinynet**:

1. Use a build with `VITE_ARKADE_NETWORK=mutinynet`
2. Open that app with `?v03Trades=1`, or the same Settings toggle after #160

Turn it off with `?v03Trades=0`, or the same Settings toggle. The switch can safely be turned off. An open v0.3 trade keeps running and stays on Trades. New v0.3 offers wait until the switch is on again.

## What you need first

- Live mode, vault unlocked, wallet funded
- The same relays on a restore as on the first phone
- A listing that carries the v0.3 tags (`bf` `0.3`, `relays`, `contract`, `expiration`). Package 5 adds those tags to new listings. Until that lands, a current Sell listing still uses the v0.2 offer button.

## A full trade

1. Seller posts a v0.3 goods listing. Buyer opens it and taps **Review the terms**. Check the lock amounts, release, refund, last safe time, deadline and operator. Then send the offer.
2. Seller opens Trades → the v0.3 row, reviews the terms, and accepts. If the offer differs from the listing, those differences are shown.
3. Keep both apps open. The funds lock. If the seller answered after the offer expired, the buyer must review the terms again and tap **I still agree to lock**.
4. After the lock, save a backup. Chat and delivery details work after the lock.
5. Buyer taps **Release**, or either person asks for a refund, a new price, or an early payout. Read the proposal before you approve. A settlement ends the trade. An amendment continues it.
6. After each lock and each change of the terms, save a new backup.

## Restore

Finish any v0.2 funding that is in progress first. Restore from the backup file, or from the seed on the same relays. Keep the app open while copies are read, then tap **Finish restore**. A restored trade never starts a lock. If the funds are not locked, start a new trade.

## Not in this version

The fee wallet and the agreed payout on Bitcoin are package 4b part 2. If the contract output is already on Bitcoin, the trade screen shows a short note and no payout buttons.
