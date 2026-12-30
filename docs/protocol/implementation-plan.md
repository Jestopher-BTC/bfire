# BFire v0.3: implementation and switchover plan

**Status:** 2026-12-29. Work packages 1 and 3 are complete, and cases 1 to 11 of Gate B pass. No v0.3 code runs in the live app yet.

The specs are [BFire Protocol v0.3](bfire-protocol-v0.3.md) and [bond-escrow-arkade/1](bond-escrow-arkade-1.md).

**This is beta software.** The version number stays below 1.0. The gates below decide when an app uses v0.3 by default. They do not decide that it is finished.

## 1. Rules for the work

1. **v0.3 is separate from v0.2.** v0.3 has its own folders, messages, contract and storage. No shared code changes in place.
2. **An open trade finishes under the version that started it.**
3. **The agent that writes a money path does not approve it.** The other agent reviews it, and Jesse merges it.
4. **Money code has one home.** The interface calls `readTrade`, `maySignWithoutAsking`, `lockBlocker` and the builders in `src/ark/bondEscrow1`. It does not calculate amounts or build transactions itself.
5. **A gate is a test result, not a date.** If a gate fails, the switchover stops.

## 2. Structure

| Layer | Location | Job |
| --- | --- | --- |
| Core | `src/protocol/v03` | Offers, agreements, amendments, trade state, consent, encrypted messages. No network and no storage. |
| Contract | `src/ark/bondEscrow1` | Pinned operators, limits, contract address, transactions, signing order, contract status. |
| Operator service (new) | `src/ark/bondEscrow1/service.ts` | Reads and submits to the Arkade operator. |
| Exit (new) | `src/ark/bondEscrow1/exit.ts` | Saves and publishes the path to Bitcoin. Watches for replaced contract outputs. |
| Trade store (new) | `src/state/v03` | Saves the trade record before each signature. Sends and repeats messages. See `src/state/v03/README.md`. |
| Interface (new) | `src/components/v03` | The screens. |

`readTrade` calculates a trade from its messages, the contract and the clock. The result is the same for any message order. This replaces the counters, acknowledgements and resync messages of v0.2.

## 3. Work packages

Each package is one pull request.

| # | Package | Writer | Reviewer | Depends on |
| --- | --- | --- | --- | --- |
| 1 | Core, contract, specs, offline tests | Claude | Grok | None. **Done** |
| 2 | `chat/1`, `delivery/1` and `reputation/1`: short specs and message code | Grok | Claude | 1 |
| 3 | Operator service, and a script that runs funded trades on Mutinynet | Claude | Grok | 1. **Done** |
| 3b | Exit to Bitcoin: save the exit copy, publish it with fees, and watch for replaced contract outputs and checkpoints | Claude | Grok | 3. **Done** |
| 3c | Watcher service | Claude | Grok | 3b. **Code ready** |
| 4 | Trade store, message sending, backup and restore. It saves the exit copy and tells the watcher | Claude | Grok | 3b, 3c. **Code ready** |
| 4b | Bitcoin wallet for exit fees in the app, the agreed payout on Bitcoin, and the defense by the app itself | Claude | Grok | 4 |
| 5 | Listings: v0.3 tags beside v0.2 tags, required expiry, relist | Grok | Claude | 1 |
| 6 | Screens: offer, lock, release, refund, amend, early payout. Behind the `v03Trades` switch, off by default | Grok | Claude | 2, 3, 4 |
| 7 | `bfire-mcp`: v0.3 offers in dry-run mode | Grok | Claude | 1 |
| 8 | Turn on v0.3 for new trades | Grok | Claude | Gates A to D |
| 9 | Stop new v0.2 trades | Grok | Claude | Gate E |

Chat and delivery details are optional in the protocol, but the current app uses both. The app needs package 2 before it can switch.

**The watch.** A phone app cannot check Bitcoin while it is closed. BFire runs a small server for this ([server/watch](../../server/watch/README.md), decided 2026-12-29). It has no trader keys, but it knows the trade amounts. It pays miner fees from its own small wallet, with a limit for each trade and for each day. The apps also check while they are open. In package 4, the app sends each new contract output and the settlement to it.

Bitcoin-for-cash offers stay in Practice mode. v0.3 covers goods only.

## 4. Safety gates

### Gate A: offline tests

