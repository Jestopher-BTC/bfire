# Contract profile: bond-escrow-arkade/1

**Status:** Draft 5, 2026-12-29
**For:** [BFire Protocol v1](bfire-protocol-v1.md)

Both traders lock a deposit. The buyer also locks the price. Both must sign to pay out the funds before the deadline. If they do not settle, all funds go to a fallback destination and neither trader gets them.

The contract uses Arkade virtual outputs. It keeps the three-path structure of the v0.2 escrow, with two changes: each party can have a different deposit, and the contract commits to the full agreement.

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

`window` is the time in seconds from the offer to the deadline. These values are the seller's request. The offer sets the final terms.

## 3. Agreement params and party data

`params`:

| Field | Meaning | Limit |
| --- | --- | --- |
| `network` | See section 1. | |
| `operator` | URL of the Arkade operator. | HTTPS |
| `operatorKey` | The operator's signer key, x-only. | Equal to the live key at lock time. |
| `exitDelay` | The operator's `unilateralExitDelay`. | Equal to the live value at lock time. |
| `buyerDeposit` | Sats that the buyer locks in addition to the price. | At least the operator's `dust` |
| `sellerDeposit` | Sats that the seller locks. | At least the operator's `dust` |
| `deadline` | Unix time when the funds can go to the fallback. | At least 24 hours after the lock. Section 8 has the limit for a later deadline. |
| `advance` | Total sats already paid to the seller as early payouts. | 0 in an offer. Section 8 has the limits. |
| `fallback` | Arkade address that gets the funds at the deadline. | Valid for `network` and `operatorKey` |

`buyer.contract` and `seller.contract`:

| Field | Meaning |
| --- | --- |
| `key` | An x-only key for this trade only. The two keys MUST differ. |
| `payout` | The Arkade address that gets this party's payouts. |

The agreement fixes `operatorKey` and `exitDelay`. Both apps can then build the same contract again after the operator changes its key.

`fallback` MUST be an Arkade address. A script cannot pay a Lightning Address. An app MUST NOT replace a fallback address with one from its own list.

**The fallback must be neutral.** A trader who controls the fallback address gets all funds at the deadline, and the deposits then protect nobody. The fallback address MUST differ from both `payout` addresses. This check is not sufficient, because a trader can own other addresses. Before the lock, an app MUST show the fallback address. If the app does not recognize the address as neutral, it MUST warn the user of this risk.

## 4. Construction

The locked total is `T = price + buyerDeposit + sellerDeposit - advance`.

The contract is a Taproot output with three leaves, in this order:

| Leaf | Signers | Condition |
| --- | --- | --- |
| `settle` | Buyer, seller, operator | None. Used for each settlement and amendment. |
| `expire` | Operator, with a key tied to the Arkade Script | After `deadline`, and only to `fallback`. |
| `exit` | Buyer, seller | After `exitDelay`. Used if the operator stops. |

Source, for Arkade compiler 0.2.0:

```
pragma arkade ^0.2.0;

// bond-escrow-arkade/1
contract BondEscrow(
  pubkey buyerPk,
  pubkey sellerPk,
  bytes32 agreementHash,
  int deadline,
  ScriptPubKey fallbackScript
) {
  function settle(signature buyerSig, signature sellerSig, signature operatorSig) tapscript {
    require(checkMultisig([buyerPk, sellerPk, operator], [buyerSig, sellerSig, operatorSig]));
  }

  function expire() {
    require(tx.numInputs == 1, "single-input spend required");
    require(tx.numOutputs == 3, "fallback payout plus extension and anchor");
    require(size(agreementHash) == 32, "agreementHash must be 32 bytes");
    require(checkTime(deadline), "deadline not reached");
    require(tx.outputs[0].value >= tx.input.current.value, "fallback underpaid");
    require(tx.outputs[0].script == fallbackScript, "output 0 is not the fallback");
  }

  function exit(signature buyerSig, signature sellerSig) tapscript {
    require(older(operatorExitDelay));
    require(checkMultisig([buyerPk, sellerPk], [buyerSig, sellerSig]));
  }
}
```

Constructor values:

- `buyerPk`, `sellerPk`: the `key` of each party
- `agreementHash`: the agreement hash from the core
- `deadline`: `params.deadline`
- `fallbackScript`: witness version 1 and the Taproot key of `fallback`

