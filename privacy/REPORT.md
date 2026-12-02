# Sotto privacy audit: report

**Date:** 2026-12-01, the morning after the mainnet go-live. Read-only audit: no transactions, no server access.

**Method:**
1. **Phase 1, blind outside observer** (`observer.md`, written before any ground truth was opened). Sources: Elysium chain data for the whole test window, the Hyperliquid public API, the code, and a runtime capture of the website.
2. **Phase 2, scoring** against the launch log and raw data (`scoring.md`).
3. **Phase 3, fixes** (below).

## Verdict

**The cryptographic core is as private as intended; the private trading products around it are not yet.**

**What held, measured on mainnet:**
- Hidden-asset transfers revealed no token, no amount and no recipient. Their calldata is the same size as a withdrawal's.
- Deposit note keys are one-time.
- Cross-wallet payments were undetectable: the observer missed all 8 cross-identity transfers.
- Hyperliquid and Relay never see a user IP.
- The website talks to no third party.

**What didn't hold:**
- Meme and swap round trips link through exact public amounts. That stays true with any number of users.
- Every perps account is traceable from its pool funding, through all its trades, to its return note.
- A ticket bug linked two trades made from two installs of the same seed.
- The extension shows the fresh withdrawal address and the perps addresses to the public RPC, from the user's IP.

The test itself was fully attributable for a separate reason: project wallets were used as test endpoints.

**Score:** 33 linkage claims, 31 correct and 2 wrong. Both wrong ones were timing guesses, broken by two wallets acting at the same time. Every claim marked "certain" was right.

## Structural leaks (they persist with many users), ranked

### 1. Exact public swap amounts link trades
- The adapter publishes the exact `amountIn` and `amountOut`. 18-decimal amounts are unique, so an observer can match them by subset sum at any pool size. Three patterns get linked:
  - selling the whole position;
  - a partial-sell leftover sold later;
  - withdrawing the exact swap output or return amount.
- In this run:
  - all 9 meme round trips were linked;
  - two leftover chains were linked, one across 2 hours;
  - the `/vault` withdrawal of exactly 1.041564 USDC was linked to its swap.
- Cause: the non-ticket sell spends the exact balance fraction (`packages/client/src/vaultWallet.ts:943-946`; line 946 on the UX branch). Sell tickets already round to 3 significant digits, but the leftover is later sold or merged and matched exactly.

### 2. Perps accounts are traceable end to end
- Each hop is visible from public data:
  1. The vault funding tx.
  2. The forwarder, named in the `forward` calldata.
  3. Relay. The solver's public Hyperliquid ledger shows a send to a brand-new account within 3 s, carrying the 1 USDC new-account fee.
  4. Every trade on that account, all public. Sotto's builder code marks it as a Sotto account.
  5. The return to Relay, within 1 s.
  6. The In forwarder.
  7. The `complete` calldata, which shows the return note's key, blinding and amount.
- The keeper's random 15–300 s delay and the return delay protect nothing here.
- The account stays unlinked from the user's main wallet only as long as the pool hop holds.
- Position size and profit are public on Hyperliquid. The concept doc's "position sizes are not exposed" overclaims.

### 3. Ticket key reuse (bug)
- `TicketDesk.next` is loaded from local storage with a default of 0 (`ticketDesk.ts:104-105, 300, 315`; `tickets.ts:101-108`).
- A second install of the same seed, or a lost store, therefore re-derives the same `orderSigner`, note key and blinding.
- In the run, the extension's 04:32:10 ticket and the site's 05:01:00 ticket had the same ticket id.

### 4. Client network leaks (from code review)
- **Fresh recipient probed on the public RPC.** Before each withdrawal the extension queries the fresh recipient on Kinetiq's public RPC (`getCode`, `getBalance`, `getTransactionCount`), twice. It does this from the user's IP, together with its reads of the user's public account (`apps/extension/src/background/index.ts:57-61, 501, 559-561`; `popup/popup.ts:569`).
- **Perps forwarders polled every minute.** Forwarders and helpers are polled on the same RPC (`wallet-core/src/perps.ts:983-998, 1150`; `background/index.ts:282-293, 740-780`).
- **Swap quotes go straight to third parties.** KyberSwap and Montra get them directly, with the exact amount and `x-client-id: sotto` (`client/src/kyber.ts:24-33, 70-80`; `uniswap.ts:94-104`).

### 5. What our servers see
- The relayer, keeper and hl-proxy see IP ↔ every private action live, and all of a user's Hyperliquid accounts.
- Their logs are clean, per the code and the launch log's grep.
- The keeper's on-disk job file keeps forwarders, Relay request ids and the return note key for about a day (`services/bridge-keeper/src/keeper.ts:297-309`, `index.ts:120-127`). Its comment "no user data inside" is not accurate.

### 6. Small tags
- `SessionFunded(to)` and the gas-drop tx mark Sotto one-time addresses. This is by design.
- The `shieldTwo` gas-split ratio fingerprints the client: 0.14/0.06 in the extension vs 2/3–1/3 in the client library.
- The `adapterData` size shows the route type.
- A ticket's root age shows when it was proved. A buy ticket proved right after its split tx shares the split tx's root.

## Leaks that fade with users or are test-only
- **Small pool:**
  - deposit → first spend when the pool holds only one person's notes;
  - deposit → swap within 17 s;
  - guessing which wallet acted from time windows. Two wallets acting at the same time already broke two of the observer's guesses.
- **Test hygiene:**
  - a project wallet was used as the test user;
  - the second wallet was funded by it;
  - fresh, session and test addresses were swept back to project wallets within seconds.
  - This permanently and publicly ties every test address to the project wallets. It is not a product leak.
  - For future tests: fund from unrelated sources and never consolidate into project wallets.
