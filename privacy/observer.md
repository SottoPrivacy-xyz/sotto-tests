# Privacy audit, phase 1: the blind outside observer

Written 2026-12-01 before I read any ground truth (`results/mainnet-launch.md` and `results/mainnet-launch/` were **not** opened for this file).

**Data sources:**
- **Elysium chain data.** Alchemy RPC, over the whole test window. That covers all logs of the vault, the adapters, the perps bridge and the hub, plus every transaction and receipt that emitted them. It also covers `alchemy_getAssetTransfers` for every address that appeared, and historical `eth_call` for Merkle-root ages.
- **Hyperliquid public `/info` API.** I used `userNonFundingLedgerUpdates`, `userFills`, `historicalOrders`, `userRole`, `extraAgents` and `referral`.
- **Relay public API.** `/requests/v2` no longer exists and `/requests/v3` now needs an API key. `/intents/status/v3` returned `unknown` for our request ids. **I did not need Relay**, because the Relay solver's HyperCore ledger is public (see section 3).
- **Code.** The contracts, `services/*` and `packages/client` on the integration branch. For the extension, `apps/extension` on the UX branch (source and `dist`) and `packages/wallet-core`.
- **Website.** `apps/web` on the UX branch, loaded at runtime in Playwright from the existing `.next` build (6 pages).

Confidence scale used below: **certain** (follows from public data alone, with no alternative explanation), **high**, **medium**, **low**.

---

## 1. Reconstructed activity (03:17–06:10 UTC, 2026-12-01)

### 1.1 Actors an observer can name

| Address | What it is (public evidence) |
|---|---|
| project wallet A | A project wallet, used as the test user: a depositor and a withdrawal recipient in the test. |
| extension wallet | The only other depositor (the extension test wallet). **Funded by project wallet A**: 1 HYPE at 03:54:50 and 0.4 HYPE at 04:51:43. |
| project wallet B | Another project wallet. At 06:08–06:10 it receives the final sweeps from the extension wallet, project wallet A and two "fresh" withdrawal addresses. |
| `<relayer>` | Relayer. Sends every pool tx and every gas drop. |
| `<keeper>` | Bridge keeper. Calls `forward` and `complete`. |
| Relay solver | Relay's solver. It pays the In forwarders on Elysium and sends USDC to HyperCore accounts. |
| Relay deposit account | Relay's HyperCore deposit address. Every return from a HyperCore account goes here. |
| F1–F4 | Fresh one-time withdrawal addresses, in order of use. |
| S1, S2 | Session addresses funded from the pool. |
| H1–H8 | One-time HyperCore (Hyperliquid) accounts, one per perps funding. |

**Anonymity set:** 2 depositing addresses, and the second one was funded by the first. An observer concludes at once that **all pool activity in the window belongs to one operator** (the Sotto project). Everything below is about linking *within* that operator's activity: which wallet, which deposit funded what, and which off-chain account goes with which pool action.

### 1.2 Totals
- **Deposits:** 18 (17 WHYPE, 4 of them `shieldTwo` gas splits, plus 4 USDC). Every WHYPE deposit is 0.2 WHYPE, except the last (0.1). The USDC deposits are 3.988, 4.985, 1.99 and 0.99.
- **Withdrawals:** 33 vault txs with `extAmount < 0` to EOAs. Recipients are project wallet A (17), the extension wallet (7) and 4 fresh addresses. That count includes 2 session fundings (SessionFundingAdapter), plus 8 perps fundings through the perps bridge.
- **Private swaps:** 28 `PrivateSwap` events: WHYPE↔USDC, and memes MONDESKS and MARBLE. There were also 7 `TicketSwap` executions.
- **Hidden-asset transfers:** 40 txs with `token = 0, recipient = 0, extAmount = 0`, each paying a 0.003 WHYPE gas fee.
- **Perps:** 8 fundings, 8 forwards to Relay, 8 completes back into the vault.

### 1.3 Timeline (condensed; full decode in my scratch, every row is a real tx)

