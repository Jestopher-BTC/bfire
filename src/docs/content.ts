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
              'Save your recovery key, then save a Lightning Address on [Wallet](/wallet) that can receive payouts.',
              'Browse the Market, or tap Sell to post an item.',
              'Buyer and seller each lock a refundable deposit.',
              'Arrange meetup or shipping in the private trade chat. Delivery proofs are documented in the [proofs guide](/docs/proofs).',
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
            text: 'Practice mode is the default. Lightning payments and Arkade settlement are simulated, so you can walk a trade with no real sats. Listings still publish to real Nostr relays. Live mode opens a real Arkade wallet on the configured network. Tap the mode label at the top of any page to switch. Appearance uses the Light / Dark switcher on [You](/settings). Before a Live trade, read [Live mainnet trades](/docs/live) for timing, withdraw-now, and Lightning Address payout notes. Deep settlement details are in the [Arkade guide](/docs/arkade).',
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
              '**MCP:** a specified agent tool server for the trade lifecycle. See the [MCP specification](/docs/mcp).',
            ],
          },
        ],
      },
      {
        id: 'v03-start',
        heading: 'v0.3 trades',
        v03: true,
        glossary: ['v0.3 trades', 'bond'],
        blocks: [
          {
            type: 'p',
            text: 'Turn on **v0.3 trades** in [You](/settings) → Advanced → For experts. The switch is off by default. With it on, a goods listing uses the v0.3 screens: **Review my offer**, **Send offer**, **Accept the offer**, then both people keep BFire open while the money locks. After the lock, the buyer checks the item and taps **It is good, pay the seller**. Settled funds land in the embedded wallet. Withdraw them to your Lightning Address right away.',
          },
          {
            type: 'p',
            text: 'Buyer and seller can act at different times for every step except the lock. The lock needs both apps open at the same moment. See [Buying, Negotiating & Settling](/docs/trading).',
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
            text: 'Arkade virtual outputs expire with their batch, about **30 days**, unless the wallet renews them. ₿Fire is built for active trades and the short hold around a trade. Open [Wallet](/wallet), confirm the Lightning Address, and tap withdraw. Auto-withdraw can run while the app stays open, and it stays paused until the live escrow lock finalizes. Keep the page open until your Lightning wallet shows the payment.',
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
            text: 'Mainnet Lightning swaps use the pinned `beta-solver` card from `src/ark/solverLimits.ts`: **335–400,000 sats** per swap chunk, about **35 bps** solver fee, and a **330-sat** dust floor. Leftover wallet change must be 0 or at least 330 sats. See [Arkade Escrow, Settlement & Limitations](/docs/arkade) for `coinLife`, `payoutSweep`, and `verifyLive`.',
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
      {
        id: 'v03-live',
        heading: 'v0.3 live trade',
        v03: true,
        glossary: ['v0.3 trades', 'Lightning Address'],
        blocks: [
          {
            type: 'p',
            text: 'With **Turn on v0.3 trades** checked, a live goods trade uses the v0.3 page. The buyer taps **Review my offer**, checks **You put in**, **Price**, and **Your deposit**, then **Send offer**. The seller taps **Accept the offer** or **Decline**. Both apps stay open for the lock: **Both sides lock at the same moment. If one side cannot, nothing is taken.** After that, each person can close BFire and come back. The other steps do not need both phones at once.',
          },
          {
            type: 'p',
            text: 'If the seller answers after the offer ended, the buyer sees **The seller said yes, but late. Do you still want it?** and must tap **Yes, start the trade**. After a finished trade, open [Wallet](/wallet) and withdraw to your Lightning Address right away.',
          },
        ],
      },
      {
        id: 'v03-copies',
        heading: 'Copies and restore',
        v03: true,
        glossary: ['Copies and restore'],
        blocks: [
          {
            type: 'p',
            text: 'After the money locks, and after a change of the terms, tap **Save a copy**. Open **Trades** → **Copies and restore** to **Save a copy**, **Restore from a saved file**, or **Find my trades online**. Keep BFire open while copies are read, then tap **Finish restore**. A restored trade never starts a lock. If the funds are not locked, start a new trade. Use BFire on one device at a time.',
          },
        ],
      },
      {
        id: 'v03-relays',
        heading: 'Connection light and waiting',
        v03: true,
        glossary: ['connection light'],
        blocks: [
          {
            type: 'ul',
            items: [
              'The **connection light** in the header is a dot inside a ring of message servers. Tap it to see which relays are connected. One relay is enough; several make it more likely the other person gets the message.',
              'While a send is in flight, confirmation dots fill as relays take the message. A tick means **✓ sent to relays**. Two ticks mean **✓✓ seen by the other side**.',
              'Market and Trades show skeleton cards while listings and trades load.',
              'If the other person has not answered yet, the trade can say **Still waiting for the other person**. Keep BFire open, or come back later. The money stays locked.',
              '**Trade notifications** is one switch for offers, answers, and last days. It works while BFire is open, also in the background. When BFire is closed, it cannot notify you.',
            ],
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
            text: 'Save the address on [Wallet](/wallet), in [You](/settings), or while publishing a listing. Withdrawals use the saved address. The sell form asks for a Lightning Address. Any valid address can be tried, including `cashtag@cash.app` and `you@strike.me`.',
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
            text: `If a trade never locks, a ${flakeWindowPhrase()} flake window (\`FLAKE_SEC\`) ends the trade. Funds that never entered escrow stay in the embedded BFire wallet. Withdraw any unlocked wallet balance immediately to the saved Lightning Address from Wallet. ₿Fire is built for active trades, because Arkade virtual outputs expire with their batch unless the wallet renews them.`,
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
            text: 'Example: $River → `river@cash.app`. Paste that address into Wallet. ₿Fire stores it in lowercase.',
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
            text: 'If a payout fails, the sats stay in your ₿Fire wallet. The solver error is shown as returned. `invoiceExpiry.ts` keeps `invoice_expired` and adds: Paste a BOLT11 invoice or try another Lightning Address. Withdrawals can split through `payoutSweep.ts` when the amount is larger than one solver chunk.',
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
        text: 'Open [Sell an item](/sell). The form is three steps: Item, Payout, Share. A published goods listing is a NIP-99 event (`kind 30402`) with a `d` tag, title, summary, price in sats, location, and ₿Fire tags. Share links use `/l/:pubkey/:dTag`. Legacy `/item/:naddr` links still open.',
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
            text: 'Exact meetup or drop-off pins stay inside the private trade. The buyer can search for a public place, drop a map pin, and optionally add a what3words address such as `///filled.count.soap`. ₿Fire accepts three words, with or without the `///` prefix, and links them to `https://w3w.co/…`. Map pins also get an **Open in Maps** link from `src/lib/mapsUrl.ts`: Android uses a `geo:` URI for the default maps app, iOS and iPadOS use Apple Maps, and desktop uses Google Maps. Those details are never posted on the public listing. See [Proofs & Verification](/docs/proofs).',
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
            text: 'The lockbox is a 2-of-2 Arkade MAD escrow. Cooperative close, cancel, and split spends use the `settle` tapleaf (buyer + seller + operator). Until both deposits lock, either person can still walk away before funds are committed. Once both parties act, funding takes about 10–30 seconds after paying the BOLT11 invoice, and locking the escrow takes about 3–10 seconds. If one side closes the browser mid-swap, reopen ₿Fire and pending swaps recover from `recoveryStore.ts`. See [Arkade Escrow, Settlement & Limitations](/docs/arkade).',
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
              '**Delivery / meetup:** the buyer’s private `trade.delivery_info` updates, including optional map pin and what3words, plus the delivery history on the trade screen. **Open in Maps** uses `geo:` on Android, Apple Maps on iOS/iPadOS, and Google Maps on desktop.',
              '**Shipping:** the seller can record a tracking number or shipping note and mark the item shipped (`trade.fulfill`), optionally with up to 3 private delivery photos. That update is optional and does not gate the payment. The buyer can tap It arrived (`trade.chat` with `kind: arrived`), which tells the seller and starts the time to check the item.',
              '**Payment:** Lightning lock and payout status show on the trade ledger. Practice mode simulates the invoice; Live mode uses the Arkade wallet and swap adapter. Live lock and settlement are confirmed with the operator by `verifyLive.ts`.',
              '**Receipt:** after close or partial settle, each person can publish a `kind 30403` receipt tagged `bfire-receipt`. A receipt counts only after both people sign matching records for the same trade id and terms hash. Optional reviews are `kind 30404`, tagged `bfire-review`, and stay gated to a verified receipt pair.',
            ],
          },
          {
            type: 'p',
            text: 'The app verifies receipts by checking the event signature, kind, `d` tag, trade id, terms hash, counterparty pubkey, role, and outcome. Forfeit receipts do not count as completed trades for reputation. User-level and cryptographic proofs are expanded in [Proofs & Verification](/docs/proofs).',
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
      {
        id: 'v03-switch',
        heading: 'Turn on v0.3 trades',
        v03: true,
        glossary: ['v0.3 trades'],
        blocks: [
          {
            type: 'p',
            text: 'Open [You](/settings) → Advanced → For experts → **v0.3 trades**. Read the beta warning, then check **Turn on v0.3 trades**. On mainnet, only this setting can turn v0.3 on. A link with `?v03Trades=1` does not turn it on for mainnet. You can turn the switch off later. An open v0.3 trade keeps running. New v0.3 offers wait until the switch is on again.',
          },
        ],
      },
      {
        id: 'v03-flow',
        heading: 'v0.3: review, offer, accept, lock, pay',
        v03: true,
        glossary: ['bond', 'MAD escrow'],
        blocks: [
          {
            type: 'ol',
            items: [
              'Open a v0.3 listing. Set the price, then tap **Review my offer**. Check **You put in**, **Price**, **Your deposit**, the last safe time, and the last day. Then tap **Send offer**. Nothing leaves your wallet until the seller says yes.',
              'The seller opens Trades. The terms come first. Tap **Accept the offer** or **Decline**.',
              'Keep both apps open. The money locks only when both sides are ready. If one side cannot lock, nothing is taken.',
              'After the lock, tap **Save a copy**. Chat works from the offer on. For shipping, the buyer sends the address after the lock. The seller taps **I sent it**. The buyer taps **It arrived**.',
              'The buyer checks the item and taps **It is good, pay the seller**, then **Pay the seller**. This ends the trade.',
            ],
          },
          {
            type: 'p',
            text: 'Arkade holds the money. Arkade is a programmable extension of Bitcoin, not a Layer 2, sidechain, or rollup. Every Arkade output is a Bitcoin output. The operator cosigns a spend only when the spending conditions are met. If the operator is unavailable, the exit path still lets the owners spend after a delay. See [docs.arkadeos.com](https://docs.arkadeos.com) and [Arkade Escrow, Settlement & Limitations](/docs/arkade).',
          },
        ],
      },
      {
        id: 'v03-refund',
        heading: 'v0.3 refunds and splits',
        v03: true,
        glossary: ['No action needed', 'partial refund'],
        blocks: [
          {
            type: 'p',
            text: 'After the lock, tap **I need something changed** or **Something is wrong**. **Cancel and refund** returns each side’s own money. The seller taps **Refund the buyer**. A full refund from the seller is approved automatically by the buyer’s app. The buyer sees **The seller refunded you in full. No action needed.**, then **Full refund on its way. No action needed.** The buyer does not tap Agree.',
          },
          {
            type: 'p',
            text: 'Tap **End it and split the money**. The next screen is titled **Split the money**. A split still asks the other person. Read **You get** and what the other person gets, then **Agree and end the trade** or **Say no**. A split ends the trade. Until the other person agrees, nothing changes.',
          },
        ],
      },
      {
        id: 'v03-price',
        heading: 'v0.3: a different price, early payout, and more time',
        v03: true,
        blocks: [
          {
            type: 'p',
            text: 'Tap **I need something changed**, then **A different price**, then **Ask for a different price**. To add shipping, raise the price. The buyer’s deposit falls by the same amount. The app allows at most half of the first deposit, and 25% of the new price must stay as deposit. The trade continues. Nobody adds money on this path.',
          },
          {
            type: 'p',
            text: 'If the price rises and the extra stays inside that cap, the buyer can choose **Paid to the seller now** (the seller sees **Paid to you now**). That early payout does not come back, even if you cancel later. **More time** moves the last day later by 1, 3, or 7 days. The other person must agree.',
          },
        ],
      },
      {
        id: 'v03-add-money',
        heading: 'v0.3: the buyer adds money',
        v03: true,
        glossary: ['add money'],
        blocks: [
          {
            type: 'p',
            text: 'When the raise is more than the deposit can cover, and both apps support adding money, choose **The buyer adds money** (or **I add money** on the buyer’s phone). Inside the cap, the other choice is **The buyer’s deposit** (or **My deposit** on the buyer’s phone). The other person agrees. Then the buyer taps **Add**. Only then does the money move. Until that tap, the buyer can choose **Do not add money**. The seller never completes the top-up. Save a new copy after the top-up.',
          },
          {
            type: 'p',
            text: 'If the other app cannot add money, the page says so. The seller can then **Ask to start again**.',
          },
        ],
      },
      {
        id: 'v03-reoffer',
        heading: 'v0.3: start again at a new price',
        v03: true,
        blocks: [
          {
            type: 'p',
            text: 'A refund-and-re-offer happens only after the buyer agrees. The seller taps **Ask to start again**. The buyer reads the warning: this trade ends, the buyer gets all their money back, nothing is held until a new offer locks, and either person can stop. The buyer taps **End and get my money back**, or **No, keep existing terms**. The refund is not sent until the buyer agrees. After it settles, the buyer can send a new offer at that price. The seller sees **This is the new price that you asked for** only for that buyer, listing, and price.',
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
            text: 'Each listing can carry a trade pubkey in the `tp` tag (`v1`). Live trades sign updates with that trade key, not with a long-lived public identity key when a trade key is present. Arkade escrow keys are separate secp256k1 keys, derived per trade from the session secret or generated at random (`src/ark/keys.ts`, `tradeKeys.ts`), and backed up with NIP-44 into `recoveryStore.ts`. Identity records use replaceable `kind 30078` with `d` = `bfire:identity`. Wallet backup is also `kind 30078` with `d` = `bfire-wallet`, NIP-44 self-encrypted.',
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
              '**NIP-19** bech32 entities: `naddr` for legacy share links, `nsec` recovery keys, `npub` display.',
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
    slug: 'proofs',
    kicker: 'Verification',
    title: 'Proofs & Verification',
    lede: [
      {
        type: 'p',
        text: '₿Fire uses two proof layers. User-level proofs help the other person see that shipping, meetup, or delivery happened. Cryptographic proofs confirm that the Arkade escrow and Nostr envelopes match the agreed terms. Neither layer lets ₿Fire pick a winner.',
      },
    ],
    sections: [
      {
        id: 'user-proofs',
        heading: 'User-level trade proofs',
        glossary: ['what3words', 'Open in Maps', 'Blossom'],
        blocks: [
          {
            type: 'p',
            text: 'After both deposits lock, the buyer can send private `trade.delivery_info` with `mode` `ship` or `meetup`, `details` up to 2,000 characters, optional `lat` / `lng`, and optional `what3words`. The trade keeps a delivery history of every update. The seller can mark handoff with `trade.fulfill`, including an optional tracking note and up to 3 private delivery photos.',
          },
          {
            type: 'ul',
            items: [
              '**Shipping:** tracking number or shipping note on `trade.fulfill`. The buyer can tap It arrived, which sends `trade.chat` with `kind: arrived`.',
              '**Meetup / what3words:** `parseWhat3Words` accepts three words with or without `///` and links `https://w3w.co/…`. Pins stay inside the private trade.',
              '**Open in Maps:** `mapsUrl` in `src/lib/mapsUrl.ts` returns `geo:` on Android, `https://maps.apple.com/` on iOS and iPadOS, and Google Maps on desktop.',
              '**Listing photos:** Blossom uploads (`kind 24242`) attach public `image` tags. Delivery photos stay inside the encrypted trade (`MAX_DELIVERY_PHOTOS` = 3, long edge 800 px).',
              '**Receipts:** after close or partial settle, each person can publish `kind 30403` tagged `bfire-receipt`. Reviews are `kind 30404` tagged `bfire-review`.',
            ],
          },
        ],
      },
      {
        id: 'crypto-proofs',
        heading: 'Cryptographic and settlement proofs',
        glossary: ['verifyLive', 'VTXO'],
        nips: ['NIP-17', 'NIP-44'],
        blocks: [
          {
            type: 'p',
            text: '`trade.fund_finalize` is only a peer message. `verifyLiveFunding` rebuilds the escrow from this device’s own terms, then asks the operator indexer whether the funding VTXO exists at `vout 0` with value `price + 2 * bond`. A spent or swept coin is rejected. A missing coin stays pending.',
          },
          {
            type: 'p',
            text: '`verifyLiveSettlement` checks that the escrow coin is spent by the advertised `arkTxid`, then compares each settlement output script and amount with `expectedSettlementOutputs`. A partial settle also requires a split already agreed on this device.',
          },
          {
            type: 'ul',
            items: [
              'Trade envelopes are NIP-17 gift wraps (`kind 1059`) with seal `kind 13` and rumor `kind 14`, encrypted with NIP-44. `unwrapEvent` checks that the rumor id matches its content.',
              'Settlement wraps use `bf: 0.2` and `kind: ark.settle` with `type` `propose` or `complete`.',
              '`verifyEscrowContract` re-derives the advertised escrow address and pkScript. A mismatch refuses the lock.',
              'Live cooperative release, partial refund, reload recovery, and timeout forfeit are confirmed only after the operator shows the matching spend.',
            ],
          },
        ],
      },
      {
        id: 'live-flows',
        heading: 'How live two-device flows are verified',
        blocks: [
          {
            type: 'ol',
            items: [
              '**Cooperative release:** the buyer sends `trade.release`. Live committed escrow waits for `settleArkTxid`. Both devices co-sign the `settle` leaf. `verifyLiveSettlement` must see seller `price + bond` and buyer `bond`.',
              '**Payout adjustment:** `trade.split_propose` carries `buyerSats` and `sellerSats` that sum to the locked total. Live splits may refund the buyer from the item price or pay the seller extra from `buyerBond`, so the buyer receives between `0` and `buyerBond + price - 1`. A seller top-up on a shipping trade is accepted only after the buyer confirms receipt, because approving it releases every locked sat. Both signatures are required. The wire keys stay `buyerSats` and `sellerSats`.',
              '**Reload recovery:** pending swaps and trade Arkade backups reload from `recoveryStore.ts`. `recoverLiveFundingFromIndexer` can rediscover an unspent escrow coin if `fund_finalize` was missed.',
              '**Timeout forfeit:** after `timeoutAt`, `buildTimeoutForfeitTx` refuses an early spend and refuses any destination other than the pinned address. The default mainnet beneficiary is `bfire@ambosspay.com`, pinned to `ark1…flame`.',
            ],
          },
        ],
      },
    ],
  },
  {
    slug: 'arkade',
    kicker: 'Settlement',
    title: 'Arkade Escrow, Settlement & Limitations',
    lede: [
      {
        type: 'p',
        text: 'Live mode builds a 2-of-2 MAD escrow virtual output, funds it atomically, and settles it through the Arkade operator. Users still pay and get paid with Lightning. Arkade is a programmable extension of Bitcoin: every Arkade transaction is a Bitcoin transaction, and Arkade is not a Layer 2, sidechain, or rollup. The operator cosigns a spend only when the output’s spending conditions are met. Every output keeps an exit path if the operator is unavailable. See [docs.arkadeos.com](https://docs.arkadeos.com). Every detail on this page is taken from `src/ark`, `src/protocol`, `contracts/BFireMadEscrow.ark`, and the repo notes in `docs/`.',
      },
    ],
    sections: [
      {
        id: 'mad-escrow',
        heading: 'How Arkade powers 2-of-2 MAD escrow',
        glossary: ['MAD escrow', 'VTXO'],
        blocks: [
          {
            type: 'p',
            text: 'Buyer and seller each fund the escrow. `madEscrowTotal` is `price + 2 * bond`. For a goods listing at bond ratio `1.0`, the seller locks the bond and the buyer locks price + bond. Mainnet operator is `https://arkade.computer` with `ark1` addresses and a 330 sat minimum send. Mutinynet operator is `https://mutinynet.arkade.sh` with `tark1` addresses and a 1 sat `vtxoMinAmount`. Live operators still reject leftover change below `dust` (330 sats).',
          },
          {
            type: 'p',
            text: '`timeoutAt` must be at least 48 hours before the live batch expiry (`BATCH_SAFETY_SEC`). `assertSafeLiveTerms` also refuses a live goods timeout shorter than 24 hours, a bond below the trusted-tier floor of 25%, and a bond below the 330-sat dust floor. Live Bitcoin offers are paused.',
          },
        ],
      },
      {
        id: 'contract-leaves',
        heading: 'Contract structure and tapleaf spending paths',
        glossary: ['tapleaf', 'forfeit'],
        blocks: [
          {
            type: 'p',
            text: '`buildMadEscrowVtxo` in `src/ark/madVtxo.ts` builds a 3-leaf `MadEscrowVtxo`. Practice mode and the wallet inspector still use the simpler script in `src/protocol/madEscrow.ts`. Do not send sats to an address from that inspector.',
          },
          {
            type: 'table',
            headers: ['Leaf', 'Who can spend', 'What it pays'],
            rows: [
              ['`settle`', 'buyer + seller + operator (`MultisigTapscript`)', 'Happy close, two-way partial refund, rollover, and mutual cancel'],
              ['`forfeit`', 'operator key tweaked by the timeout Arkade Script', 'Full locked total to the pinned forfeit destination after `timeoutAt`'],
              ['`unilateral`', 'CSV exit delay + buyer + seller', 'Arkade exit path if the operator is unavailable'],
            ],
          },
          {
            type: 'p',
            text: 'The compiled contract `contracts/BFireMadEscrow.ark` names five functions: `close`, `cancel`, `split`, `forfeit`, and `unilateral`. Live cooperative spends use the shared `settle` leaf. Timeout forfeit uses the compiled `forfeit` covenant: `<OPERATOR_KEY:forfeit> OP_CHECKSIG` after `checkTime(timeoutAt)`, with `outputs[0]` pinned to the forfeit `ScriptPubKey`. A plain operator CLTV leaf is rejected by live arkd with `INVALID_PSBT_INPUT (5)`.',
          },
          {
            type: 'ul',
            items: [
              '**Cooperative release (`close`):** seller receives `price + bond`. Buyer receives `bond`.',
              '**Two-way partial refund (`partial` / `split`):** both deposits return. Buyer receives bond + discount. Seller keeps the rest of the item price. Discount must be a whole number of sats from 1 to `price - 1`.',
              '**Mutual cancel (`cancel`):** buyer receives `price + bond`. Seller receives `bond`.',
              '**Timeout forfeit:** neither party is paid. The locked total goes to the listing forfeit destination. Mainnet default is `bfire@ambosspay.com`, pinned to `ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame`.',
              '**Unilateral exit:** after the operator `unilateralExitDelay`, buyer and seller can exit without the operator. Values `>= 512` are treated as seconds.',
            ],
          },
        ],
      },
      {
        id: 'atomic-funding',
        heading: 'Atomic funding',
        blocks: [
          {
            type: 'p',
            text: 'Each side publishes a `trade.fund_psbt` share with `role`, `sats`, `pubkey`, `address`, `coins`, optional signed PSBTs, and `fundingAttemptId`. `assertAtomicFundingReady` refuses a lock unless both shares carry coins. Matching `fundingAttemptId` values are required before finalize. One-sided escrow sends are refused.',
          },
          {
            type: 'p',
            text: '`buildAtomicFundingTx` spends seller coins then buyer coins into escrow output 0 for `price + 2 * bond`. Change returns to each party’s wallet script and must be 0 or at least the operator dust floor. `trade.fund_finalize` then advertises `timeoutAt`, `fundingTxid`, `escrowAddress`, `escrowPkScript`, and `forfeitAddress`. The trade is not treated as locked for shipping until `verifyLiveFunding` confirms the coin.',
          },
        ],
      },
      {
        id: 'lightning-wrapping',
        heading: 'Atomic funding and Lightning wrapping',
        glossary: ['BOLT11', 'Lightning Address', 'cashtag', 'payoutSweep', 'beta-solver'],
        blocks: [
          {
            type: 'p',
            text: 'Users fund the embedded Arkade wallet with a BOLT11 invoice from `swap.ts` `receiveLightning`. `swapInProgress.ts` maps solver outcomes to `waiting`, `paid`, `claiming`, `credited`, `failed`, and `expired`. Any Lightning wallet can pay that invoice, including Cash App.',
          },
          {
            type: 'p',
            text: 'Payouts go to a Lightning Address through `lnurlPay.ts` and `payoutSweep.ts`. `invoiceFromLightningAddress` fetches `/.well-known/lnurlp/…`, requires an HTTPS callback, and checks that the returned BOLT11 amount matches `amountSats`. If the host blocks browser CORS, the app falls back to same-origin `GET /api/lnurlp`. Cash App users save `cashtag@cash.app`.',
          },
          {
            type: 'p',
            text: '`invoiceExpiry.ts` decodes invoice expiry with `@arkade-os/swap/advanced`. Solver failures matching `invoice_expired` or `expires too quickly` keep the solver error and add: Paste a BOLT11 invoice or try another Lightning Address.',
          },
        ],
      },
      {
        id: 'keys-recovery',
        heading: 'Key and recovery architecture',
        glossary: ['recoveryStore'],
        nips: ['NIP-44'],
        blocks: [
          {
            type: 'p',
            text: 'Arkade escrow keys are secp256k1 keys, separate from the public Nostr identity. `deriveTradeArkKeypair` HMACs the session secret with `bfire-ark-trade-v1:{tradeId}:{counter}`. If the session has no secret, `randomTradeArkKeypair` generates a random key. `ensureTradeArkKeypair` restores an existing NIP-44 backup from `recoveryStore.ts` when one is present.',
          },
          {
            type: 'p',
            text: 'Backups are `type: trade.ark.backup`, `bf: 0.2`, NIP-44 self-encrypted. Pending Lightning swaps persist in `recoveryStore.ts`. Terminal swap statuses are `settled`, `paid`, `claimed`, `refunded`, `cancelled`, `failed`, and `lapsed`. `vaultPersist.ts` reseals the vault after pending-swap changes. If the browser reloads mid-swap, reopen ₿Fire and the live adapter recovers open swaps.',
          },
        ],
      },
      {
        id: 'limitations',
        heading: 'Operational limitations and guardrails',
        glossary: ['beta-solver', 'VTXO'],
        blocks: [
          {
            type: 'ul',
            items: [
              '`solverLimits.ts`: mainnet `beta-solver` chunks are 335–400,000 sats at 35 bps. `solverFeeSats` rounds the fee up. Leftover change must be 0 or at least 330 sats.',
              '`partialFill.ts`: if the wallet cannot cover the lockup with dust-safe leftover, ₿Fire plans more than one Lightning invoice. Chunk presets are the remaining amount, half, quarter, and the solver minimum.',
              '`partialPayout.ts` / `payoutSweep.ts`: withdrawals split into dust-safe chunks inside the solver min/max. A liquidity failure can split a chunk in half. A budget failure steps the receive amount down.',
              '`coinLife.ts`: an escrow inherits the earliest expiry of its funding coins. Coins must last until `timeoutAt + 48 hours`. Missing or block-height expiries are treated as unsafe. The wallet renews coins that expire too soon.',
              '`liveTerms.ts`: live deadline must leave between 24 hours minus 10 minutes of clock skew and 14 days plus 10 minutes.',
              '`verifyLive.ts` and `health.ts`: Live lock and settlement stay pending until the operator confirms them. Health checks operator `getInfo()` and, on mainnet, the pinned `beta-solver` card plus relay `wss://nostr.arkade.sh`.',
              'Live listings need an Arkade forfeit address. A Lightning Address cannot be pinned as the covenant forfeit script. OpenSats and Brink stay verified Lightning beneficiaries until they publish pinned `ark1` addresses.',
              'Lightning uses `@arkade-os/swap` 0.1.27 with SDK 0.5.25. Mainnet pins `MAINNET_LIGHTNING_CARD` because the public registry does not list that solver yet.',
              'Practice mode never opens the real wallet or sends sats. Demo mode (`VITE_ARKADE_MODE=demo`) keeps operator and Lightning swaps offline.',
            ],
          },
          {
            type: 'p',
            text: 'User-level and cryptographic proof checks are expanded in [Proofs & Verification](/docs/proofs). Module names are also listed in `docs/arkade-primitives.md`.',
          },
        ],
      },
      {
        id: 'v03-arkade',
        heading: 'v0.3 lock on Arkade',
        v03: true,
        glossary: ['VTXO', 'MAD escrow'],
        blocks: [
          {
            type: 'p',
            text: 'A v0.3 goods trade still locks a refundable deposit on both sides. Arkade holds that money as Bitcoin outputs with spending conditions. The operator is the Arkade operator at `https://arkade.computer` on mainnet. It is not a company wallet and not an arbiter. Offchain execution can settle a spend as soon as the operator cosigns; the virtual outputs settle on Bitcoin later, in batches. Virtual outputs expire with their batch, and the wallet renews them. Withdraw settled funds to your Lightning Address right away.',
          },
        ],
      },
    ],
  },
  {
    slug: 'mcp',
    kicker: 'Agents',
    title: 'Agentic Trading & MCP Specification',
    lede: [
      {
        type: 'p',
        text: 'This page is the implementation-ready MCP specification for ₿Fire. The PWA itself does not embed an MCP server. A v1 Node reference scaffold lives in `packages/bfire-mcp`: it reuses `src/protocol` and `src/ark`, defaults spend tools to dry-run planning, and stores agent state on disk. An MCP host should call the same lifecycle as the app: publish a listing, discover and buy, handshake, fund the 2-of-2 MAD VTXO, exchange proofs, settle, and sweep a Lightning payout. The server never becomes an arbiter.',
      },
    ],
    sections: [
      {
        id: 'architecture',
        heading: 'Architecture',
        glossary: ['MCP'],
        nips: ['NIP-07', 'NIP-46', 'NIP-17', 'NIP-44'],
        blocks: [
          {
            type: 'ol',
            items: [
              'The agent holds or requests a Nostr signer (local key, NIP-07, or NIP-46) and a Lightning Address.',
              'Public reads go to Nostr relays for `kind 30402` listings and optional `kind 30403` / `kind 30404` reputation events.',
              'Private trade envelopes travel as NIP-17 gift wraps encrypted with NIP-44, signed by per-trade keys.',
              'Funding and settlement talk to the Arkade operator and, in Live mode, the Lightning swap adapter.',
              'Spend tools require an explicit confirmation gate. Ephemeral trade keys stay isolated from the long-lived identity key.',
            ],
          },
        ],
      },
      {
        id: 'lifecycle',
        heading: 'End-to-end agentic trade lifecycle',
        blocks: [
          {
            type: 'ol',
            items: [
              'Create a listing (`kind 30402`) with price, bond, timeout, fulfillment, and forfeit tags.',
              'Discover and filter listings from relays, then open `/l/:pubkey/:dTag` or legacy `/item/:naddr`.',
              'Buyer sends `trade.offer`. Seller sends `trade.accept` or `trade.decline`. Buyer may send `trade.withdraw` before lock.',
              'Each side funds the embedded wallet if needed, then publishes `trade.fund_psbt`. After both shares match, `trade.fund_finalize` locks the 2-of-2 MAD VTXO.',
              'Buyer sends `trade.delivery_info`. Seller may send `trade.fulfill`. Either side may chat, propose a discount, or request mutual cancel.',
              'Buyer sends `trade.release`. Both devices co-sign the settle leaf and broadcast. Or they settle a split or cancel. After `timeoutAt`, either party may submit forfeit to the pinned destination.',
              'Sweep settled sats to the saved Lightning Address with `payoutSweep`.',
            ],
          },
        ],
      },
      {
        id: 'mcp-tools',
        heading: 'MCP tools mapped to protocol functions',
        glossary: ['MCP'],
        blocks: [
          {
            type: 'table',
            headers: ['Tool', 'Required inputs', 'Maps to', 'Preconditions'],
            rows: [
              ['`bfire_create_listing`', '`title`, `summary`, `priceSats`, `fulfillment`, `lud16`, `forfeit`', '`unsignedListingEvent` / `kind 30402`', 'Price at least 1,000 sats. Live forfeit must resolve to `ark1` / `tark1`.'],
              ['`bfire_list_listings`', 'optional `query`, `fulfillment`, `near`', 'Relay query of `kind 30402`', 'Read-only.'],
              ['`bfire_get_listing`', '`naddr` or `d`', '`listingIdFromShareInput`', 'Read-only.'],
              ['`bfire_start_trade`', '`naddr`, optional `method`, optional `terms`', '`trade.offer`', 'No open trade for this listing unless the listing has `restock`. Offer expires after 24 hours.'],
              ['`bfire_accept_offer`', '`tradeId`', '`trade.accept` with `sellerArkPk`', 'Stage `offered`. Seller only.'],
              ['`bfire_decline_offer`', '`tradeId`', '`trade.decline`', 'Before deposits lock. Seller only.'],
              ['`bfire_lock_escrow`', '`tradeId`, `confirmSpend: true`', '`trade.fund_psbt` then `trade.fund_finalize`', 'Stage `accepted` / `boarding` / `boarded`. Both coin shares required.'],
              ['`bfire_update_delivery`', '`tradeId`, `mode`, `details`', '`trade.delivery_info`', 'Stage `locked` or `rolled`. Buyer only. Details max 2,000 characters.'],
              ['`bfire_mark_fulfilled`', '`tradeId`, optional `details`, optional `photos`', '`trade.fulfill`', 'Locked deposits. Seller only. At most 3 delivery photos.'],
              ['`bfire_send_chat`', '`tradeId`, `text`', '`trade.chat`', 'After the offer. Text max 2,000 characters.'],
              ['`bfire_propose_discount`', '`tradeId`, `buyerSats`, `sellerSats`', '`trade.split_propose`', 'Locked deposits. Amounts must sum to the locked total.'],
              ['`bfire_accept_discount`', '`tradeId`, `confirmSpend: true`', '`trade.split_accept` plus settle `partial`', 'The other party must accept. Live settle needs both Arkade signatures.'],
              ['`bfire_request_cancel`', '`tradeId`, optional `note`', '`trade.cancel_request`', 'Note max 140 characters. After lock, the other party must approve.'],
              ['`bfire_approve_cancel`', '`tradeId`, `confirmSpend: true`', '`trade.cancel_approve` plus settle `cancel`', 'Approver is not the requester.'],
              ['`bfire_release`', '`tradeId`, `confirmSpend: true`', '`trade.release` plus settle `close`', 'Buyer only. Live release waits for operator-confirmed `settleArkTxid`.'],
              ['`bfire_forfeit`', '`tradeId`, `confirmSpend: true`', '`trade.forfeit` / `buildTimeoutForfeitTx`', 'After `timeoutAt`. Destination must match the pinned address.'],
              ['`bfire_sweep_payout`', '`destination`, optional `receiveSats`, `confirmSpend: true`', '`startPayoutSweep` / `runPayoutSweep`', 'Respect solver min/max and dust leftover.'],
              ['`bfire_publish_receipt`', '`tradeId`', '`kind 30403` `bfire-receipt`', 'Trade closed or partially settled.'],
              ['`bfire_verify_escrow`', '`tradeId`', '`verifyLiveFunding` / `verifyLiveSettlement`', 'Read-only operator check.'],
            ],
          },
        ],
      },
      {
        id: 'envelopes',
        heading: 'Nostr trade envelope types',
        nips: ['NIP-17', 'NIP-44'],
        blocks: [
          {
            type: 'p',
            text: 'Every live trade message is a `TradeEnvelope` from `src/protocol/tradeEnvelope.ts`: `bf` (`0.2`), `type`, `tradeId`, `seq`, `lamport`, `prev`, `ackSeq`, `termsHash`, and `body`. Clock fields `clock`, `clockAt`, and `flakeDeadline` are forbidden. The reducer in `tradeReducer.ts` applies these types:',
          },
          {
            type: 'ul',
            items: [
              '`trade.offer`, `trade.accept`, `trade.decline`, `trade.withdraw`',
              '`trade.fund_psbt`, `trade.fund_finalize`',
              '`trade.delivery_info`, `trade.fulfill`, `trade.chat`',
              '`trade.release`',
              '`trade.split_propose`, `trade.split_accept`, `trade.split_decline`',
              '`trade.cancel_request`, `trade.cancel_approve`, `trade.cancel_decline`',
              '`trade.forfeit`, `trade.resync`, `trade.ack`',
            ],
          },
          {
            type: 'p',
            text: '`trade.fund_psbt` body fields are `role`, `sats`, `pubkey`, `address`, `coins`, optional `signedArkTxPsbt` / `signedCheckpointPsbts`, and `fundingAttemptId`. `trade.fund_finalize` body fields are `timeoutAt`, `fundingTxid`, `escrowAddress`, `escrowPkScript`, and `forfeitAddress`. Settlement wraps are a separate payload: `kind: ark.settle`.',
          },
        ],
      },
      {
        id: 'safety',
        heading: 'Idempotency, confirmation gates, and key isolation',
        blocks: [
          {
            type: 'ul',
            items: [
              'Retrying a tool with the same `tradeId` and envelope `seq` must be idempotent. Duplicate rumor ids are ignored by the reducer.',
              'Any tool that moves sats requires `confirmSpend: true` and a human or policy confirmation. Co-signing is consent (`settlementPolicy.ts`).',
              'Spend tools must enforce `solverLimits` min/max, dust leftover, and the live bond / timeout checks in `liveTerms.ts`.',
              'Arkade trade secrets stay in `tradeKeys.ts` / `recoveryStore.ts`. MCP hosts must not log `secretHex`, vault passphrases, or pending-swap invoices.',
              'A Live MCP host must call `verifyLiveFunding` before treating a trade as locked, and `verifyLiveSettlement` before treating it as paid.',
              'Forfeit tools may pay only the pinned destination. Mainnet default remains `bfire@ambosspay.com` / `ark1…flame`.',
            ],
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
            text: `Both sides need to lock within the ${flakeWindowPhrase()} window after the seller accepts. If a trade never locks, funds that never entered escrow stay in the embedded BFire wallet; withdraw them from Wallet. If both deposits are locked and the other person stops responding, wait for the trade timeout. New goods listings use 14 days (\`DEFAULT_TIMEOUT_SEC\`). Older listings that carry no window still read as 48 hours (\`UNSTATED_TIMEOUT_SEC\`). After \`timeoutAt\`, the forfeit path can donate the locked sats to the pinned destination, default \`bfire@ambosspay.com\`. Chat, delivery updates, a discount, or a mutual cancel are the cooperative ways out before that deadline. If one side closes the browser mid-swap, reopen ₿Fire and pending swaps recover automatically.`,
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
            text: 'Yes. Cash App can pay Lightning invoices, and it has a native Lightning Address: `$cashtag` becomes `cashtag@cash.app`. Cash App payout invoices last long enough for the mainnet solver. Save that address on Wallet. See [Lightning Addresses & Payouts](/docs/lightning).',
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
            text: 'Right away. Settled funds land in your temporary embedded Arkade wallet first, so a failed Lightning payout never loses your sats. Withdraw them to your Lightning Address as soon as the trade finishes. Arkade virtual outputs expire with their batch, about 30 days, unless the wallet renews them, so ₿Fire is built for active trades. Auto-withdraw pauses until the escrow lock finalizes. See [Live mainnet trades](/docs/live).',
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
      {
        id: 'v03-faq',
        heading: 'How does a v0.3 trade work?',
        faq: true,
        v03: true,
        glossary: ['v0.3 trades', 'No action needed', 'add money'],
        blocks: [
          {
            type: 'p',
            text: 'Turn on **v0.3 trades** in You → Advanced → For experts. Review the offer, send it, and wait for **Accept the offer**. Both apps stay open for the lock. After that, you can leave and come back. Pay with **It is good, pay the seller**. A full refund from the seller needs **No action needed** from the buyer. A split still asks. Raise the price from the deposit within the cap, or have the buyer add money when both apps support it. Start again at a new price only after the buyer agrees. Save a copy after each lock and change. Withdraw to your Lightning Address when the trade finishes.',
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
