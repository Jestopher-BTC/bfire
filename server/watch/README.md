# BFire watcher

It protects v0.3 trades while the traders' apps are closed. The reason and the rules are in [section 8.3 of the contract](../../docs/protocol/bond-escrow-arkade-1.md).

- **What it does.** An app sends the outpoint of the newest contract output, or of the settlement. The watcher gets the path from the operator, checks each signature, and saves it. If an older output or a checkpoint comes to Bitcoin, it publishes the next transactions in time.
- **What it cannot do.** It has no trader keys. It can only publish transactions that both traders signed.
- **What it knows.** The outpoints and amounts of the trades, and the network address of the request.
- **What it pays.** Miner fees from its own wallet. The limit is half of the trade value for one trade, and `DAY_FEE_LIMIT` for all trades together in 24 hours.

One device is sufficient, so the traders' apps also do this check when they are open.

## Install

Build it on your computer from the root of the repo. The result is one file.

```bash
npm ci && npm run build:watch
scp dist-watch/index.js deploy/bfire-watch.service SERVER:/tmp/
```

Then, on the server. Node 22 or newer is necessary.

```bash
sudo mkdir -p /opt/bfire-watch && sudo cp /tmp/index.js /opt/bfire-watch/index.mjs
sudo cp /tmp/bfire-watch.service /etc/systemd/system/
sudo useradd --system --no-create-home --shell /usr/sbin/nologin bfire-watch
sudo install -d -o bfire-watch -g bfire-watch -m 700 /var/lib/bfire-watch
sudo -u bfire-watch STATE_DIR=/var/lib/bfire-watch node /opt/bfire-watch/index.mjs init
sudo systemctl enable --now bfire-watch
curl -s http://127.0.0.1:8797/watch/v1/health
```

The service has its own user. Its folder has the key of the fee wallet, so no other service or login can read it.

`init` makes the key of the fee wallet on the server and shows its address. Send **three separate payments** to that address: a higher fee for a step that waits needs a coin that is not in use. Add the text of `deploy/Caddyfile.bfire-watch.snippet` to the `bfire.org` block, and reload Caddy.

Back up `/var/lib/bfire-watch`. It has the key of the fee wallet and the saved paths. If the operator is gone, only a saved path can protect a trade.

```bash
sudo -u bfire-watch STATE_DIR=/var/lib/bfire-watch node /opt/bfire-watch/index.mjs status
sudo -u bfire-watch STATE_DIR=/var/lib/bfire-watch node /opt/bfire-watch/index.mjs withdraw ADDRESS
```

## Settings

| Name | Default | Use |
| --- | --- | --- |
| `NETWORK` | `bitcoin` | Or `mutinynet` |
| `STATE_DIR` | `./watch-state` | The key and the saved trades |
| `HOST`, `PORT` | `127.0.0.1`, `8797` | |
| `EXPLORER_URL` | `https://mempool.space/api` | The view of Bitcoin. Do not use an explorer of the Arkade operator, because the watcher must also see an attack that the operator helps |
| `CHECK_SECONDS` | `3600` | One quarter of the shorter delay, or less. The delays are 7 days on the main network |
| `DAY_FEE_LIMIT` | `50000` | Sats for all trades in 24 hours |
| `WALLET_LOW`, `WALLET_HIGH` | `20000`, `200000` | An alert below and above these |
| `MIN_TRADE_SATS` | `1000` | Smaller trades are refused |
| `MAX_TRADES`, `MAX_PATH` | `5000`, `400` | |
| `ALERT_URL` | none | Alerts go here as text, for example an ntfy topic |
| `HEARTBEAT_URL` | none | Called each minute while all is well. Use a service that tells you when the calls stop, because a server that is down cannot tell you |

## Web address

- `POST /watch/v1/trades` gives `{"watching": true, "until": 1801610492}`. Repeat it freely. Send it again after each amendment and after the settlement.
- `GET /watch/v1/health` gives status 200, or 503 if a check is late, a file is damaged or the fee wallet is low. It is only for the server itself. Caddy does not show it to the public.

```json
{
  "txid": "...", "vout": 0,
  "terms": { "buyer": "...", "seller": "...", "deadline": 1798560518, "exitDelay": 605184 }
}
```

`terms` has the two script keys (`signers` of the contract), the deadline and the exit delay. The watcher calculates the contract output from them and the pinned operator key. This must be the output itself or, after an amendment or a settlement, the contract output that it spends. The script keys are new for each trade, so they do not show who the traders are.

## Fees

- Each step pays the current estimate, and at most an equal share of the limit. A step that waits one hour pays 1.5 times more.
- If Bitcoin refuses a fee as too low, the next try for that transaction comes after 5 minutes. It pays what Bitcoin asked for, or 1.5 times more. It can use all of the limit except the estimate for the later steps. After one day, it keeps only 1 sat for each vB of them.
- A fault of the explorer or of the fee wallet never raises the fee.
- A refused fee was not paid, so it does not count for the limits. After an uncertain answer it counts, because the transaction can still arrive.

## Known limits

- **An attacker can waste fees.** A person who trades with themselves can make the watcher pay miner fees. They gain nothing, but they can use the day limit. The limit for each trade, the day limit and the size of the wallet bound this. Each trader's app has its own day limit for the same reason.
- **An attacker can fill the list.** A person can lock their own coins in a contract with themselves. Each entry needs a real contract output of `MIN_TRADE_SATS` or more, and one address can add 60 in one hour.
- **A trade can stay after its expiry.** The watch ends when Bitcoin shows that nothing can come back, and not at the time that the operator reports. If the operator does not sweep the coins, the trade stays in the list.
- **A small trade can cost too much to protect.** At high fees, half of the value does not pay for the path. The watcher then sends an alert.
