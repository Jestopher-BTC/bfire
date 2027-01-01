# Contract profile: bond-escrow-arkade/1

**Status:** Draft 9, 2027-01-01. Beta software. Trade only amounts that you can afford to lose.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

Both traders lock a deposit. The buyer also locks the price. Both must sign to pay out the funds before the deadline. If they do not settle, all funds go to a fallback destination and neither trader gets them.

The contract uses Arkade virtual outputs. Every path needs the signatures of both traders. Before any funds lock, both traders sign the payment to the fallback. Bitcoin itself enforces the signatures and the time locks. The contract uses no Arkade Script.

## 1. Unit and networks

The unit is the satoshi. `network` is `bitcoin` or `mutinynet` (test network).

## 2. Listing params

```json
{
  "network": "bitcoin",
  "operator": "https://arkade.computer",
  "buyerDeposit": 50000,
  "sellerDeposit": 100000,
  "window": 1209600,
  "fallback": "ark1..."
}
```

`window` is the time in seconds from the offer to the deadline. These values are the seller's request. The offer sets the final terms. `operator` and `fallback` must be a pinned pair (section 3).

## 3. Agreement params and party data

`params`:

| Field | Meaning | Limit |
| --- | --- | --- |
| `network` | See section 1. | |
| `operator` | URL of the Arkade operator. | Pinned |
| `operatorKey` | The operator's signer key, x-only. | Pinned, and equal to the live key at lock time |
| `exitDelay` | The operator's `unilateralExitDelay`. | Equal to the live value at lock time. |
| `buyerDeposit` | Sats that the buyer locks in addition to the price. | At least the operator's `dust` |
| `sellerDeposit` | Sats that the seller locks. | At least the operator's `dust` |
| `deadline` | Unix time when the funds can go to the fallback. | At least 24 hours after the lock. Section 8 has the limit for a later deadline. |
| `advance` | Total sats already paid to the seller as early payouts. | 0 in an offer. Section 8 has the limits. |
| `fallback` | Arkade address that gets the funds at the deadline. | Pinned |

`buyer.contract` and `seller.contract`:

| Field | Meaning |
| --- | --- |
| `key` | An x-only key for this trade only. The two keys MUST differ. |
| `payout` | The Arkade address that gets this party's payouts. |

The agreement fixes `operatorKey` and `exitDelay`. Both apps can then build the same contract again after the operator changes its key.

**Pinned values.** `operator`, `operatorKey` and `fallback` MUST together match one entry in this list. An app MUST refuse all other values. A trader who controls the fallback gets all funds at the deadline, so neither trader can choose it.

| Network | Operator | Operator key | Fallback |
| --- | --- | --- | --- |
| `bitcoin` | `https://arkade.computer` | `8202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c` | `ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame` (BFire Protocol Maintainers) |
| `mutinynet` | `https://mutinynet.arkade.sh` | `301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a` | `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84xdxpw4k03qml3p32fca0yygnwkz662dx8gendqdwmxy5j8qx38fzlwvls` (test key, public) |

- An Arkade address contains the operator key. A new operator key needs a new entry, with a new fallback address.
- The newest entry applies to new trades. Old entries stay in the list, so that open trades can finish.
- A different operator or a different beneficiary needs a new entry in this profile, or a different profile.
- The `fallback` MUST differ from both `payout` addresses.
- A person who controls a pinned fallback must not trade with this profile, because the deposits do not protect the other trader.

## 4. Construction

The locked total is `T = price + buyerDeposit + sellerDeposit - advance`.

**Script keys.** Each trader's script key is the party `key` with a BIP 341 tweak: `Q = P + H_TapTweak(P || agreementHash) * G`. A trader signs with the tweaked secret key. A change to any term then changes both script keys and the contract address. No signature fits another agreement.

The contract is a Taproot output with three leaves, in this order:

| Leaf | Signers | Condition | Use |
| --- | --- | --- | --- |
| `settle` | Buyer, seller, operator | None | Each settlement and amendment |
| `expire` | Buyer, seller, operator | Absolute time lock at `deadline` | The fallback payment, inside Arkade |
| `exit` | Buyer, seller | Relative time lock of `exitDelay` | The fallback payment or an agreed payout, on Bitcoin, without the operator |