| Time | What | Notes |
|---|---|---|
| 03:33:07 | project wallet A `shieldTwo` WHYPE 0.14 + 0.06 | the first note in the pool |
| 03:33:40 | swap 0.18 WHYPE → 12.380362 USDC (relayer fee 0.005 WHYPE from the main notes) | **only possible input: the 03:33:07 notes** |
| 03:33:43 | withdraw 4 USDC → project wallet A | **only USDC note in the pool: the 03:33:40 output** |
| 03:33:46 | project wallet A deposits 3.988 USDC | = the 03:33:43 payout after the fee (a round trip) |
| 03:34:46–03:35:13 | deposit 0.2 → swap 0.05 WHYPE → USDC → transfer → withdraw 0.5 USDC to fresh F1 (relayer fee 0.5 USDC) + **gas drop 0.0007 HYPE 1 s later** → withdraw 0.5 USDC → project wallet A → swap 1 USDC → WHYPE | F1 sends its 0.4985 USDC to the **project wallet A** 2 s later |
| 03:38:07–03:38:58 | deposit 0.2; meme buy/sell MONDESKS, buy/sell MARBLE | each sell = the exact buy amount |
| 03:39:28–03:39:47 | 2 transfers; ticket buy 0.1 WHYPE → 489,041.498… MONDESKS; ticket sell 489,000; **session funding 0.02 WHYPE → S1** | the session address sends its HYPE to the **project wallet A** 0 s later |
| 03:42:19 | **perps #1** funding (12.70625 USDC) | see section 1.4 |
| 03:45:14–03:46:44 | 3 × deposit 0.2 (project wallet A), the same swap script again, withdraw 0.5 USDC to fresh F2 (+ gas drop) → it forwards to the **project wallet A**; meme round trips; ticket buy 358,298.345… / ticket sell 358,000; **session 2 → S2** (→ project wallet A); **perps #2** | a repeat of the 03:33–03:39 sequence |
| 03:55:08–04:03:27 | the extension wallet deposits (shieldTwo 0.14/0.06, 0.2, 0.2), swap 0.15 WHYPE → USDC, withdraw 2 USDC → the extension wallet → re-deposit 1.99, swap 1 USDC → WHYPE, meme buy 0.1 / sell all, withdraw 1 USDC to fresh F3 (+ gas drop 0.0005), swap 0.08 WHYPE → USDC | F3 sweeps to **project wallet B** at 06:09:33 |
| 04:07:08 | **perps #3** | |
| 04:29:58–04:34:43 | withdraw 1 USDC → the extension wallet → re-deposit 0.99; swaps 0.08 → USDC, 1 USDC → WHYPE; ticket buy 316,841.3…; sell exactly; withdraw 0.00997 WHYPE to fresh F4 (+ gas drop); **perps #4** | F4 sweeps to **project wallet B** at 06:09:39 |
| 04:41:33 | **perps #5** | |
| 04:52:20–05:02:05 | the extension wallet deposits 0.2 × 2; swaps 0.08 → USDC, 1 USDC → WHYPE; ticket buy (same ticket id as 04:32:10!), sell exactly; **perps #6** | |
| 05:43:38–05:43:55 | project wallet A `shieldTwo` 0.0667/0.0333 → 17 s later swap 0.015 WHYPE → 1.041564 USDC | |
| 05:50:43 | **perps #7** | |
| 05:56:27–05:57:13 | **Sweep D**: sell the MONDESKS residual (298.3459…, exactly the 03:46:28 ticket remainder); withdrawals → project wallet A of 10, 10, 3.944814, 2 and **1.041564** USDC and 0.037, 0.074, 0.2 and 0.2 WHYPE, interleaved with 9 hidden transfers (note merges). Project wallet A unwraps 0.509467 WHYPE at 05:57:15 (= the sum of those 4 WHYPE payouts). | |
| 06:01:35–06:04:57 | ticket buy 1,875,968.6… MONDESKS → sold exactly 26 s later; **perps #8** | |
| 06:05:39–06:08:04 | **Sweep C**: withdrawals → the extension wallet of 10 and 1.285144 USDC and 0.2, 0.2 and 0.05 WHYPE, interleaved with transfers | the extension wallet sends everything to **project wallet B** at 06:08:55–06:09:10 |
| 06:08:34 | withdraw 0.060120187575613172 WHYPE (the exact remaining balance) → project wallet A | project wallet A then sends everything to **project wallet B** at 06:10:10 |

### 1.4 Perps: fully reconstructed from public data

The Relay solver's HyperCore ledger is public (`userNonFundingLedgerUpdates` for the solver's account).

