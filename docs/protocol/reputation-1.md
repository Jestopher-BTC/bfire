# Extension: reputation/1

**Status:** Draft 1, 2026-12-30. Beta software.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

Reputation publishes matched receipts and optional reviews. A receipt is linked to an identity key, not to a trade key. One receipt alone proves nothing. A trade counts only when both identity keys sign matching receipts.

v0.2 receipts use `kind 30403`. NIP-99 assigns that kind to draft listings. This extension MUST NOT use `kind 30403` or the v0.2 review kind `30404`.

The Gamma Markets spec uses `kind 30405` for product collections and `kind 30406` for shipping options. This extension MUST NOT use those kinds.

This draft uses `kind 30485` for a receipt and `kind 30486` for a review. On 2026-12-30 these lists were checked, and none of them assign 30485 or 30486:

- NIP-01 kind ranges and the NIPs README (`github.com/nostr-protocol/nips`)
- NIP-99, which assigns 30402 and 30403
- the Gamma Markets spec, which assigns 30405 and 30406
- `registry-of-kinds` `schema.yaml` and https://nostr-protocol.github.io/registry-of-kinds/
- the Nostr Compass kind registry and the d-central kinds reference

Register 30485 and 30486 before release. Until then they are the kinds that this draft uses.

Publishing a receipt is a choice of the user. An app MUST NOT publish a receipt unless the user asks. Receipts stay manual.

## 1. Identity keys

- A listing is signed by the seller identity key. The agreement names that key in `listing.address`.
- Trade messages use trade keys. A receipt MUST be signed by the identity key.
- A party MAY send `reputation/1/identity` so that the other party learns the identity key. The body is `{"key": "<identity key>"}`. `re` MUST be the trade id. The seller identity key MUST be the key in the listing address.
- If the trade requires this extension, `ext` contains `{"reputation/1": {"buyer": "<identity key>", "seller": "<identity key>"}}`. The seller key MUST match the listing.
- An offer, an accept and an amendment MUST reject `reputation/1` terms whose seller key is not the listing key, or whose keys are not valid.

A listing MAY carry `["reputation", "on"]` or `["reputation", "off"]`. If the tag is `off`, the parties SHOULD NOT publish receipts. A missing tag means `on`.

## 2. Receipt

A receipt is a parameterized replaceable event of `kind 30485`, signed by the identity key.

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

A review is a parameterized replaceable event of `kind 30486`, signed by the identity key.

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

The app MUST first drop every event whose signature or author is not valid. Then, if a relay returns several valid events with the same kind, author and `d` tag, the app keeps the one with the latest `created_at`. If the times are equal, it keeps the larger event id. A newer event with a false signature MUST NOT hide a real receipt or review.

## 6. Privacy

A receipt or a review is public. The writer MUST NOT put these values in it:

- chat text
- a street address, map pin, what3words address or tracking text
- a photo
- a trade key, a contract key or a payout address
- a phone number, an email address or a Lightning Address

The trade id and the agreement hash are hashes. They do not contain those values.

When the user writes a receipt or a review, the app SHOULD warn if the text looks like a street address. A reader MUST NOT reject a receipt or a review only because a listing name matches that pattern. A name such as `10 speed road bike` is valid.

## 7. What this extension does not do

This extension does not set a deposit, a bond ratio or a badge. Those are app choices. It does not publish a receipt on its own. It does not change a trade state or a contract.
