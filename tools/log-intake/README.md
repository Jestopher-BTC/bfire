# BFire Mutinynet log intake

This is a tiny Node service for [boltdash](https://test.bfire.org). Testers who opt in on the Mutinynet build POST redacted protocol and sync logs here. Mainnet `bfire.org` never talks to it.

Do not deploy this from CI. These are the exact steps for the Ubuntu host.

## What it stores

- `POST /v1/logs` accepts JSON up to 256 KB from origin `https://test.bfire.org`.
- Each line is appended as NDJSON under `DATA_DIR/YYYY-MM-DD/<deviceId>.ndjson`.
- Files older than 14 days are deleted.
- Admin reads need `Authorization: Bearer $ADMIN_TOKEN`.

The process listens on `127.0.0.1:8798` only. Caddy is the public front door.

## Deploy on boltdash

Node 22 is enough. From a checkout of this repo on your computer:

```bash
scp tools/log-intake/server.mjs tools/log-intake/bfire-log-intake.service tools/log-intake/Caddyfile.snippet SERVER:/tmp/
```

Then on the server:

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin bfire-log-intake
sudo mkdir -p /opt/bfire-log-intake
sudo cp /tmp/server.mjs /opt/bfire-log-intake/server.mjs
sudo chown -R root:root /opt/bfire-log-intake
sudo chmod 755 /opt/bfire-log-intake
sudo chmod 644 /opt/bfire-log-intake/server.mjs

sudo install -d -o bfire-log-intake -g bfire-log-intake -m 700 /var/lib/bfire-log-intake

# 32+ random bytes. Keep this off the app and out of git.
TOKEN=$(openssl rand -hex 32)
printf 'ADMIN_TOKEN=%s\n' "$TOKEN" | sudo tee /etc/bfire-log-intake.env >/dev/null
sudo chmod 600 /etc/bfire-log-intake.env
echo "Save this admin token now: $TOKEN"

sudo cp /tmp/bfire-log-intake.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bfire-log-intake
curl -s http://127.0.0.1:8798/health
```

`/health` should print `{"ok":true}`.

## Caddy on test.bfire.org

Add the contents of `tools/log-intake/Caddyfile.snippet` to the `test.bfire.org` site block, above the static PWA handler:

```
handle_path /api/logs/* {
	reverse_proxy 127.0.0.1:8798
}
```

Then:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

The Mutinynet app posts to same-origin `/api/logs/v1/logs`. Caddy strips `/api/logs`, so the service sees `POST /v1/logs`. No CORS headers are required.

A subdomain such as `logs.test.bfire.org` also works if you reverse-proxy that host to `127.0.0.1:8798` and rebuild the Mutinynet app with `VITE_TESTER_LOG_ENDPOINT=https://logs.test.bfire.org/v1/logs`. Prefer the same-origin path.

## Admin list and download

On the server, or through Caddy if you left `/api/logs/v1/admin/*` proxied:

```bash
# List recent uploads
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://127.0.0.1:8798/v1/admin/logs"

# One device
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://127.0.0.1:8798/v1/admin/logs?device=DEVICE_ID"

# Both participants of one trade
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://127.0.0.1:8798/v1/admin/logs?trade=TRADE_ID"

# Download NDJSON for a device or trade
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  -o trade.ndjson \
  "http://127.0.0.1:8798/v1/admin/logs/download?trade=TRADE_ID"
```

Public Caddy already forwards `/api/logs/*`, so the same admin paths work as `https://test.bfire.org/api/logs/v1/admin/logs` with the bearer token. If you want admin only on localhost, add a Caddy `@admin` matcher that rejects those paths from the public site and keep using `127.0.0.1:8798`.

## Settings

| Name | Default | Use |
| --- | --- | --- |
| `HOST`, `PORT` | `127.0.0.1`, `8798` | Bind address |
| `DATA_DIR` | `/var/lib/bfire-log-intake` | NDJSON day/device files |
| `ALLOWED_ORIGIN` | `https://test.bfire.org` | Browser origin check |
| `ADMIN_TOKEN` | required | Bearer token for GET admin |
| `MAX_BODY` | `262144` | POST body cap in bytes |
| `RATE_LIMIT` | `30` | POSTs per IP per window |
| `RATE_WINDOW_MS` | `60000` | Rate-limit window |
| `RETENTION_DAYS` | `14` | Delete older day folders |

systemd sets `MemoryMax=128M`. The unit reads `ADMIN_TOKEN` from `/etc/bfire-log-intake.env`.

## Logs

```bash
sudo journalctl -u bfire-log-intake -e
sudo systemctl status bfire-log-intake
```

Back up `/var/lib/bfire-log-intake` if you need the tester traces. They expire after 14 days.