| Risk | Test | Result |
| --- | --- | --- |
| Terms change without consent | Changes to 13 agreement fields, 23 bad offers | Pass |
| Sats appear or vanish | 2,000 random amendment chains. Total checked at each step of each full trade | Pass |
| A signature for the wrong payout | Different amounts, coin, contract, key, or a missing signature | Pass |
| The app signs without the user | Limits for release, refund, own proposal and deadline | Pass |
| Devices disagree | 1,500 random histories with repeats, disorder and hostile messages | Pass |
| Lost messages, restarts, simultaneous proposals | 27 full trades between two devices, most with 40% message loss | Pass |
| Funds lock two times | Two attempts that share a coin | Pass |
| The operator takes the funds alone | Every leaf needs both traders. Fallback with a missing signature | Pass |
| A trader chooses the fallback | Only pinned operators and fallbacks are valid | Pass |
| A trader has no way to enforce the deadline | One device alone pays the fallback, also after an amendment | Pass with the test operator |
| The buyer holds a complete lock | 10-minute window, then the seller takes a coin back | Pass |
| An amendment goes past the expiry of the coins | Limit tested to the second, for the builders and for automatic signing | Pass |
| The tests miss a fault | 39 safety rules broken on purpose | 36 caught at once. For 2 of the others I added a direct test. The last one repeats a check that the signature test also makes |
| An older contract output comes back after an amendment or a payout | Real operator data: the watch publishes the next transaction before the older fallback is valid | Pass |
| A saved path is not complete | Each transaction and each signature damaged or removed. 16 rules of the exit code broken on purpose | Pass. 13 caught at once, 3 got a direct test |
| The app exits too early, pays too much, or trusts a false batch | Grok's proofs in `exit-adversarial.test.ts`. 20 more rules broken on purpose | Pass. 18 caught at once, 1 got a direct test, 1 repeats a check in the SDK. The total fee limit has 8 more: 6 caught at once, 2 got a direct test |
| The operator takes a published checkpoint | Each checkpoint of a real path published by another person | Pass: only the next transaction goes out |
| The watcher fails, pays too much, or trusts a false request | `watch.test.ts`: restarts, no operator, network faults, limits. 36 rules broken on purpose | Pass. 27 caught at once, 8 got a direct test. The last one only delays a repeat check |
| App restart between "save" and "send" | `desk.test.ts`: stop the app at each save, message and submission of a full trade, for both traders | Pass |
| Two tabs or a lost answer make two locks | Two desks on one store, an operator that hides a lock, lost answers, 12 seeds with 40% message loss | Pass |
| A failed lock leaves a signature that still works | The seller takes a coin back, a late buyer, coins spent elsewhere, refusal and lapse | Pass |
| A hostile trader fills the storage or changes its coins | 200 core messages, 1,000 extension messages and 100 open offers at most | Pass |
| An old backup forgets a signature | All coins move one time, and a restored trade starts no lock | Pass |

The offline operator reads the signers and the time locks from the scripts, checks real signatures and keeps the total constant. It cannot prove what the live operator and Bitcoin accept. Gate B proves that.

### Gate B: funded trades on Mutinynet (test coins)

Run each case with two separate wallets. Save the transaction ids in the pull request. `tests/live/bond-escrow-mutinynet.test.ts` runs cases 1 to 11:

```bash
BFIRE_LIVE_TESTS=1 BFIRE_FUNDED_KEYS=/path/keys.json BFIRE_FUNDED_REPORT=/path/report.json npx vitest run tests/live/bond-escrow-mutinynet.test.ts
```

The first run prints the address that needs at least 60,000 test sats. `tests/live/bond-escrow-exit-mutinynet.test.ts` runs cases 12 and 13. It needs 21,000 test sats and takes about 45 minutes:

```bash
BFIRE_LIVE_TESTS=1 BFIRE_LIVE_EXIT=1 BFIRE_FUNDED_KEYS=/path/keys.json npx vitest run tests/live/bond-escrow-exit
```

1. Lock, then release.
2. Lock, then refund. Lock, then split, including a split that pays one side 0.
3. Amend the payout only. Then release.
4. Amend with an early payout. Then release.
5. Extend the deadline two times. Then release.
6. **Fallback, early:** submit before the deadline. The operator must refuse.
7. **Fallback, one signature:** submit with one trader's signature missing. The operator must refuse.
8. **Fallback, correct:** one trader alone submits after the deadline. The fallback gets the full amount. Repeat after an amendment.
9. Submit an old release after an amendment. The operator must refuse.
10. Lose the connection after submit, then restart. The app must find the result.
11. The buyer stops after the seller signs the lock. The seller withdraws, and the old lock fails.
12. Publish the contract output on the test network. After the deadline and the exit delay, one trader alone completes the `onchain` fallback.
13. Amend a trade, then publish the older contract output. The other device publishes the next transactions, and the older fallback fails.

Pass: all 13 cases succeed, three runs in a row.

**The trade store, 2026-12-30:** `tests/live/v03-store-mutinynet.test.ts` runs full trades of two complete desks on the live operator, with the same coins. Run only one of these files at a time. These cases passed:

