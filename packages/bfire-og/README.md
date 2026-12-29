# bfire-og

Tiny read-only Open Graph preview service for ₿Fire listing links. It looks up public `kind 30402` listings on ₿Fire's default relays and returns crawler HTML plus a 1200×630 Foundry Fireside sales card. Cards are drawn with bundled fonts and rasterized by `@resvg/resvg-js`. No secrets, no writes, no audio.

The PWA stays a static site. Caddy sends `/og/l/*` here, and `/l/*` here only when the `User-Agent` is a link-preview crawler.

## Run

```bash
cd packages/bfire-og
npm install
npm test
npm run build
CACHE_DIR=./cache PORT=8796 npm start
```

- `GET /health` → `{"ok":true}`
- `GET /l/:pubkey/:dTag` → Open Graph HTML
- `GET /og/l/:pubkey/:dTag.png` → 1200×630 PNG

Relay lookup returns as soon as the first relay yields a matching `kind 30402` listing, with a 2000ms overall cap. A crawler HTML hit starts a background PNG render so the follow-up `/og/l/...png` request is usually already warm. Each request logs one stdout line (`GET /l/... 200 142ms cache=miss ua="Twitterbot/1.0"`).

If relays time out or the listing is missing, HTML falls back to `https://bfire.org/og.jpg` and the site description. The process does not 500 on crawlers.

## Environment

| Variable | Default |
| --- | --- |
| `HOST` | `127.0.0.1` |
| `PORT` | `8796` |
| `CACHE_DIR` | `/opt/bfire-og/cache` |
| `BFIRE_OG_RELAYS` | ₿Fire default public relays |
| `RELAY_TIMEOUT_MS` | `2000` |
| `IMAGE_TIMEOUT_MS` | `3000` |
| `IMAGE_MAX_BYTES` | `5242880` |

## Deploy on boltdash

See `deploy/bfire-og.service` and `deploy/Caddyfile.bfire-og.snippet`. Copy the built `dist/` plus production `node_modules` into `/opt/bfire-og`. The unit binds `127.0.0.1:8796` as `deploy`, with `NODE_OPTIONS=--max-old-space-size=96`, `MemoryHigh=96M`, and `MemoryMax=140M`.

Fonts in `fonts/` are subset Newsreader, Archivo, Source Code Pro, and a Bitcoin-sign subset of Noto Sans, all under the SIL Open Font License.