The scripts are the standard Arkade forms `MultisigTapscript`, `CLTVMultisigTapscript` and `CSVMultisigTapscript`, with the keys in the order of the table. The Taproot tree is the Arkade `VtxoScript` of the three leaves. An `exitDelay` of 512 or more is in seconds, and a smaller value is in blocks.

### 4.1 The fallback signatures

For each contract output, both traders sign two transactions before the output exists. Each one pays the full amount `T` to `fallback`.

| Transaction | Path | Valid |
| --- | --- | --- |
| `offchain` | `expire`, as an Arkade transaction with one output of `T` and the anchor | From `deadline`, with the operator's signature |
| `onchain` | `exit`, as a Bitcoin transaction of version 3 with `nLockTime = deadline`, the sequence for `exitDelay`, one output of `T` and the anchor | From `deadline`, and at least `exitDelay` after the contract output is on Bitcoin. No operator is necessary. |

Both traders can calculate the outpoint in advance, because a transaction id does not include signatures. In messages, the signatures have this form:

```json
{"offchain": {"tx": "<PSBT, base64>", "checkpoints": ["<PSBT, base64>"]}, "onchain": "<PSBT, base64>"}
```

**A party MUST NOT sign a lock or an amendment before it has checked and saved the other trader's two fallback signatures for the new contract output.** Each trader can then enforce the deadline alone.

## 5. Lock

The parties fund the contract in one Arkade transaction. The funds of one party never enter the contract alone.

**Step 1.** Each party sends `lock` with its coins:

```json
{
  "step": "coins",
  "attempt": 1,
  "coins": [{"txid": "...", "vout": 0, "value": 160000, "leaf": "...", "tree": "..."}],
  "change": "ark1..."
}
```

`leaf` and `tree` are the spend path and the Taproot tree of the coin, in the encoding of the Arkade SDK. The buyer's coins MUST total at least `price + buyerDeposit`. The seller's coins MUST total at least `sellerDeposit`. Change MUST be 0 or at least `dust`.

**Step 2.** Each party builds the same transaction:

- Inputs: all of the seller's coins, then all of the buyer's coins, in the order sent.
- Output 0: `T` to the contract.
- Next outputs: seller change, then buyer change. Omit a change output of 0.
- The Arkade SDK then adds its standard anchor output.

**Step 3.** Each party does the checks below. Then it signs the fallback for output 0 of this transaction and sends it:

```json
{"step": "fallback", "attempt": 1, "offchain": {}, "onchain": "..."}
```

**Step 4.** The seller checks the buyer's fallback signatures. Then the seller signs its own inputs and sends:

```json
{"step": "sign", "attempt": 1, "tx": "<PSBT, base64>", "checkpoints": ["<PSBT, base64>"]}
```

**Step 5.** The buyer checks the seller's fallback signatures and the seller's lock signatures. Then the buyer signs its own inputs and submits the complete transaction to the operator at once. The buyer MUST NOT send its lock signature to the seller. Only the buyer can then hold a complete lock.

**Lock window.** The buyer MUST NOT sign more than 10 minutes after the time of the seller's `sign` message. If the operator does not show the lock after 10 minutes, the seller's app MUST withdraw automatically, as described below. A late lock is then impossible.

**Checks before a party signs:**

1. The operator's live key, exit delay and dust limit agree with section 3. The operator's checkpoint delay is at least `exitDelay`.
2. The deadline is at least 24 hours away.
3. The operator shows each coin as unspent, with the stated value.
4. Each coin expires at least 48 hours after the deadline. The contract gets the earliest expiry of its coins. Coins with a later expiry leave more time for a later deadline.
5. The transaction matches step 2 exactly.
6. The keys, the agreement and the signed data are saved.

The times and values in checks 1, 3 and 4 MUST come from the app's own query to the operator, and not from the other trader. If the operator does not show an expiry, the check fails.

