import { flakeWindowAdjective, flakeWindowPhrase } from '../protocol/constants'
import type { DocPageContent } from './types'

export const DOC_PAGES_CONTENT: DocPageContent[] = [
  {
    slug: '',
    kicker: 'Bondfire protocol · v0.2',
    title: 'Overview & Getting Started',
    lede: [
      {
        type: 'p',
        text: '₿Fire is a peer-to-peer market for physical goods and Bitcoin. You pay and get paid with a Lightning Address. Discovery and chat ride on Nostr. Settlement uses an Arkade 2-of-2 mutually assured destruction (MAD) escrow. There is no company server holding the money, and there is no arbiter who can pick a winner.',
      },
    ],
    sections: [
      {
        id: 'zero-server',
        heading: 'Zero-server, zero-arbiter',
        glossary: ['bond', 'forfeit'],
        blocks: [
          {
            type: 'p',
            text: 'Listings are public Nostr events (`kind 30402`). Trade updates travel as private NIP-17 gift wraps. Both people lock a refundable deposit before the item moves. If the trade finishes cleanly, both deposits come back. If both people agree to stop, everyone is refunded. If the trade stalls and nobody agrees on a fix, the locked sats go to a neutral forfeit destination so neither side can profit by walking away.',
          },
          {
            type: 'ol',
            items: [
              'Save your recovery key, then save a Lightning Address on Wallet that can receive payouts.',
              'Browse the Market, or tap Sell to post an item.',
              'Buyer and seller each lock a refundable deposit.',
              'Arrange meetup or shipping in the private trade chat.',
              'The buyer confirms. Settled funds land in each embedded wallet. Withdraw to your Lightning Address right away.',
            ],
          },
        ],
      },
      {
        id: 'practice-live',
        heading: 'Practice mode and Live mode',
        blocks: [
          {
            type: 'p',
            text: 'Practice mode is the default. Lightning payments and Arkade settlement are simulated, so you can walk a trade with no real sats. Listings still publish to real Nostr relays. Live mode opens a real Arkade wallet on the configured network. Tap the mode label at the top of any page to switch. Before a Live trade, read [Live mainnet trades](/docs/live) for timing, withdraw-now, and Lightning Address payout notes.',
          },
          {
            type: 'p',
            muted: true,
            text: 'Default network is Bitcoin mainnet. Developers can set `VITE_ARKADE_NETWORK=mutinynet`. Mutinynet sats are not Bitcoin mainnet.',
          },
        ],
      },
      {
        id: 'start',
        heading: 'Start in a few minutes',
        glossary: ['cashtag'],
        blocks: [
          {
            type: 'ol',
            items: [
              'Open [Welcome](/welcome) and create a local account, or connect a NIP-07 or NIP-46 signer. Save the recovery key, and the optional passphrase if you set one, before you fund live sats.',
              'Save a Lightning Address on [Wallet](/wallet). Cash App users can use `cashtag@cash.app`. Strike users can use `you@strike.me`. See [Live mainnet trades](/docs/live).',
              'Try the 60-second demo from [About](/about), or replay the [tutorial](/tutorial).',
              'Browse the [Market](/listings), or [sell an item](/sell). After a Live trade finishes, withdraw from Wallet right away.',
            ],
          },
        ],
      },
      {
        id: 'guides',
        heading: 'Guides',
        blocks: [{ type: 'guides' }],
      },
      {
        id: 'glossary',
        heading: 'Glossary',
        glossary: [
          'Lightning Address',
          'cashtag',
          'BOLT11',
          'bond',
          'partial refund',
          'forfeit',
          'OpenSats',
          'Blossom',
          'what3words',
          'NIP-99',
          'MAD escrow',
          'MCP',
          'flake window',
        ],
        blocks: [
          {
            type: 'p',
            text: 'Search uses these terms so a query such as `cashtag`, `what3words`, `NIP-99`, `OpenSats`, `Blossom`, `partial refund`, or `MCP` lands on the matching guide section.',
          },
          {
            type: 'ul',
            items: [
              '**Lightning Address (`lud16`):** an email-shaped payout name such as `cashtag@cash.app` or `you@strike.me`.',
              '**BOLT11:** a Lightning invoice. Mainnet invoices start with `lnbc`.',
              '**Bond:** a refundable deposit both sides lock before the item moves.',
              '**Partial refund:** a two-way discount settle that needs both signatures.',
              '**Forfeit / trail fund:** the neutral timeout destination. Mainnet default is the ₿Fire Protocol Maintainers at `bfire@ambosspay.com`, pinned to `ark1…flame` in Live mode. OpenSats and Brink wait for their own Live `ark1` pins.',
              '**Blossom:** photo hosting for listing images.',
              '**what3words:** an optional private meetup pin.',
              '**NIP-99:** Nostr classified listings, `kind 30402`.',
              '**MAD escrow:** the Arkade 2-of-2 lockbox.',
              '**MCP:** a candidate agent tool server for the trade lifecycle.',
            ],
          },
        ],
      },
    ],
  },
  {
    slug: 'live',
    kicker: 'Live mode',
    title: 'Live Mainnet Trades: What to Expect',
    lede: [
      {
        type: 'p',
        text: 'This page is the plain-English guide for a real trade on [https://bfire.org](https://bfire.org) in Live mode. Practice mode still simulates payments. Save your recovery key, and the optional vault passphrase if you set one, before you fund live sats. After a trade finishes, withdraw settled funds to your Lightning Address right away.',
      },
    ],
    sections: [
      {
        id: 'how-a-trade-works',
        heading: 'How a trade works',
        glossary: ['MAD escrow', 'bond', 'flake window'],
        blocks: [
          {
            type: 'p',
            text: 'Goods listings use a 3× MAD bond. The minimum listing price is **1,000 sats**. The buyer locks **2×** the item price (price + deposit). The seller locks **1×** the item price (deposit). Example: a 1,000 sat listing locks 2,000 sats from the buyer and 1,000 sats from the seller, 3,000 sats total.',
          },
          {
            type: 'p',
            text: `After the seller accepts, both people have a **${flakeWindowAdjective()} lock window**. Each side pays a Lightning invoice, or uses sats already in the embedded wallet, then the 2-of-2 escrow locks.`,
          },
          {
            type: 'p',
            text: 'Realistic timing once both parties act:',
          },
          {
            type: 'ol',
            items: [
              'Funding takes about **10–30 seconds** after you pay the BOLT11 invoice.',
              'Locking the 2-of-2 escrow takes about **3–10 seconds**.',
              'Cooperative **Release** takes about **3–10 seconds** while both parties are online, or once both reopen the trade.',
              'Lightning withdrawal takes about **5–15 seconds**.',
            ],
          },
          {
            type: 'p',
            text: 'If one side closes the browser mid-swap, reopen ₿Fire. Pending swaps recover automatically.',
          },
        ],
      },
      {
        id: 'withdraw-now',
        heading: 'Withdraw immediately',
        glossary: ['Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'Settled funds land in your temporary embedded Arkade wallet first. That way a failed Lightning payout never loses your sats. Withdraw those sats to your Lightning Address as soon as the trade finishes.',
          },
          {
            type: 'p',
            text: 'Arkade VTXOs have a **~30-day refresh/expiry window**, so ₿Fire is built for active trades and the short hold around a trade. Open [Wallet](/wallet), confirm the Lightning Address, and tap withdraw. Auto-withdraw can run while the app stays open. Keep the page open until your Lightning wallet shows the payment.',
          },
        ],
      },
      {
        id: 'lightning-payouts',
        heading: 'Lightning Address payouts',
        glossary: ['BOLT11', 'Lightning Address', 'cashtag'],
        blocks: [
          {
            type: 'p',
            text: 'Any Lightning wallet can **pay** the in-trade BOLT11 QR to fund a trade.',
          },
          {
            type: 'p',
            text: 'Receiving a payout through a Lightning Address uses the mainnet `beta-solver`. BFire attempts any valid Lightning Address, including `@strike.me`.',
          },
          {
            type: 'ul',
            items: [
              'Cash App (`cashtag@cash.app`), Primal, Phoenix, Zeus, Wallet of Satoshi, Ambosspay, and Strike (`you@strike.me`) can all be tried for payouts.',
              'If the solver rejects an invoice, for example with `invoice_expired`, BFire shows that solver error.',
            ],
          },
          {
            type: 'p',
            text: 'If a payout fails, the sats stay in your ₿Fire wallet. Paste a BOLT11 invoice or try another Lightning Address, then withdraw again. See [Lightning Addresses & Payouts](/docs/lightning).',
          },
        ],
      },
      {
        id: 'swap-limits',
        heading: 'Swap limits, fees, and partial fills',
        glossary: ['beta-solver'],
        blocks: [
          {
            type: 'p',
            text: 'Mainnet Lightning swaps use the pinned `beta-solver` card: **335–400,000 sats** per swap chunk, about **35 bps** solver fee, and a **330-sat** dust floor. Leftover wallet change must be 0 or at least 330 sats.',
          },
          {
            type: 'p',
            text: 'Larger lockups, or a moment of tight Lightning liquidity, use **partial-fill funding**: ₿Fire can show more than one smaller Lightning invoice until the lockup target is reached. Withdrawals use **partial-payout chunking**: ₿Fire splits a withdrawal into dust-safe chunks that stay inside the solver min/max.',
          },
        ],
      },
      {
        id: 'forfeit-recovery',
        heading: 'Forfeit beneficiary and self-custody recovery',
        glossary: ['forfeit'],
        blocks: [
          {
            type: 'p',
            text: 'If a locked trade times out and nobody agrees on a fix, the locked sats go to the listing’s forfeit destination. The verified mainnet default is **₿Fire Protocol Maintainers** (`bfire@ambosspay.com`), backed by this pinned vanity Arkade address:',
          },
          {
            type: 'p',
            text: '`ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame`',
          },
          {
            type: 'p',
            text: 'That address ends in `ark1…flame`. OpenSats and Brink will be enabled in Live mode once they publish their own pinned `ark1` addresses.',
          },
          {
            type: 'p',
            text: 'Before you fund live sats, save your recovery key offline, and save the optional vault passphrase if you set one. Power users can expand **Protocol & Sync Log** on a trade to inspect relay, txid, and swap status when troubleshooting.',
          },
        ],
      },
    ],
  },
  {
    slug: 'lightning',
    kicker: 'Payouts',
    title: 'Lightning Addresses & Payouts',
    lede: [
      {
        type: 'p',
        text: '₿Fire uses a Lightning Address (`lud16`) as the human-facing payout destination. It looks like an email address, such as `cashtag@cash.app`. The app checks the shape with `isLightningAddress` in `src/lib/lightning.ts`: a local part, an `@`, and a domain. After a Live trade finishes, withdraw settled funds to that address right away. See [Live mainnet trades](/docs/live).',
      },
    ],
    sections: [
      {
        id: 'where-you-set-it',
        heading: 'Where you set it',
        glossary: ['Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'Save the address on [Wallet](/wallet), in Settings, or while publishing a listing. Withdrawals use the saved address. The sell form asks for a Lightning Address. Any valid address can be tried, including `cashtag@cash.app` and `you@strike.me`.',
          },
        ],
      },
      {
        id: 'bolt11',
        heading: 'Lightning Addresses and BOLT11 invoices',
        glossary: ['BOLT11', 'Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'A Lightning Address is a LNURL-pay name. The wallet behind that name can mint a BOLT11 invoice when ₿Fire needs to pay you. BOLT11 invoices start with `lnbc` on mainnet (`lntb` on test networks). `src/lib/bolt11.ts` reads the invoice amount from that prefix so a swap quote can show net sats, invoice sats, and the fee.',
          },
          {
            type: 'p',
            text: 'In Practice mode, invoice payment and `lud16` auto-sweep are simulated. Live mode can swap Lightning in or out through the Arkade swap adapter. Any Lightning wallet can pay the in-trade BOLT11 QR. Settled funds land in the embedded wallet first; withdraw them to your Lightning Address right away.',
          },
        ],
      },
      {
        id: 'payouts',
        heading: 'Payouts on release, discount, and cancel',
        glossary: ['partial refund', 'bond', 'forfeit', 'flake window'],
        blocks: [
          {
            type: 'p',
            text: 'Bond math lives in `src/protocol/payoff.ts`. For a goods listing the default bond ratio is `1.0`, so the buyer locks price + deposit and the seller locks a matching deposit. If a trade times out, locked sats go to the listing forfeit destination. Mainnet default is the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`, pinned to `ark1…flame` in Live mode. OpenSats (`opensats@npub.cash`) and Brink wait for their own Live `ark1` pins. A custom Lightning Address stays available.',
          },
          {
            type: 'ul',
            items: [
              '**Happy close:** the seller receives their bond plus the item price. The buyer receives their bond back.',
              '**Partial refund (discount):** both deposits return in full. The buyer also receives the discount. The seller keeps the rest of the item price. Both people must sign.',
              '**Mutual cancel:** the buyer receives the full payment (price + buyer bond). The seller receives their bond back.',
              '**Timeout forfeit:** neither party is paid. The locked total goes to the listing’s forfeit destination.',
            ],
          },
          {
            type: 'p',
            text: `If a trade never locks, a ${flakeWindowPhrase()} flake window (\`FLAKE_SEC\`) ends the trade. Funds that never entered escrow stay in the embedded BFire wallet. Withdraw any unlocked wallet balance immediately to the saved Lightning Address from Payout. ₿Fire is built for active trades, because Arkade funds have a ~30-day refresh window.`,
          },
        ],
      },
      {
        id: 'get-lightning-address',
        heading: 'How to get a Lightning Address',
        glossary: ['cashtag', 'Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'Any Lightning wallet can pay a BOLT11 invoice to fund a trade. For receiving payouts, BFire attempts the saved Lightning Address and shows the solver error if that invoice is rejected.',
          },
          { type: 'h3', text: 'Cash App' },
          {
            type: 'p',
            text: 'Cash App has a native Lightning Address in the form `cashtag@cash.app`. If your $cashtag is `$River`, the Lightning Address is `river@cash.app`. Drop the `$`, use lowercase, and add `@cash.app`. Cash App can also pay Lightning invoices directly, which is why the trade lock screen shows a Cash App hint.',
          },
          {
            type: 'p',
            muted: true,
            text: 'Example: $River → `river@cash.app`. Paste that address into Payout. ₿Fire stores it in lowercase.',
          },
          { type: 'h3', text: 'Other wallets' },
          {
            type: 'ul',
            items: [
              'Cash App, Primal, Phoenix, Zeus, Wallet of Satoshi, Ambosspay, and Strike: copy the Lightning Address from the receive screen. BFire will try the address for payouts.',
              'Strike: typically `you@strike.me`. Strike can pay a funding invoice and can be used as a payout Lightning Address.',
              'Alby, Mutiny, and other LNURL-pay wallets can work if they publish a Lightning Address.',
            ],
          },
          {
            type: 'p',
            text: 'If a payout fails, the sats stay in your ₿Fire wallet. The solver error is shown as returned. Paste a BOLT11 invoice or try another Lightning Address, then withdraw again.',
          },
        ],
      },
      {
        id: 'swap-limits',
        heading: 'Swap limits and partial fills',
        glossary: ['beta-solver'],
        blocks: [
          {
            type: 'p',
            text: 'Mainnet Lightning swaps use the pinned `beta-solver` card: 335–400,000 sats per chunk, about 35 bps solver fee, and a 330-sat dust floor. Larger lockups can use partial-fill funding with more than one smaller invoice. Withdrawals can split into dust-safe payout chunks.',
          },
        ],
      },
    ],
  },
  {
    slug: 'listings',
    kicker: 'Merchants',
    title: 'Creating Listings & Media',
    lede: [
      {
        type: 'p',
        text: 'Open [Sell an item](/sell). The form is three steps: Item, Payout, Share. A published goods listing is a NIP-99 event (`kind 30402`) with a `d` tag, title, summary, price in sats, location, and ₿Fire tags. Share links use `/item/:naddr`.',
      },
    ],
    sections: [
      {
        id: 'pricing',
        heading: 'Pricing: sats and live USD',
        blocks: [
          {
            type: 'p',
            text: 'Prices show in dollars or sats. Change this in [You](/settings). ₿Fire always stores the price in sats and converts with a live rate. Goods listings must be at least 1,000 sats. The default goods bond is 100% of the price. Verified reputation can unlock a 50% or 25% bond.',
          },
          {
            type: 'p',
            text: 'Listings expire after 168 hours unless you set another window. A new goods trade has a final deadline of 14 days after the seller accepts (`DEFAULT_TIMEOUT_SEC`). The app also sets a target date for each step. A missed target sends a reminder. Only the final deadline moves sats. Public relays usually reject events over 48,000 bytes, so photos stay compact.',
          },
        ],
      },
      {
        id: 'blossom',
        heading: 'Attaching images via Blossom',
        glossary: ['Blossom'],
        nips: ['NIP-40'],
        blocks: [
          {
            type: 'p',
            text: 'Photos upload to a Blossom server, then the listing stores one `image` tag per URL. You can attach up to 6 photos. Files must be JPEG, PNG, or WebP, and each file can be up to 10 MB. The composer resizes the long edge (listing photos target 1600 px) before upload.',
          },
          {
            type: 'p',
            text: 'Default public servers that accept browser uploads from `https://bfire.org` are `https://blossom.primal.net` and `https://cdn.nostrcheck.me`. Change the preferred server in You, under Photo server. Uploads need a signed Blossom auth event (`kind 24242`) with a 5-minute expiration. Only `https://` image and server URLs are accepted.',
          },
        ],
      },
      {
        id: 'shipping',
        heading: 'Shipping destinations',
        blocks: [
          {
            type: 'p',
            text: 'Choose how the buyer can get the item: Meetup or pickup, Delivery, both, or Digital. Delivery listings pick a region: Worldwide, US only, EU / Regional, or a custom region such as “West Coast”. Those values publish as `fulfillment`, `region`, and `custom_region` tags.',
          },
          {
            type: 'p',
            text: 'After a trade locks, the buyer can send private delivery details (`trade.delivery_info`): a shipping address and instructions, or a preferred meetup time and place. Those updates are optional. The buyer can also pay the seller as soon as both deposits are locked and they have the item. The trade keeps a delivery history of every update.',
          },
        ],
      },
      {
        id: 'meetup-what3words',
        heading: 'Meetup locations and what3words',
        glossary: ['what3words'],
        blocks: [
          {
            type: 'p',
            text: 'Meetup listings publish an approximate city or area, a geohash, and a radius. The public listing never stores a home address. Digital listings publish location `Remote` and skip the meetup pin.',
          },
          {
            type: 'p',
            text: 'Exact meetup or drop-off pins stay inside the private trade. The buyer can search for a public place, drop a map pin, and optionally add a what3words address such as `///filled.count.soap`. ₿Fire accepts three words, with or without the `///` prefix, and links them to `https://w3w.co/…`. Map pins also get an Open in Maps link, which opens the device’s default maps app (Apple Maps, Google Maps, or another installed navigation app). Those details are never posted on the public listing.',
          },
        ],
      },
      {
        id: 'payout-forfeit',
        heading: 'Payout and forfeit on the listing',
        glossary: ['forfeit'],
        blocks: [
          {
            type: 'p',
            text: 'Step 2 asks for your Lightning Address and the timeout forfeit destination. Listings default to the ₿Fire Protocol Maintainers at `bfire@ambosspay.com`. You can also pick OpenSats or enter a custom Lightning Address. Live listings resolve the maintainer Lightning Address to the pinned vanity address `ark1…flame` on `https://arkade.computer`. OpenSats and Brink will be enabled in Live mode once they publish their own pinned `ark1` addresses. A Lightning Address cannot receive the covenant forfeit output. See [Buying, Negotiating & Settling](/docs/trading).',
          },
        ],
      },
    ],
  },
  {
    slug: 'trading',
    kicker: 'Buyers and sellers',
    title: 'Buying, Negotiating & Settling',
    lede: [
      {
        type: 'p',
        text: `Open a listing and tap Make an offer. The buyer picks meetup, pickup, or delivery, and can change the price, add money for delivery, or propose a smaller deposit. We advise a 100% deposit with a seller you do not know. An offer is free to send. The seller accepts or declines, then both people lock deposits. Offers expire after 24 hours. After accept, both people have ${flakeWindowPhrase()} to lock. See [Live mainnet trades](/docs/live) for realistic timing.`,
      },
    ],
    sections: [
      {
        id: 'escrow-lockbox',
        heading: '2-of-2 mutual escrow lockbox',
        glossary: ['MAD escrow', 'bond'],
        blocks: [
          {
            type: 'p',
            text: 'For a goods listing at bond ratio `1.0`, the seller locks one bond equal to the item price. The buyer locks the item price plus the same bond. Example: a 50,000 sat item locks 50,000 from the seller and 100,000 from the buyer, 150,000 sats total. BTC / fiat offers default to a 15% bond and can be set from 5% to 100%.',
          },
          {
            type: 'p',
            text: 'The lockbox is a 2-of-2 Arkade MAD escrow. Cooperative close, cancel, and split spends need the parties and the operator path described in the Arkade guide. Until both deposits lock, either person can still walk away before funds are committed. Once both parties act, funding takes about 10–30 seconds after paying the BOLT11 invoice, and locking the escrow takes about 3–10 seconds. If one side closes the browser mid-swap, reopen ₿Fire and pending swaps recover automatically.',
          },
        ],
      },
      {
        id: 'discount',
        heading: 'Negotiating a discount',
        glossary: ['partial refund'],
        blocks: [
          {
            type: 'p',
            text: 'After both deposits lock, either person can propose a partial refund under Something is wrong. The discount must be a whole number of sats from 1 to one less than the item price. Presets such as 10% or 25% are rounded into that range.',
          },
          {
            type: 'p',
            text: 'A partial refund is a two-way settle. Both deposits return. The buyer gets the discount back. The seller keeps the rest of the item price. The other person must approve or decline. One signature is not enough.',
          },
        ],
      },
      {
        id: 'mutual-cancel',
        heading: 'Mutual cancel',
        blocks: [
          {
            type: 'p',
            text: 'Either person can open Something is wrong and tap Ask for a full refund, with an optional note up to 140 characters. The other person can accept or decline. A mutual cancel returns the buyer’s full payment and the seller’s deposit. Timeout forfeit stays a separate last resort if someone stops responding.',
          },
        ],
      },
      {
        id: 'proofs',
        heading: 'Proofs: delivery, shipping, payment, receipt',
        glossary: ['what3words'],
        blocks: [
          {
            type: 'ul',
            items: [
              '**Delivery / meetup:** the buyer’s private `trade.delivery_info` updates, including optional map pin and what3words, plus the delivery history on the trade screen.',
              '**Shipping:** the seller can record a tracking number or shipping note and mark the item shipped (`trade.fulfill`). That update is optional and does not gate the payment. The buyer can tap It arrived, which tells the seller and starts the time to check the item.',
              '**Payment:** Lightning lock and payout status show on the trade ledger. Practice mode simulates the invoice; Live mode uses the Arkade wallet and swap adapter.',
              '**Receipt:** after close or partial settle, each person can publish a `kind 30403` receipt tagged `bfire-receipt`. A receipt counts only after both people sign matching records for the same trade id and terms hash. Optional reviews are `kind 30404`, tagged `bfire-review`, and stay gated to a verified receipt pair.',
            ],
          },
          {
            type: 'p',
            text: 'The app verifies receipts by checking the event signature, kind, `d` tag, trade id, terms hash, counterparty pubkey, role, and outcome. Forfeit receipts do not count as completed trades for reputation.',
          },
        ],
      },
      {
        id: 'forfeit-addresses',
        heading: 'Forfeit addresses and customizing them',
        glossary: ['forfeit', 'OpenSats'],
        blocks: [
          {
            type: 'p',
            text: 'If the trade times out, locked sats go to the listing’s forfeit destination. Use a neutral third party so neither buyer nor seller can profit by stalling. The verified mainnet default is the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`. Verified beneficiaries in this build:',
          },
          {
            type: 'ul',
            items: [
              'Mainnet default: ₿Fire Protocol Maintainers (`bfire@ambosspay.com`, or `VITE_BFIRE_MAINTAINER_FORFEIT`) pin the official vanity forfeit address `ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame` (`ark1…flame`) on `https://arkade.computer`, with `VITE_BFIRE_MAINTAINER_FORFEIT_ARK` as an override.',
              'Mainnet alternative: OpenSats (`opensats@npub.cash`) and Brink (`donate@brink.dev`) stay verified Lightning beneficiaries. They will be enabled in Live mode once they publish their own pinned `ark1` addresses.',
              'Mutinynet: faucet return `refund@lnurl.mutinynet.com`.',
            ],
          },
          {
            type: 'p',
            text: 'You can enter a custom forfeit Lightning Address, including another neutral third party. The app warns when the address is unverified: if the seller controls it, they have no penalty for burning escrow. Live funded escrow still needs an Arkade address for the network, not a Lightning Address.',
          },
        ],
      },
    ],
  },
  {
    slug: 'nostr',
    kicker: 'Identity',
    title: 'Nostr Keys, Trade Keys & NIPs',
    lede: [
      {
        type: 'p',
        text: '₿Fire identity is a Nostr key. You can create a local account on this device, restore an `nsec1` recovery key, connect a NIP-07 browser signer, or pair a NIP-46 remote signer such as Amber or a bunker link from Primal.',
      },
    ],
    sections: [
      {
        id: 'identity-keys',
        heading: 'Identity keys',
        nips: ['NIP-07', 'NIP-46', 'NIP-44'],
        blocks: [
          {
            type: 'ul',
            items: [
              '**Local key:** generated on this device. The You tab can reveal the recovery key (`nsec`). Keep it offline.',
              '**NIP-07:** a browser extension signs events. Trade messages still need NIP-44 decrypt support.',
              '**NIP-46:** a remote signer approves signatures. ₿Fire does not sync gift-wrap DMs through a NIP-46 session that cannot decrypt them.',
              '**Ephemeral session:** a throwaway local key for a quick start. Export or upgrade it if you want to keep the account.',
            ],
          },
          {
            type: 'p',
            text: 'If a signer cannot decrypt private trade messages, the app asks you to use a local key or a NIP-07 / NIP-46 signer that supports NIP-44.',
          },
        ],
      },
      {
        id: 'trade-keys',
        heading: 'Ephemeral per-trade keys',
        nips: ['NIP-44', 'NIP-78'],
        blocks: [
          {
            type: 'p',
            text: 'Each listing can carry a trade pubkey in the `tp` tag (`v1`). Live trades sign updates with that trade key, not with a long-lived public identity key when a trade key is present. Arkade escrow keys are separate secp256k1 keys, derived per trade from the session secret or generated at random, and backed up with NIP-44. Identity records use replaceable `kind 30078` with `d` = `bfire:identity`. Wallet backup is also `kind 30078` with `d` = `bfire-wallet`, NIP-44 self-encrypted.',
          },
        ],
      },
      {
        id: 'nips',
        heading: 'NIPs applied in this codebase',
        nips: ['NIP-99', 'NIP-40', 'NIP-17', 'NIP-44', 'NIP-89', 'NIP-19', 'NIP-07', 'NIP-46', 'NIP-78', 'NIP-70', 'NIP-5A'],
        glossary: ['NIP-99', 'Blossom'],
        blocks: [
          {
            type: 'p',
            text: 'These are the NIPs and related specs ₿Fire actually uses. This list is taken from `src/protocol/`, `src/nostr/`, and `src/lib/`.',
          },
          {
            type: 'ul',
            items: [
              '**NIP-99** classified listings, `kind 30402`. Tags include `d`, `title`, `summary`, `price`, `g`, `location`, `status`, `image`, `t`, `expiration`, and ₿Fire-specific tags such as `bond_ratio`, `forfeit`, `fulfillment`, and `tp`.',
              '**NIP-40** expiration on listings and on Blossom upload auth.',
              '**NIP-17** private direct messages: gift wrap `kind 1059`, seal `kind 13`, rumor `kind 14`. Live trade envelopes travel this way.',
              '**NIP-44** encryption for gift wraps, wallet backup, identity vault contents, and trade-key backup.',
              '**NIP-89** handler metadata, `kind 31990`, `d` = `bfire`, recommending this app for `kind 30402` listings.',
              '**NIP-19** bech32 entities: `naddr` share links, `nsec` recovery keys, `npub` display.',
              '**NIP-07** and **NIP-46** signers, as above.',
              '**NIP-78** application-specific data, `kind 30078`, for identity and wallet backup.',
              '**Blossom** photo hosting. Upload auth uses `kind 24242`. This is the Blossom BUD spec, not a NIP.',
            ],
          },
          {
            type: 'p',
            text: 'Public listings stay unprotected so open relays can accept and mirror them. This app does not mark listings as NIP-70 protected events. NIP-5A is not applied in this codebase; photos use Blossom URLs on the listing instead.',
          },
          {
            type: 'p',
            text: 'Receipts (`kind 30403`) and reviews (`kind 30404`) are ₿Fire parameterized replaceable events, not a separate NIP.',
          },
        ],
      },
    ],
  },
  {
    slug: 'arkade',
    kicker: 'Settlement',
    title: 'Arkade Escrow & Limitations',
    lede: [
      {
        type: 'p',
        text: 'Arkade holds the 2-of-2 MAD escrow as a virtual output. Users still pay with Lightning. The modules in `src/ark` construct, verify, fund, and settle that escrow. This page stays at the overview level while Mutinynet Level 5 settlement hardening finishes.',
      },
    ],
    sections: [
      {
        id: 'mad-escrow',
        heading: 'How Arkade powers 2-of-2 MAD escrow today',
        glossary: ['MAD escrow'],
        blocks: [
          {
            type: 'p',
            text: 'Buyer and seller each fund the escrow. The locked total is item price plus two bonds. Three spend paths exist on the escrow virtual output:',
          },
          {
            type: 'ol',
            items: [
              '**Settle:** buyer + seller + operator. Happy close, two-way partial refund, rollover, and mutual cancel use this cooperative path.',
              '**Forfeit:** after `timeoutAt`, the operator path can send the locked total to the pinned forfeit destination. The client refuses a forfeit whose first output is not that destination.',
              '**Unilateral:** CSV exit delay + buyer + seller, the Arkade exit path if the operator is unavailable.',
            ],
          },
          {
            type: 'p',
            text: '`timeoutAt` must be at least 48 hours before the live batch expiry. Both devices confirm the expiry of every funding coin with the operator before they sign, and the wallet refreshes coins that expire too soon. Mainnet operator is `https://arkade.computer` with `ark1` addresses and a 330 sat minimum send. Mutinynet operator is `https://mutinynet.arkade.sh` with `tark1` addresses and a 1 sat minimum send.',
          },
        ],
      },
      {
        id: 'limitations',
        heading: 'Current known limitations',
        blocks: [
          {
            type: 'ul',
            items: [
              'Live funded mainnet spends still need coins in both wallets.',
              'Live listings need an Arkade forfeit address. A Lightning Address cannot be pinned as the covenant forfeit script.',
              'Arkade VTXOs have a ~30-day refresh/expiry window. Withdraw settled funds to a Lightning Address after a trade finishes.',
              'Mainnet Lightning uses the pinned `beta-solver` card: 335–400,000 sats per chunk, about 35 bps, and a 330-sat dust floor. Larger amounts use partial-fill funding and partial-payout chunking.',
              'Arkade operator policy currently accepts a fixed set of tapscript shapes. Output pinning is enforced by the ₿Fire client and recorded in the contract params. A later Arkade Script covenant can pin `outputs[0]` on the operator path.',
              'Unit tests derive scripts against the live operator and sign PSBTs. They do not submit every funded mainnet spend.',
              'Lightning uses `@arkade-os/swap` 0.1.27 with SDK 0.5.25. Mainnet Lightning pins the documented `beta-solver` card because the public mainnet registry does not list that solver yet.',
              'Practice mode never opens the real wallet or sends sats.',
            ],
          },
          {
            type: 'p',
            text: 'Module map and leaf names are also in the repo note `docs/arkade-primitives.md`.',
          },
        ],
      },
      {
        id: 'phase2-contracts',
        heading: 'Deep contract elements & live proof specs coming next',
        blocks: [
          {
            type: 'phase2',
            title: 'Deep contract elements & live proof specs coming next',
            text: 'Deep Arkade contract elements, tapleaf scripts, script limitations, end-to-end cryptographic proof transcripts, and live Mutinynet Level 5 settlement traces will be filled in after the Arkade settlement hardening lands. Until then, treat `contracts/BFireMadEscrow.ark` and `src/ark/forfeit.ts` as in-progress engineering sources, not as a finished public spec.',
          },
        ],
      },
    ],
  },
  {
    slug: 'mcp',
    kicker: 'Agents',
    title: 'Agentic Trading & MCP Blueprint',
    lede: [
      {
        type: 'p',
        text: 'An MCP server can drive a full ₿Fire trade by calling the same lifecycle the app already uses: publish a listing, discover and buy, negotiate, update shipping or meetup details, attach proofs, sign, and settle. This page maps that lifecycle to candidate tools. Exact wire schemas wait for Phase 2.',
      },
    ],
    sections: [
      {
        id: 'architecture',
        heading: 'High-level architecture',
        glossary: ['MCP'],
        nips: ['NIP-07', 'NIP-46', 'NIP-17', 'NIP-44'],
        blocks: [
          {
            type: 'ol',
            items: [
              'The agent holds or requests a Nostr signer (local key, NIP-07, or NIP-46) and a Lightning Address.',
              'Public reads go to Nostr relays for `kind 30402` listings and optional reputation events.',
              'Private trade envelopes travel as NIP-17 gift wraps encrypted with NIP-44, signed by per-trade keys.',
              'Funding and settlement talk to the Arkade operator and, in Live mode, the Lightning swap adapter.',
              'The MCP server never becomes an arbiter. It can propose; both parties still have to sign spends.',
            ],
          },
        ],
      },
      {
        id: 'mcp-tools',
        heading: 'Protocol lifecycle → candidate MCP tools',
        glossary: ['MCP'],
        blocks: [
          {
            type: 'table',
            headers: ['Lifecycle step', 'Candidate tool', 'What it maps to today'],
            rows: [
              ['Create listing', '`bfire_create_listing`', 'NIP-99 `kind 30402` publish, Blossom photos, fulfillment tags'],
              ['Discover / buy', '`bfire_list_listings`, `bfire_get_listing`, `bfire_start_trade`', 'Relay query, `/item/:naddr`, `trade.offer`'],
              ['Accept or decline', '`bfire_accept_offer`, `bfire_decline_offer`', '`trade.accept`, `trade.decline`, `trade.withdraw`'],
              ['Lock deposits', '`bfire_lock_escrow`', '`trade.fund_psbt`, `trade.fund_finalize`'],
              ['Shipping / meetup updates', '`bfire_update_delivery`, `bfire_mark_fulfilled`', '`trade.delivery_info`, `trade.fulfill`, what3words / pin'],
              ['Chat', '`bfire_send_chat`', '`trade.chat` (max 2000 characters)'],
              ['Negotiate discount', '`bfire_propose_discount`, `bfire_accept_discount`, `bfire_decline_discount`', '`trade.split_propose`, `trade.split_accept`, `trade.split_decline`'],
              ['Mutual cancel', '`bfire_request_cancel`, `bfire_approve_cancel`', '`trade.cancel_request`, `trade.cancel_approve`, `trade.cancel_decline`'],
              ['Attach proofs / receipts', '`bfire_publish_receipt`, `bfire_publish_review`', '`kind 30403` receipts, `kind 30404` reviews'],
              ['Sign and settle payouts', '`bfire_release`, `bfire_settle`', '`trade.release` plus Arkade cooperative settle'],
              ['Timeout last resort', '`bfire_forfeit`', '`trade.forfeit` after `timeoutAt`, pinned destination only'],
            ],
          },
        ],
      },
      {
        id: 'phase2-schema',
        heading: 'Final MCP server and wire schemas pending',
        glossary: ['MCP'],
        blocks: [
          {
            type: 'phase2',
            title: 'Final MCP server and wire schemas pending',
            text: 'The table above is a workflow map, not a locked tool schema. Exact JSON-RPC names, argument types, Arkade PSBT fields, live proof transcripts, and error codes will be specified after Phase 2, once Mutinynet Level 5 settlement and `src/ark/forfeit.ts` hardening are complete.',
          },
        ],
      },
    ],
  },
  {
    slug: 'faq',
    kicker: 'Help',
    title: 'FAQs',
    lede: [],
    sections: [
      {
        id: 'why-lock-double',
        heading: 'Why lock double?',
        faq: true,
        glossary: ['bond'],
        blocks: [
          {
            type: 'p',
            text: 'The buyer locks the item price plus a bond. The seller locks a matching bond. Both people have something to lose if they stall, and both get the bond back when the trade finishes cleanly. A goods listing defaults to a 100% bond, so the buyer’s lock is twice the item price.',
          },
        ],
      },
      {
        id: 'bond-back',
        heading: 'Do I get 100% of my bond back?',
        faq: true,
        glossary: ['bond', 'forfeit'],
        blocks: [
          {
            type: 'p',
            text: 'Yes, on a happy close, a partial refund, or a mutual cancel. The bond is a deposit, not a fee. The bond does not come back if the trade times out and the forfeit path runs. Then the locked total, including both bonds and the item price, goes to the forfeit destination.',
          },
        ],
      },
      {
        id: 'trail-fund',
        heading: 'What is the trail fund / forfeit address?',
        faq: true,
        glossary: ['forfeit', 'OpenSats'],
        blocks: [
          {
            type: 'p',
            text: 'It is the neutral destination that receives locked sats if a trade stalls past the timeout. ₿Fire defaults mainnet listings to the ₿Fire Protocol Maintainers Lightning Address `bfire@ambosspay.com`, backed in Live mode by the pinned vanity address `ark1…flame`. OpenSats (`opensats@npub.cash`) and Brink stay verified Lightning choices and will be enabled in Live mode once they publish their own pinned `ark1` addresses. You can enter a custom Lightning Address for a different neutral third party. Live escrow needs an Arkade address for that destination. Pick a third party neither trader controls.',
          },
        ],
      },
      {
        id: 'ghosts',
        heading: 'What if someone ghosts?',
        faq: true,
        glossary: ['flake window'],
        blocks: [
          {
            type: 'p',
            text: `Both sides need to lock within the ${flakeWindowPhrase()} window after the seller accepts. If a trade never locks, funds that never entered escrow stay in the embedded BFire wallet; withdraw them from Payout. If both deposits are locked and the other person stops responding, wait for the trade timeout (48 hours by default). After \`timeoutAt\`, the forfeit path can donate the locked sats. Chat, delivery updates, a discount, or a mutual cancel are the cooperative ways out before that deadline. If one side closes the browser mid-swap, reopen ₿Fire and pending swaps recover automatically.`,
          },
        ],
      },
      {
        id: 'cash-app',
        heading: 'Can I use Cash App?',
        faq: true,
        glossary: ['cashtag'],
        blocks: [
          {
            type: 'p',
            text: 'Yes. Cash App can pay Lightning invoices, and it has a native Lightning Address: `$cashtag` becomes `cashtag@cash.app`. Cash App payout invoices last long enough for the mainnet solver. Save that address on Payout. See [Lightning Addresses & Payouts](/docs/lightning).',
          },
        ],
      },
      {
        id: 'privacy-keys',
        heading: 'What about privacy and keys?',
        faq: true,
        nips: ['NIP-17', 'NIP-44'],
        glossary: ['what3words'],
        blocks: [
          {
            type: 'p',
            text: 'Public listings are visible on Nostr relays. Exact shipping addresses, meetup pins, and what3words stay in the private trade. Trade chat is NIP-17 / NIP-44. Keep your `nsec` recovery key offline, and save the optional vault passphrase if you set one, before you fund live sats. Per-trade keys limit how much a single trade key can do. Read [Nostr Keys, Trade Keys & NIPs](/docs/nostr) before connecting a signer.',
          },
        ],
      },
      {
        id: 'withdraw-now',
        heading: 'When do I withdraw after a Live trade?',
        faq: true,
        glossary: ['Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'Right away. Settled funds land in your temporary embedded Arkade wallet first, so a failed Lightning payout never loses your sats. Withdraw them to your Lightning Address as soon as the trade finishes. Arkade VTXOs have a ~30-day refresh/expiry window, so ₿Fire is built for active trades. See [Live mainnet trades](/docs/live).',
          },
        ],
      },
      {
        id: 'strike-payouts',
        heading: 'Can I receive a payout to Strike?',
        faq: true,
        glossary: ['Lightning Address', 'BOLT11'],
        blocks: [
          {
            type: 'p',
            text: 'Yes. BFire attempts `@strike.me` Lightning Addresses like any other valid address. If the Lightning solver rejects the invoice, BFire shows the solver error, such as `invoice_expired`. The sats stay in your ₿Fire wallet. Paste a BOLT11 invoice or try another Lightning Address, then withdraw again.',
          },
        ],
      },
      {
        id: 'how-long',
        heading: 'How long does a Live trade take once both sides act?',
        faq: true,
        blocks: [
          {
            type: 'p',
            text: `Funding takes about 10–30 seconds after you pay the BOLT11 invoice. Locking the 2-of-2 escrow takes about 3–10 seconds. Cooperative Release takes about 3–10 seconds while both parties are online, or once both reopen. Lightning withdrawal takes about 5–15 seconds. Both sides still need to lock within the ${flakeWindowPhrase()} window after the seller accepts.`,
          },
        ],
      },
    ],
  },
]

export function docContentBySlug(slug: string | undefined): DocPageContent | undefined {
  const key = (slug ?? '').trim()
  return DOC_PAGES_CONTENT.find((page) => page.slug === key)
}