- Offer, accept, lock, an agreed change of the payout, exit copies and release.
- A buyer with a backup from before the lock finds the funds and releases.
- A seller with a backup from before its own accept finds the funds, and the buyer releases.

The test replaces the relays. Real relays and the browser are not part of it.

**Result, 2026-12-29:** cases 1 to 11 passed three times in a row on Mutinynet. The live operator accepts the `expire` leaf after the deadline, and refuses it before the deadline or with one signature. The transaction ids are in the pull request of package 3. Case 12 passed three times. In case 13, the watch stopped the attack in every run. The transaction ids are in the pull request of package 3b.

### Gate C: independent review

- The other agent reviews packages 1, 3, 4 and 6 against the specs, with the goal to steal or freeze funds.
- A person with Arkade experience reviews the three scripts and the fallback signatures. Ask the Arkade team.
- No open finding can cause a loss of funds.

### Gate D: small mainnet trades

Jesse and one trusted person run these with their own funds. An agent does not send funds.

- 10 trades of 1,000 to 5,000 sats: 4 releases, 2 refunds, 2 amendments with an early payout, 1 extension, 1 expiry.
- At least 3 trades use two phones and a restart in the middle.
- Pass: each payout is correct to the sat, and no trade needs manual repair.

An early payout must be at least 330 sats and less than the seller deposit.

### Gate E: v0.3 in use

- 14 days with v0.3 on by default.
- At least 25 completed trades by real users.
- No stuck funds and no address mismatch.

## 5. Switchover

| Stage | What changes | How to undo it |
| --- | --- | --- |
| 1. Read | The app can finish v0.3 trades. New trades use v0.2. | Not needed |
| 2. Test users | Listings carry both tag sets. Testers turn on `v03Trades`. | Turn the switch off |
| 3. Default | New offers use v0.3 if the listing supports it. | Turn the switch off |
| 4. Stop v0.2 | No new v0.2 listings or offers. | Turn v0.2 creation on again |
| 5. Drain | Open v0.2 trades finish. | None |
| 6. Clean up | Remove the v0.2 creation code. | Restore from git |

**The switch controls only new offers. It never hides or stops an open v0.3 trade.**

**Drain time: 23 days after stage 4.** This is the sum of the current limits: 7 days for a listing, 1 day for an offer, 12 hours for the lock and 14 days for the deadline, or 22.5 days.

Keep the v0.2 settlement and recovery code for at least 90 days after the drain. A user who returns late still needs the old keys and the old contract code. Remove it only after a separate decision.

**Stop and turn the switch off if:**

- two devices calculate a different contract address
- a payout differs from the approved amount
- a v0.3 trade holds funds that the app cannot explain
- the operator changes its key, exit delay or minimum amount

## 6. Open items

| Item | Owner | Needed for |
| --- | --- | --- |
| **Fallback owner.** The fallback is fixed to the BFire maintainer address (decided 2026-12-29). A person who controls that address must not trade with this contract. Review this when a neutral charity publishes an Arkade address. | Jesse | Later review |
| **Operator key.** Confirm the pinned mainnet operator key against `https://arkade.computer/v1/info`. A wrong pin stops all trades, and loses no funds. | Claude | Gate D |
| **Operator key change.** Each change needs a new pin and an app release before new trades can start. | Jesse | Always |
| **Agreed payout on Bitcoin.** After the contract output is on Bitcoin, the traders can still agree on a payout through the `exit` leaf. No code builds that transaction yet. Without it, only the fallback is possible. | Claude | Gate D |
| **Main network relay.** No test shows yet that main network nodes relay these version 3 transactions without a fee, together with their fee transaction. | Claude | Gate D |
| **Fee coins.** The exit and the watch need confirmed coins on Bitcoin for the miner fees. The app has no such wallet yet. | Claude | Package 4 |
| Register `kind 3402` for trade messages, and choose a new kind for receipts | Grok | Package 8 |
| The Arkade SDK version stays pinned. A change must keep the test vectors the same. | Both | Always |
| Correct the essay. In v0.3, a listing cannot name its own trail fund, and both traders sign the timeout payment before the lock. | Jesse | Publication |

## 7. Instructions for the implementing agent

Copy this into each task:

> Read `docs/protocol/bfire-protocol-v0.3.md`, `docs/protocol/bond-escrow-arkade-1.md` and section 1 of `docs/protocol/implementation-plan.md`. Do only package N. Keep v0.2 behavior the same. Use the functions in `src/protocol/v03` and `src/ark/bondEscrow1` for all terms, amounts, state, consent and transactions. If the spec and the code disagree, stop and report it. Do not change `tests/v03/vectors.json`, `src/ark/bondEscrow1/pins.ts` or an existing test to make a check pass. Run `npm run lint`, `npm test` and `npm run build`, and put the results in the pull request.
