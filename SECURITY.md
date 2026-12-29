# Security Policy

## Supported versions

Security fixes land on the latest `main` and on the live site at [https://bfire.org](https://bfire.org). Older commits and unofficial deployments are not supported.

## Reporting a vulnerability

Please report security issues privately. Do **not** open a public GitHub issue, pull request, or discussion for a security bug.

Use GitHub's **Report a vulnerability** button on this repository's Security tab:

https://github.com/Jestopher-BTC/bfire/security/advisories/new

Include:

- Steps to reproduce
- The impact (what an attacker can do)
- Affected area, if you know it (app, escrow, Lightning, Nostr, preview service, PWA)

Do **not** include private keys, `nsec` recovery keys, vault passphrases, or other secrets in a report. We will never ask you for them.

## Scope

This project is a peer-to-peer commerce PWA. Reports in these areas are especially useful:

- **Escrow and key handling**, including the Arkade 2-of-2 MAD escrow, wallet/session keys, and trade keys
- **Lightning invoice and Lightning Address flows**, including swap-in, swap-out, and LNURL-pay lookups
- **Nostr event signing**, including listings, gift-wrapped trade messages, and signer connections
- **`packages/bfire-og`**, the listing preview service, including SSRF and related fetch/render issues
- **The PWA**, including the service worker, local storage of keys, and the Content-Security-Policy

Out of scope: issues that require a reporter to already control the victim's device or keys, and problems in third-party relays, wallets, or Lightning providers that this repo does not operate.

## Response

We will look at reports on a best-effort basis. There is no bug bounty.
