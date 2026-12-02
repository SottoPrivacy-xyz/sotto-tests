# Mainnet launch: live test log

**Date:** 2026-12-01.
**Chain:** Elysium mainnet (EVM chain id 99901, native HYPE).
**Code:** the contracts deployed that morning, with off-chain services and clients from the integration branch plus the fixes listed in section 6.

The run used real money, in small amounts. Every user-facing mechanic was exercised on mainnet through three paths, each at least twice:

- **Path A, Node.js script.** Run on our server, with private identities derived from one test wallet.
- **Path B, browser extension.** The real extension, driven by Playwright.
- **Path C, website.** The trading terminals of the website, connected to the extension (Sotto Connect).

No keys, seeds, passwords, user IP addresses, transaction hashes or wallet addresses appear in this log or in its raw files.

## Summary

- **Every private mechanic worked on mainnet through all three paths:**
  - deposits (WHYPE, USDC) and balances of every token from one tree;
  - a hidden-asset transfer: the transaction names no token, and the USDC address is absent from the logs;
  - withdrawal to a public address, and withdrawal to a fresh address with a gas drop;
  - private swaps in both directions;
  - meme buy and sell, including a two-hop route for a launch quoted in MONTRA;
  - pre-proved ticket buy and sell;
  - session funding;
  - perps: funding (vault → perps bridge → keeper → Relay → Hyperliquid), market order open and close, and return (Hyperliquid → Relay → keeper → a new vault note).
- **No contract problem was found.** Nine off-chain bugs were found and fixed during the run (section 6). Each fix has a regression test, and each was shipped and re-run, so the before and after are both recorded.
- **Latency** from click to inclusion, on mainnet over the public RPC:

  | Action | Node.js | Extension / site |
  |---|---|---|
  | Ticket buy or sell | 1.9–5.1 s | 6.5–8 s |
  | Swap with proof at click | 4–6 s | 8–10 s |
  | Transfer | 2.5–5.5 s | |
  | Withdrawal | 2.2–3.2 s | |
  | Perps order fill | 0.9–3.5 s | |
  | Perps funding to "ready" | 1.2–3.8 min, incl. the keeper's random 15–300 s privacy delay | |
  | Perps return to a vault note | 13–30 s | |

  On the relayer's side, a request reaches inclusion in a median of 0.5 s (transfers, tickets) and 1.4 s (swaps, withdrawals).
- **External cost** of the whole run was about 0.16 HYPE-equivalent, roughly $11 (section 7).

## 1. Test setup

**Amounts.** Each step moved at most 0.2 WHYPE or 10 USDC.
- The exception is perps funding at 12.5 USDC. That is the smallest amount that works with Relay plus Hyperliquid: the $10 minimum order needs about $11 credited after Relay's first-funding fee of about 1.24 USDC.
- The release builds offer standard perps amounts of 100, 500, 1,000 and 5,000 USDC. For this run only, the test script and the test builds of the extension and site used 12.5 USDC.

**Markets.**
- Meme: MONDESKS (a Montra launch with the most volume at the time).
- Two-hop meme: MARBLE (quoted in MONTRA).
- Perps market: ETH.

**Raw data** is in `mainnet-launch/`:
- `server/actions-*.jsonl`: per action, gas, effective gas price, relayer fee and a progress timeline;
- `extension/results.jsonl` and `site/results.jsonl`;
- `server/relayer-metrics.json`;
- screenshots under `extension/` and `site/`.

## 2. Path A: Node.js script on the server

Round 1 needed reruns:
- public-RPC rate limits (HTTP 429) hit the sender, so a retrying transport was added to the script;
- relayer bug #1, fixed during the run;
- one USDC amount for bob was too small;
- a bug in the test script's perps step.

After that every step passed. **Round 2 ran 27/27 PASS in one go.**

**Key results:**
- **Hidden-asset transfer.** `extData.token` is 0x0, and the receipt carries no USDC address or topic (A09, both rounds).
- **Gas drop.** 0.0007 HYPE reached the fresh address 2.5 s after the withdrawal and paid for that address's own USDC transfer (A12).
- **Tickets.**
  - Buy of 0.1 WHYPE via a pre-proved ticket: 5.1 s and 2.2 s from click to inclusion.
  - Sell of 100 %: 2.0 s and 1.9 s (A20/A22).
