# Update 1.0.15: tests and a live mainnet run

**Run on:** 2026-12-09, on a Windows 11 workstation, Node.js 24.20.
**Code:** https://github.com/SottoPrivacy-xyz/sotto-client, the commit with extension 1.0.15.

1.0.15 adds swaps from the public address, Unwrap to HYPE in the extension, an address book (Contacts) and a dark theme. This page has the test suites of that code and a live run of the public-address code on Elysium mainnet with small real amounts.

## Test suites

Command, from the root of sotto-client:

```
pnpm install && pnpm test
```

| Package | Tests | Result |
|---|---|---|
| Client library (`packages/client`) | 389 | 386 passed, 3 skipped |
| Wallet core (`packages/wallet-core`) | 272 | 272 passed |
| Browser extension, unit (`apps/extension`) | 220 | 220 passed |
| Relayer | 77 | 77 passed |
| Bridge keeper | 51 | 51 passed |
| RPC helpers (`packages/rpc`) | 25 | 25 passed |
| Indexer | 19 | 19 passed |
| hl-proxy (Hyperliquid proxy) | 12 | 12 passed |
| **Total** | **1,065** | **1,062 passed, 0 failed, 3 skipped** |

The extension also typechecks with no errors and builds as version 1.0.15.

### The tests of the new features

Copies are in `tests/wallet/` of this repository. The runnable versions are in sotto-client.

| File | What it covers | Tests | Result |
|---|---|---|---|
| `wallet-core/publicSwap.test.ts` | Swaps from the public address: KyberSwap route through the quote proxy, HYPE ⇄ WHYPE as a 1:1 wrap and unwrap, an approval for the exact amount only when the allowance is short, the shown minimum passed on chain, the gas check before signing, the reasons when there is no route, and the built transaction checked before signing (known router, pays the account, quoted tokens and amount, no fee receivers, native value) | 13 | 13 passed |
| `wallet-core/contacts.test.ts` | Address book: private addresses, payment links and public 0x addresses checked with the same parsers a send uses (old formats, bad checksums and @names refused), list rules (names, repeats, rename, remove), matching a typed recipient, search, stored data read defensively, one encrypted list per wallet, two tabs adding at once | 7 | 7 passed |
| `extension/unwrap.test.ts` | Unwrap to HYPE: amount parsing and Max, missing gas, the call is `WHYPE.withdraw(amount)`, the worker's quote and send against a mock chain, a reverted unwrap shown as failed in Activity | 11 | 11 passed |
| `extension/contacts.test.ts` | Contacts in the extension: stored in the wallet's encrypted state, locked and unlocked with it, one list per wallet | 2 | 2 passed |
| `extension/theme.test.ts` | Dark theme: WCAG AA contrast of the dark text and control colours, no hard-coded colours in the style rules | 5 | 5 passed |

## Live run on Elysium mainnet

The public-address code (`packages/wallet-core/src/publicSwap.ts` and `unwrapWhype.ts`, the same code the extension and the site wallet use) was run from a Node.js script with a test wallet holding small amounts. The script is `tests/wallet/live/update-1-0-15.mts`.

A public swap is not private: the address, the tokens and the amounts are visible on chain, as they are below.

| Step | Quote | Result | Transaction |
|---|---|---|---|
| Approve USDC for the swap below | exact amount: 0.6 USDC | OK, 56,375 gas | [0x8237ac79…](https://elysium.kinetiq.xyz/tx/0x8237ac79f169d502325bd28f9b777a8131fcd520fddab63a975166d94c3e88e4) |
| Swap 0.6 USDC → HYPE (KyberSwap, ramses-v3) | 0.009676 HYPE, minimum 0.009385 | OK, 367,753 gas | [0xcbbcd89d…](https://elysium.kinetiq.xyz/tx/0xcbbcd89d2772a81b0d42466907fa36953a879afc28beecfc41cc63e604035afd) |
| Swap 0.004 HYPE → USDC (KyberSwap, pharaoh-lb) | 0.249444 USDC, minimum 0.24196 | OK, 229,718 gas, received 0.249441 USDC | [0x35019101…](https://elysium.kinetiq.xyz/tx/0x35019101546cf131d71d3df17c2f9fb7237b2945007833311a5a40a9bcca0297) |
| Wrap 0.003 HYPE → WHYPE | 1:1 | OK, 57,664 gas | [0x8b960f79…](https://elysium.kinetiq.xyz/tx/0x8b960f79d3845ff73ce70f8664dacfceaf107043f7dd9c0b59bd1b8220d7d95b) |
| Unwrap 0.003 WHYPE → HYPE | 1:1, fee cap 0.0000632 HYPE | OK, 43,105 gas | [0x1dc6e45e…](https://elysium.kinetiq.xyz/tx/0x1dc6e45e77ab93306efa57ea160373eb6f0b72cc0a40bf15760252bec29e4f0a) |

All five transactions succeeded (receipt status 1), between 12:57:02 and 12:57:44 UTC.

**Checks after the run:**

- **No allowance left.** The USDC allowance to the KyberSwap router (`0x6131B5fae19EA4f9D964eAc0408E4408b66337b5`) is 0 after the swap: the approval was for that swap's exact amount.
- **More than the address holds.** A quote for more HYPE than the address held came back with the problem "More than this public address holds." and nothing was sent.
- **Unsupported token.** A token KyberSwap does not list on Elysium was refused with `TOKEN_NOT_SUPPORTED` and a plain explanation.

## Not covered by this run

- The extension and site screens were tested with unit tests and mock chains. The live run used the shared wallet-core code directly, not the screens.
- The address book and the dark theme have no on-chain part, so they are covered by the unit tests only.