The agreement hash is in the `expire` script. A change to any term changes the contract address.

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

**Step 3.** Each party does the checks below. Then it signs its own inputs and sends:

```json
{"step": "sign", "attempt": 1, "tx": "<PSBT, base64>", "checkpoints": ["<PSBT, base64>"]}
```

**Step 4.** The party that has both sets of signatures submits the transaction to the operator. Both parties MAY submit it.

**Checks before a party signs:**

1. The operator's live key, exit delay and dust limit agree with section 3.
2. The deadline is at least 24 hours away.
3. The operator shows each coin as unspent, with the stated value.
4. Each coin expires at least 48 hours after the deadline. The contract gets the earliest expiry of its coins. Coins with a later expiry leave more time for a later deadline.
5. The transaction matches step 2 exactly.
6. The keys, the agreement and the signed data are saved.

**Last lock time.** This is `deadline - 86400`. An accepted trade lapses at this time if the funds are not locked.

**Retry and withdrawal.** Both parties use the same `attempt` number in one transaction. A signed attempt stays valid until one of its coins is spent. A new attempt has a higher `attempt` number. It MUST include at least one of the same party's coins from each attempt that the party signed. Only one attempt can then succeed. To withdraw after signing, a party spends one of its own coins from that attempt to itself. The app MUST do this for each signed attempt before it marks a lapsed trade as Ended.

## 6. Status

An app reads the status from the operator's indexer.

| Status | Evidence |
| --- | --- |
| Not locked | The operator does not show the lock transaction. |
| Locked | Output 0 of the lock transaction, or of the last amendment, is unspent. Both apps know the transaction id, because they build the same transaction. |
| Amended | That output is spent by a transaction whose output 0 pays the contract of an amended agreement. The app then reads the status of the new output. The trade stays Locked. |
| Settled | That output is spent by a transaction that pays the `payout` addresses. The outputs give the allocation. A spend through `exit` is also Settled, and can pay any address that both parties signed for. |
| Expired | That output is spent through `expire`, and pays `fallback`. |

An app MUST ignore other outputs at the contract address. If it cannot explain how the output was spent, it MUST NOT report an outcome or sign.

While a trade is Locked, an app SHOULD read the status at least one time each day. It MUST save the result when it first sees a settlement or an expiry, because the operator is not an archive.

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

## 8. Amendments

An amendment follows section 6.5 of the core. It spends the `settle` leaf and moves the locked funds to a new contract, built from the amended agreement (section 4).

**What can change:** `price`, `buyerDeposit`, `deadline` and `advance`. All other values stay the same.

| Purpose | Change |
| --- | --- |
| Raise the payout to the seller by `n` | `price` + `n`, `buyerDeposit` - `n` |
| Lower the payout to the seller by `n` | `price` - `n`, `buyerDeposit` + `n` |
| Pay `n` to the seller now | `advance` + `n` |
| Add time | Later `deadline` |

One amendment can include several changes.

**Limits:**

1. `price + buyerDeposit` stays the same. An amendment moves funds that are already locked, and cannot add funds.
2. `buyerDeposit` is at least `dust`. It is the most that an amendment can use to raise the price.
3. `advance` does not decrease. An increase is at least `dust`.
4. `advance` is at most `price` and less than `sellerDeposit`. A seller who takes an early payout and does not ship then loses more than the seller gains.
5. The deadline does not become earlier. A later deadline is at least 48 hours before the expiry of the contract output. The new output keeps that expiry, because an amendment does not renew the coins.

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

**Transaction:**

- Input: the current contract output.
- Output 0: the new `T` to the new contract.
- Output 1: the increase in `advance` to the seller's `payout`. Omit it if the increase is 0.
- The Arkade SDK then adds its standard anchor output.

`contract` in `approve` has the same form as in section 7. The proposer SHOULD omit its own signature from `propose`. It signs last and submits.

**Checks before a party signs:**

1. The current contract output is unspent, and the current deadline is not reached.
2. The amended agreement obeys the limits above.
3. The operator's live key and exit delay agree with the agreement. If they changed, the trade cannot be amended, and the parties must settle before the current deadline.
4. The transaction matches the structure above exactly.
5. The amended agreement and the signed data are saved.

