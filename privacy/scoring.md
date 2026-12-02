# Privacy audit, phase 2: scoring the observer against ground truth

**Ground truth:**
- `results/mainnet-launch.md` §2–4. Path A: the Node.js script on the server, with project wallet A (the "test wallet" of the launch log) as the public account and the private identities alice, bob, `/vault` and `/vault-recipient`. Path B: the extension wallet. Path C: the website with the same wallet imported into a second extension install.
- The `results/mainnet-launch/{server,extension,site}/*.jsonl` files.

Phase 1 (`observer.md`) was written before I opened any of these.

**Key:**
- **Score:** ✔ correct · ✘ wrong · ○ not linked (the observer did not claim it).
- **Kind:** **S** = structural (it stays true with many users), **N** = small-set (it fades as the pool grows), **H** = test hygiene or user behaviour (not the protocol), **D** = by design (the event names it on purpose).

## 1. Per-action scoring

### Path A: Node.js script on the server (project wallet A → alice / bob / `/vault`)

| Test action (log) | Observer claim | Score | Kind | Notes |
|---|---|---|---|---|
| R1 A01 deposit 0.2 (03:33:07) → A05 swap 0.18 → A06 withdraw 4 USDC → project wallet A | A2: certain | ✔ | **N** | The pool held nothing else. With other users, the deposit → swap step becomes ambiguous. |
| A06 → A07 re-deposit 3.988 USDC | A3: certain | ✔ | **H** | Same address, out and back in. |
| A02/A03 deposits (R1, R2) | Only "project wallet A deposits 0.2" (public) | ✔ / ○ | — | No deposit was paired with a specific spend. |
| A08 swap 0.05, A14 swap 1 USDC (R1, R2) | Wallet D | ✔ | **N** | Timing only. |
| A09/A10/A11 hidden transfers alice ↔ bob (6 txs) | "Hidden transfer, wallet D, sender/recipient/asset not resolvable" | ○ (✔ that D sent them) | — | **The design held.** No token, amount or recipient was recovered. I could not tell an alice→bob payment from a self-merge. |
| A12 bob → fresh F1/F2 + gas drop; fresh → project wallet A | A12, A1: certain | ✔ | **H** (the sweep to project wallet A); **D** (the gas drop is a public tx to the same address) | |
| A13 bob → project wallet A 0.5 USDC | Wallet D | ✔ | — | The recipient is public. |
| A15–A18 meme buy / sell-all (MONDESKS, MARBLE), both rounds | A5: buy ↔ sell certain | ✔ | **S** | The sell's `amountIn` equals the buy's `amountOut`. |
| A19 ticket upkeep (split txs) | Seen as plain transfers | ○ | — | The ticket buy used the root created by this split (lag 0). A sharper observer could have tied split → ticket. In production, tickets are proved well before use. |
| A20/A22 ticket buy / sell 100 % (R1) → the residual in R2 A16's sell-all | A6: certain | ✔ | **S** | The sell ticket rounded to 489,000, and the 41.498… residual was swept into the next sell-all. |
| R2 ticket buy → residual sold in cleanup C01 (2 h later) | A7: certain | ✔ | **S** | |
| A23 session fundings → session sends to project wallet A | A13: certain | ✔ | **D** (`SessionFunded(to)`) + **H** (the sweep) | |
| P01–P04 perps ×2 (R1, R2) | A11: all hops, HyperCore accounts H1, H2 | ✔ | **S** | Wallet D: ✔ (high). |
| Acceptance V1 deposit 0.1 (2/3 + 1/3 split) → V2 swap 0.015 → 1.041564 USDC | A10: high | ✔ | **N** | |
| `/vault` cleanup: withdraw 1.041564 USDC | A9: certain | ✔ | **S** | Exact swap output. |
| Cleanup C01–C03 (05:56–05:57), alice/bob/`/vault` → project wallet A | A14: "wallet D's sweep, merges inside" | ✔ | **N/H** | **I did not see that D is 4 separate private identities.** ○ |
| C03 last step: alice 0.060120187… → project wallet A (06:08:34) | "D's residual", medium | ✔ | **N** | |
| C03 merges at 06:08:03/04 and 06:01:35 | Counted inside "wallet C's sweep" (06:05:39–06:08:04) | ✘ | — | **The two sweeps interleaved and fooled timing attribution.** Concurrency helps privacy, even with only two wallets. |