**Last lock time.** This is `deadline - 86400`. An accepted trade lapses at this time if the funds are not locked.

**Retry and withdrawal.** Both parties use the same `attempt` number in one transaction. A signed attempt stays valid until one of its coins is spent. A new attempt has a higher `attempt` number. It MUST include at least one of the same party's coins from each attempt that the party signed, unless the operator shows that a different transaction already spent a coin of that attempt. Only one attempt can then succeed. To withdraw after signing, a party spends one of its own coins from that attempt to itself. The app MUST do this for each signed attempt before it marks a lapsed trade as Ended.

## 6. Status

An app reads the status from the operator's indexer. After the contract output is on Bitcoin, the operator cannot move it, and the app MUST read the result from Bitcoin. The operator's word is not sufficient.

| Status | Evidence |
| --- | --- |
| Not locked | The operator does not show the lock transaction. |
| Locked | Output 0 of the lock transaction, or of the last amendment, is unspent. Both apps know the transaction id, because they build the same transaction. |
| Amended | That output is spent by a transaction whose output 0 pays the contract of an amended agreement, including a top-up. The app then reads the status of the new output. The trade stays Locked. |
| Settled | That output is spent by a transaction that pays the `payout` addresses. The outputs give the allocation. A spend through `exit` that pays those addresses is also Settled. |
| Expired | That output is spent by a fallback transaction, and pays `fallback`. |
| Published | That output is on Bitcoin and is unspent. Settlements and amendments inside Arkade are not possible. The parties can agree on a payout through `exit` (section 7.1). |

An app MUST ignore other outputs at the contract address. If it cannot explain how the output was spent, it MUST NOT report an outcome or sign.

While a trade is Locked, an app SHOULD read the status at least one time each day. It MUST save the result when it first sees a settlement or an expiry, because the operator is not an archive. While the status is Published, an app MUST read Bitcoin at least one time each day, and MUST save a settlement or an expiry that Bitcoin shows.

## 7. Allocations and settlement

| Allocation | Buyer | Seller |
| --- | --- | --- |
| Release | `buyerDeposit` | `price - advance + sellerDeposit` |
| Refund | `price - advance + buyerDeposit` | `sellerDeposit` |

Any other split is valid if the two amounts total `T` and each amount is 0 or at least `dust`.

After an early payout, a refund does not return the advance. The seller keeps it, unless the parties agree to a split that repays it. An app MUST show this before the user approves an early payout.

The settlement transaction spends the `settle` leaf:

- Output 0 pays the seller's `payout`. Output 1 pays the buyer's `payout`.
- Omit an output of 0.
- The Arkade SDK then adds its standard anchor output.

`contract` in `propose` and `approve` has the signer's data:

```json
{"tx": "<PSBT, base64>", "checkpoints": ["<PSBT, base64>"]}
```

| Action | Flow |
| --- | --- |
| Release | The buyer sends `propose` with a signature. The seller's app checks it, signs and submits. |
| Refund or split | A party sends `propose` without a signature. The other party sends `approve` with a signature. The proposer signs and submits. |

A signature in `propose` lets the other party choose the time of the payout. For this reason, refund and split proposals SHOULD omit it.

This profile assumes that the operator charges no fee for these transactions. An operator with a fee needs a new profile version.

### 7.1 Payout on Bitcoin

When the newest contract output is on Bitcoin, the operator cannot complete a settlement. The two traders can still pay out the funds, through the `exit` leaf. They use `propose` and `approve` as in section 7. An amendment is not possible. The parties MAY exchange signatures after that output is confirmed, and before `exitDelay` ends. An app MUST NOT broadcast the payout before `exitDelay` ends.

The payout transaction spends that output:

- Version 3. `nLockTime` is 0. The input uses the sequence of `exitDelay`.
- Output 0 pays the seller's `payout`. Output 1 pays the buyer's `payout`. Each output uses the Bitcoin script of that Arkade address. Omit an output of 0. An amount below the dust limit is refused, and is not left out.
- The next output is the same anchor as the other transactions of this profile.
- The transaction pays no miner fee. The party that broadcasts it pays the fee through the anchor, from a fee wallet of confirmed coins on Bitcoin.

