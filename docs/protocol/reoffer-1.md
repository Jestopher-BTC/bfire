# Extension: reoffer/1

**Status:** Draft 1, 2027-01-01. Beta software.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

This optional extension lets a seller ask to refund a locked trade and then make a new offer at a new price. It does not change the contract, the refund allocation, or the six core messages. An app that does not support `reoffer/1` ignores these messages ([protocol section 6.2](bfire-protocol-v0.3.md): unknown message types MUST be ignored).

A listing MUST NOT require this extension. The agreement `ext` stays unchanged.

## 1. Why a handshake comes first

After the lock, [bond-escrow-arkade/1 section 8](bond-escrow-arkade-1.md) can raise the price only by moving part of the buyer deposit. A larger increase needs a refund and a new offer.

A full refund pays the buyer at least the refund amount. [Protocol section 7 rule 4](bfire-protocol-v0.3.md) then lets the buyer's app sign without a new tap (`maySignWithoutAsking` in `src/protocol/v03/consent.ts`). An old buyer app that received a refund `propose`, even with an extra field, would co-sign at once.

For this reason:

1. The seller MUST send a request first. The request moves no funds.
2. The buyer MUST agree with a new tap. The buyer's app MUST NOT agree on its own.
3. Only after that agreement MAY the seller send the normal refund `propose`.
4. An old buyer app ignores the request, never answers, and the funds stay locked.

## 2. Messages

The types are `reoffer/1/ask`, `reoffer/1/agree`, `reoffer/1/decline` and `reoffer/1/withdraw`. The rumor uses the same transport as a core message.

`re` of `ask` MUST be the trade id. `re` of `agree`, `decline` and `withdraw` MUST be the id of the `ask`.

```json
{"bf": "0.3", "type": "reoffer/1/ask", "trade": "<offer id>", "re": "<offer id>", "body": {"price": 120000, "expires": 1799086400, "agreement": "<live agreement hash>"}}
```

| Message | From | Body |
| --- | --- | --- |
| `ask` | Seller | `price`: the new price, a positive integer. `expires`: Unix seconds, OPTIONAL. `agreement`: the live agreement hash, OPTIONAL. |
| `agree` | Buyer | `price`: the same new price |
| `decline` | Buyer | empty object |
| `withdraw` | Seller | empty object |

An ask lasts **24 hours**. If `expires` is present, the ask ends at the earlier of `expires` and 24 hours after the ask. If `expires` is absent, the ask ends 24 hours after the ask.

Rules:

- The trade MUST be Locked.
- A new app MUST send `expires` and `agreement` on `ask`. A receiver MUST accept an older `ask` that has only `price`.
- The receiver MUST ignore a message from a key that is not a party, or that names the wrong recipient.
- These messages MUST NOT change the result of `readTrade`.
- The buyer MUST see the new price and this warning before agreeing: the lock will be released, the buyer gets everything back, and nothing is held until the buyer re-offers and it locks again. Either side can walk away in between, so nothing should ship yet.
- The seller MUST show the same warning before sending `ask`.
- If the buyer declines, the trade stays Locked. Any `decline` for an ask is final. A later or back-dated `agree` for that ask MUST be ignored.
- Only the latest `ask` can be answered. An older ask is void.
- The seller MAY send `withdraw` for an open ask. After `withdraw`, that ask is void.
- An `agree` after the ask expires, or after the live agreement hash has changed, MUST be ignored.
- An older `ask` without `expires` or `agreement` MUST be treated conservatively: the seller MUST tap once more to send the refund.

## 3. Refund after agreement

After the seller receives `agree` for the open `ask`, the seller MUST tap once more. Only then MAY the seller's app send a normal refund `propose` ([profile section 7](bond-escrow-arkade-1.md)). The body MAY include `"reoffer": {"price": <agreed price>}`. The seller app MUST NOT propose that refund by itself.

- A new buyer app MUST NOT co-sign a refund `propose` tagged as a re-offer unless this device already sent `agree` for that trade and that price, and the ask is bound to the live agreement hash and has not expired.
- After that recorded, bound agreement, the buyer app MAY co-sign, including without a new tap, because the buyer already approved the refund in the handshake.
- A refund `propose` with no `reoffer` tag keeps the present rule: a full refund to the buyer MAY be signed without a new tap.
- An older ask without `agreement` MUST NOT trigger the buyer's automatic co-sign.

The seller MUST NOT send the tagged or untagged refund for this flow before `agree` and the later seller tap.

If no answer arrives, the seller UI SHOULD say that the buyer's app needs an update. After 24 hours the ask expires. The funds stay locked until a refund completes.

## 4. The new offer

After the refund settles:

- The buyer's app SHOULD pre-fill a new offer on the same listing at the agreed price, with deposits from the usual listing rules, and send it only after the buyer taps.
- That new offer SHOULD reuse the buyer's trade key from the refunded trade, so the seller can match it. The contract key is new.
- The seller's app SHOULD treat an offer as the agreed re-offer only when the listing, the buyer trade key, the price, the deposits and the deadline all match the refunded trade. It MAY then show a one-tap accept. Any other offer keeps the normal accept.

The listing must still be available. Either party can walk away after the refund.

## 5. What this extension does not do

It does not add funds to a locked trade, change amendment limits, or hold a deposit between the refund and the new lock.
