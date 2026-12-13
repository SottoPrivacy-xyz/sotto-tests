# Update 1.0.21: predictions in the extension, and the tests of 1.0.20 and 1.0.21

**Run on:** 2026-12-13, on a Windows 11 workstation, Node.js 24.20.
**Code:** https://github.com/SottoPrivacy-xyz/sotto-client, the commit with extension 1.0.21.

1.0.21 brings Hyperliquid prediction markets (HIP-4 outcome markets) to the Sotto extension. Until now they worked only with the wallet on the Sotto website. This page also covers 1.0.20, which was not published here separately.

## What changed

### 1.0.21

| Change | Tests |
|---|---|
| The extension trades prediction markets. The Predict page on the site asks the extension to check and sign each order, the same way the site wallet does. Before it signs, the wallet checks that the market is live in its own list (read from Hyperliquid, not from the page), that it settles in USDC, that the price is near the market's mark, and that the order is in whole shares. | `wallet/wallet-core/outcomes.test.ts`, `client/hlOutcomes.test.ts` |
| The extension's Perps tab and its full terminal list the prediction shares of the active one-time account: the market and side as the wallet reads them, the number of shares, the price paid, the value now and what the shares pay if that side wins. | `wallet/extension/predictions.test.ts` |
| Prediction shares use the same one-time Hyperliquid account as perps: the same funding from the private balance, the same $5,000 cap, and the same return. "Everything" first offers the shares at the market. | `wallet/wallet-core/outcomes.test.ts` |

The site got two fixes in the same release. On the trading pages, "Unlock Sotto" did nothing when the wallet on the site was locked; it now opens the password field in place. The site also told users of its own wallet to "unlock the extension"; it now names the right wallet. The site's code is not in sotto-client.

### 1.0.20

| Change | Tests |
|---|---|
| Rewards: a claim proves at claim time that the claimant still holds the deposit it claims for. The extension has a Check button that shows the result before a claim. | `wallet/wallet-core/rewardsProof.test.ts` |
| Swaps between private HYPE and tokenized stocks: the price check covers the stock pools, and a merge fee is paid from a note that can pay it. | `client/stockPriceGuard.test.ts`, `client/stockMergeTicketFee.test.ts` |
| The extension's Onchain tab: meme buys and sells with pre-proved tickets, in the extension itself. | `wallet/extension/onchain.test.ts` |
| Speed: the price check reads every pool in one call (9.2 s → 1.15 s in our measurement), receipts are polled every 200 ms, prices are read when a token is shown, and proofs run in the offscreen document by default with a fallback. | `client/rpcBatch.test.ts`, `client/receipt.test.ts`, `client/priceWatch.test.ts`, `client/priceStale.test.ts`, `client/warmSync.test.ts`, `client/upkeep.test.ts` |

## Test suites

Command, from the root of sotto-client:

```
pnpm install && pnpm test
```

| Package | Tests | Result |
|---|---|---|
| Client library (`packages/client`) | 447 | 444 passed, 3 skipped |
| Wallet core (`packages/wallet-core`) | 324 | 324 passed |
| Browser extension, unit (`apps/extension`) | 235 | 235 passed |
| Relayer | 78 | 78 passed |
| Bridge keeper | 51 | 51 passed |
| RPC helpers (`packages/rpc`) | 25 | 25 passed |
| Indexer | 19 | 19 passed |
| hl-proxy (Hyperliquid proxy) | 15 | 15 passed |
| **Total** | **1,194** | **1,191 passed, 0 failed, 3 skipped** |

The client library, wallet core, extension and hl-proxy also typecheck with no errors. The extension builds as version 1.0.21.

The prediction tests run against a simulated Hyperliquid that signs with the real client code, sends every request through the real hl-proxy checks, and uses a trimmed capture of the real mainnet outcome markets (`client/fixtures-hl-outcomes.json`).

The copies in `tests/` of this repository were refreshed to the current sotto-client versions. The runnable versions are in sotto-client.

## Checks against the live site

| Check | Result |
|---|---|
| The release build of extension 1.0.21, with a test phrase and no funds, connected to https://sottoprivacy.xyz/app/predict | Connected. The extension reported the capability `hlOutcomes`. The page showed the order ticket with no "update the extension" notice. |
| The wallet on the site, locked, on a trading page: "Unlock Sotto" | The password field opened in place. After the password, the page showed the unlocked wallet. |

## Not covered by this run

- No prediction trade with real funds was made in this run. Orders, fills, settlement and the return were tested against the simulated Hyperliquid described above.
- Chrome Web Store review of 1.0.21 is pending. Until the store publishes it, installed extensions stay on their current version, and the Predict page asks them to update or to use the wallet on the site.
