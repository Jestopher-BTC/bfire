# Log intake patch for boltdash

This folder holds the intake server that belongs at `/opt/bfire-log-intake/server.mjs`. Do not deploy it from CI. Live trades keep running while you copy the file.

The patch:

- Rate-limits each `deviceId` (30 POSTs per minute) so a phone and a laptop on the same home IP do not share one bucket. A higher per-IP ceiling still caps a flood of fake device ids.
- Returns a `reason` with every rejection (`origin`, `ip`, `device`, `too-large`, `secret`, `invalid-json`, `device-id`).
- Treats a redacted secret field such as `"arkSecretHex":"[redacted]"` as safe. It still rejects a real nsec or an unredacted secret value.

## Copy-paste on your computer

From a checkout of this branch:

```bash
scp deploy/bfire-log-intake/server.mjs SERVER:/tmp/bfire-log-intake-server.mjs
```

## Copy-paste on boltdash

```bash
sudo cp /opt/bfire-log-intake/server.mjs /opt/bfire-log-intake/server.mjs.bak
sudo cp /tmp/bfire-log-intake-server.mjs /opt/bfire-log-intake/server.mjs
sudo chown root:root /opt/bfire-log-intake/server.mjs
sudo chmod 644 /opt/bfire-log-intake/server.mjs
sudo systemctl restart bfire-log-intake
curl -s http://127.0.0.1:8798/health
```

`/health` should print `{"ok":true}`.

To roll back:

```bash
sudo cp /opt/bfire-log-intake/server.mjs.bak /opt/bfire-log-intake/server.mjs
sudo systemctl restart bfire-log-intake
```

The Mutinynet app talks to the current intake without this patch. The client fix for the laptop upload does not wait on this deploy.
