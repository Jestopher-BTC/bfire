# Extension: chat/1

**Status:** Draft 1, 2026-12-30. Beta software.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

Chat carries short text between the two traders. It does not change the trade state, the terms or the contract. An app that does not support `chat/1` ignores these messages.

## 1. When chat is allowed

- Chat starts after a valid offer. It can continue while the trade is offered, accepted, locked, settled, expired or ended.
- Only the buyer trade key and the seller trade key of that trade can send or receive a chat message.
- A listing MAY require chat with the tag `["ext", "chat/1"]`. The agreement then carries `"chat/1": {}` in `ext`. Chat needs no other terms.
- An offer, an accept and an amendment MUST reject `chat/1` terms that are not an empty object.

## 2. Message

The type is `chat/1/text`. The rumor uses the same transport as a core message: `kind 3402`, NIP-59 seal and gift wrap, NIP-44 encryption.

`re` MUST be the trade id. A lost chat message then does not hold later chat.

```json
{"bf": "0.3", "type": "chat/1/text", "trade": "<offer id>", "re": "<offer id>", "body": {"text": "Can you ship on Monday?"}}
```

| Field | Meaning | Limit |
| --- | --- | --- |
| `text` | The message. | 1 to 2,000 characters after trim. No control characters other than tab and newline. |

Rules:

- The body MUST contain only `text`.
- The serialized rumor MUST stay within 40,960 bytes.
- The receiver MUST process each rumor id one time only. A repeat of the same rumor is the same message.
- The receiver MUST ignore a chat message from a key that is not a party to the trade, or that names the wrong recipient.
- Chat messages MUST NOT change the result of `readTrade`.

## 3. Order

The two devices sort chat by `created_at`, then by rumor id. Arrival order does not matter. Relays can delay a message; a later message can appear first and then move when the earlier one arrives.

## 4. Privacy

- Chat text stays inside the gift wrap. Relays see the recipient trade key and a blurred time. They do not see the text.
- A public listing, receipt or review MUST NOT contain chat text.
- An app MUST NOT copy chat text into a public event.

## 5. What this extension does not do

Chat is not a settlement, a delivery update or a receipt. The buyer marks arrival with `delivery/1`, not with a chat flag.
