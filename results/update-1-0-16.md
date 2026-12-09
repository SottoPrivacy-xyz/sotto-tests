# Update 1.0.16: tests and the browser end-to-end run

**Run on:** 2026-12-09, on a Windows 11 workstation, Node.js 24.20.
**Code:** https://github.com/SottoPrivacy-xyz/sotto-client, the commit with extension 1.0.16.

1.0.16 adds a second route source for swaps from the public address (direct routes on Elysium DEXes, quoted on chain), and takes the wallet back to Home with a notice after a finished action. This page has the test suites of that code and a full end-to-end run of the extension in a real browser.

## Test suites

Command, from the root of sotto-client:

```
pnpm install && pnpm test
```

| Package | Tests | Result |
|---|---|---|
| Client library (`packages/client`) | 389 | 386 passed, 3 skipped |
| Wallet core (`packages/wallet-core`) | 300 | 300 passed |
| Browser extension, unit (`apps/extension`) | 222 | 222 passed |
| Relayer | 78 | 78 passed |
| Bridge keeper | 51 | 51 passed |
| RPC helpers (`packages/rpc`) | 25 | 25 passed |
| Indexer | 19 | 19 passed |
| hl-proxy (Hyperliquid proxy) | 12 | 12 passed |
| **Total** | **1,096** | **1,093 passed, 0 failed, 3 skipped** |

The extension also typechecks with no errors and builds as version 1.0.16.

The timer tests in `packages/rpc` measure real time. On a machine busy with other work, one of them (`reconnect: the socket drops`) can fail on timing; it passes on a quiet run, as above.

### The tests of the new code

Copies are in `tests/` of this repository. The runnable versions are in sotto-client.

| File | What it covers | Tests | Result |
|---|---|---|---|
| `wallet/wallet-core/publicRoutes.test.ts` | The direct route source and how it is chosen: Uniswap v3 (SwapRouter02), Ramses v3 and Montra launch routes, quoted on chain; into HYPE the higher minimum wins; a token out takes a direct route only when KyberSwap has none, and only after a simulation from the account shows its balance rising by at least the minimum (again before signing); transfer-taxed tokens refused (`TRANSFER_FEE`); a changed route at the click stops the swap (`ROUTE_CHANGED`); the swap decoded again before signing, independently of the builder (only the venue's router and the allowed calls, the account as recipient, the quoted tokens, exactly the quoted amount in, a minimum at least the shown one, a sane deadline, the right native value, canonical calldata); a lying RPC cannot get a bad swap signed. Mocked chain and mocked KyberSwap proxy | 25 | 25 passed |
| `wallet/wallet-core/publicSwap.test.ts` | The KyberSwap path of 1.0.15, updated for the second source | 14 | 14 passed |
| `services/relayer/speed.test.ts`, `relayer.test.ts` | After a transaction is sent, nothing may throw: an accepted transaction is never answered as refused | part of the relayer's 78 | passed |

The other copies in `tests/wallet/` were refreshed to the current sotto-client versions.

## Browser end-to-end run

The extension was built and driven in Chromium by Playwright, the same way a person uses it. The files are in `tests/wallet/e2e/`. They run from a checkout of the full Sotto workspace (contracts, services and the extension), because the local run deploys the contracts to a local chain.

| Run | What it covers | Tests | Result |
|---|---|---|---|
| Extension, wallet, perps, connect (`extension`, `wallet`, `perps`, `connect`) | onboarding and unlock, accounts, sends and their previews, perps screens, connecting sites and dApps, the Sites tab and Disconnect, the confirm windows of third-party sites | 27 | 25 passed, 2 need the local chain (run below) |
| Local chain: private flow (`private.e2e.ts`) | a local chain with the contracts, the indexer and the relayer: make private → send privately → withdraw to a fresh address → swap, through the extension's screens; the swap lands back on Home with its notice | 1 | 1 passed |
| Local chain: Sotto Connect (`connect.e2e.ts` with `LOCAL_STACK=1`) | the site API against the same vault: balances, a swap with approval, session tickets buy and sell, third-party payment and swap windows with a real send | 8 | 8 passed (including the 2 above) |
| **Total** | | **28 different tests** | **28 passed, 0 failed** |

The local chain uses anvil's public test keys and the public test phrase only. Nothing in this run touches a public network.

## Not covered by this run

- The direct routes were tested against recorded and mocked chain answers, not with a live swap on mainnet.