Both apps MUST build this same transaction. The transaction id does not include the signatures.

`contract` in `propose` and `approve` has the signer's data:

```json
{"tx": "<PSBT, base64>"}
```

The PSBT spends the `exit` leaf. It has no checkpoint.

| Action | Flow |
| --- | --- |
| Release | The buyer sends `propose` with a signature. The seller's app checks it, signs and broadcasts. |
| Refund or split | A party sends `propose` without a signature. The other party sends `approve` with a signature. The proposer signs and broadcasts. |

A signature in `propose` lets the other party choose the time of the payout. For this reason, refund and split proposals SHOULD omit it.

Either party that holds both signatures MAY broadcast the payout. The fee wallet of the party that broadcasts it pays. An app SHOULD broadcast soon after it has both signatures, the `exitDelay` has passed, and its fee wallet has confirmed coins.

**Checks before a party signs:**

1. Bitcoin shows the newest contract output, and that output is confirmed. An app MUST NOT sign a payout for an output that is not confirmed. A signature cannot be withdrawn. An early signature would stay usable if that output later comes to Bitcoin, also after a settlement or a change of the terms.
2. The allocation obeys section 7. The transaction matches the structure above exactly.
3. This device has not signed a different allocation for this same output. Two signed payouts can both be valid, and the first one on Bitcoin wins.
4. The signed data is saved.

A party MUST NOT sign an amendment while the status is Published.

**Time.** The `exit` leaf needs `exitDelay` after the contract output is confirmed. The `onchain` fallback needs `deadline` and `exitDelay`. Before the fallback is valid, an agreed payout is the only way to pay the traders. After the fallback is valid, either trader can complete it, and the first transaction on Bitcoin wins.

The last safe time is the time when the `onchain` fallback becomes valid. An app MUST show this time before the user signs a payout. If that time has passed, the app MUST say that the other trader can complete the fallback now.

A payout and the fallback can both be valid. An app that holds both signatures of a payout SHOULD broadcast the payout before it completes the fallback. After `deadline`, an app SHOULD still complete a payout that both parties signed, and complete the fallback only if no such payout can be broadcast.

The miner fees of the payout count toward the fee limit of the exit. The recommended limit is 50% of `T`, the same as the defense, because the payout saves the funds for the traders. An app MUST ask the user before it spends more.

## 8. Amendments

An amendment follows section 6.5 of the core. It spends the `settle` leaf and moves the locked funds to a new contract, built from the amended agreement (section 4).

**What can change:** `price`, `buyerDeposit`, `deadline` and `advance`. All other values stay the same. An amendment MAY also carry `topUp`, the sats that the buyer adds. `topUp` is allowed only when the buyer adds coins.

| Purpose | Change |
| --- | --- |
| Raise the payout to the seller by `n` | `price` + `n`, `buyerDeposit` - `n` |
| Lower the payout to the seller by `n` | `price` - `n`, `buyerDeposit` + `n` |
| Pay `n` to the seller now | `advance` + `n` |
| Add time | Later `deadline` |
| Add funds | `topUp` = `n`. `price` and `buyerDeposit` rise by `n` together |

One amendment can include several changes.

**Limits:**

1. Without `topUp`, `price + buyerDeposit` stays the same. An amendment then moves funds that are already locked, and cannot add funds.
2. With `topUp`, `price + buyerDeposit` rises by exactly `topUp`. `topUp` is at least `dust`. The buyer is the only party that adds coins.
3. `buyerDeposit` is at least `dust`. Without a top-up, it is the most that an amendment can use to raise the price. A larger rise needs a top-up, or a refund and a new offer. The optional [`reoffer/1`](reoffer-1.md) handshake gets both parties' agreement before that refund is proposed.
4. `advance` does not decrease. An increase is at least `dust`.
5. `advance` is at most `price` and less than `sellerDeposit`. A seller who takes an early payout and does not ship then loses more than the seller gains.
6. The deadline does not become earlier. A later deadline is at least 48 hours before the expiry of the contract output. Without a top-up, the new output keeps that expiry, because an amendment does not renew the coins. Each top-up coin MUST expire at least 48 hours after the deadline, the same check as a lock coin. The new output keeps the earliest expiry of the coins that the top-up spends.

