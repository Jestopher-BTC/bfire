# v0.3 trades: weekend test note

This is for Jesse. The live app stays on v0.2 until you turn `v03Trades` on. Use two phones, one wallet on each phone, and never the same wallet on both at once.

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

If this build has no `VITE_V03_WATCHER_URL`, the trade screen says there is no watcher. That is information, not a trade problem. A Mutinynet build never calls the mainnet watcher.

## What you need first

- Live mode, vault unlocked, wallet funded
- The same relays on a restore as on the first phone
- A listing that carries the v0.3 tags (`bf` `0.3`, `relays`, `contract`, `expiration`). With the switch on, Sell writes those tags on a new goods listing.

## A full trade

1. Seller posts a v0.3 goods listing. Buyer opens it and taps **Review the terms**. If the deadline is longer than the buyer's coins will live, the screen says the coins expire too soon. Otherwise check the lock amounts, release, refund, last safe time, deadline and operator. Then send the offer.
2. Seller opens Trades → the v0.3 row. Accept and Reject are at the top, above the terms. If the offer differs from the listing, those differences are shown.
3. Keep both apps open. The funds lock. If the seller answered after the offer expired, the buyer must review the terms again and tap **I still agree to lock**.
4. After the lock, save a backup. Chat and delivery details work after the lock.
5. Buyer taps **Release**, then **Release the funds**. Either person can ask for a refund, a new price, or an early payout. To add shipping, raise the price; the buyer deposit falls by the same amount. Check that the preview shows the new price and the remaining deposit, that the other side must tap approve, and that a raise past the deposit cap shows the over-cap error. A partial split still asks the other person to review and approve or reject. Read the proposal before you approve. A settlement ends the trade. An amendment continues it. For a full refund from the seller, see Test B.
6. For a price rise larger than the buyer deposit can cover: on a locked trade the seller taps **Refund and re-offer at a new price**, enters the new price, and reads the warning (the lock will be released, the buyer gets everything back, nothing is held until the new offer locks, either side can walk away, do not ship yet). The buyer sees the same warning and the new price, and must tap **Agree**. The buyer can decline; the trade stays locked. The refund is not sent until the buyer agrees. After settlement the buyer's listing page pre-fills the agreed price. The seller sees **Accept the agreed re-offer** only for that buyer trade key, listing and price. A normal **Ask for a refund** still auto-approves on the buyer device.
7. After each lock and each change of the terms, save a new backup.

At the deadline, all locked funds go to the fallback.

## Test B: full refund

Use Mutinynet and two devices.

1. Lock a v0.3 trade.
2. Seller taps **Ask for a refund**.
3. The buyer's device approves automatically for a full refund. The buyer never sees **Review and approve** or **Reject**, including in the seconds before the co-sign. The trade screen, the status line, and the Trades list show **The seller refunded you in full. No action needed.** Then **Full refund on its way. No action needed.** Then the usual settled state.
4. On a second locked trade, the seller proposes a partial split that pays the buyer less than the full refund. The buyer still sees the existing approve or reject prompt.
5. On a third locked trade, a refund `propose` tagged as a re-offer must not use the no-action copy unless this buyer already agreed to that trade and price. Without that recorded agreement, the buyer still sees **Review and approve** or **Reject**.

## Restore

Finish any v0.2 funding that is in progress first. Restore from the backup file, or from the seed on the same relays. Keep the app open while copies are read, then tap **Finish restore**. A restored trade never starts a lock. If the funds are not locked, start a new trade.

## Not in this version

The fee wallet and the agreed payout on Bitcoin are package 4b part 2. If the contract output is already on Bitcoin, the trade screen shows a short note and no payout buttons.
