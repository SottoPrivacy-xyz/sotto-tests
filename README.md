# Sotto: tests and test results

**Sotto is the quantum-resistant privacy layer of Elysium.** Your balance sits in one shielded pool with every other token, and what you do inside it is proven, not shown. It covers private balances, transfers and swaps, plus private perps on Hyperliquid. *Trade sotto voce.*

This repository publishes the tests behind Sotto's user-facing mechanics and the results of running them: the final live test of release 1.0 on Elysium mainnet with every transaction hash, an earlier live test run, a mainnet speed run, the user-facing findings of two security reviews with their fixes, and a privacy audit of the mainnet run.

Site: https://sottoprivacy.xyz · X: https://x.com/Sotto_Privacy · Contact: support@sottoprivacy.xyz

## What is here

```
results/
  final-run.md            final live mainnet test of release 1.0 (2026-12-02): every mechanic through a Node.js script,
                          the extension and the website, click → inclusion with stage breakdown, PASS/FAIL,
                          every tx linked on the explorer, on-chain verification, the bugs found and fixed
  final-run/              raw data of that run (per-action JSON lines, on-chain checks) and 25 screenshots
  test-suites.md          fresh run of every suite in tests/, with per-file counts and gas figures,
                          plus the mainnet-fork rehearsal
  mainnet-launch.md       live mainnet test (2026-12-01): every mechanic through a Node.js script, the browser
                          extension and the website; latencies; the bugs found and fixed live
  mainnet-launch/         raw data of that run (per-action JSON lines) and screenshots
  speed.md                speed run on mainnet: click → inclusion per action and path, the per-stage breakdown,
                          medians, method and what still costs time
  speed/                  raw data of the speed run (per-action JSON lines, relayer stage metrics)
  quantum-notes.md        live mainnet test of the post-quantum notes (2026-12-03): self-notes, hybrid
                          X25519 + ML-KEM-768 sends, the 198-character address, restore, exits; every tx linked
  quantum-notes/          raw report of that run (JSON)
  update-1-0-15.md        update 1.0.15 (2026-12-09): test suites of the new code (1,062 passed, 0 failed) and a live
                          mainnet run of public-address swaps, wrap and unwrap; every tx linked
  update-1-0-16.md        update 1.0.16 (2026-12-09): test suites of the new code (1,093 passed, 0 failed) and the
                          browser end-to-end run of the extension (28 of 28), incl. a private flow on a local chain
  update-1-0-19.md        update 1.0.19 (2026-12-10): fixes from a live private perps run (fees for any token, busy
                          market data, clearer errors) and the test suites (1,116 passed, 0 failed)
  update-1-0-21.md        update 1.0.21 (2026-12-13): prediction markets in the extension, the 1.0.20 changes, the test
                          suites (1,191 passed, 0 failed) and checks against the live site
security/
  review-1.md             first security review: user-facing findings and their fixes
  review-2.md             second security review: user-facing findings and their fixes
privacy/
  REPORT.md               privacy audit of the mainnet run: verdict, leaks, ranked fixes with status
  observer.md             phase 1: a blind outside observer reconstructs the run from public data
  scoring.md              phase 2: the observer's claims scored against ground truth
tests/
  contracts/              Foundry tests (Solidity) and their fixtures
  circuits/               the Noir Poseidon2 reference and the scripts that generate the proof fixtures
  client/                 TypeScript client library tests (node:test), incl. the regression tests of the final run
  wallet/                 site wallet core and browser extension unit tests; e2e/ has the extension's browser tests,
                          live/ the 1.0.15 mainnet script
  services/               relayer, bridge keeper, hl-proxy and indexer tests
  speed/                  the speed-run drivers (Node.js, website, extension) and the report generator
```

**Dates matter.** The runs of 2026-12-01 and 2026-12-02 (`mainnet-launch`, `speed`, `final-run`) were made before the post-quantum notes: their transactions carry 159-byte x25519 notes and 134-character addresses. They stay here as the record of those runs. The tests in `tests/` are the current ones, and `quantum-notes.md` is the run of the post-quantum format.

## What the tests cover