The parties SHOULD complete an amendment at least 24 hours before the current deadline, because both devices must be online.

### 8.1 Deadline outcome

After `deadline`, any person can submit the `expire` transaction. It pays the full amount to `fallback`. The transaction has three outputs: the fallback payment, the Arkade extension and the anchor. The operator checks the script and signs.

The `settle` leaf stays valid until `expire` completes. The first transaction wins. Apps SHOULD submit `expire` soon after the deadline, and MUST tell users to settle before it.

## 9. Trust

The **Arkade operator** is the only third party.

| The operator can | The operator cannot |
| --- | --- |
| Delay or refuse a settlement or an amendment | Pay a trader, or itself, through `settle` without both traders' signatures |
| Refuse to run `expire` | Send expired funds to another address, if its script runner is honest |
| Report a false status | Change the terms of a contract |

- The `deadline` and `fallback` rules of the `expire` leaf run in the operator's software. Bitcoin consensus enforces only the operator's signature on that leaf. A dishonest operator could sign a different payment.
- If the operator stops, the buyer and the seller can use `exit` on Bitcoin together after `exitDelay`. Both must sign, and a miner fee applies.
- When the coins expire, the operator can sweep them. A trade that is still open at that time can lose all funds. The 48-hour margin in section 5 reduces this risk.

## 10. Worst case

| Honest party | Most that the party can lose |
| --- | --- |
| Buyer | `price + buyerDeposit`, which includes any early payout |
| Seller | The item and `sellerDeposit`, less any early payout |

A trader who causes this loss also loses their own locked funds, unless they control `fallback`. Section 3 has the rule for this case.

After delivery, the buyer has already paid the price. Only `buyerDeposit` gives the buyer a reason to release. An app SHOULD warn the seller if `buyerDeposit` is less than 25% of the price. This is the v0.2 minimum.

## 11. Test vector

This vector continues from Appendix B of the core. The operator values are recorded Mutinynet data.

| Item | Value |
| --- | --- |
| Agreement hash | `2aedffccf4d16719463466acc885d2e079b18eaae7b17e85bcf8e74e5b1d2597` |
| Total `T` | 250000 |
| `settle` leaf | `204f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aaad20466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27ad20301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127aac` |
| `expire` leaf | `20e00c39624fef81d54994d388b78b5a705d1c4e9636900c1b724866d40c18e0baac` |
| `expire` Arkade Script | `d4519dd5539d202aedffccf4d16719463466acc885d2e079b18eaae7b17e85bcf8e74e5b1d2597827701209d0400d2496bdc6900cfcdc9a26900d17c512099a60bab67c41bfc4315271d790889bac2d694d31d199b40d76cc4a48e0344e97b889d51` |
| `exit` leaf | `03040040b275204f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aaad20466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27ac` |
| Output script | `51200558f65197523cd5a8f10316c5aa345e5803164bd98c9431ab6fe01e638b2d4c` |
| Address | `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85p2c7egew53u6k50zqckck4rghjcqvtyhkvvjsc6kmlqre3ckt2v5adkh3` |

A different agreement hash, deadline or fallback gives a different address.

**Amendment** from Appendix B of the core:

| Item | Value |
| --- | --- |
| New total `T` | 245000 |
| Early payout to the seller | 5000 |
| Amended agreement hash | `6a441ec7f053f72241aed525881ff2e6d9bdd5a85c148f34ada098dce48d423c` |
| `expire` leaf | `20cd2c046cf37a0ba55789a40b9cdc3d5c6c46adcb8530126ea7daf8f7fdf8232dac` |
| Output script | `5120a7e924221871483e503aba23301ab8fa090feb09bb0d2fd59df82b61c2a57ba1` |
| Address | `tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84flfys3psu2g8egr4w3rxqdt37sfpl4snwcd9l2em7ptv8p227apzftlek` |

The `settle` and `exit` leaves do not change.

**Test status:** the contract compiles, and the vectors are in the automated tests. An offline operator that checks real signatures runs full trades with a lock, amendments, early payouts, settlements and the deadline outcome. Tests on Mutinynet are still necessary before this profile is used with real funds.
