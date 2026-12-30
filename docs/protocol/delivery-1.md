# Extension: delivery/1

**Status:** Draft 1, 2026-12-30. Beta software.
**For:** [BFire Protocol v0.3](bfire-protocol-v0.3.md)

Delivery carries the method, a coarse zone before the lock, and the street address, tracking and photos after the lock. It does not change the trade state, the terms or the contract. The price in the agreement already includes any delivery pay.

## 1. Listing tags

A listing MAY carry these tags. They are coarse. A public listing MUST NOT contain a street address, a map pin, a what3words address, a phone number or a contact detail that the seller did not choose to publish.

| Tag | Meaning |
| --- | --- |
| `["fulfillment", "<method>"]` | `meetup`, `pickup`, `ship` or `digital`. |
| `["region", "<region>"]` | `worldwide`, `us`, `eu` or `custom`. |
| `["custom_region", "<text>"]` | Used when the region is `custom`. At most 120 characters. |
| `["radius", "<km>"]` | Meetup radius in whole kilometres. |
| `["g", "<geohash>"]` | Coarse location. At most 6 characters. |

A listing MAY require this extension with `["ext", "delivery/1"]`.

## 2. Agreement terms

If the trade uses this extension, `ext` contains:

```json
{"delivery/1": {"method": "ship", "zone": "CA, US"}}
```

| Field | Meaning | Limit |
| --- | --- | --- |
| `method` | How the item changes hands. | `meetup`, `pickup`, `ship` or `digital` |
| `zone` | Coarse destination, such as a region or a postal prefix. | Optional. At most 120 characters. No street address. |

`zone` is allowed only when `method` is `ship`. The street address does not belong in the agreement. An offer, an accept and an amendment MUST reject `delivery/1` terms with an unknown field, a bad method, or a zone that is not valid.

## 3. Messages

Each message uses the trade transport. `re` MUST be the trade id.

### 3.1 `delivery/1/details`

The buyer sends the address or the meetup place. The trade MUST be Locked, Settled or Expired. An app MUST ignore details that arrive before the lock.

Only the buyer can send this message.

```json
{"method": "ship", "details": "14 Market Street, ring twice", "pin": {"lat": "37.774900", "lon": "-122.419400"}, "words": "filled.count.soap"}
```

| Field | Meaning | Limit |
| --- | --- | --- |
| `method` | `ship` or `meetup`. Pickup and digital trades use `meetup` for a hand-off place. |
| `details` | Address or place. | 1 to 2,000 characters after trim. |
| `pin` | Optional map pin. | `lat` and `lon` are strings with at most 6 decimal places. Latitude −90 to 90. Longitude −180 to 180. Protocol JSON has no fractional numbers, so the pin is text. |
| `words` | Optional what3words address. | Three words, with or without `///`. |

The buyer MAY send details more than once. The latest valid message is the current address. Earlier messages stay in the history. Each rumor id counts one time.

### 3.2 `delivery/1/handoff`

The seller marks the item as shipped or handed off. The trade MUST be Locked, Settled or Expired. Only the seller can send this message.

```json
{"method": "ship", "details": "Left with the carrier.", "tracking": "1Z999", "photos": ["data:image/jpeg;base64,..."]}
```

| Field | Meaning | Limit |
| --- | --- | --- |
| `method` | `ship` or `meetup`. |
| `details` | Note for the buyer. | 1 to 2,000 characters after trim. |
| `tracking` | Optional tracking text. | At most 120 characters. |
| `photos` | Optional private photos. | 0 to 3 JPEG, PNG or WebP data URLs. Each photo at most 12,000 bytes. All photos together at most 24,000 bytes. The rumor still MUST stay within 40,960 bytes. |

Photos stay in the encrypted trade. They MUST NOT go to a public file host. The app SHOULD re-encode a photo before it sends it, so that location data in the file does not leave the device.

The seller MAY send handoff more than once, for example to add a tracking number. The latest valid message is current.

### 3.3 `delivery/1/arrived`

The buyer marks the item as received. Only the buyer can send this message, and only after a valid handoff. The body is `{}`.

Arrival does not settle the trade. Settlement stays a core `propose`.

## 4. Checks

For each message the receiver MUST:

1. Use the core transport checks.
2. Verify that the author is the correct party for this type.
3. Verify that `re` is the trade id.
4. Reject a body with an unknown field, a bad method, or text that is empty or too long.
5. Process each rumor id one time only.
6. Ignore a message that the trade state does not yet allow. The contract still decides the trade state.

## 5. Privacy

- Before the lock, only the method and a coarse zone can travel, and only inside the offer and the agreement.
- The street address, pin, what3words, tracking and photos travel only in gift wraps, and only after the lock.
- A public listing, receipt or review MUST NOT contain those values.

## 6. Order

Details, handoff and arrival sort by `created_at`, then by rumor id. A repeat of the same rumor is the same message. Arrival is ignored until a handoff is known.