- **User behaviour:** withdrawing to the depositing address and then re-depositing.

## Fixes, ranked

None of these needs a contract change. The fields the contracts make visible are inherent to public adapters, a public bridge and named sessions.

**Status (2026-12-01).** All eight fixes are implemented and tested on the privacy-fix branch; their regression tests are in `tests/` (for example `tests/client/ticketKeyReuse.test.ts`, `tests/client/seedCounters.test.ts`, `tests/client/publicExits.test.ts`, `tests/client/smallTags.test.ts`, `tests/client/quoteProxy.test.ts`, `tests/services/bridge-keeper/store.test.ts`, `tests/services/bridge-keeper/swapProxy.test.ts`, `tests/wallet/extension/privacyAudit.test.ts`). "Fixed, deploying" means the code is done and the server-side part (the keeper's job store and quote proxy) is being rolled out to the live services.

| # | Fix | Where | Effort | Type | Status |
|---|---|---|---|---|---|
| 1 | Pick the ticket index at random (CSPRNG, like `oneTimeKey()`), or derive it from the input note's commitment plus a random nonce. Skip ticket ids already seen in `TicketSwap` events. Audit other seed-derived counters for the same restart-at-0 risk. | `ticketDesk.ts:104-105, 300, 315`; `tickets.ts:ticketKeys` (both repos) | S | off-chain, bug | Fixed |
| 2 | Decide the gas drop without an RPC probe. Wallet-generated fresh address: set it locally. Address the user typed: ask the user, or let the relayer decide (it already checks `getCode`). | `background/index.ts:57-61, 501, 559-561`; `popup/popup.ts:569`; also check the site's `siteConnect.ts:181` caller | S | off-chain | Fixed |
| 3 | Rounding policy for public exits (sell, withdraw, return withdrawal): round down to 2–3 significant digits, with a random choice among nearby round values. Never spend an exact leftover on its own. Warn when a typed amount equals a known public amount. | `vaultWallet.ts:943-946`, the withdraw path, UI in the extension and site | M | off-chain | Fixed |
| 4 | Route KyberSwap/Montra quotes through our server and drop the client-side `x-client-id`. Get forwarder state from the keeper instead of client RPC polling. Offer the client library's `fetch` hook for Tor/OHTTP as a setting. | `client/src/kyber.ts`, `uniswap.ts`, `wallet-core/src/perps.ts:983-998, 1150`, `background/index.ts:282-293` | M | off-chain | Fixed, deploying |
| 5 | Keeper: persist only what a restart needs, delete jobs once done, encrypt the file at rest, fix the comment. Document that the services see IP ↔ action live. | `bridge-keeper/src/keeper.ts:297-309`, `index.ts:120-127` | S | off-chain | Fixed, deploying |
| 6 | Perps honesty: release builds already use 100/500/1,000/5,000 USDC nominals; keep the test value 12.5 out. Round return withdrawals. UI copy: the trades are public and visibly funded from the pool. The planned HyperEVM route doesn't change this; only volume helps. | `perpsFunding.ts`; perps copy in the extension and site | S | off-chain | Fixed |
| 7 | Fixed gas-note size in `shieldTwo`. Apply `minInsertsBeforeProve` plus a random delay to buy tickets too. | `vaultWallet.ts:~545-556`; `ticketDesk.ts` buy proving | S | off-chain | Fixed |
| 8 | Send `Referrer-Policy: no-referrer`, a basic CSP and `frame-ancestors` on every page, not just `/app` and `/wallet`. Check the production service URLs in `connect-src`. | `apps/web/next.config.ts:13-56` | XS | off-chain | Fixed |

## Wallet and UX guidance
- **Pool-size indicator.** Show something like "N deposits of this token in 24 h". When the pool is small, suggest waiting and round amounts.
- **Fresh address by default** for withdrawals. Warn when the recipient is the address the user deposited from.
- **Withdrawal delay option**, e.g. "send at a random time in 1–6 h".
- **Exact-amount warning:** "This equals your earlier buy/return of X; anyone can match them. Use Y?"
- **Perps note:** "This account and its trades are public on Hyperliquid and visibly funded from the Sotto pool. It is not linked to your wallet."
- **Session note:** "The session address is public and marked as a Sotto session."

## Copy guidance for launch
**Can claim:**
- Transfers inside the pool hide the sender, the recipient, the amount and the token. Verified on mainnet.
- Notes and keys never leave the device; the wallet scans the whole pool itself.
- Each perps session is a new Hyperliquid account funded from the pool, not from your wallet.
- Our services don't log or store your IP or addresses. Say "don't store", not "can't see".

**Must say:**
- Deposits and withdrawals are public. Only the link between them is hidden, and only among other users. At launch the pool is small.
- Swaps and memes are public trades by the Sotto adapter. Who traded is hidden, but the amounts are public, and selling exactly what you bought links the two trades. The wallet rounds amounts to help. Concept §8 currently mentions only the token and the route.
- Perps positions, sizes and profit are public on Hyperliquid. Sotto hides whose they are, not what they are. Remove "position sizes are not exposed" from §2.

**Avoid:** "anonymous", "untraceable", "invisible trades", "hidden positions".

## What could not be checked
- **Relay's request API:** it now needs a key. It wasn't needed, because the Hyperliquid ledger was enough.
- **Server-side state:** no server access, so the keeper file, relayer state and real logs went unchecked.
- **Extension traffic at runtime:** checked by reading the code only. The site was captured at runtime.
- **Production site:** Cloudflare headers and beacons, and the production CSP values.
- **Third-party retention:** the logging policies of Kinetiq, KyberSwap and Montra.
- **Builder approvals per Hyperliquid account.**
- **The Economy lane (`transactBatch`):** never exercised on chain.