An app MUST NOT offer a top-up unless both traders have advertised that they support it. The advertisement is an optional `caps` list that includes `"topUp"`. An older app ignores that field. If the other app has not advertised `topUp`, this app MUST show that the other side needs an update, and MUST NOT start a top-up.

**Example.** The price is 100000, the buyer deposit is 50000 and the seller deposit is 100000. Shipping costs 5000 more than expected.

| | Before | Adjust the payout only | Adjust and pay 5000 now |
| --- | --- | --- | --- |
| `price` | 100000 | 105000 | 105000 |
| `buyerDeposit` | 50000 | 45000 | 45000 |
| `advance` | 0 | 0 | 5000 |
| Seller gets now | 0 | 0 | 5000 |
| Stays locked | 250000 | 250000 | 245000 |
| Seller gets at release | 200000 | 205000 | 200000 |
| Buyer gets at release | 50000 | 45000 | 45000 |

**Top-up example.** The same trade. The buyer adds 20000 sats, and the price rises by 20000.

```json
{"amend": {"price": 120000, "topUp": 20000}}
```

| | Before | Top-up of 20000 |
| --- | --- | --- |
| `price` | 100000 | 120000 |
| `buyerDeposit` | 50000 | 50000 |
| `topUp` | — | 20000 |
| Stays locked | 250000 | 270000 |
| Seller gets at release | 200000 | 220000 |
| Buyer gets at release | 50000 | 50000 |

The buyer MAY split the top-up between `price` and `buyerDeposit`. `prior` is the hash of the current agreement.

**Transaction:**

- Input: the current contract output.
- Output 0: the new `T` to the new contract.
- Output 1: the increase in `advance` to the seller's `payout`. Omit it if the increase is 0.
- The Arkade SDK then adds its standard anchor output.

A top-up uses one cooperative Arkade transaction. Each input has its own checkpoint. The operator cosigns all of the inputs, or none of them.

- Inputs: the current contract output through the `settle` leaf, then the buyer's top-up coins, in the order sent.
- Output 0: the new `T` to the new contract. `T` of the new terms equals the old `T` plus `topUp`, less any increase in `advance`.
- Next outputs: the increase in `advance` to the seller's `payout`, then the buyer change. Omit an output of 0. Change MUST be 0 or at least `dust`.
- The Arkade SDK then adds its standard anchor output.

The locked total obeys `next.total + paidNow === current.total + topUp`.

**Messages:**

1. `propose` has `contract: {"fallback": {...}}`, with the proposer's fallback signatures for the new contract output. The proposer omits its signature for the amendment.
2. `approve` has the approver's signature for the amendment in the form of section 7, and its own `fallback` signatures.
3. The proposer checks both, signs last and submits.

Neither trader can then complete an amendment that leaves the other trader without a fallback.

A top-up uses the same fallback exchange. The buyer then signs last and submits, as in section 5 step 5, so the seller never holds a complete top-up. If the seller proposes the top-up, the buyer first sends its coins and change address, in the same form as the lock `coins` step. Both traders MUST tap. An app MUST NOT sign a top-up without a new approval.

The buyer can cancel a signed top-up that is not submitted, by spending one of its own coins from that top-up to itself. A failed submit leaves the old contract output unspent.

The new contract output needs new fallback signatures. The defense of replaced outputs in section 8.3 still applies. The last safe time of each output is unchanged.

**Checks before a party signs:**

1. The current contract output is unspent, and the current deadline is not reached.
2. The amended agreement obeys the limits above.
3. The operator's live key, exit delay and dust limit agree with the agreement, its checkpoint delay is at least `exitDelay`, and the operator shows the expiry of the current contract output. If they changed, the trade cannot be amended, and the parties must settle before the current deadline. For a top-up, the operator also shows each buyer coin as unspent, with the stated value, and each of those coins expires at least 48 hours after the deadline.
4. The transaction matches the structure above exactly.
5. The other trader's fallback signatures for the new contract output are correct and saved.
6. The amended agreement and the signed data are saved.
7. For a top-up, both traders have advertised `topUp`, and the user approved this top-up.

