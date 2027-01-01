# BFire Protocol v0.3

**Status:** Draft 8, 2027-01-01. Beta software. The protocol can change, and it can lose funds. Trade only amounts that you can afford to lose.
**Replaces:** protocol version 0.2 (see [Appendix A](#appendix-a-migration-from-v02))
**License:** MIT

BFire is a protocol for trade between two people. It defines how a buyer and a seller find each other, agree on terms, lock value in a contract, and settle.

The core is small. It has one public listing format, six private messages, and one interface for contracts. Each contract is a separate document called a **contract profile**. New escrow designs and new payment technology arrive as new profiles, and the core stays the same.

The words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY have the meanings in RFC 2119.

## 1. Design rules

1. **The contract holds the truth about money.** Messages coordinate the trade. Only the contract shows if value is locked or paid.
2. **Both parties commit to the same terms.** One hash identifies the full agreement. The contract uses that hash.
3. **A user approves each change.** An app signs only a payout or a change of terms that its user approved (section 7).
4. **The core knows no contract.** It carries contract data without interpretation. The profile gives the data its meaning.
5. **Listings and offers expire.** Relays are not an archive, and the market cleans itself.
6. **Optional features stay optional.** Chat, delivery details, reputation and Lightning payments are extensions (section 9).

### 1.1 Outside the core

These items are outside the core: price discovery, search ranking, identity checks, wallet design, deposit policy, dispute judgment, and the user interface.

## 2. Terms

| Term | Meaning |
| --- | --- |
| Seller | The author of a listing. |
| Buyer | The person who sends an offer. |
| Identity key | The Nostr key that signs a listing. |
| Trade key | A Nostr key that signs and receives the messages of a trade. |
| Agreement | The full terms that both parties accept (section 5). |
| Contract profile | A versioned document that defines one contract type (section 8). |
| Allocation | The amounts that a settlement pays: `{"buyer": n, "seller": n}`. |
| Amendment | A change to the terms of a locked trade that both parties sign (section 6.5). The trade stays open. |
| Release | The allocation for a completed trade. The profile defines it. |
| Refund | The allocation for a canceled trade. The profile defines it. |

## 3. Data rules

- All amounts are integers in the unit that the contract profile declares. All times are Unix seconds.
- Each integer MUST be in the range 0 to 2^53 - 1. JSON numbers with a fraction or an exponent are invalid in protocol data.
- Keys and hashes are lowercase hex. A key is a 32-byte x-only public key.
- `hash(x)` is SHA-256 of the UTF-8 bytes of `x` in the JSON Canonicalization Scheme (RFC 8785).

Integers remove rounding differences between apps. For this reason, deposits are amounts and not ratios.

## 4. Listings

A listing is a NIP-99 event of `kind 30402`, signed by the seller's identity key. The normal NIP-99 tags apply. BFire adds these tags:

| Tag | Required | Meaning |
| --- | --- | --- |
| `["bf", "0.3", "<trade key>"]` | Yes | Protocol version, and the key that receives offers. |
| `["contract", "<profile id>", "<params>"]` | Yes, 1 or more | A contract that the seller accepts. `<params>` is a JSON object that the profile defines. The seller's first choice comes first. |
| `["relays", "<url>", ...]` | Yes | 1 to 3 relays where the seller reads offers. |
| `["t", "bfire"]` | Yes | Lets apps find BFire listings. |
| `["expiration", "<time>"]` | Yes | NIP-40 time when the listing expires. |
| `["ext", "<extension id>", ...]` | No | Extensions that the seller requires. |

```json
{
  "kind": 30402,
  "pubkey": "<seller identity key>",
  "created_at": 1798990000,
  "tags": [
    ["d", "bitaxe-601"],
    ["title", "Bitaxe Gamma 601"],
    ["price", "100000", "sat"],
    ["status", "active"],
    ["expiration", "1800000000"],
    ["t", "bfire"],
    ["bf", "0.3", "<seller trade key>"],
    ["relays", "wss://relay.example.com"],
    ["contract", "bond-escrow-arkade/1", "{\"network\":\"bitcoin\", ...}"]
  ],
  "content": "Lightly used. Includes the power supply."
}
```

Rules:

- A listing is an invitation to make an offer. It commits no funds and reserves no item.
- **Each listing expires.** After `expiration`, an app MUST NOT show the listing as available or send an offer for it, even if a relay still returns it. A listing without a valid `expiration` tag is not a BFire v0.3 listing.
- `expiration` SHOULD be at most 30 days after `created_at`. To keep an item on the market, the seller publishes the listing again with a new `expiration`.
- When a trade locks, the seller's app SHOULD publish the listing again with `status` set to `sold`.
- The `price` tag is the asking price. It MAY use a different unit from the contract, such as USD. The agreement sets the price that applies.
- An app MUST accept offers only through a profile that it supports. It SHOULD still show a listing when it supports none of the profiles.
- A seller SHOULD use a new trade key for each listing. The key then links only to that listing.
- A public listing MUST NOT contain a street address or a contact detail that the seller did not choose to publish.

## 5. Agreement

The agreement is one JSON object. The offer proposes it and the accept message completes it.

```json
{
  "bf": "0.3",
  "offer": "<id of the offer message>",
  "listing": {"id": "<listing event id>", "address": "30402:<identity key>:<d>"},
  "price": 100000,
  "contract": "bond-escrow-arkade/1",
  "params": {},
  "buyer":  {"key": "<buyer trade key>",  "contract": {}},
  "seller": {"key": "<seller trade key>", "contract": {}},
  "ext": {}
}
```

| Field | Set by | Meaning |
| --- | --- | --- |
| `offer` | Seller | Links the agreement to one offer. |
| `listing` | Buyer | The exact listing version that the buyer saw. |
| `price` | Buyer | The full price, in the unit of the contract. It includes delivery pay. |
| `contract`, `params` | Buyer | The profile and its terms. |
| `buyer.contract`, `seller.contract` | Each party | The data that the profile needs from that party. |
| `ext` | Buyer | Terms of the extensions that this trade needs, by extension id. |
| `prior` | Amendment | The hash of the agreement that an amendment replaced (section 6.5). The first agreement omits it. |

Rules:

- The **agreement hash** is `hash(agreement)`. It identifies the terms.
- A party MUST reject an agreement that contains an unknown field, an unknown contract, or an unknown extension in `ext`.
- A party MUST also reject `ext` terms that fail the checks of a supported extension.
- `buyer.key` and `seller.key` MUST differ.
- After acceptance, the terms change only through an amendment that both parties sign (section 6.5).

## 6. Messages

### 6.1 Transport

Each message is an unsigned event (a rumor) of `kind 3402`. It travels in a NIP-59 seal and gift wrap, with NIP-44 encryption.

- The sender's trade key signs the seal.
- The rumor has one `p` tag: the recipient's trade key.
- The seller reads at the relays in the listing. The buyer reads at the relays in the offer.
- The serialized rumor MUST be at most 40,960 bytes. This keeps both encryption layers in the 65,535-byte limit of older NIP-44 libraries.

The rumor `content` is a JSON object:

```json
{"bf": "0.3", "type": "propose", "trade": "<offer id>", "re": "<message id>", "body": {}}
```

| Field | Meaning |
| --- | --- |
| `bf` | Protocol version. Ignore a message with an unknown version. |
| `type` | A core type from section 6.3, or `<extension id>/<name>`. |
| `trade` | The rumor id of the offer. This is the trade id. The offer omits it. |
| `re` | The rumor id of the message that this one answers. The offer omits it. |
| `body` | The content of the message. |

### 6.2 Checks and delivery

For each message, the receiver MUST:

1. Verify the seal signature. Verify that the seal author and the rumor author are the same key.
2. Calculate the rumor id again and compare it.
3. Verify that the author is the correct party for this trade and this message type.
4. Process each rumor id one time only.
5. Hold a message until it has the message named in `re`.

Relays can lose, delay and reorder messages. `re` gives the order, so messages need no counters. A sender that sees no progress SHOULD send the **same rumor** again in a new gift wrap. A receiver that sees a repeated message SHOULD send its latest answer again. This replaces acknowledgements. A relay can delete a message before the recipient reads it, so an app SHOULD repeat unanswered messages at least one time each day while the trade is open.

A message that fails a check MUST NOT change the state of the trade. Unknown message types MUST be ignored.

### 6.3 Core messages

| Type | From | `re` | Body |
| --- | --- | --- | --- |
| `offer` | Buyer | none | `listing`, `price`, `contract`, `params`, `buyer`, `ext`, `expires`, `relays` |
| `accept` | Seller | `offer` | `agreement` |
| `lock` | Either | `accept` | `contract` |
| `propose` | Either | `accept`, or the last completed amendment | `allocation` or `amend`, `contract` (optional), `note` (optional) |
| `approve` | The other party | `propose` | `contract` |
| `reject` | Either | `offer` or `propose` | `reason` (optional) |

`contract` in `lock`, `propose` and `approve` is data that the profile defines.

**offer.** The buyer proposes terms. The terms MAY differ from the listing, and the seller's app MUST show each difference. `expires` is the last time that the seller can accept. It MUST NOT be later than the `expiration` of the listing, and the seller's app ignores an offer that breaks this rule. An offer commits no funds. Anyone can send one, so an app SHOULD limit the offers that it keeps, and replace the oldest unanswered offer when the limit is full. The buyer's app repeats its offer.

**accept.** The seller returns the full agreement. The buyer MUST verify that it repeats every term from the offer and adds only `bf`, `offer` and `seller`. `seller.key` MUST be the trade key in the listing. The seller MUST send only one accept for each offer. An app that sees two different agreements for one offer MUST NOT sign a lock. If the accept arrives after `expires`, the buyer's app MUST ask the buyer again before it continues.

**lock.** The parties exchange the data that the contract needs to lock funds. The profile defines the steps and their order.

**propose.** A party proposes one action on the locked funds. The body MUST contain exactly one of these fields:

- `allocation`: **settle.** Pay out all the funds and end the trade. A release, a refund and a split differ only in the allocation.
- `amend`: **change the terms.** The trade continues. The funds stay locked, except for an early payout that the amendment states (section 6.5).

The proposer MAY include its signature in `contract`. The profile can require other data there, such as signatures for the new contract instance of an amendment. Several proposals MAY be open at the same time. The locked funds can move one time only, so at most one of them completes.

**approve.** The other party agrees and sends its signature. The party that then holds all signatures completes the settlement or the amendment.

**reject.** A party declines a message from the other party, or withdraws its own message. A rejected offer ends the trade if the funds are not locked. A rejected proposal changes nothing else.

> A signature stays valid after a `reject`. A party that sent a signature MUST treat that settlement or amendment as possible until the locked funds move.

### 6.4 Trade states

| State | Starts when |
| --- | --- |
| Offered | The offer is valid. |
| Accepted | The accept is valid. |
| Locked | The **contract** shows that all funds are locked. |
| Settled | The **contract** shows a settlement. |
| Expired | The **contract** shows its deadline outcome. |
| Ended | The contract holds no funds, and a party rejected the offer or the offer lapsed (section 6.6). |

```
Offered --> Accepted --> Locked --> Settled
   |            |           |
   +--> Ended <-+           +-----> Expired
```

An amendment keeps the trade in the Locked state.

If the contract holds terms that an app has no message for, the app MUST NOT sign until it receives that message.

If a message and the contract disagree, the contract wins. For example, a trade becomes Locked if the funds lock after a party sent `reject`.

A seller SHOULD hand over the item only in the Locked state. A buyer SHOULD send a street address only in the Locked state.

### 6.5 Amendments

After the lock, the parties can change the terms by mutual agreement. Two common reasons are a shipping cost that was too low and a package that is late. **Approval of an amendment does not settle the trade.**

1. Either party sends `propose` with `amend`. It contains only the new values, for example:

```json
{"amend": {"price": 105000, "params": {"buyerDeposit": 45000}}}
```

A profile MAY allow an optional `topUp` field. That field is the sats that the buyer adds. An app that does not know `topUp` MUST reject the amendment, because `amend` is a closed set of the fields that the app supports.

2. The other party sends `approve` with its signature.
3. The proposer completes the amendment. The contract moves the locked funds to a new contract instance with the new terms.

The **amended agreement** is a copy of the current agreement with the values in `amend` replaced. It also has the field `prior`, the hash of the agreement that it replaces. Each amended agreement then has a new hash, even if the values return to an earlier set. An amendment MUST change at least one value. The trade id stays the same.

An amendment can change `price` and the params that the profile allows. It can do one or more of these things:

| Purpose | Effect |
| --- | --- |
| Adjust the payout | A later release pays the new amounts. Nobody gets funds now. |
| Extend the deadline | The parties get more time. Nobody gets funds now. |
| Make an early payout | The seller gets a stated part of the price now, for example to buy shipping. The remainder stays locked. |
| Add funds | If the profile allows it, the buyer adds `topUp` sats. The locked total rises by that amount. |

Rules:

- **An early payout happens only if the amendment states one.** Its amount is separate from the payout adjustment. The parties can agree to a higher shipping cost with a full, partial or zero early payout of that cost.
- Each party MUST calculate the amended agreement itself, and verify the new contract instance before it signs.
- **The current terms apply until the contract shows the new instance.** An approval alone changes nothing.
- A completed amendment closes all proposals that were open before it. A signature for the old instance has no effect on the new one. Later proposals name the completed amendment `propose` in `re`. If two proposals had the same amendment, either id is correct.
- The parties can amend a trade more than one time.

### 6.6 Expiry

| Item | Expires at | Result |
| --- | --- | --- |
| Listing | `expiration` | It leaves the market (section 4). |
| Offer | `expires` | It lapses, and the trade is Ended. |
| Accepted trade with no locked funds | The last lock time in the profile | It lapses, and the trade is Ended. |
| Locked trade | `params.deadline` | The deadline outcome of the contract applies. |

Expiry needs no message. Each app applies it from the clock and the contract. Before an app marks a trade as Ended, it MUST make each lock signature that it sent unusable, as the profile describes.

Relays can delete an event at any time. From the accept until the trade is complete, an app MUST keep its own copy of the listing, the messages, the agreement, the contract keys and all signed data. Each gift wrap SHOULD have a NIP-40 `expiration` tag, at least 14 days after the deadline plus a random time of 0 to 7 days. The random time hides the deadline from relays.

## 7. User consent

These rules protect funds. Every app MUST follow them.

1. **Before the first lock signature,** show the user:
   - the amount that the user locks
   - the release and refund allocations
   - the deadline and what happens to the funds at the deadline
   - each third party that the contract depends on
2. **Before the user approves a settlement,** show both amounts and state that the settlement ends the trade.
3. **Before the user approves an amendment,** show each changed term, the new release amounts, and the amount of any early payout. State that the trade continues. For a top-up, also show the amount added, the new price, the new locked total, and the fee and change.
4. **Sign only a proposal that the user approved.** An app MAY sign without a new approval in these cases only:
   - The user made exactly this proposal, and has not withdrawn it.
   - It is a settlement, the user is the seller, and the seller amount is at least the release amount.
   - It is a settlement, the user is the buyer, and the buyer amount is at least the refund amount.
   - It is an amendment that changes only the deadline, and the user approved a limit in advance that covers it.

   An app MUST NOT sign an amendment without a new check of the clock and of the expiry of the funds, also in these cases.
   An app MUST NOT sign an amendment that carries `topUp` without a new approval.
5. **Verify before each signature.** Build the expected transaction from the agreement and the proposal. Sign only if the received transaction matches.

## 8. Contract profiles

### 8.1 Profile ids

A profile id is `<name>/<revision>`, for example `bond-escrow-arkade/1`. The revision is a whole number that starts at 1. It says which document applies, and not that the profile is stable.

- Names without a domain are listed in the `contracts/` directory of the BFire repository.
- Any person can publish a profile without a listing. The name then starts with a domain that the author controls, for example `example.com:swap/1`.
- A profile that is in use MUST NOT change its meaning. A change to a script, a field or an allocation rule needs a new version number.

### 8.2 Required content

A profile MUST define:

1. **Unit.** The unit and the networks.
2. **Listing params.** The JSON object in the `contract` tag.
3. **Agreement params and party data.** The fields, and the limits for each field.
4. **Construction.** The exact steps from an agreement to a contract instance. Two apps with the same agreement MUST get the same result.
5. **Lock.** The steps, the checks before each signature, the last lock time, how a party makes its lock signature unusable, and how each party gets its funds back if the lock does not complete.
6. **Status.** How an app reads the state from the contract: not locked, locked, settled (with the allocation) or expired.
7. **Allocations.** The release and refund amounts, the valid range, and the settlement steps.
8. **Deadline.** What happens to the funds if the parties do not settle. The time is in `params.deadline`.
9. **Amendments.** The params that can change, the limits, and the steps. A profile can state that it supports none.
10. **Trust.** Each third party in the contract, what that party can do alone, and what happens if it stops.
11. **Worst case.** The most that an honest buyer and an honest seller can lose.
12. **Test vectors.** At least one agreement with its hash and its contract instance.

### 8.3 Required properties

Each profile MUST have these properties:

- **Same terms.** The contract instance depends on the agreement hash.
- **No partial lock.** The funds of one party alone do not enter the contract, or the profile gives that party a way to recover them alone.
- **No single-party payout.** Before the deadline, neither trader can move the locked funds alone.
- **Known deadline outcome.** The outcome at the deadline is fixed when the funds lock. Only both traders together can change it. Each trader can enforce it alone.
- **No trader benefits from the deadline.** The profile fixes who gets the funds at the deadline, or gives a rule that keeps a trader from choosing it.
- **No third party alone.** No third party can move the locked funds alone, at any time.

A new technology needs only a new profile. Examples are a different Bitcoin layer, a different signature scheme, or different deposit rules. The listing format and the six messages stay the same.

## 9. Extensions

An extension adds features around the trade. Its id has the same form as a profile id.

- An extension MAY define tags, public events, `ext` terms, and messages with the type `<extension id>/<name>`.
- An extension MUST NOT change the meaning of a core message, a trade state or a contract.
- If a trade needs an extension, its terms go in `ext` in the agreement. Both apps must then support it. All other extensions are optional, and an app can ignore them.

These extensions come from features of the current app. Each one needs its own short document.

| Extension | Purpose |
| --- | --- |
| [`chat/1`](chat-1.md) | Text messages in a trade. |
| [`delivery/1`](delivery-1.md) | Method, coarse zone before the lock, address after the lock, tracking and photos. |
| [`reputation/1`](reputation-1.md) | Matched receipts and reviews, linked to identity keys. |
| [`reoffer/1`](reoffer-1.md) | Optional handshake before a refund that is followed by a new offer at a new price. |
| `lightning/1` | Fund by invoice and withdraw to a Lightning Address. |

## 10. Security and privacy

- **Pressure during a trade.** After the lock, one party can refuse to continue unless the other accepts a worse split. A deposit makes this costly, but does not prevent it.
- **Loss without a judge.** An honest trader can lose funds if the other party prefers a loss for both. Apps SHOULD show this risk before the lock.
- **Metadata.** Relays see that a gift wrap goes to a trade key, and when. A seller's trade key is public in the listing. New trade keys and separate relays reduce this link.
- **Listing changes.** A seller can replace a listing at any time. The agreement names one event id, so a later change has no effect on an open trade. The buyer's app keeps a copy of the listing (section 6.6).
- **Key loss.** Contract keys control funds. An app MUST save the contract keys, the agreement and all signed data before it sends a lock signature. An app MAY also keep encrypted copies of its own messages and trade state, sealed to a key from the same seed, so that a restore knows what the lost device knew. The other party does not need this. A restore MUST NOT sign or lock from that knowledge alone.
- **Untrusted input.** Listings, offers and contract data come from strangers. Apps MUST check each field against the limits in the profile.

## 11. Conformance

An app conforms to BFire v0.3 if it follows sections 3 to 8 and supports at least one contract profile. An app that only shows listings conforms if it follows sections 3 and 4.

## 12. Open questions

1. **Arbiters.** v0.3 defines no arbiter and takes no position on profiles that include one. A decision is necessary before such a profile enters the repository.
2. **Late deadlines and new funds.** In `bond-escrow-arkade/1`, the expiry of the Arkade coins limits a later deadline. A buyer top-up can add funds when both apps support it. A trade that needs more time still needs a coin renewal that both traders sign. No v0.3 profile defines that renewal yet.
3. **Buyer-first listings.** v0.3 listings come from sellers. "Wanted" listings need a role field.
4. **Several items or units.** One trade covers one agreement. Quantity needs an extension.
5. **Event kind.** `kind 3402` is not in the public registry of Nostr kinds. Register it before release.

## Appendix A. Migration from v0.2

### A.1 Messages

v0.2 has 19 message types and a separate settlement message. v0.3 has six.

| v0.2 | v0.3 |
| --- | --- |
| `trade.offer` | `offer` |
| `trade.accept` | `accept` |
| `trade.decline`, `trade.withdraw` | `reject` |
| `trade.fund_psbt` | `lock` |
| `trade.fund_finalize`, `trade.forfeit` | None. The app reads the contract. |
| `trade.release`, `trade.cancel_request`, `trade.split_propose` | `propose` with `allocation` |
| `trade.split_propose` with `amendRelease` | `propose` with `amend` |
| `trade.cancel_approve`, `trade.split_accept` | `approve` |
| `trade.cancel_decline`, `trade.split_decline` | `reject` |
| `ark.settle` | `contract` data in `propose` and `approve` |
| `trade.ack`, `trade.resync` | None. Send the same rumor again. |
| `trade.chat` | `chat/1` |
| `trade.delivery_info`, `trade.fulfill` | `delivery/1` |

### A.2 Problems that v0.3 corrects

| v0.2 | v0.3 |
| --- | --- |
| Receipts use `kind 30403`. NIP-99 assigns that kind to draft listings. | `reputation/1` must use a different kind. |
| Trade data is JSON in `kind 14`. NIP-17 requires plain text there. | Trade messages use `kind 3402`. |
| One `bond_ratio` applies to both parties and needs rounding. | Two integer deposits, set in the profile. |
| The terms hash sorts keys with a function that depends on the language settings of the device. | RFC 8785. |
| The terms hash in messages omits the buyer and the payout addresses. | The agreement hash covers all terms and both parties. |
| The code can build an escrow with a later deadline, but no trade message proposes one. | `propose` with `amend`. |
| A payout adjustment for shipping is a special flag on a split proposal. The contract does not record it. | `propose` with `amend`. The new contract instance commits to the new terms. |
| Listings do not name the relays for trade messages. | The `relays` tag and field. |

### A.3 Steps

1. Release an app that reads v0.2 and v0.3, and writes v0.2.
2. Publish listings with both sets of tags. An app that supports v0.3 uses the `bf` tag. An older app uses the old tags.
3. Send v0.3 offers to listings that have the `bf` tag.
4. Stop new v0.2 offers after a published date.
5. Keep the v0.2 code until each open v0.2 trade is finished. An open trade MUST finish under the version that started it.

## Appendix B. Test vectors

These values use fixed test keys. Never use them with real funds.

**Offer rumor**

- `kind`: 3402
- `pubkey`: `2c0b7cf95324a07d05398b240174dc0c2be444d96b159aa6c7f7b1e668680991`
- `created_at`: 1799000000
- `tags`: `[["p","9ac20335eb38768d2052be1dbbc3c8f6178407458e51e6b4ad22f1d91758895b"]]`
- `content`:

```
{"bf":"0.3","type":"offer","body":{"listing":{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","address":"30402:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:bitaxe-601"},"price":100000,"contract":"bond-escrow-arkade/1","params":{"network":"mutinynet","operator":"https://mutinynet.arkade.sh","operatorKey":"301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a","exitDelay":2048,"buyerDeposit":50000,"sellerDeposit":100000,"deadline":1800000000,"advance":0,"fallback":"tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84xdxpw4k03qml3p32fca0yygnwkz662dx8gendqdwmxy5j8qx38fzlwvls"},"buyer":{"key":"2c0b7cf95324a07d05398b240174dc0c2be444d96b159aa6c7f7b1e668680991","contract":{"key":"4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa","payout":"tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85adwrp4gdmqf308zds68al0dllv3e9p3styaf7rwk95tf6yzmrh3c70xe8"}},"ext":{},"expires":1799100000,"relays":["wss://relay.example.com"]}}
```

- Rumor id and trade id: `ba4211b49cc8e1e7cdb90dbac8bcb5a57e973693a60046e033ffd7ffe89bf504`

**Agreement in canonical form**

```
{"bf":"0.3","buyer":{"contract":{"key":"4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa","payout":"tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85adwrp4gdmqf308zds68al0dllv3e9p3styaf7rwk95tf6yzmrh3c70xe8"},"key":"2c0b7cf95324a07d05398b240174dc0c2be444d96b159aa6c7f7b1e668680991"},"contract":"bond-escrow-arkade/1","ext":{},"listing":{"address":"30402:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:bitaxe-601","id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"offer":"ba4211b49cc8e1e7cdb90dbac8bcb5a57e973693a60046e033ffd7ffe89bf504","params":{"advance":0,"buyerDeposit":50000,"deadline":1800000000,"exitDelay":2048,"fallback":"tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84xdxpw4k03qml3p32fca0yygnwkz662dx8gendqdwmxy5j8qx38fzlwvls","network":"mutinynet","operator":"https://mutinynet.arkade.sh","operatorKey":"301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a","sellerDeposit":100000},"price":100000,"seller":{"contract":{"key":"466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27","payout":"tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf85nhlekza8yxakynjdsjlj4q80mke4unwgmr6j7fxmu8lavwaujmsqpf0ms"},"key":"9ac20335eb38768d2052be1dbbc3c8f6178407458e51e6b4ad22f1d91758895b"}}
```

- Agreement hash: `ae13cf05aa67760a1d604bedb672cc9e397511bd8190a57e37216d274c6705f6`

**Amendment**

The parties agree to 5000 sats more for shipping, pay that amount to the seller now, and add 7 days:

```
{"amend":{"price":105000,"params":{"buyerDeposit":45000,"advance":5000,"deadline":1800604800}}}
```

- Amended agreement hash: `fb8917be41d9137f1f8542c3ac1fa3a693894e50094dde2e4d95e53931970ed2`

The profile [bond-escrow-arkade/1](bond-escrow-arkade-1.md) continues with these agreements.
