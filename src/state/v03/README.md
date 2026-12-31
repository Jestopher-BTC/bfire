# Trade store for v0.3

It keeps the v0.3 trades of one user, sends the messages, and does every step that needs no question. No screen uses it yet (package 6).

| File | Job |
| --- | --- |
| `desk.ts` | The steps of the user, and the automatic part |
| `record.ts` | What the device keeps for one trade, and the limits |
| `store.ts` | IndexedDB, with one lock for each trade in all tabs |
| `outbox.ts` | Which messages must go out again, and when |
| `keys.ts` | All keys come from the wallet seed and a name |
| `backup.ts` | One encrypted file with all trades |
| `copies.ts` | Encrypted copies that this device sends to itself |
| `browser.ts` | Connects the desk to the relays, the wallet, the operator and the watcher |
| `feeWallet.ts` | The Bitcoin fee wallet. Its key comes from the seed, and is not a trading key |
| `place.ts` | The case table that combines the operator and Bitcoin |

**Rules for a change here**

1. **Save first.** A signature leaves the device only after the record with it is on disk. Use `write` for messages, and `save` before `submit`.
2. **One task for one trade at a time.** Change a record only inside `change` or `act`. They read it again from the store.
3. **No key in a record.** A record has the names of the keys only.
4. **An error is not an answer.** If the operator does not reply, the state stays as it was.
5. **The fee wallet spends only for a defense, or when the user asks.** Restored knowledge alone never signs, locks or spends fee coins. `sendFeeCoins` runs only after the user asks.

**For the screens (package 6)**

- `browserDesk` makes the desk, and `runDesk` runs it while the app is open. Use the wallet seed that the vault restores. Give `browserDesk` the relays of this user. A new phone must use the same relays, because a restore from the seed alone reads the copies there.
- Show the terms before `offer`, `accept` and `approveLock`, and each proposal before `approve` (section 7 of the protocol).
- `record.lockApproved` is false when the seller answered after the offer expired. Ask the buyer again.
- Give `browserDesk` the extensions that the app supports. Send chat and delivery messages with `desk.send`, and read them from `record.received`.
- `record.fault` has the last problem of the automatic part.
- `desk.feeWallet()` shows the address and the balance. `desk.sendFeeCoins(address)` sends every fee coin back, and only after the user asks. It refuses while a trade is locked or published. Without confirmed coins, the desk reports that it cannot defend. `desk.raiseFeeCap(id, maxSats)` is one approval for one trade. The day limit still applies.
- `desk.leaveArkade` needs confirmed fee coins. `desk.payoutDeadline` says when the output is unconfirmed, or when Bitcoin cannot be read, and writes the last safe time in plain words.
- The day limit of miner fees is for all trades together. The raise rule is the same as the watcher.
- After the contract output is on Bitcoin, `release`, `propose` and `approve` pay through the `exit` leaf. `desk.payoutDeadline(id)` is the last safe time, from the terms. `desk.leaveArkade(id)` saves that choice and publishes every transaction of the path, waiting for each to confirm. Before the deadline, pass `true` only after the user confirms that the operator is gone. The choice ends when the funds are paid. It waits for the copy of the newest output, and it does not publish an older output. A payout that both traders signed is tried again until it goes out. This device does not send the fallback then. If that payout stays unsent, `record.fault` says why and what to do: top up the fee wallet, raise the cap, or wait.
- The operator is the source for everything inside Arkade. Bitcoin is the source only for the newest output, and only once that output is there. A finished result stays finished. An explorer fault does not stop a trade that the operator still shows.
- A payout uses seller then buyer, omits an output of 0, pays only the `payout` addresses, and this device signs one allocation for one output. An amount below the dust limit is refused. Those choices are constants in `payout.ts`.
- Before a payout signature, the screen must say the amounts for both traders, the last safe time, and that the signature is final. If the fallback is already valid, it says so.
- Publish, payout, fallback and defense use the same raise rule. The copies include the fees, the raise state and the day's spends, so a restore does not start the limits again.
- The desk copies each of its own messages one time, and copies the state that no message shows: key names, role, peer, relays, the listing, the offer, approvals, attempts and fallbacks. It does not copy an offer that the seller never answered, and it does not copy the peer's messages. The copy is sealed by one key from the seed, so a restore from the seed alone can find it. Relays see how many copies go to that key. A key for each trade would hide that count, and a restore from the seed alone could not find those keys.
- Copies go to the relays of this user (the relays given to `browserDesk`, and the listing relays and offer relays). If those relays change, the desk still reads the old ones that a copy already used.
- The desk reads copies only while a restore is in progress. `restore` starts that, also for a restore from the seed alone, and `endRestore` stops it. A normal device ignores its own copies, so a removed offer stays removed. While restoring, `runDesk` asks the relays without a start time. The desk keeps a valid peer message for a trade that is not here yet, and applies it when the copies make that trade. An expired offer is not stored again.
- A copy that no relay takes does not stop the trade. The desk repeats it and shows a fault.
- Tell the user to make a new backup after each lock and each change of the terms. A backup still helps if the relays no longer have the copies. After a restore, the desk finds the funds of a lock that is newer than the backup, including after a change of the terms that this device proposed after the backup. A restored trade never starts a lock. If the funds are not locked, the two traders start a new trade. The user still releases, refunds or approves a trade that is already locked.
- A restore from copies sets the coin refresh before the first restored record. The newest state copy decides the user's choices. An older copy does not undo them.
- If more than one output of the full amount sits at the contract, the desk follows the lock that a copy names. Without a copy, it follows the transaction that spent coins of both traders. If that is still not clear, it follows none and signs nothing.
- The seller names the contract key from the offer id. An old record with a random name still works.
- An offer that the seller opened stays, up to a limit. A flood on one listing does not empty the others.
- The rest of the wallet must not spend `desk.reserved()`. The v0.2 funding must obey this too before a screen uses the desk. After a restore, the desk moves all wallet coins one time, so first finish a v0.2 funding that is in progress. Call `restore` before the copies are read, and `endRestore` after they have been read.
- A user must not run the same wallet on two devices at the same time. The lock works in one browser only.

**Checks:** `npx vitest run tests/v03/desk.test.ts`, and `npm run test:v03-store` for the real browser storage.
