# BFire

**BFire** ([bfire.org](https://bfire.org)) is a zero-server, zero-arbiter peer-to-peer physical commerce PWA on Nostr and Arkade.

Discovery and messaging use Nostr (`NIP-99`, `NIP-70`, `NIP-40`, `NIP-17`, `NIP-44`, `NIP-89`). Settlement uses an Arkade 2-of-2 MAD Escrow. Users pay with Lightning invoices and `lud16` Lightning Addresses; VTXOs stay in the background.

## Local development

```bash
npm install
npm run dev
npm run build
```

`npm run preview` serves the production build locally.

## Sandbox mode

Sandbox mode is on by default. Open **Sandbox**, then walk buyer and seller through boarding, the atomic `3P` lock, handoff, and close / partial / rollover / timeout forfeit. This lets anyone finish the lifecycle without testnet sats.

Toggle **Sandbox on** / **Live mode** in the app chrome when you want to leave the simulated path.

## What is real vs simulated

- Real: `nostr-tools` listing events (`kind 30402`), `NIP-17` gift wrap / unwrap, `NIP-44` wallet backup, `NIP-19` naddr links, `NIP-70` protected listings, `NIP-40` expiration, `NIP-89` handler metadata, and `@arkade-os/sdk` `MadEscrowVtxo` tapscript + Mutinynet address derivation.
- Simulated in sandbox: Lightning invoice payment, Ark boarding credit, operator co-signatures, and `lud16` auto-sweep.
- Live Mutinynet: the Wallet page can open an ephemeral Arkade wallet against `https://mutinynet.arkade.sh`. Unfunded wallets still derive an address.

### MadEscrowVtxo leaves

1. `settle`: Buyer + Seller + Server
2. `forfeit`: CLTV `timeoutAt` + Server. The client refuses a forfeit unless `outputs[0]` pays the configured donation script.
3. `unilateral`: CSV exit delay + Buyer + Seller

Arkade operator policy currently accepts a fixed set of tapscript shapes. Output pinning is enforced by the BFire client and recorded in the contract params. A later Arkade Script covenant can pin `outputs[0]` on the operator path.

## Protocol defaults

- Bond ratio `1.0x`
- Forfeit / donation: `opensats@npub.cash`
- Relays: Damus, nos.lol, nostr.band, Primal
- Share links: `/item/:naddr`

## License

MIT. See [LICENSE](LICENSE).
