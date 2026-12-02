# Security review 2: user-facing findings

**When:** 2026-12-01, the night before the mainnet launch.
**Scope:** the integration branch after the first review's fixes and the core changes (depth-32 tree, 4096-root history, optimized verifier).
**Method:** independent re-review. Proofs of concept were written as tests and kept as regression tests once fixed.

**Result:** no Critical or High findings. Every finding below is fixed, and all of them shipped in the deployed code.

This page covers the findings about user-facing mechanics: the relayer, tickets and perps trading.

| ID | Severity | Area | Status |
|---|---|---|---|
| M-4 | Medium | Relayer: transactions that pass simulation but revert later | Fixed |
| M-5 | Medium | Relayer status endpoint: cost and abuse | Fixed |
| M-6 | Medium | Perps client: market and account data taken on trust | Fixed |
| L-c, L-d | Low | Perps money path: recovery records and plan binding | Fixed |
| L-e | Low | Relayer: Montra price source for fee valuation | Fixed |
| Follow-up | — | Relayer note bans were too long for honest reverts | Fixed |

---

## M-4: transactions that pass simulation but revert later

**Issue.**
- Several request shapes pass the relayer's simulation and then revert on chain a few seconds later, at the relayer's cost.
- Examples: ticket orders whose deadline or expiry is about to pass, and swaps whose router deadline sits inside the calldata.
- The bans on reverted notes lived only in memory, so a restart cleared them.

**Fix.**
- **(a) Deadline headroom:** ticket orders and ticket expiries must have headroom left. Requests without it are refused before simulation.
- **(b) Router deadlines:** deadlines inside router calldata (Universal Router, Ramses, Montra launch router, launchpads) are decoded and need the same headroom, for tickets and for normal swaps.
- **(c) Calldata size:** ticket order calldata has a size cap.
- **(d) Persistent bans:** bans are stored on disk as salted note hashes, never raw nullifiers. They survive a restart and are dropped once the note is seen spent.
- **(e) Circuit breaker:** after repeated on-chain reverts of one kind of transaction, the relayer stops relaying that kind. The monitor alerts on it.

The client library's order time-to-live was raised, so honest tickets keep their headroom.

**Regression tests:**
- `tests/services/relayer/relayer.test.ts`: M-4a–M-4d
- `tests/services/relayer/poc-review2.test.ts`

## M-5: the relayer status endpoint

**Issue.** `/v1/status` long-polls for a transaction hash. Every poll ran its own polling loop against the RPC, and the endpoint shared the main rate-limit bucket.

**Fix.**
- The hash format is checked before any RPC call.
- The endpoint has its own rate-limit bucket.
- All concurrent long polls share one block watcher.

**Regression tests:** `tests/services/relayer/relayer.test.ts`: M-5.

## M-6: the perps client trusted market and account data

**Issue.** The wallet trades on a one-time Hyperliquid account. It took asset ids, prices and account summaries from the API (through our proxy) as given. Wrong data could make it sign an order for the wrong market or at a bad price, or misjudge the account's exposure.

**Fix.**
- **Asset ids are pinned:** known markets have built-in ids, and new markets are pinned when first seen. An id that changes meaning is refused.
- **Price sanity:** an order is refused when the mid price is far from the mark and oracle prices.
- **Confirmation:** the order confirmation names the market and the price.
- **Account data:** summaries that are inconsistent or absurd are refused, and are never used to approve an order.

**Regression tests:**
- `tests/client/hlTrading.test.ts`: "M-6 …"
- `tests/wallet/extension/perps.test.ts`

## L-c, L-d: perps money path

**Issue.** These were robustness gaps in the funding and return jobs:
- a retry could drop the recovery record;
- job actions were not checked against the job's stage;
- the HyperCore `sendAsset` destinations were not bound to the plan;
- the new-account fee was applied to existing accounts.

**Fix.**
- A retry keeps the recovery record.
- Every job action is checked against the stage the job is in.
- `sendAsset` destinations are bound to the plan.
- The new-account fee is counted only for a new account.

**Regression tests:**
- `tests/client/perpsFunding.test.ts`
- `tests/wallet/extension/perps.test.ts`

## L-e: Montra price for fee valuation

**Issue.** The relayer prices some fees through the Montra price API. A hanging or absurd price source could stall requests or over-value a fee.

**Fix.**
- Every price fetch has a timeout.
- A price that is not finite, zero or less, absurd, or that never arrives means "cannot price", and the fee then counts as zero.
- Valid prices are cut by a haircut before they value a fee.

**Regression tests:** `tests/services/relayer/relayer.test.ts`: "L-e …".

## Follow-up: escalating note bans and the wallet's cooldown handling

**Issue.** After M-4(d), a single honest on-chain revert, such as a slippage failure, locked a user's notes until they were spent.

**Fix.**
- Bans now escalate: a short first ban, a longer one for a repeat within a window, and only then a ban until the notes are spent.
- Strike history is kept per salted note hash.
- The relayer answers HTTP 409 `NOTES_COOLDOWN` with a `retryAfter` time.
- The wallet turns that answer into a cooldown error.
- A ticket whose order failed rests until the cooldown ends and is quoted fresh on its next use. In the meantime, clicks fall back to a proof at click.

**Regression tests:**
- `tests/client/ticketDesk.test.ts`
- `tests/services/relayer/relayer.test.ts`: "ban list" and (g)
- `tests/wallet/extension/connect.test.ts`: "a relayer cooldown …"

## Related hardening: client address behind the proxy

The relayer, the bridge keeper's quote proxy and hl-proxy key their rate limits on the last `X-Forwarded-For` hop, which is the hop our reverse proxy appends. They never use the first hop, which the client chooses. Only salted hashes of client addresses are kept, in memory.

**Regression tests:**
- `tests/services/relayer/relayer.test.ts`: (f)
- `tests/services/bridge-keeper/quoteProxy.test.ts`
- `tests/services/hl-proxy/proxy.test.ts`
