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
