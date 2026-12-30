# Trade store for v0.3

It keeps the v0.3 trades of one user, sends the messages, and does every step that needs no question. No screen uses it yet (package 6).

| File | Job |
| --- | --- |
| `desk.ts` | The steps of the user, and the automatic part |
| `record.ts` | What the device keeps for one trade, and the limits |
| `store.ts` | IndexedDB, with one lock for each trade in all tabs |
| `outbox.ts` | Which messages must go out again, and when |
| `keys.ts` | All keys come from the wallet seed and a name |
| `backup.ts` | One encrypted file with all trades |
| `browser.ts` | Connects the desk to the relays, the wallet, the operator and the watcher |

**Rules for a change here**

1. **Save first.** A signature leaves the device only after the record with it is on disk. Use `write` for messages, and `save` before `submit`.
2. **One task for one trade at a time.** Change a record only inside `change` or `act`. They read it again from the store.
3. **No key in a record.** A record has the names of the keys only.
4. **An error is not an answer.** If the operator does not reply, the state stays as it was.

**For the screens (package 6)**

- `browserDesk` makes the desk, and `runDesk` runs it while the app is open. Use the wallet seed that the vault restores.
- Show the terms before `offer`, `accept` and `approveLock`, and each proposal before `approve` (section 7 of the protocol).
- `record.lockApproved` is false when the seller answered after the offer expired. Ask the buyer again.
- Give `browserDesk` the extensions that the app supports. Send chat and delivery messages with `desk.send`, and read them from `record.received`.
- `record.fault` has the last problem of the automatic part.
- Tell the user to make a new backup after each lock and each change of the terms. The seed alone does not bring back the signatures for the deadline. After a restore, the desk finds the funds of a lock that is newer than the backup. It cannot find the funds after a change of the terms that this device proposed after the backup, because only the lost phone had that message.
- The rest of the wallet must not spend `desk.reserved()`. The v0.2 funding must obey this too before a screen uses the desk. After a restore, the desk moves all wallet coins one time, so first finish a v0.2 funding that is in progress.
- A user must not run the same wallet on two devices at the same time. The lock works in one browser only.

**Checks:** `npx vitest run tests/v03/desk.test.ts`, and `npm run test:v03-store` for the real browser storage.