**Funding side.** Every keeper `forward` (12.5 USDC into Relay's depository contract) is followed **1.4–2.6 s later** by a HyperCore `send`. The send goes from the solver to a brand-new account: 11.261244 USDC, plus `fee: 1.0`, Hyperliquid's new-account fee. Each of the 8 forwards had exactly one candidate in a 2-minute window.

**Return side.** Each account sends its balance to Relay's deposit account. Within ≤ 1 s the Relay solver pays the In forwarder on Elysium (net of a ~0.025 USDC fee), and the keeper calls `complete` 2–3 s later.

| # | Vault funding | Forward (delay) | HyperCore account | Trades (public) | HyperCore → Relay | Back in the vault (note) |
|---|---|---|---|---|---|---|
| 1 | 03:42:19 | 03:43:20 (61 s) | H1 | ETH long 0.0064, open 03:44:26, close 03:44:27; builder code on every fill | 03:44:47.8 11.245337 | 03:44:50, 11.014598 USDC |
| 2 | 03:46:44 | 03:49:00 (136 s) | H2 | ETH 0.0064 open 03:49:13, close 03:49:19 | 03:49:27.0 11.247274 | 03:49:30, 11.016530 |
| 3 | 04:07:08 | 04:07:17 (9 s) | H3 | ETH 0.0064 open 04:12:54, close 04:13:54 | 04:29:53.5 11.242804 | 04:29:58, 11.012052 |
| 4 | 04:34:43 | 04:38:13 (210 s) | H4 | none | 04:40:33.4 11.261244 | 04:40:39, 11.030468 |
| 5 | 04:41:33 | 04:44:33 (180 s) | H5 | ETH 0.0064 open 04:45:10, close 04:46:11 | 04:48:42.4 11.239005 | 04:48:44, 11.008263 |
| 6 | 05:02:05 | 05:03:34 (89 s) | H6 | ETH 0.0064 open 05:31:02, close 05:31:56 | 05:39:33.8 11.247961 | 05:39:36, 11.017190 |
| 7 | 05:50:43 | 05:55:37 (294 s) | H7 | none | 06:00:08.5 11.261244 | 06:00:12, 11.030464 |
| 8 | 06:02:33 | 06:03:22 (49 s) | H8 | ETH 0.0064 open 06:03:50, close 06:04:41 | 06:04:54.7 11.256932 | 06:04:57, 11.026156 |

On every account:
- Orders are IOC limit orders at ±5 % of mid, with no cloid.
- Every fill carries Sotto's builder code.
- `role = user`, no agents, no referrer.

The `complete` calldata reveals the return note's `notePubkey` and `blinding` in the clear (`sinkData`), so the commitment of every return note is known (it is a one-time key, see 3.1).

---

## 2. Linkage attempts, with confidence

### 2.1 Things I am confident about

| # | Link | How | Confidence |
|---|---|---|---|
| A1 | **All pool activity ↔ one operator ↔ the project wallets** | the extension wallet is funded by project wallet A; fresh withdrawal addresses F1 and F2 and both session addresses send everything to project wallet A; F3, F4, the extension wallet and project wallet A send everything to project wallet B | **certain** (test hygiene, not protocol) |
| A2 | Deposit 03:33:07 → swap 03:33:40 → 12.380362 USDC → withdrawal 4 USDC → project wallet A 03:33:43 | the pool held no other notes and no other USDC | **certain** (anonymity set = 1) |
| A3 | Withdrawal 03:33:43 (4 USDC → project wallet A) ↔ deposit 03:33:46 (3.988 USDC) | exact amount after the protocol fee, 3 s apart, same address | **certain** |
| A4 | Withdrawal 03:57:41 (→ the extension wallet, 1.994) ↔ re-deposit 1.99; withdrawal 04:30:37 (0.997) ↔ re-deposit 0.99 | same address, about 10 s apart | **certain** |
| A5 | Every meme **buy ↔ sell** pair: MONDESKS 03:38:43 ↔ 03:38:48, 03:58:48 ↔ 04:01:24, 04:32:10 ↔ 04:32:44, 05:01:00 ↔ 05:01:29, 06:01:42 ↔ 06:02:08; MARBLE 03:38:53 ↔ 03:38:58, 03:46:14 ↔ 03:46:18 | the sell's public `amountIn` equals the buy's public `amountOut` to all 18 decimals | **certain, structural** |
| A6 | Ticket buy 03:39:39 (489,041.498307…) → ticket sell 03:39:45 (489,000) → **its 41.498307045529404390 residual is spent in the 03:46:09 sell**, together with the 03:46:03 buy (40,141.83…) | 40,141,831,523,768,896,025,663 + 41,498,307,045,529,404,390 = 40,183,329,830,814,425,430,053 (the exact 03:46:09 `amountIn`) | **certain, structural** (subset sum on 18-decimal amounts) |
| A7 | Ticket buy 03:46:28 (358,298.345956…) → ticket sell 358,000 → **its residual 298.345956… is sold at 05:56:27**, inside project wallet A's final sweep | exact residual, **2 h 10 min later** | **certain, structural** |
| A8 | **Ticket 04:32:10 ↔ ticket 05:01:00: same wallet** | identical `TicketSwap.ticket` id (the same `orderSigner`, output `notePubkey` and `blinding`), executed twice with different nullifiers and roots | **certain**; it is a wallet bug (see 3.4) |
| A9 | Swap 05:43:55 (→ 1.041564 USDC) ↔ withdrawal 05:56:53 of **exactly 1.041564 USDC → project wallet A** | exact amount | **certain, structural** |
| A10 | Deposit 05:43:38 (project wallet A, 0.1) → swap 05:43:55 | 17 s later; the swap's proof root is the one right after that deposit; but older WHYPE notes could have paid for it | **high** |
| A11 | Every **perps funding ↔ HyperCore account ↔ all its trades ↔ its return ↔ return note in the vault** (8/8) | Relay solver's public HyperCore ledger: amount + 1.0 new-account fee + ≤ 3 s timing; return ≤ 1 s timing | **certain, structural** |
| A12 | Every gas drop ↔ the withdrawal it pays for (4/4) | relayer sends 0.0007 or 0.0005 HYPE to the same address 1 s after the withdrawal (relayer nonce + 1) | **certain**, but it adds no information beyond "this recipient was empty" |
| A13 | Session addresses S1 and S2 ↔ their funding txs ↔ project wallet A | `SessionFunded(to)` names the address; both send to project wallet A within 0–2 s | **certain** (event by design; sweep = test hygiene) |
| A14 | Two "wallet sweeps": 05:56:27–05:57:13 (the wallet whose public account is project wallet A, "wallet D") and 06:05:39–06:08:04 (the wallet whose public account is the extension wallet, "wallet C"). The hidden-asset transfers inside each burst are that wallet's own note merges. | dense bursts of withdrawals to one address, interleaved with transfers; project wallet A's unwrap of 0.509467 = the sum of D's WHYPE payouts | **high** |

### 2.2 Attribution guesses (lower confidence)

**Wallet D vs wallet C.** Everything from 03:33 to 03:49 was done by **wallet D**. The extension wallet did not exist yet, and every exit in that period went back to project wallet A.
- This covers: swaps, both meme round trips, 2 ticket round trips, both session fundings, perps #1 and #2, and the transfers.
- Confidence: **high**. One caveat: a second wallet could already hold notes received through a hidden transfer, so the attribution is not certain.

**03:55–05:02.** These actions follow the extension wallet's deposits, so they are probably **wallet C**. Project wallet A made no public moves in this period, and the fresh addresses F3 and F4 sweep to project wallet B, just as C does. **Medium** confidence.
- Swaps: 0.15 → USDC, 1 USDC → WHYPE, 0.08 → USDC ×3, 1 USDC → WHYPE ×2.
- Meme round trips: 03:58:48 / 04:01:24, plus the tickets at 04:32 and 05:01.
- Withdrawals to F3 and F4.
- Perps #3–#6: **low–medium**. D could have done them from the pool without any public move.

**After 05:43.** The 05:43 deposit, the 05:43:55 swap and perps #7 are probably **D**: **medium**.
- D deposited at 05:43, and its sweep at 05:56 includes the 05:43 swap output.

**Perps #8 → C:** **medium**. Return #8 (11.026156 USDC, 06:04:57) lands 42 s before C's sweep, and C withdraws 10 + 1.285144 = 11.285144 USDC.

**The ticket 06:01:42 → sell 06:02:08:** C or D, **low**.

**Withdrawal 06:08:34 (0.06012 WHYPE → project wallet A):** **D's residual**, **medium**. It is an exact non-round "rest of balance" amount, and it falls between C's sweep and project wallet A's final send.

**Hidden transfers between D and C** (e.g. 03:34:59, 03:38:11, 03:39:28/33, 04:07:03, 04:08:57, 04:56:10/20): **not resolvable**. They look exactly like self-merges. I cannot tell a D→C transfer from a merge (no asset, amount or recipient is visible). This is where the design works.

**Deposit → withdrawal:** I cannot pair individual 0.2 WHYPE deposits with individual WHYPE withdrawals; there are several equal candidates. But with 2 depositor addresses owned by one entity, it does not matter at the entity level.

### 2.3 Things I could not link
- **Who received each hidden-asset transfer.** Was it a self-merge or a payment to the other wallet?
- **Which deposit funded which perps funding** (all USDC is fungible, and swap outputs are mixed by merges).
- **Which wallet owns perps #3–#6.**
- **Which HyperCore account belongs to which wallet.**
  - The return notes are one-time keys.
  - The trades show the same script pattern on every account (ETH 0.0064, IOC ±5 %), so they look like one operator.

---

## 3. Static leaks: what each action reveals

### 3.1 On-chain (contracts as deployed)

| Action | Function | Visible to everyone |
|---|---|---|
| Deposit | `shield` / `shieldTwo` / `transact(extAmount>0)` | depositor address, token, **exact amount**. `shieldTwo` also shows the split, i.e. the size of the WHYPE **gas note**. It also shows the note's `notePubkey` and `blinding` in calldata, so the commitment is computable. The wallet uses a random one-time key index per deposit (`vaultWallet.ts:163, 551-560`), so there is no reuse across deposits (I checked all 18). A wrap tx precedes it from the same EOA. |
| Hidden-asset transfer | `transact` with token=0, recipient=0, ext=0 | **Only**: `gasToken` (WHYPE), `gasFee` (a fixed 0.003 WHYPE), 3 nullifiers, 3 commitments + 1 padding, 3 × 159-byte ciphertexts (uniform), and the root used. Calldata length 9,380 bytes, the **same as a withdrawal**. No token, amount or recipient. ✔ |
| Withdrawal | `transact` ext<0 | recipient, token, **exact amount**, protocol fee, relayer `fee` (if paid in the main token) or `gasFee`. `gasFee` is 0.005 instead of 0.003 when a gas drop is asked for, which marks a "fresh recipient". The gas drop is a separate relayer tx 1 s later. |
| Private swap / meme | `transact` → VaultSwapAdapter | tokenIn, tokenOut, **exact amountIn and amountOut**, the protocol fee, router/target, the full route calldata (incl. `minOut`, i.e. the slippage setting), and the output note's `notePubkey`/`blinding` (one-time). `adapterData` size depends on the route (1,056–7,808 B), so it fingerprints the route type. |
| Ticket trade | `TicketSwapAdapter.execute` | same as a swap, plus the ticket id, `orderSigner` and expiry (quantized: all identical, good). The root used reveals **when the ticket was proved**: lag 1–31 roots, vs 0 for a normal tx. Buy tickets use standard sizes (0.1 WHYPE). Sell tickets round to 3 significant digits. |
| Session funding | `transact` → SessionFundingAdapter | `SessionFunded(to, amount, fee)`: **the session address and amount**. Unavoidable by design: the session is meant to be public. |
| Perps funding | `transact` → ElysiumBridge → forwarder | amount = nominal + keeper fee + bridge fee. The `Out` struct (via `forward` calldata): one-time signer, **fallbackRecipient**, deadline, sinkHash, and the Relay requestId in the Relay calldata. |
| Perps return | `complete` | the `In` struct (minAmount, fallbackRecipient, openUntil) and **sinkData in clear** (`notePubkey`, `blinding`, ciphertext), so the return note commitment and amount are known. |
| Any spend | — | the Merkle root used. In this run every non-ticket proof used the newest root (lag 0), so it carries no information, except for tickets. |

**Token identity of a "hidden-asset" transfer.** I found no leak.
- `token = 0` and the relayer is paid from the WHYPE gas note.
- No approval or transfer event of the main token is emitted.
- It is indistinguishable from a 2-in/2-out self-merge.
- Withdrawals that pay the relayer with `fee` in the main token (`fee > 0`, `gasFee = 0`) reveal "this wallet has no gas note left". It is a weak state fingerprint (seen in both sweeps).

### 3.2 Structural problems found on chain
1. **Exact-amount linking of buys and sells** (A5–A7). A swap output's amount is public to 18 decimals. Any later spend of that exact note, or of an exact sum of such notes and residuals, links the trades. This happens with "sell 100 %" swaps, residual sells, and withdrawals of the exact swap output (A9). It does not depend on pool size, because 18-digit amounts are unique.
2. **Ticket key reuse** (A8). The ticket key index is a local counter. In the client library, `TicketDesk.next` is loaded from the store with a default of 0 (`packages/client/src/ticketDesk.ts:104-105, 300, 315`; `tickets.ts:101-108`). A second instance of the same seed, or a lost or reset store, re-derives the same `orderSigner`, `notePubkey` and `blinding`. That links both tickets and creates two notes with the same key and blinding.
3. **Perps accounts are fully traceable to their pool funding and return** (A11). This goes through Relay's public HyperCore ledger and is independent of pool size.
   - The random delays (keeper `forward` 15–300 s; return delay 5–60 min) do not help. The Relay hop itself takes 1–3 s, so the HyperCore account is still linked to the vault tx, its trades and the return note.
   - Every Sotto account is also tagged by its new-account fee and by Sotto's builder code.
   - It stays unlinked from the user's main wallet only as long as the pool hop holds.
4. **Gas-drop and session-funding events mark the recipient as a Sotto one-time address.** This is by design. The gas drop is also visible as a distinct `gasFee` (0.005).
5. **Calldata size and route.** `adapterData` length and target reveal the route family. This is not user-identifying today, but it would let an observer cluster wallet versions or settings.

### 3.3 Services: what they see and keep (code review)

| Service | Sees | Logs / keeps |
|---|---|---|
| **relayer** (`services/relayer`) | Client IP, plus every proof and extData it relays: recipient, token, amounts, adapter route, and `gasDrop`. In other words, **IP ↔ every private action**. | No per-request logs (only aggregate alerts). The rate limiter keeps salted hashes of the IP, in memory, with an hourly random salt (`salted.ts`). It **persists** salted nullifier hashes of reverted txs to its state directory, with the salt stored in the same file (`state.ts:23-90`). Those nullifiers are public on chain, so whoever holds the file can tell which public nullifiers once failed. Low sensitivity. |
| **bridge-keeper** (`services/bridge-keeper`) | Client IP, the Out job (forwarder, signer, fallback, sinkData = return note key/blinding, Relay requestId), and later the In job of the same account, plus the Relay quotes via `quoteProxy`, which include the HyperCore account. **It can link IP ↔ funding ↔ HyperCore account ↔ return note.** | Logs only event names and counters (`index.ts:62`). **Jobs are persisted to disk** with all of the above, until a day after their window closes (`keeper.ts:297-309`, `DEFAULT_CONFIG.dropAfter`). The comment "no user data inside" (`keeper.ts:297`) is not accurate: there is no user *identity*, but there are full one-time parameters. The quote proxy has an in-memory salted rate limiter. |
| **hl-proxy** | Client IP, and every HyperCore account it queries or trades for (all of a user's one-time accounts arrive from one IP, sequentially, on the 1-minute alarm), plus signed actions. | Nothing is logged or stored (`proxy.ts:20`, `server.ts:9`). Hyperliquid itself sees only the server IP. |
| **indexer** | IP and polling pattern only. Clients download all commitments and nullifiers and trial-decrypt locally; spent checks are local. | Only sync errors are logged. ✔ |
| **Relay** (third party) | Origin forwarder → destination HyperCore account, amount, timing. The return goes from the HyperCore account to the In forwarder. Quotes come through our keeper's IP (the user's IP is hidden unless the keeper URL is unset, see 4). | Relay's own explorer shows every request publicly. |
| **Hyperliquid** (third party) | Everything about each one-time account (public anyway), the builder code, and IP = our hl-proxy. | — |

The concept doc §11 says "service logs contain no data that links a user". By the code, that is true for logs. It is **not** true for the keeper's on-disk job file or for what the operators can observe live (IP ↔ actions).

### 3.4 Client leaks: extension and website
From a code review of `apps/extension` on the UX branch (src and `dist`) and `packages/wallet-core`, plus a runtime capture of the site.

**Extension, from most to least severe:**
1. **HIGH: the withdrawal recipient is probed on the public Kinetiq RPC before a withdrawal.**
   - `needsGasDrop` → `isEmptyAddress` makes `getCode`, `getBalance` and `getTransactionCount` calls (`apps/extension/src/background/index.ts:57-61, 501, 559-561`; `popup/popup.ts:569`). It runs twice per withdrawal.
   - The calls come from the user's IP, which the same RPC also sees reading the user's **public account** balances (`index.ts:459-470`).
   - So Kinetiq (or anyone who can see its logs) can link a user's public account and IP to the "fresh" recipient. That defeats the point of the fresh address.
2. **MEDIUM: swap quotes go directly to `aggregator-api.kyberswap.com`** with the exact amount and pair, and with the header `x-client-id: sotto` (`packages/client/src/kyber.ts:24-33, 70-80`; `vaultWallet.ts:820-829`). The same goes for Montra's API (`uniswap.ts:94-104`) and the on-chain quoter via Kinetiq. The swap that follows is public with the same amounts, so KyberSwap or Kinetiq can match IP ↔ private swap. The client library comment at `kyber.ts:9-10` already warns about this, but the extension does not proxy the calls.
3. **MEDIUM: perps one-time addresses are queried on the public RPC from the user's IP** on a 1-minute alarm: forwarders, helpers and `forwarded()` (`wallet-core/src/perps.ts:983-998, 1150`; `background/index.ts:282-293, 740-780`). Kinetiq can cluster all of a user's forwarders and helpers with the user's IP and public account.
4. **MEDIUM (operator trust):** hl-proxy and keeper see all of a user's HyperCore accounts and jobs from one IP (see 3.3).
5. **LOW: direct Relay fallback** if the keeper URL is empty (`perps.ts:1180-1189`). **LOW: a stable `Origin: chrome-extension://<id>`** on every request, which marks the traffic as Sotto. For unpacked installs without a `key`, the id is a per-install identifier.
6. **Good:** no analytics, telemetry or fonts from CDNs. Note discovery is a full trial-decryption scan. The viewing and spending keys and note secrets never leave the device. The "remote prover" is a local offscreen document, not a server. There is no multi-account batching.

**Website (`apps/web`).**
- Runtime capture across `/`, `/app`, `/app/perps`, `/app/memes`, `/docs` and `/trade`: **zero third-party requests**. Fonts are self-hosted via `next/font`, and there are no cookies or analytics. The connected address is never sent anywhere.
- `/app*` and `/wallet*` get a strict CSP with `Referrer-Policy: no-referrer`.
- The marketing pages send **no CSP and no Referrer-Policy**. The impact is low today, since they load nothing third-party.
- The CSP `connect-src` depends on the service URLs set at build time. The local build had only Kinetiq, so check the production values.
- The site wallet also reads public balances and perps chain state directly from Kinetiq.

---

## 4. Phase-1 verdict (before ground truth)
- **Entity level.** An outside observer attributes 100 % of the test activity to the Sotto operator (the project wallets). That comes from test hygiene: a project wallet used as a depositor, the second depositor funded by it, and fresh, session and test addresses swept back back to project wallets within seconds. It does not come from the protocol.
- **Within the pool**, the cryptographic core works:
  - Hidden-asset transfers reveal nothing.
  - Deposit keys are one-time.
  - I could not tell who received any hidden transfer, or pair 0.2 WHYPE deposits with withdrawals.
- **Structural leaks that will persist with many users:**
  1. Exact public swap amounts let an observer link meme buys with their sells, partial-sell residuals, and exact-output withdrawals.
  2. Perps accounts are traceable end to end through Relay's public HyperCore ledger and timing.
  3. Ticket key reuse when the ticket counter restarts.
  4. Client RPC probes of fresh withdrawal recipients and perps addresses, plus direct KyberSwap quotes, all from the user's IP.
  5. Operator-side observability: the relayer, keeper and hl-proxy see IP ↔ actions, and the keeper persists job parameters.
