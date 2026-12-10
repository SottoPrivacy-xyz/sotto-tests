# Update 1.0.19: tests and the fixes from a live perps run

**Run on:** 2026-12-10, on a Windows 11 workstation, Node.js 24.20.
**Code:** https://github.com/SottoPrivacy-xyz/sotto-client, the commit with extension 1.0.19.

On 2026-12-10 we ran the whole private perps path on mainnet with real funds. We funded a one-time Hyperliquid account from the private balance, opened and closed a BTC long, and returned the funds to the private balance. Along the way we hit several problems in the wallet, the site and the market data proxy. 1.0.19 fixes all of them. This page lists each problem, the fix, and the tests that cover it. It also covers 1.0.17 and 1.0.18.

## What was fixed

| Seen on mainnet | Fix | Tests |
|---|---|---|
| A send of a token the relay cannot price failed with "the relay cannot take its fee in this token". The relay takes its fee only in HYPE or USDC, and all of the wallet's private HYPE was held for quick buys. | A send or swap you start takes the fee from a HYPE note held for quick buys when no other note can pay it. Background work (orders, timed exits) still leaves those notes alone. This applies to every token, not only the one in the run. | `client/ticketGasNote.test.ts` |
| A swap from a wallet with no private HYPE was refused with an unclear "refused relayer's terms". | The wallet checks before signing and says what is missing: a little private HYPE for the fee (`NO_FEE_FUNDS`). | `wallet/wallet-core/feeFundsLanding.test.ts` |
| A swap that landed was shown as "service can't be reached". | An error that arrives after the transaction landed is no longer shown as a failure. | `wallet/wallet-core/feeFundsLanding.test.ts` |
| An amount received as a private payment was flagged "this equals an amount of yours that is already public". | Notes someone else sealed to the wallet and private sends are not public amounts. Deposits, swap outputs and withdrawals still are. | `client/receivedNotPublic.test.ts` |
| Perps: when the market data proxy was busy (HTTP 429 / 503), the page lost its data and an order stopped without a word. | The page keeps the last data (marked as stale) and retries after the time the proxy gives (`Retry-After`). An order says why it waits. The proxy now sends `Retry-After`. | `wallet/wallet-core/perpsBusy.test.ts`, `client/hlProxyBusy.test.ts`, `services/hl-proxy/proxy.test.ts` |
| In the extension, swapping private HYPE to HYPE said "No route". | It now says "Same token" and explains how to get plain HYPE (Send to a public address unwraps it). | extension unit suite |
| 1.0.18: an account selected or added in the extension could not be paid privately until the next unlock. | Selecting or adding an account starts its private side at once, so its key is published. | extension unit suite |
| 1.0.17: a meme buy outside a trading session was not counted as a meme trade. | Swaps between HYPE and a meme count as meme trades with or without a session. | wallet-core suite |

The site also got fixes for the same problems: the send form shows the exact balance, has a Max button and says why the button is disabled, and the account swap dialog stays open when you pick a token. The site's code is not in sotto-client.

## Test suites

Command, from the root of sotto-client:

```
pnpm install && pnpm test
```

| Package | Tests | Result |
|---|---|---|
| Client library (`packages/client`) | 400 | 397 passed, 3 skipped |
| Wallet core (`packages/wallet-core`) | 311 | 311 passed |
| Browser extension, unit (`apps/extension`) | 222 | 222 passed |
| Relayer | 78 | 78 passed |
| Bridge keeper | 51 | 51 passed |
| RPC helpers (`packages/rpc`) | 25 | 25 passed |
| Indexer | 19 | 19 passed |
| hl-proxy (Hyperliquid proxy) | 13 | 13 passed |
| **Total** | **1,119** | **1,116 passed, 0 failed, 3 skipped** |

The client library, wallet core, extension and hl-proxy also typecheck with no errors. The extension builds as version 1.0.19.

The copies in `tests/` of this repository were refreshed to the current sotto-client versions. The new ones are `client/ticketGasNote.test.ts`, `client/receivedNotPublic.test.ts`, `client/uniswapEncoding.test.ts`, `wallet/wallet-core/feeFundsLanding.test.ts` and `wallet/wallet-core/perpsBusy.test.ts`. The runnable versions are in sotto-client.

## The live run

| Step | What happened | Proof |
|---|---|---|
| Funding | 100 USDC left the private balance to a one-time forwarder; after a random wait the keeper bridged it; 98.62 USDC was credited on Hyperliquid | https://elysium.kinetiq.xyz/tx/0x714cfda914e38d6edb9017c61f741df41e3b6cdfa09a5dc2a46e63ec650d023c |
| Trading | Long 0.00042 BTC at 47,570, 5x, from the one-time account, then closed | https://app.hyperliquid.xyz/explorer/address/0x0BB1Cac1Db90fB3255e7941C5DE8ECf004b20c3c |
| Return | Everything closed and returned to the private balance as a new note | the same account's history |

## Not covered by this run

- The fixes above were tested against mocked chains and mocked services. The live run found the problems; it ran on 1.0.18, before the fixes.
