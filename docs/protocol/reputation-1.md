# Extension: reputation/1

**Status:** Draft 1, 2026-12-30. Beta software.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

Reputation publishes matched receipts and optional reviews. A receipt is linked to an identity key, not to a trade key. One receipt alone proves nothing. A trade counts only when both identity keys sign matching receipts.

v0.2 receipts use `kind 30403`. NIP-99 assigns that kind to draft listings. This extension MUST NOT use `kind 30403` or the v0.2 review kind `30404`.

The kinds below are not in the public registry of Nostr kinds. Register them before release. Until then they are the kinds that this draft uses.

Publishing a receipt is a choice of the user. An app MUST NOT publish a receipt unless the user asks. Receipts stay manual.

## 1. Identity keys

- A listing is signed by the seller identity key. The agreement names that key in `listing.address`.
- Trade messages use trade keys. A receipt MUST be signed by the identity key.
- A party MAY send `reputation/1/identity` so that the other party learns the identity key. The body is `{"key": "<identity key>"}`. `re` MUST be the trade id. The seller identity key MUST be the key in the listing address.
- If the trade requires this extension, `ext` contains `{"reputation/1": {"buyer": "<identity key>", "seller": "<identity key>"}}`. The seller key MUST match the listing.

A listing MAY carry `["reputation", "on"]` or `["reputation", "off"]`. If the tag is `off`, the parties SHOULD NOT publish receipts. A missing tag means `on`.

## 2. Receipt

A receipt is a parameterized replaceable event of `kind 30405`, signed by the identity key.

| Tag | Meaning |
| --- | --- |
| `["d", "bfire-receipt-1:<trade id>:<identity key>"]` | One receipt for each trade and author. |
| `["t", "bfire-receipt-1"]` | Lets apps find these receipts. |
| `["trade", "<trade id>"]` | The offer rumor id. |
| `["terms", "<agreement hash>"]` | The hash of the settled or expired agreement. |
| `["p", "<counterparty identity key>"]` | The other identity key. |
| `["role", "buyer" or "seller"]` | The author's role. |
| `["outcome", "settled" or "expired"]` | What the contract showed. |
| `["listing", "30402:<seller identity>:<d>"]` | The listing address from the agreement. |
| `["tx", "<txid>"]` | Optional. The settlement or fallback transaction. |
| `["alt", "..."]` | Short public label. |

`content` MUST be empty. The event MUST NOT carry any other tag.

Rules:

- The author key and the counterparty key MUST differ.
- If `role` is `seller`, the author MUST be the identity key in `listing`. If `role` is `buyer`, the counterparty MUST be that key.
- `trade`, `terms`, both keys and `tx` are lowercase hex.
- An expired trade MAY have receipts. Those receipts do not count as a completed trade.

## 3. Match

Two receipts match when all of these are true:

1. Both events pass the checks in section 2, including the signature.
2. They name the same trade id and the same agreement hash.
3. Each names the other author as the counterparty.
4. The roles differ.
5. Both outcomes are `settled`.

A matched pair is a verified trade. The buyer and the seller are the two identity keys.

## 4. Review

A review is a parameterized replaceable event of `kind 30406`, signed by the identity key.

| Tag | Meaning |
| --- | --- |
| `["d", "bfire-review-1:<trade id>:<identity key>"]` | One review for each trade and author. |
| `["t", "bfire-review-1"]` | Lets apps find these reviews. |
| `["trade", "<trade id>"]` | The same trade as the matched receipts. |
| `["terms", "<agreement hash>"]` | The same agreement hash. |
| `["p", "<target identity key>"]` | The person being reviewed. |
| `["rating", "positive" or "negative"]` | The rating. |
| `["alt", "..."]` | Short public label. |

`content` is the review text, at most 280 characters. The event MUST NOT carry any other tag.

A review counts only when the author and the target share a verified trade with that trade id and agreement hash. The author MUST NOT review their own key.

## 5. Replaceable events

If a relay returns several events with the same kind, author and `d` tag, the app keeps the one with the latest `created_at`. If the times are equal, it keeps the larger event id.

## 6. Privacy

A receipt or a review is public. It MUST NOT contain:

- chat text
- a street address, map pin, what3words address or tracking text
- a photo
- a trade key, a contract key or a payout address
- a phone number, an email address or a Lightning Address

The trade id and the agreement hash are hashes. They do not contain those values.

## 7. What this extension does not do

This extension does not set a deposit, a bond ratio or a badge. Those are app choices. It does not publish a receipt on its own. It does not change a trade state or a contract.
