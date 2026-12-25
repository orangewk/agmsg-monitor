# Monitor models

[Decision tracking model and discovery log](findings.md)

## Pairing model

This is a standalone model checked by AnTT, the contract and proof layer of [Rattle](https://github.com/anthropics/rattle/tree/3237c1496/antt). It does not verify the TypeScript, the compiler, the operating system or the identity of a caller.

With the repository and Rattle checked out side by side as `agmsg-monitor` and `rattle`, run the following from this directory with AnTT on PATH.

```sh
antt check --no-cache src
```

The clock uses nonnegative integer milliseconds. Elapsed ticks must be monotone. The host supplies wall time, which may go backwards. The proof covers one advance with arbitrary inputs, so each subsequent advance preserves expiry. JavaScript number bounds are outside the model.

The model tracks one request. The host maps a valid claim and operation nonce to `same`, validates both deadlines, and discards recovery on each stop event. The model assumes those guards and fresh session identifiers. It shows that retrying within the window returns the original session without issuing a second one. A lost response can still require a new pairing if no retry arrives in time.

Run `node --test bridge.test.mts overview.check.cjs` with Playwright and Edge available to check the actual guards and simulate a lost HTTP response.

## Inbox notifications

`Delivery.antt` models one reachable seat, a stable destination and cursor during a retry, and a process that stays alive. The caller classifies transport results and time windows. The model checks what happens on an eligible poll. It cannot guarantee a poll, receipt by a person, or exactly-once delivery. The patch follows `scan` for known handoffs within a channel. The original v1.9.5 policy (`seat-scan`) remains for comparison. Unknown identities use the original cursor.

Apply the full patch to a clean agmsg v1.9.5 checkout, then run the two suites with Node 24.

```sh
node --test --test-concurrency=1 tests/agmsgd_codex_queue.test.mjs tests/agmsgd_claude_code_queue.test.mjs
```
