# Security review 1: user-facing findings

**When:** 2026-11-30, before the mainnet launch.
**Scope:** the integration branch: contracts, client library, relayer, bridge keeper and wallet.
**Method:** independent review with a proof of concept for every finding above Low. After each fix, the proof of concept was replayed against it as a regression test.

**Result:** no Critical findings. Every finding below is fixed and shipped in the code deployed to mainnet on 2026-12-01.

This page covers the findings about user-facing mechanics: deposits, private transfers, swaps, withdrawals, the relayer and perps funding.

| ID | Severity | Area | Status |
|---|---|---|---|
| HIGH-1 | High | Relayer: gas griefing through a malicious token | Fixed |
| HIGH-2 | High | Wallet trusted the relayer's fee quote and payee | Fixed |
| MEDIUM-3 | Medium | The vault's Merkle tree could be filled up | Fixed |
| L-2 | Low | Swap recipient not checked in router calldata | Fixed |
| L-3 | Low | Relay order refunds and deadlines not bounded | Fixed |
| L-4 | Low | Wallet applied tree leaves reported by the relayer | Fixed |

---

## HIGH-1: relayer gas griefing through a malicious token

**Issue.**
- Anyone can deposit any ERC-20 that has code and a non-zero supply.
- A token can be written to succeed when it gets a lot of gas and to burn all its gas under a tight limit.
- The relayer simulated each transaction at the RPC's gas cap, then sent it with a much lower gas limit.
- A withdrawal of such a token passed the simulation, then reverted on chain at the relayer's expense.
- The reverted transaction left its nullifiers unspent, so the attacker could repeat the attack until the relayer ran out of gas money.

**Fix.**
1. Every relayed transaction gets one gas limit, taken from a shared gas table times a safety margin. The relayer simulates with exactly that gas and sends with exactly that gas, with no access list.
2. A call that fails at that limit, or needs more gas than it, is refused.
3. The fee must cover the gas the simulation actually used, not only the quote for that kind of transaction.
4. A fee paid in a token the relayer cannot price counts as zero.
5. A relayed transaction that reverts on chain bans its notes and request. The same notes are never in flight twice.

**Regression tests:**
- `tests/contracts/regression/SecurityReview1.t.sol`: `Fix_RelayerGasGrief`
- `tests/services/relayer/relayer.test.ts`: tests (a)–(h)

## HIGH-2: the wallet trusted the relayer's fee and payee

**Issue.** The wallet accepted whatever fee and payee address the relayer quoted. A compromised or malicious relayer could overcharge users or redirect fees.

**Fix.**
- The wallet pins the relayer address from the deployment, or from an explicit allowlist the user configures, and refuses any other.
- The wallet computes its own fee cap from its own gas-price readings and refuses quotes above it.
- Tokens without a configured ceiling never pay a relayer fee.
- A stale fee table is fetched again once before a quote is refused, so a gas-price drop does not cause false refusals.

**Regression tests:** `tests/client/relayGuard.test.ts`.

## MEDIUM-3: the Merkle tree could be filled

**Issue.**
- The vault's note tree was 23 levels deep.
- It could be filled with 1-wei deposits for an estimated $124–180k of gas.
- After that, every new note insertion would revert. That includes the change notes of withdrawals, so funds would be frozen.

**Fix.**
- The tree is now 32 levels deep (2³² leaves). The circuit and both verifiers were rebuilt with the pinned toolchain, and fixtures and gas tables were updated. Proving time did not change measurably.
- Filling the tree now costs about 512× more. The capacity edge at 2³² is handled without overflowing the uint32 leaf index.

**Regression tests:**
- `tests/contracts/regression/SecurityReview1.t.sol`: `Fix_TreeFill`, `Fix_TreeDepth`
- `tests/contracts/VaultMerkleTree.t.sol`

## L-2: swap recipient in router calldata

**Issue.** Some routers let the caller choose the output recipient inside their calldata, for example Universal Router commands or KyberSwap's `dstReceiver`. A bad route could send swap output somewhere other than the vault's adapter.

**Fix.** Before proving or signing, the client library decodes the route and refuses it unless the output goes to the adapter of that order. This covers:
- Universal Router: V2/V3 swaps, wrap/unwrap, sweep/transfer/pay-portion;
- the Montra launch router;
- KyberSwap's `swap` and `swapSimpleMode`.

Unknown targets are refused. The check runs for private swaps and for ticket orders.

**Regression tests:** `tests/client/routeCheck.test.ts`.

## L-3: Relay order refunds and deadlines

**Issue.** The perps funding and return paths check Relay quotes before signing. That check did not bound refund amounts or deadlines.

**Fix.** The order check now requires both of these:
- every refund returns at least the input, minus a small margin, in the right currency;
- order and refund deadlines are in the future and not too far away.

**Regression tests:** `tests/client/perpsFunding.test.ts`.

## L-4: tree leaves from the relayer

**Issue.** After a relayed transaction, the wallet inserted the new leaves and nullifiers that the relayer reported. A dishonest relayer could feed the wallet a wrong local tree.

**Fix.**
- The wallet fetches the receipt from its own RPC and applies only that receipt's logs.
- A reverted receipt is an error.
- If no receipt arrives, nothing is inserted, and the next sync takes the leaves and nullifiers from the indexer.

**Regression tests:** `tests/client/receiptLogs.test.ts`.