An older app accepts only `price` and `params` in `amend`, so it drops a `topUp` propose. If a top-up still completes, that app cannot explain the spend, reports unknown terms, and signs nothing. It also lacks the exit copy of the new contract. For that reason both traders MUST be on a version that supports `topUp` before either one offers it.

The parties SHOULD complete an amendment at least 24 hours before the current deadline, because both devices must be online.

### 8.1 Deadline outcome

After `deadline`, either trader can submit the `offchain` fallback transaction with both saved signatures. No action from the other trader is necessary. An app SHOULD do this soon after the deadline. If it already has both signatures for a settlement, or can add its own without a new question, it SHOULD submit the settlement first.

If the operator does not respond, either trader can publish the contract output on Bitcoin (section 8.2). This cannot be undone, and it ends all settlements inside Arkade. An app MUST NOT do it before `deadline`, unless its user confirms that the operator is gone. After `deadline`, an app SHOULD first submit the `offchain` fallback, and publish on Bitcoin only if the operator does not complete it. After the output is confirmed, the parties can agree on a payout through `exit` (section 7.1). After `deadline` and `exitDelay`, either trader can publish the `onchain` fallback transaction. The publisher pays the miner fee through the anchor.

The `settle` leaf stays valid until a fallback transaction completes. After the output is on Bitcoin, the `exit` leaf stays valid until a payout or the `onchain` fallback completes. The first transaction wins. Apps MUST tell users to settle before the deadline.

### 8.2 Exit copy

The contract output is usually only inside Arkade. To publish it on Bitcoin, a trader needs each transaction from the confirmed batch to that output, with all signatures. This set is the *exit copy*.

- An app MUST save an exit copy after the lock, after each amendment and after the settlement. The operator can be gone when the copy is necessary.
- Before it saves the copy, the app MUST check that each transaction spends an output of the one before it, and that each signature is correct. It MUST also check on Bitcoin that the batch transaction is there and is confirmed. The operator's word is not sufficient, because a false batch gives a copy that can never start.
- For the newest contract output, the app also saves the `onchain` fallback with both signatures.
- The transactions pay no miner fee. The publisher adds a fee transaction to each one, through the anchor. The publisher needs confirmed coins on Bitcoin for this.
- These transactions can also hold other coins, for example the change of a trader or coins from the same batch transaction. To publish them moves those coins to Bitcoin too. The owners keep them, but must spend them on Bitcoin after `exitDelay`, and pay miner fees. A trader can cause this cost for the other trader.
- An exit copy has no secret keys. Each transaction pays only what both traders agreed to. Any device can publish it.

**Cost.** The shortest path has 4 transactions and the fallback. With the fee transactions, the total is approximately 1900 vB. A coin with a long history has a longer path. For a small trade, the exit can cost more than it saves.

**Fee limit.** An app MUST limit the total miner fees of the full exit to a share of `T`, and ask the user before it spends more. It MUST save the fee of each step before it sends the step, so that the total also counts after a restart. The recommended limits are 10% for the fallback, which pays neither trader, and 50% for the defense in section 8.3 and for the payout in section 7.1.

### 8.3 Defense of the funds

**Replaced contract outputs.** An amendment or a settlement spends a contract output inside Arkade. It does not cancel the `onchain` fallback of that output, because a signature cannot be withdrawn. A trader can publish the older output on Bitcoin and wait. After the older deadline and `exitDelay`, that trader can complete the older fallback. All funds then go to `fallback`. The attacker gets nothing, but the other trader loses their funds, also after a settlement.

The next transaction in the exit copy spends the older output through `settle`. It has no time lock, so it can always be first.

**Checkpoints.** Each Arkade transaction spends *checkpoint* transactions. If a checkpoint is on Bitcoin, the operator alone can take its output after the *checkpoint delay*. A former owner of a coin in the history can publish a checkpoint. The next transaction in the exit copy also has no time lock, so it can always be first.