- **Deposit and shield.** Single notes, gas-note splits, and commitments that match the client library.
- **Private transfer.** This includes hidden-asset transfers: the transaction names no token, and the relayer is paid from a separate gas note.
- **Swaps.** Single-leg and two-leg routes, router-recipient checks, slippage, leftovers and reentrancy.
- **Meme trades and pre-proved tickets.** Signatures, malleability, deadlines, replay protection, a leaked order key, and ticket-key reuse across installs.
- **Withdrawals.** To a public address, or to a fresh address with a gas drop. Exits use rounded public amounts.
- **Perps.** The user side of funding and returning through one-time Hyperliquid accounts: forwarders, refunds, fallbacks, Relay quote checks, order guards and recovery of interrupted jobs.
- **Proof and circuit correctness.** Real UltraHonk proofs; every public input bound; tampered, truncated and non-canonical proofs rejected; the optimized and stock verifiers differentially tested; Poseidon2 differential fuzzing (on-chain Yul against the circuit's Noir code on 30,000 vectors).
- **Merkle tree and root history.** Batched inserts against pair inserts, capacity edges at depth 32, and the root-history window.
- **Nullifiers and double spends.**
- **Relayer safety as users see it.** Simulation at the exact gas limit sent, gas traps, fee floors, unpriceable fees, note cooldowns after reverts, rate limiting behind a proxy, and deadline headroom.
- **Post-quantum notes.** Self-notes under a 256-bit seed key, hybrid X25519 + ML-KEM-768 notes to others, every encrypted output 1,224 bytes and indistinguishable by kind, the 198-character `sotto1` address with the ML-KEM key fingerprint, key-directory substitution refused, tampered notes rejected without a crash, restore from the recovery phrase, sync caches re-scanned after a format change, and draining an account to zero.
- **Privacy regressions** from the privacy audit: random ticket and seed counters, no recipient probing, rounded public exits, quotes through our proxy, a fixed gas-note size, and minimal encrypted keeper storage.

## How the results were produced

- **Contracts.** Foundry `forge` 1.9.0, on the integration branch whose contract sources are identical to the code deployed on Elysium mainnet.
- **TypeScript.** Node.js 24 with `node --import tsx --test`, on the branch carrying the live-run fixes and the privacy fixes. The five regression tests from the final run ran on the release 1.0 fix build.
- **Proof fixtures.** Real proofs generated by the scripts in `tests/circuits/scripts/` with the pinned Noir toolchain (noir_wasm 1.0.0, bb.js 6.0.0).

Commands and per-file results are in `results/test-suites.md`.

**Mainnet runs.** They used small real amounts.
- **Final run** (`results/final-run.md`): every transaction hash is published and linked to the explorer (https://elysium.kinetiq.xyz), so every result can be checked on chain. The test wallet's public address is named. Other addresses appear as role names (`<fresh-address>`, `<session-address>`, `<own-public-address>`), and the relayer is called "relayer".
- **Earlier runs** (`mainnet-launch.md`, `speed.md`): transaction hashes, block numbers and wallet addresses are not published. The results keep the timings, gas figures and outcomes, and wallets appear as role names such as `<relayer>`, `<keeper>`, `<test-wallet>` or `<fresh-address>`. Addresses in their screenshots are blurred.

**Speed run.** Click → inclusion was measured for every private action through a Node.js script, the website and the extension, with the stage breakdown (proof, submit, relayer checks, simulation, send, inclusion). Method and results are in `results/speed.md`.

## Running the tests

The tests here are a snapshot for reading. The runnable versions live next to their sources:

- **Contracts:** https://github.com/SottoPrivacy-xyz/sotto-contracts: `npm ci && forge test`. The Solidity tests run against a test-only hub mock, and `npm run check-deployed` shows that the compiled contracts match the code on Elysium mainnet.
- **Client library, wallet extension and services:** https://github.com/SottoPrivacy-xyz/sotto-client: `pnpm install && pnpm test`. That covers the client library (real UltraHonk proofs, post-quantum notes), the wallet core, the extension, the relayer, the indexer, the bridge keeper and the Hyperliquid proxy.

In this repository the files import sources that are not here (`../src/...`), so its folders are not buildable on their own. The speed drivers in `tests/speed/` also read the test wallet file, the service URLs and the traded token from environment variables; none of these values are in the repository.

Test secrets are public test values only:
- the standard development mnemonic (`test test … junk`);
- seeds such as `"alice"` padded to 32 bytes;
- the fixed constants `0x0123…`, `0x11…11` and `0x22…22`;
- one-time order keys derived from those test seeds.

None of them controls anything on mainnet.