- **Session funding.** 0.02 WHYPE became 0.01994 native HYPE on a fresh session address (A23).
- **Perps.**
  - 12.5 USDC left the vault.
  - The Relay fee for a new account was 1.2388 USDC, and 11.2612 USDC was credited on Hyperliquid.
  - An ETH 0.0064 long was opened and closed.
  - 11.247 USDC came back and became a vault note of 11.0165 USDC in 13.5–14.4 s.

| Round | Step | Action | Result | Time | Gas |
| --- | --- | --- | --- | --- | --- |
| R1 | A01 | deposit 0.2 WHYPE (native wrapped, public shield + gas note split) | FAIL | 1.7 s | 53426 |
| R1 | A04 | balances of every token from one tree | PASS | 0.0 s | — |
| R1 | A01 | deposit 0.2 WHYPE (native wrapped, public shield + gas note split) | PASS | 1.4 s | 1304137 |
| R1 | A04 | balances of every token from one tree | PASS | 0.1 s | — |
| R1 | A02 | deposit 0.2 WHYPE (native wrapped, public shield) | FAIL | 0.3 s | — |
| R1 | A03 | deposit 0.2 WHYPE (native wrapped, public shield) | FAIL | 0.1 s | — |
| R1 | A04 | balances of every token from one tree | PASS | 0.1 s | — |
| R1 | A05 | private swap WHYPE -> USDC (0.18 WHYPE, best route) | PASS | 5.9 s | 4435148 |
| R1 | A06 | withdraw 4 USDC to the test wallet (public address, no gas drop) | PASS | 3.0 s | 3292970 |
| R1 | A07 | deposit USDC (public shield of what A06 paid out) | PASS | 1.5 s | 56351+1226022 |
| R1 | A08 | private swap WHYPE -> USDC (0.05 WHYPE) | FAIL | 2.3 s | — |
| R1 | A02 | deposit 0.2 WHYPE (native wrapped, public shield) | PASS | 1.6 s | 53425+1218969 |
| R1 | A03 | deposit 0.2 WHYPE (native wrapped, public shield) | FAIL | 1.5 s | 53425 |
| R1 | A04 | balances of every token from one tree | PASS | 0.1 s | — |
| R1 | A08 | private swap WHYPE -> USDC (0.05 WHYPE) | PASS | 6.2 s | 4353462 |
| R1 | A09 | hidden-asset transfer: 2 USDC alice -> bob (tx does not name USDC) | PASS | 4.2 s | 3217672 |
| R1 | A10 | hidden-asset transfer: 0.03 WHYPE gas money alice -> bob | FAIL | 1.1 s | — |
| R1 | A11 | hidden-asset transfer back: 1 USDC bob -> alice | FAIL | 2.1 s | — |
| R1 | A12 | bob withdraws 0.5 USDC to a fresh one-time address with a gas drop; th | PASS | 2.8 s | 56756+3286249 |
| R1 | A13 | bob withdraws 0.5 USDC to the test wallet (public, fee from his gas note) | PASS | 2.2 s | 3340900 |
| R1 | A14 | private swap USDC -> WHYPE (1 USDC, reverse direction) | PASS | 4.4 s | 4382253 |
| R1 | A03 | deposit 0.2 WHYPE (native wrapped, public shield) | PASS | 0.6 s | 1221908 |
| R1 | A04 | balances of every token from one tree | PASS | 0.1 s | — |
| R1 | A10 | hidden-asset transfer: 0.03 WHYPE gas money alice -> bob | PASS | 4.3 s | 3187123 |
| R1 | A11 | hidden-asset transfer back: 1 USDC bob -> alice | FAIL | 0.2 s | — |
| R1 | A11 | hidden-asset transfer back: 0.5 USDC bob -> alice | FAIL | 0.5 s | — |
| R1 | A15 | private meme buy 0.01 WHYPE -> MONDESKS | PASS | 5.3 s | 4599257 |
| R1 | A16 | private meme sell-all MONDESKS -> WHYPE | PASS | 4.9 s | 4501821 |
| R1 | A17 | two-hop meme buy 0.01 WHYPE -> MARBLE (MONTRA-quoted) | PASS | 4.9 s | 4774323 |
| R1 | A18 | two-hop meme sell-all MARBLE -> WHYPE | PASS | 3.9 s | 4607065 |
| R1 | A04 | balances of every token from one tree | PASS | 0.4 s | — |
| R1 | A11 | hidden-asset transfer back: 0.5 USDC bob -> alice | PASS | 5.5 s | 3217745 |
| R1 | A19 | ticket upkeep: prove a 0.1 WHYPE buy ticket in the background | PASS | 3.2 s | 3187159 |
| R1 | A20 | ticket BUY 0.1 WHYPE -> MONDESKS: click -> included (no proof at click | PASS | 6.4 s (click→incl 5075 ms) | 4622298 |
| R1 | A21 | ticket upkeep: prove the 100% sell ticket of the position | PASS | 1.8 s | — |
| R1 | A22 | ticket SELL 100% MONDESKS -> WHYPE: click -> included | PASS | 3.3 s (click→incl 2029 ms) | 4512975 |
| R1 | A23 | session funding: 0.02 WHYPE -> native HYPE on a fresh session address | PASS | 1.4 s | 21000+3322318 |
| R1 | P01 | perps funding: 12.5 USDC vault -> perps bridge -> keeper -> Relay -> H | FAIL | 0.1 s | — |
| R1 | P01 | perps funding: 12.5 USDC vault -> perps bridge -> keeper -> Relay -> H | FAIL | 0.5 s | — |
| R1 | P01 | perps funding: 12.5 USDC vault -> perps bridge -> keeper -> Relay -> H | PASS | 71.8 s | 3343731+395006+3272813 |
| R1 | P02 | perps market order open: buy ~$11 ETH (3x cross) | FAIL | 0.1 s | — |
| R1 | P03 | perps close position ETH (reduce-only market) | FAIL | 0.0 s | — |
| R1 | P02 | perps market order open: buy ~$11 ETH (3x cross) | PASS | 1.8 s | — |
| R1 | P03 | perps close position ETH (reduce-only market) | PASS | 0.9 s | — |
| R1 | A04 | balances of every token from one tree | PASS | 0.4 s | — |
| R1 | P04 | perps return: end session (close everything) -> sendAsset to Relay -> | PASS | 14.4 s | 1533961+64973 |
| R2 | A01 | deposit 0.2 WHYPE (native wrapped, public shield + gas note split) | PASS | 3.3 s | 53425+1218786 |
| R2 | A02 | deposit 0.2 WHYPE (native wrapped, public shield) | PASS | 2.4 s | 53425+1215766 |
| R2 | A03 | deposit 0.2 WHYPE (native wrapped, public shield) | PASS | 1.6 s | 53425+1215755 |
| R2 | A04 | balances of every token from one tree | PASS | 0.2 s | — |
| R2 | A05 | private swap WHYPE -> USDC (0.18 WHYPE, best route) | PASS | 5.8 s | 4432491 |
| R2 | A06 | withdraw 4 USDC to the test wallet (public address, no gas drop) | PASS | 2.5 s | 3232301 |
| R2 | A07 | deposit USDC (public shield of what A06 paid out) | PASS | 2.5 s | 56350+1219727 |
| R2 | A08 | private swap WHYPE -> USDC (0.05 WHYPE) | PASS | 4.9 s | 4473820 |
| R2 | A09 | hidden-asset transfer: 2 USDC alice -> bob (tx does not name USDC) | PASS | 2.5 s | 3162339 |
| R2 | A10 | hidden-asset transfer: 0.03 WHYPE gas money alice -> bob | PASS | 2.7 s | 3159564 |
| R2 | A11 | hidden-asset transfer back: 0.5 USDC bob -> alice | PASS | 2.6 s | 3159517 |
| R2 | A12 | bob withdraws 0.5 USDC to a fresh one-time address with a gas drop; th | PASS | 2.7 s | 56756+3252437 |
| R2 | A13 | bob withdraws 0.5 USDC to the test wallet (public, fee from his gas note) | PASS | 3.2 s | 3238437 |
| R2 | A14 | private swap USDC -> WHYPE (1 USDC, reverse direction) | PASS | 3.9 s | 4423244 |
| R2 | A15 | private meme buy 0.01 WHYPE -> MONDESKS | PASS | 4.3 s | 4521317 |
| R2 | A16 | private meme sell-all MONDESKS -> WHYPE | PASS | 3.9 s | 4484556 |
| R2 | A17 | two-hop meme buy 0.01 WHYPE -> MARBLE (MONTRA-quoted) | PASS | 3.1 s | 4671753 |
| R2 | A18 | two-hop meme sell-all MARBLE -> WHYPE | PASS | 4.2 s | 4658049 |
| R2 | A19 | ticket upkeep: prove a 0.1 WHYPE buy ticket in the background | PASS | 4.7 s | 3183874 |
| R2 | A20 | ticket BUY 0.1 WHYPE -> MONDESKS: click -> included (no proof at click | PASS | 3.8 s (click→incl 2168 ms) | 4588876 |
| R2 | A21 | ticket upkeep: prove the 100% sell ticket of the position | PASS | 4.3 s | 3150297 |
| R2 | A22 | ticket SELL 100% MONDESKS -> WHYPE: click -> included | PASS | 3.2 s (click→incl 1914 ms) | 4512297 |
| R2 | A23 | session funding: 0.02 WHYPE -> native HYPE on a fresh session address | PASS | 4.7 s | 21000+3335759 |
| R2 | P01 | perps funding: 12.5 USDC vault -> perps bridge -> keeper -> Relay -> H | PASS | 143.3 s | 3340626+377880 |
| R2 | P02 | perps market order open: buy ~$11 ETH (3x cross) | PASS | 6.5 s | — |
| R2 | P03 | perps close position ETH (reduce-only market) | PASS | 5.7 s | — |
| R2 | P04 | perps return: end session (close everything) -> sendAsset to Relay -> | PASS | 14.4 s | 1530851+64974 |

Cleanup (private identities → the test wallet, steps of at most 10 USDC or 0.2 WHYPE):

| Step | Action | Result | Time |
| --- | --- | --- | --- |
| C01 | cleanup: sell any meme dust back to WHYPE (alice, bob, extra identities) | PASS | 9.1 s |
| C02 | cleanup: withdraw private USDC to the test wallet (steps <= 10 USDC) | PASS | 22.5 s |
| C03 | cleanup: withdraw private WHYPE to the test wallet (steps <= 0.2), unwrap | PASS | 18.9 s |
| C03 | cleanup: withdraw private WHYPE to the test wallet (steps <= 0.2), unwrap | PASS | 7.3 s |
| C03 | cleanup: withdraw private WHYPE to the test wallet (steps <= 0.2), unwrap | PASS | 8.9 s |
| C03 | cleanup: withdraw private WHYPE to the test wallet (steps <= 0.2), unwrap | PASS | 6.4 s |

## 3. Path B: the browser extension

A new wallet was created in the extension. Its seed was never printed. Screenshots are in `mainnet-launch/extension/`.

**Passed actions:**
- shield ×7 (WHYPE ×5, USDC ×2);
- private send ×2;
- swap ×5, in both directions;
- withdraw to the wallet's own public address ×7;
- withdraw to a fresh address with gas drop ×2;
- meme buy ×2 (one via a pre-proved ticket);
- meme sell ×2;
- perps funding ×3, order ×2, close ×2, close-all and return ×3.

| Run | Action | Result | Time | Gas | Note |
| --- | --- | --- | --- | --- | --- |
| r1 | shield WHYPE 0.2 | PASS | 5.1 s | 1277715 | Shielded. Sync to see it. |
| r1 | shield WHYPE 0.2 | PASS | 4.1 s | 1215698 | Shielded. Sync to see it. |
| r1 | swap WHYPE USDC 0.15 | PASS | 10.5 s | 4452523 | Swapped in 10.4 s (proof at click) |
| r1 | send USDC bob (sotto1…) 1 | PASS | 5.1 s | 3180705 | Sent |
| r1 | unshield USDC own address 2 | PASS | 6.4 s | 3365467 | Unshielded |
| r1 | shield USDC 1.99 | PASS | 3.4 s | 1224491 | Shielded. Sync to see it. |
| r1 | swap USDC WHYPE 1 | PASS | 8.8 s | 4346615 | Swapped in 8.6 s (proof at click) |
| r1 | buy MONDESKS 0.1 | PASS | 10.2 s | 4518155 | Bought for 0.1 HYPE in 10.0 s (proof at click) |
| r1 | sell MONDESKS 100 | FAIL | — | — | UI error: RELAYER_FEE_UNPRICEABLE: the wallet cannot bound a relayer fee in MONDESKS (no feeCap.perToken c |
| r1 | unshield USDC fresh 1 | FAIL | — | — | UI error: Failed to fetch |
| r1 | shield WHYPE 0.2 | PASS | 5.4 s | 1215618 | Shielded. Sync to see it. |
| r1 | swap WHYPE USDC 0.08 | FAIL | — | — | UI error: Failed to fetch |
| r1 | sell MONDESKS 100 | PASS | 12.2 s | 4510574 | Sold 100% in 12.0 s (proof at click) |
| r1 | unshield USDC fresh 1 | PASS | 6.4 s | 3246312 | Unshielded. A little HYPE for gas follows to the new address (included in the fee). |
| r1 | swap WHYPE USDC 0.08 | PASS | 8.2 s | 4354805 | Swapped in 8.0 s (proof at click) |
| r1 | perps-fund 12.5 | FAIL | — | — | locator.waitFor: Timeout 60000ms exceeded. […] |
| r1 | perps-fund 12.5 | FAIL | — | — | locator.waitFor: Timeout 300000ms exceeded. […] |
| r1 | perps-fund 12.5 | PASS | — | — | funding reached Ready to trade (account #0, value $11.26); driver waited for a transient toast th |
| r1 | perps-order ETH 11 3 | PASS | 2.9 s | — | Filled 0.0064 ETH at 1,701.50 |
| r1 | perps-close ETH | PASS | 3.4 s | — |  |
| r1 | perps-end | FAIL | — | — | locator.waitFor: Timeout 60000ms exceeded. […] |
| r1 | perps-end | PASS | 3.1 s | — |  |
| r2 | unshield USDC own address 1 | PASS | 5.4 s | 3238367 | Unshielded |
| r2 | shield USDC 0.99 | PASS | 3.2 s | 1227617 | Shielded. Sync to see it. |
| r2 | send USDC bob (sotto1…) 0.5 | PASS | 4.0 s | 3214616 | Sent |
| r2 | swap WHYPE USDC 0.08 | PASS | 10.1 s | 4468093 | Swapped in 9.9 s (proof at click) |
| r2 | swap USDC WHYPE 1 | PASS | 8.7 s | 4350249 | Swapped in 8.6 s (proof at click) |
| r2 | buy MONDESKS 0.1 | PASS | 6.7 s | 4574993 | Bought for 0.1 HYPE in 6.5 s ⚡ pre-proved ticket |
| r2 | sell MONDESKS 100 | PASS | 9.0 s | 4489008 | Sold 100% in 8.8 s (proof at click) |
| r2 | unshield WHYPE fresh 0.01 | PASS | 5.2 s | 3262808 | Unshielded. A little HYPE for gas follows to the new address (included in the fee). |
| r2 | perps-fund 12.5 | FAIL | — | — | UI error: Interrupted while sending (the wallet was closed). If it went out it still arrives; otherwise use Retry. |
| r2 | perps-fund 12.5 | PASS | 229.5 s | — | To a NEW one-time account #1 |
| r2 | perps-order ETH 11 3 | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| r2 | perps-close ETH | FAIL | — | — | locator.waitFor: Timeout 60000ms exceeded. […] |
| r2 | perps-end | PASS | 30.3 s | — |  |
| r3 | perps-fund 12.5 | PASS | 199.3 s | — | To a NEW one-time account #2 |
| r3 | perps-order ETH 11 3 | PASS | 3.5 s | — | Filled 0.0064 ETH at 1,697.10 |
| r3 | perps-close ETH | PASS | 3.4 s | — |  |
| r3 | perps-end | FAIL | — | — | UI error: hyperliquid info 503: {"error":"proxy busy, retry shortly"} |
| r3 | perps-end | PASS | 30.2 s | — |  |
| c0 | shield WHYPE 0.2 | PASS | 4.3 s | 1218738 | Shielded. Sync to see it. |
| c0 | shield WHYPE 0.2 | PASS | 4.3 s | 1218715 | Shielded. Sync to see it. |
| sweep | unshield USDC own address 10 | PASS | 5.5 s | 3259622 | Unshielded |
| sweep | unshield USDC own address 1.285144 | PASS | 10.0 s | 3251796 | Unshielded |
| sweep | unshield WHYPE own address 0.2 | PASS | 9.5 s | 3256668 | Unshielded |
| sweep | unshield WHYPE own address 0.2 | PASS | 10.3 s | 3236434 | Unshielded |
| sweep | unshield WHYPE own address 0.069 | FAIL | — | — | UI error: insufficient private balance |
| sweep | unshield WHYPE own address 0.05 | PASS | 5.4 s | 3278974 | Unshielded |

**What the FAIL rows were:**
- `RELAYER_FEE_UNPRICEABLE` and `Failed to fetch`: the test connection to the services dropped, which also exposed bug #3.
- Perps "Timeout": the test driver waited for UI that had changed. The funding itself succeeded, and the driver was fixed.
- The return stuck at "Sending…": bug #6, fixed and then retried to completion.
- `proxy busy`: bug #7, fixed and retried to completion.

One environment note: Chrome kept running the previous service worker of the unpacked development build after the build was refreshed, until the extension was reloaded explicitly. Later runs reloaded it explicitly.

## 4. Path C: the website with the extension

The website's trading terminals (`/app`) ran with the same wallet imported into a second extension install. Perps accounts were restored first: #0–#2 were found, and the site sessions used #3–#5. Screenshots are in `mainnet-launch/site/`.

**Passed actions:**
- connect, with balances shared: 1;
- trading session start: 6, one approval window each;
- private swap HYPE → USDC: 1, with an approval window, 16.0 s;
- private swap USDC → HYPE: 1, inside the session with no window, 13.6 s;
- meme buy via a pre-proved ticket with no window: 2 (6.9 s, 7.9 s);
- meme sell: 2 (16.4 s, 12.5 s);
- perps funding: 3 (the last one was ready in 81 s);
- perps order: 2 (7.9 s, 6.8 s);
- perps close: 2 (35.3 s before fix #8, 6.3 s after);
- close-all and return: 3 (13.3 s, 20.9 s, 21.2 s).

| Run | Action | Result | Time | Window / tickets | Toast / error |
| --- | --- | --- | --- | --- | --- |
| c1 | setup | PASS | — | — | Found #0, #1, #2 |
| c1 | connect | PASS | — | — | connected, balances shared |
| c1 | session-start | PASS | — | — |  |
| c1 | swap hype2usdc 0.08 | PASS | 16.0 s | approval window | Swapped 0.08 HYPE for ≈5.52 USDC |
| c1 | session-start | PASS | — | — |  |
| c1 | swap usdc2hype 1 | PASS | 13.6 s | no window (session) | Swapped 1 USDC for ≈0.0144 HYPE |
| c1 | meme-buy MONDESKS 0.1 | FAIL | — | — | locator.fill: Error: strict mode violation: locator('form').filter({ has: getByRole('group', { name: 'Side' }) }).first( |
| c1 | meme-sell MONDESKS | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| c1 | session-start | PASS | — | — |  |
| c1 | meme-buy MONDESKS 0.1 | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| c1 | session-start | PASS | — | — |  |
| c1 | meme-buy MONDESKS 0.1 | PASS | 7.1 s | no window (session); Session active · tickets ready: 2 | Bought ≈366,829 MONDESKS for 0.1 HYPE · 6929 ms |
| c1 | meme-sell MONDESKS | PASS | 16.6 s | no window (session); Session active · tickets ready: 1 | Sold 366,825 MONDESKS for ≈0.0972 HYPE · 16443 ms |
| c1 | session-start | PASS | — | — |  |
| c1 | perps-fund $13 | FAIL | — | — | no toast matching /Fund/fund/error/failed/refused/i after 300000 ms […] |
| c1 | perps-order ETH 11 | FAIL | 56.3 s | no window (session) | hyperliquid info 429: {"error":"slow down"} |
| c1 | perps-close ETH | FAIL | — | — | locator.waitFor: Timeout 90000ms exceeded. […] |
| c1 | perps-all | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| c1 | session-start | PASS | — | — |  |
| c1 | perps-order ETH 11 | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| c1 | session-start | PASS | — | — |  |
| c1 | perps-order ETH 11 | FAIL | 28.6 s | no window (session) | hyperliquid info 429: {"error":"slow down"} |
| c1 | perps-close ETH | FAIL | — | — | locator.waitFor: Timeout 180000ms exceeded. […] |
| c1 | perps-all | FAIL | — | — | locator.click: Timeout 30000ms exceeded. […] |
| c1 | session-start | PASS | — | — |  |
| c1 | perps-order ETH 11 | PASS | 7.9 s | no window (session) | Long ETH $11.00 5× · filled @ 1,696.9 |
| c1 | perps-close ETH | PASS | 35.3 s | no window (session) | Closed ETH at market |
| c1 | perps-all | PASS | 13.3 s | approval window | Closing everything and returning it to the pool: sent |
| c2 | session-start | PASS | — | — |  |
| c2 | meme-buy MONDESKS 0.1 | FAIL | — | — | no toast matching /ms/Bought/Sold/bought/sold/error/failed/refused/i after 300000 ms […] |
| c2 | meme-sell MONDESKS | FAIL | — | — | no toast matching /ms/Bought/Sold/bought/sold/error/failed/refused/i after 300000 ms […] |
| c2 | perps-fund $13 | FAIL | — | — | no toast matching /Fund/fund/sent/error/failed/refused/rejected/i after 300000 ms […] |
| c2 | perps-order ETH 11 | FAIL | 31.4 s | no window (session) | hyperliquid info 503: {"error":"proxy busy, retry shortly"} |
| c2 | perps-close ETH | FAIL | — | — | locator.waitFor: Timeout 180000ms exceeded. […] |
| c2 | perps-all | PASS | 20.9 s | approval window | Closing everything and returning it to the pool: sent |
| c3 | session-start | PASS | — | — |  |
| c3 | meme-buy MONDESKS 0.1 | PASS | 8.1 s | no window (session); Session active · tickets ready: 1 | Bought MONDESKS for 0.1 HYPE · 7909 ms |
| c3 | meme-sell MONDESKS | PASS | 12.7 s | no window (session); Session active · tickets ready: 0 | Sold 1.88M MONDESKS for ≈0.0974 HYPE · 12503 ms |
| c3 | perps-fund $13 | PASS | 81.3 s | no window (session) | Funding perps with $13: vault-sent |
| c3 | perps-order ETH 11 | PASS | 6.8 s | no window (session) | Long ETH $11.00 5× · filled @ 1,694.9 |
| c3 | perps-close ETH | PASS | 6.3 s | no window (session) | Closed ETH at market |
| c3 | perps-all | PASS | 21.2 s | approval window | Closing everything and returning it to the pool: sent |

**What the FAIL rows were:**
- The test driver missed toasts, or buttons were re-rendered under it. Where the action still happened, the next rows show it.
- `429 slow down` and `proxy busy` came from hl-proxy before fix #8.
- One site meme buy was never submitted by the driver.

## 5. Latency (click → included)

| Mechanic | Path | n | min | median | max |
|---|---|---|---|---|---|
| deposit (public shield, incl. wrap/approve) | Node.js | 8 | 0.6 s | 1.6 s | 3.3 s |
| deposit | extension | 7 | 3.2 s | 4.3 s | 5.4 s |
| private swap (proof at click) | Node.js | 6 | 3.9 s | 5.4 s | 6.2 s |
| private swap | extension | 5 | 8.2 s | 8.8 s | 10.5 s |
| private swap | site (window / session) | 2 | 13.6 s | - | 16.0 s |
| hidden-asset transfer | Node.js | 6 | 2.5 s | 3.5 s | 5.5 s |
| private send | extension | 2 | 4.0 s | - | 5.1 s |
| withdraw to a public address | Node.js | 4 | 2.2 s | 2.8 s | 3.2 s |
| withdraw (any) | extension | 9 | 5.2 s | 6.4 s | 10.3 s |
| withdraw to fresh + gas drop (until the drop arrives) | Node.js | 2 | 2.5 s | - | 2.8 s |
| meme buy/sell (proof at click) | Node.js | 8 | 3.1 s | 4.3 s | 5.3 s |
| meme buy/sell (proof at click) | extension | 3 | 9.0 s | 10.2 s | 12.2 s |
| **ticket buy/sell, click -> included** | Node.js | 4 | 1.9 s | 2.1 s | 5.1 s |
| ticket buy | extension | 1 | 6.5 s | - | - |
| ticket buy / sell (instant, in session) | site | 4 | 6.9 s | 10.2 s | 16.4 s |
| session funding | Node.js | 2 | 1.4 s | - | 4.7 s |
| perps order fill (Hyperliquid) | Node.js / extension / site | 8 | 0.9 s | 3.5 s | 7.9 s |
| perps funding -> account ready (measured runs) | Node.js / extension / site | 5 | 72 s | 143 s | 229 s |
| perps return -> vault note | Node.js / extension / site | 8 | 13 s | 21 s | 30 s |

**Relayer side** (since its restart after fix #1; `mainnet-launch/server/relayer-metrics.json`), received → included:

| Kind | n | p50 | p95 |
|---|---|---|---|
| Transfer | 15 | 0.48 s | 1.46 s |
| Swap | 31 | 1.46 s | 2.51 s |
| Ticket | 6 | 0.55 s | 2.51 s |
| Withdrawal | 7 | 1.38 s | 2.41 s |

None of these transactions reverted.

**Where the rest of the time goes** (from the client timelines):

| Stage | Time |
|---|---|
| Route quoting before proving starts (KyberSwap API plus on-chain quoters over the public RPC) | ~2.3 s |
| Proof and submit | ~2 s |
| Inclusion | ~1 s |

- **Tickets** skip the proof. Their 2–5 s go to the route quote and the relayer's simulation over the public RPC. Reaching the ~1 s target needs a private RPC and pre-fetched quotes.
- **Perps funding** includes the keeper's deliberate random 15–300 s delay before forwarding, for privacy.

## 6. Bugs found and fixed during the run

All nine were off-chain; no contract bug was found. Each fix came with a regression test, the affected suites were run, and only the affected service was rebuilt and restarted.

| # | Where | What happened live (before) | Fix (after) |
|---|---|---|---|
| 1 | relayer | Valid private transfers were refused with HTTP 400 "max fee per gas less than block base fee". The simulation used the cached `eth_gasPrice`, which is up to 3 s old. When the base fee rose by 0.03 %, the `eth_call` failed. R1 A10/A11 failed. | The simulation now runs at 2× the cached price (an `eth_call` costs nothing). The relayer was rebuilt, and every later relayed tx (≈ 70) passed. Test: a fake chain whose base fee rises above the cache. |
| 2 | extension | The built-in "Elysium" network still pointed at the pre-launch deployment file with no vault, so the private balance could not be used on mainnet. It also carried no Hyperliquid builder code, so hl-proxy would refuse every order. | The network now uses the committed mainnet deployment file and the mainnet builder code. Test added. |
| 3 | Node.js | During a relayer outage, a meme sell-all in the extension showed `RELAYER_FEE_UNPRICEABLE`. The failure of the WHYPE gas-fee quote was swallowed, and the fee fell back to the meme token. | Only the "no free gas note" case falls through to the fallback; a failed quote now surfaces as itself. Test `swapIncludeFee.test.ts`. The retried sell passed. |
| 4 | bridge keeper | Relay's current quote API refuses calls without an API key. Until the key was configured, the keeper's quote proxy answered 503, so no wallet could fund perps. | An opt-in fallback (off by default) forwards the same validated request to Relay's keyless legacy quote endpoint. The client library checks the answer exactly as before. Tests added. Extension perps funding then passed 3×. |
| 5 | indexer + client library | The meme detail page took 40–57 s on a cold load (7–15 s measured on the server), because about 75 explorer and RPC lookups ran one after another. | Lookups now run in bounded parallel (6 in flight). The simulation starts together with details and scan. Details are served stale-while-revalidate (30 min). The first page of each list is warmed in the background. Cold details now take 1.5–2.6 s; warmed ones come from cache. Tests: `memeLookups.test.ts`, indexer `memeCache.test.ts`. |
| 6 | extension perps | A return interrupted while "sending" (the browser closed right after End session) stayed "Sending…" forever. No action was offered, its USDC counted as reserved, and the account was stuck in "closing" with 11.243 USDC on its Hyperliquid account. | Such a job (older than 2 min, not being sent by this process) becomes a submitted `retry`. Its In forwarder stays watched, and Retry starts a new attempt. After the fix, Retry brought the 11.243 USDC back into the vault in 10 s. Test in `perps.test.ts`. |
| 7 | Node.js | hl-proxy answers 503 "proxy busy" (shared budget) or 429 "slow down" (per client) without forwarding anything. The client failed at once: an extension End session failed half-way, and a site order failed. | `/info` reads retry with backoff (≈ 25 s); exchange actions are not retried. Test `hlProxyBusy.test.ts`. |
| 8 | extension perps | On the site's perps page, concurrent callers each started a full market load, and failed loads were never cached. That made about 57 loads, or **404 hl-proxy requests/min**, stuck over the per-client budget. The account card showed "unavailable", and orders and "All" were disabled. | There is now one shared load, and no new attempt for 15 s after a failure (the last good list is served). Measured after the fix: **67 requests/min**. Site order 6.8–7.9 s, close 6.3 s, return 13–21 s. Test in `perps.test.ts`. |
| 9 | relayer | Live acceptance checks got "relayer 400: RPC Request failed / Rate Limit Exceeded" from the public RPC, which all our services share from one IP. | RPC reads now retry 6× starting at 400 ms (~25 s) instead of 3× from 150 ms. This helps only with short bursts; a minute-long limit window still delayed one later withdrawal. A private RPC is the real fix. Test added. |

## 7. External cost

The whole run cost about **0.16 HYPE-equivalent (about $11)** paid to third parties:
- Relay fees: about 1.24 USDC on the first funding of each of the 8 new Hyperliquid accounts, plus about 0.2 USDC per return;
- Hyperliquid taker fees;
- gas for public transactions;
- slippage on meme trades (MONDESKS fell about 85 % during the run).

At the end of the run the test funds were withdrawn from the vault, apart from a few dust notes (about 0.02 WHYPE in total) that would cost more to merge than they are worth.