An app MUST do these steps for each trade, from the lock until nothing can come back to Bitcoin:

1. Look on Bitcoin for the transactions of all older contract outputs, and for all checkpoints in the newest exit copy. The older contract outputs include those of earlier trades in the history of the coins. If one of them comes back, this trade loses that coin. The time between two checks MUST be less than half of the shorter of `exitDelay` and the checkpoint delay.
2. If an older contract output is there and is confirmed, publish all the remaining transactions of the newest exit copy, one after the other. If only a part is on Bitcoin, the funds are not safe.
3. If only a checkpoint is there and is confirmed, publish the transaction that spends it, and what that transaction needs.
4. If a check fails because of a network fault, report it. It is not proof that the output is absent.

**Pay only when it is necessary.** The delays start when the other person's transaction confirms. Until then, the app SHOULD pay nothing, or an attacker can send that transaction with a very small fee and make the app pay for it. After it confirms, the app MUST continue until its own next transaction is confirmed. If another person sent that next transaction with a fee that is too small, the app MUST add a higher fee. Bitcoin takes a replacement only if it pays more in total than what it replaces. If Bitcoin refuses the fee as too low, the app MUST raise it and try again, up to its limit. A fault of the network or the explorer is not a refusal, and MUST NOT raise the fee.

**End of the watch.** The expiry of the coins is not the end. The operator can sweep late, and it cannot sweep an output that is already on Bitcoin. The watch ends when the newest output is confirmed on Bitcoin, or when each remaining transaction of the path needs an output that a different transaction spent. Both MUST have at least 6 confirmations.

One device that is online is sufficient, and the two traders' devices can both do this. A server can also do it: the exit copy has no secret keys, and shows every older contract output, because `settle` and `expire` need three signatures. The operator can also publish the next transaction, but an app MUST NOT depend on that.

## 9. Trust

The **Arkade operator** is the only third party.

| The operator can | The operator cannot |
| --- | --- |
| Refuse or delay a settlement, an amendment or the `offchain` fallback | Spend the contract output through any leaf without the signatures of both traders |
| Report a false status | Move the funds before the deadline, or send them to a different address |
| Sweep the funds after the coins expire | Change the terms or the deadline |
| Help a former owner of a coin to spend it a second time, before the coin has a Bitcoin batch of its own | |

- **Recent transactions depend on the operator.** An Arkade transaction is final on Bitcoin only when its coins are in a confirmed batch. Until then, an operator that works together with a person who owned an input can cancel the lock. The operator then breaks its protocol, and its own signatures prove it. All Arkade transactions have this limit.
- **If the operator stops,** neither trader can freeze the funds. The traders can agree on a payout through `exit` (section 7.1). If they do not agree, either trader can complete the `onchain` fallback after the deadline. This is possible only before the coins expire. After the output is on Bitcoin, the operator cannot sweep it.
- **If the operator changes its key or its checkpoint script,** it can refuse the saved `offchain` fallback. The `onchain` fallback stays valid.
- **When the coins expire,** the operator can sweep them. The 48-hour margin in section 5 gives time for the `offchain` fallback. If the operator stops, a trader must publish the exit copy (section 8.2) before the coins expire.
- **An older contract output or a checkpoint can come to Bitcoin.** One device must look at Bitcoin at least two times in each `exitDelay` and in each checkpoint delay (section 8.3). If no device is online for that time, a trader can send all funds to the fallback, also after a settlement. The operator can also take the output of a checkpoint that a former owner of a coin published.
- **The withdrawal of a lock needs the seller's app.** The seller withdraws after the 10-minute lock window (section 5). If the seller's app is closed, a buyer can complete an old lock until the seller's app opens again. The terms are still the agreed terms, but the time until the deadline is shorter, and can be zero. An app SHOULD ask the seller to keep it open until the lock is complete or withdrawn.
- **Data loss.** The fallback needs the saved signatures. If both traders lose their data, the funds stay locked until the coins expire.

## 10. Worst case