### Path B: extension wallet

| Test action | Observer claim | Score | Kind | Notes |
|---|---|---|---|---|
| Shields ×7 | Public | ✔ | — | |
| Swaps 0.15, 1 USDC, 0.08 ×2, 1 USDC (r1, r2) | Wallet C, medium | ✔ | **N** | |
| **send USDC → bob (`sotto1…`) 1 and 0.5** (03:56:58, 04:30:59) | "Hidden transfer; a D↔C transfer cannot be told from a merge" | ○ | — | **The design held for a cross-wallet payment.** |
| unshield 2 / 1 → the extension wallet, then re-shield 1.99 / 0.99 | A4: certain | ✔ | **H** | |
| Meme buy 0.1 / sell 100 % (03:58:48 → 04:01:24); ticket buy (04:32:10) / sell (04:32:44) | A5: certain | ✔ | **S** | |
| Unshield to fresh F3 (1 USDC) and F4 (0.01 WHYPE) + gas drop; later swept to project wallet B | A1 / A12 | ✔ | **H** | Wallet C: ✔ |
| Perps fund ×3 (accounts #0, #1, #2 = H3, H4, H5) + order / close / return | A11 all hops ✔; wallet C (low–medium) ✔ | ✔ | **S** (chain); **N** (wallet attribution) | |
| Final sweep 06:05:39–06:07:33 | A14: wallet C | ✔ | **H/N** | Except the 06:08:03/04 merges, which were D's (✘, above). |

### Path C: website + second install of the same wallet

| Test action | Observer claim | Score | Kind | Notes |
|---|---|---|---|---|
| Swaps 0.08 / 1 USDC (04:53, 04:54) | Wallet C | ✔ | **N** | |
| **Ticket meme buy 05:01:00**: same ticket id as the extension's 04:32:10 ticket | A8: "same wallet, certain; cause: the ticket counter restarts on a second instance of the seed" | ✔ | **S** (bug) | **Cause confirmed.** The log says "the same wallet imported into a second extension install". The second install's `TicketDesk.next` started at 0 again. Two tickets now share an `orderSigner`, a note key and a blinding. |
| Ticket sells 05:01:29, 06:02:08 | A5: buy ↔ sell certain | ✔ | **S** | |
| Meme round trip 06:01:42 / 06:02:08: which wallet | No attribution | ○ | — | |
| Perps #6 (H6, site c1) | Wallet C (low–medium) | ✔ | **N** | |
| **Perps #7 (H7, site c2)** | Wallet D (medium) | ✘ | — | Inferred from D's 05:43 deposit. Wrong: it was the site wallet. |
| Perps #8 (H8, site c3) | Wallet C (medium) | ✔ | **N** | Return #8 sat right before C's sweep. |
| All 3 site perps: HyperCore account, trades, return note | A11 | ✔ | **S** | |

## 2. Tally

| | Count |
|---|---|
| Linkage claims made | 33 (incl. 8 perps chains, 9 meme/ticket round trips, 4 exact-amount residual or withdrawal links) |
| Correct | **31** |
| Wrong | **2**: perps #7 wallet attribution; 3 of D's cleanup merges put inside C's sweep |
| Not linked (and true) | All **8 cross-identity hidden transfers** (alice ↔ bob ×6, extension → bob ×2); the split of wallet D into 4 private identities; which deposit funded which perps funding; ticket-upkeep splits |

**Everything certain was right.** Both errors were medium or low-confidence timing guesses, and both came from two wallets acting at the same time.

## 3. Small-set leaks vs structural leaks

### (a) Leaks that exist only because the anonymity set is tiny (they fade with users)
- **Deposit → first spend** when the pool holds only one person's notes (A2), and deposit → swap within 17 s (A10). With many deposits of the same token in the same minutes, these become guesses.
- **Wallet attribution by time windows**, which wallet did which perps funding, and reading the sweep bursts. Already in this run, two concurrent wallets were enough to produce the two errors.
- **Proof roots.** Every non-ticket proof used the newest root. That says nothing today, and says less with more traffic.
- **Round-number deposits (0.2 WHYPE).** These help privacy once others deposit the same amounts.

### (b) Leaks caused by test hygiene or user behaviour (not the protocol)
- **A project wallet as the test user.** The second test wallet was funded by it. Fresh addresses, session addresses and the test wallets were swept to **project wallets** within seconds. That publicly ties the project wallets to every test address. **It cannot be undone**: anyone can read this attribution from the chain now.
- **Withdrawing to the depositing address and re-depositing** (A3, A4): normal for a test, bad advice for users.

### (c) Structural leaks (they persist with many users)

| # | Leak | Evidence this run | Fixable off-chain? |
|---|---|---|---|
| S1 | **Exact public swap amounts link trades.** A sell of exactly the bought amount, a residual sold later, or a withdrawal of the exact swap output or exact return amount: 18-decimal values are unique, so subset sums match even across many users. | 9/9 meme round trips, 2 residual chains (one across 2 h), 1 exact withdrawal | Yes (wallet amount policy) |
| S2 | **Perps accounts are publicly traceable end to end**: vault funding → forwarder → Relay → HyperCore account (+1 USDC new-account fee, ≤ 3 s) → all trades (public on Hyperliquid) → return (≤ 1 s) → note in the vault (`complete` shows the note key and amount). The keeper's random delay protects nothing here, because the link runs through the public `forward` tx. Every account also carries Sotto's builder code. | 8/8 | Partly. The main wallet stays unlinked as long as the pool hop holds. Position size and PnL are public by nature. |
| S3 | **Ticket key reuse** when the same seed runs in a second install or after a lost store (`TicketDesk.next` defaults to 0) | 1 certain link (extension ↔ site) | Yes (bug) |
| S4 | **Client network leaks to third parties** (not visible on chain, so not testable from public data): Kinetiq RPC probes of fresh withdrawal recipients and perps forwarders and helpers, from the user's IP together with their public-account reads; KyberSwap and Montra quotes with exact amounts and `x-client-id: sotto` | Code review | Yes |
| S5 | **Operator observability**: the relayer, keeper and hl-proxy see IP ↔ every private action, and all of a user's HyperCore accounts. The keeper persists full job parameters (forwarders, return note key) on disk for about a day. | Code review | Yes (minimise and document) |
| S6 | **One-time addresses tagged by events or txs**: `SessionFunded(to)`, the gas-drop tx, a 0.005 vs 0.003 `gasFee` on gas-drop withdrawals, `shieldTwo` gas-split ratios that fingerprint the client (0.14/0.06 vs 2/3–1/3), and `adapterData` size by route | All seen | Mostly by design; the ratios can be standardised |
| S7 | **Ticket root age** shows when a ticket was proved, and a buy ticket proved right after its split tx shares the split's root | Lags 1–31 roots | Yes (policy already exists for sell tickets) |

**Where the design worked.**
- Hidden-asset transfers revealed nothing: no token, amount or recipient, and the same 9,380-byte calldata as a withdrawal.
- Deposit note keys are one-time.
- Cross-wallet payments (extension → bob) were invisible.
- Hyperliquid and Relay never saw a user IP (everything went through our services).
- The website contacts no third party.