| Honest party | Most that the party can lose |
| --- | --- |
| Buyer | `price + buyerDeposit`, which includes any early payout |
| Seller | The item and `sellerDeposit`, less any early payout |

A trader who causes this loss also loses their own locked funds.

After delivery, the buyer has already paid the price. Only `buyerDeposit` gives the buyer a reason to release. An app SHOULD warn the seller if `buyerDeposit` is less than 25% of the price. This is the v0.2 minimum.

## 11. Test vector

This vector continues from Appendix B of the core. The operator values are from Mutinynet.

| Item | Value |
| --- | --- |
| Agreement hash | `ae13cf05aa67760a1d604bedb672cc9e397511bd8190a57e37216d274c6705f6` |
| Total `T` | 250000 |
| Buyer script key | `bb646953d76a29a4e8258678f050dd1769dd3e02abbba55347b7ee0cf484ef41` |
| Seller script key | `82ebf98c0b71115e99c8800251a22c2763c7daed0ae104c2e36f2e1259e5091b` |
| `settle` leaf | `20bb646953d76a29a4e8258678f050dd1769dd3e02abbba55347b7ee0cf484ef41ad2082ebf98c0b71115e99c8800251a22c2763c7daed0ae104c2e36f2e1259e5091bad20301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127aac` |
| `expire` leaf | `0400d2496bb17520bb646953d76a29a4e8258678f050dd1769dd3e02abbba55347b7ee0cf484ef41ad2082ebf98c0b71115e99c8800251a22c2763c7daed0ae104c2e36f2e1259e5091bad20301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127aac` |
| `exit` leaf | `03040040b27520bb646953d76a29a4e8258678f050dd1769dd3e02abbba55347b7ee0cf484ef41ad2082ebf98c0b71115e99c8800251a22c2763c7daed0ae104c2e36f2e1259e5091bac` |
| Output script | `51203eaf066be333e191a5542122fbd4b49dcd77664b417341426c00f1e7ec0aa8a9` |
| Address | `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85040qe47xvlpjxj4ggfzl02tf8wdwanykstng9pxcq83ulkq429fk3xv2j` |

**Amendment** from Appendix B of the core:

| Item | Value |
| --- | --- |
| New total `T` | 245000 |
| Early payout to the seller | 5000 |
| Amended agreement hash | `fb8917be41d9137f1f8542c3ac1fa3a693894e50094dde2e4d95e53931970ed2` |
| Buyer script key | `c7be666a184a09042359dcd3bf49ef4132de687082f86ca5cfd1f3b116b8e30c` |
| Seller script key | `1d0f2205ec96a24386e24c1d7cf0eb35f57d7058197d30e6ef8a0d81570cb8bd` |
| `settle` leaf | `20c7be666a184a09042359dcd3bf49ef4132de687082f86ca5cfd1f3b116b8e30cad201d0f2205ec96a24386e24c1d7cf0eb35f57d7058197d30e6ef8a0d81570cb8bdad20301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127aac` |
| `expire` leaf | `04800c536bb17520c7be666a184a09042359dcd3bf49ef4132de687082f86ca5cfd1f3b116b8e30cad201d0f2205ec96a24386e24c1d7cf0eb35f57d7058197d30e6ef8a0d81570cb8bdad20301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127aac` |
| `exit` leaf | `03040040b27520c7be666a184a09042359dcd3bf49ef4132de687082f86ca5cfd1f3b116b8e30cad201d0f2205ec96a24386e24c1d7cf0eb35f57d7058197d30e6ef8a0d81570cb8bdac` |
| Output script | `51205e2ebe0da1c5456309b9549c28a5844cef4a239a3e020f25a211cea9914c82f5` |
| Address | `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85h3whcx6r329vvymj4yu9zjcgn80fg3e50szpuj6yyww4xg5eqh4appvzj` |

**Test status:** the vectors are in the automated tests. An offline operator reads the signers and the time locks from the scripts, checks real signatures, and runs full trades. Funded tests on Mutinynet show that the live operator accepts the `settle` and `expire` leaves, and that Bitcoin accepts the exit copy and the `onchain` fallback. No funded test on the main network exists yet.
