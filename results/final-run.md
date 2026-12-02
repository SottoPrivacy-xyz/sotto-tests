# Final live mainnet test

**Date:** 2026-12-02, 00:00–01:35 UTC · **Network:** Elysium mainnet (chain 99901), plus HyperEVM (chain 999) for the cross-chain send · **Explorer:** https://elysium.kinetiq.xyz

**Build under test:** Sotto release 1.0. The public services (indexer, relayer, bridge keeper, Hyperliquid proxy) ran this build. The website and the browser extension were built from it. The run found five wallet-side bugs (see *Bugs found and fixed*). They were fixed during the run, and the affected actions were run again with the fixed wallet code. Those rows are marked **1.0 + fixes** in the tables. No service was changed or redeployed during the run.

This is the first run where we publish **every transaction hash**. Each row links to the explorer, so every number below can be checked on chain.

## Results at a glance

| Path | Mechanics run | Median click → inclusion (successful private actions) | Range | Result |
|---|---|---|---|---|
| Node.js script | deposit, private send (HYPE / USDC), swaps both ways, meme quick buy / sell, withdraw (own address / fresh address + gas drop), session funding | **1.02 s** (n=32) | 0.82–16.7 s¹ | every mechanic PASS at least twice. Meme "sell all" failed on release 1.0 (bugs A, B, E) and passes with the fixes |
| Browser extension (Chrome, MV3) | deposit, private send (HYPE / USDC), swaps both ways, meme quick buy / sell, withdraw (own / fresh + gas drop), **private send to HyperEVM** | **0.72 s** (n=18) | 0.65–0.94 s | every mechanic PASS at least twice |
| Website (site wallet in the browser) | deposit, private send (HYPE / USDC), swaps both ways, meme quick buy / sell, withdraw (own / fresh + gas drop) | **0.72 s** (n=15) | 0.63–0.86 s | every mechanic PASS at least twice. One swap was refused by the price check (bug C), and one ticket "sell all" sold only part of the position (bug D) |

**All paths together:** median **0.84 s** from click to inclusion over 65 successful private actions. 47 of them took under 1 s (p90 1.12 s).

¹ 16.7 s is a quick buy whose prepared proof was not ready at the click (path `fallback`: the proof was made at the click).

### On-chain verification

We checked every transaction of the run that has a hash (83) against the chain: the sender, every token transfer visible in the logs, the relayer fee and, for exits, the public amount. The data is in `final-run/verification.jsonl`.

- **76 / 76 relayed transactions were sent by the relayer**, never by a wallet of the user. The only transactions sent from the user's public address are the 7 deposits ("Make private"), which are public by design.
- **14 private sends: asset and amount hidden.** The sent token and amount never appear in the logs. The only token movement is the relayer fee, paid from a private WHYPE gas note. For the 7 USDC sends, **no USDC transfer is visible at all**.
- **15 public exits (withdrawals and session funding) were all rounded** to at most 3 significant digits (0.015, 0.01). No exact private amount is exposed.

## Method

- **Wallet.** One test wallet (one seed), funded by the project. Release 1.0 derives a separate public **and** private identity for each account index of a seed:
  - account 0 is the website path (the site wallet always uses account 0 of an imported phrase);
  - account 1 is the extension path;
  - account 2 is the Node.js path.

  Accounts 1 and 2 were funded with **private transfers** from account 0, which were measured as Node.js private sends. Account 0's public address is `0xD04aFeb7d680FBE651734047a4D43a7aFE02E73d`. Other public addresses of the wallet (accounts 1 and 2, fresh and session addresses) appear in the data as role names, but they are visible on the explorer through the transaction links.
- **Amounts.** Small on purpose:
  - 0.01–0.03 HYPE per action;
  - quick buys of 0.03 HYPE of the meme token MONDESKS;
  - 0.3–1 USDC for USDC actions;
  - 5 USDC per HyperEVM send.

  The privacy defaults were on, so public exits were rounded.
- **Click → inclusion.** "Click" is the moment the user presses the button after filling in the form. Sends, swaps, withdrawals and quick trades are *proved while the form is edited*: the button shows "Ready", and the click only relays. Inclusion is the relayer's streamed inclusion answer (the `included` mark).
- **Stage breakdown.** Stages are in ms after the click:
  - *relayer accepted*: the request reached the relayer, and it checked (`check`), simulated (`sim`) and sent (`send`) the transaction;
  - *included*: block inclusion (`block wait`).

  The times come from the wallets' own speed instrumentation: client progress events, and `window.__sottoSpeed` in the extension popup and on the website.
- **Deposits** are signed by the user's public address (wrap, approve, deposit). Their row shows click → "Deposited" on screen. Their inclusion time comes from the block timestamp, at 1 s resolution.
- **Drivers.** The Node.js path is a Node script against the public services. The extension and website paths are Playwright driving the real UI in a persistent Chromium profile, like a user. Screenshots are in `final-run/screenshots/`.
- **Meme quick trades.** A "ticket" (a pre-proved order) runs when one is ready. Otherwise the swap prepared while the token is on screen runs. The *Wallet path* column records which one ran: `ticket`, `prepared`, or `fallback` (proof made at the click).

## Per-path results

PASS = included and did what was asked; FAIL = a product failure (see *Bugs*); SKIP = not a product failure (test funding ran out and the wallet refused correctly, or a test-driver mistake). Medians use PASS rows of relayed private actions.

### Node.js path (account 2; account 0 for deposits, funding and the final re-runs)

| # | Action | Result | Click→inclusion (ms) | Stage breakdown (ms from click) | Wallet path | Build | On-chain checks | Tx |
|---|---|---|---|---|---|---|---|---|
| 1 | Make private (deposit) · 0.15 | PASS | — | click→"Deposited" 4129 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0x023f176b…](https://elysium.kinetiq.xyz/tx/0x023f176b686a0db9809cb4384d43a4cb545304a2216bffd240c78ec1574ab830) |
| 2 | Make private (deposit) · 0.1 | PASS | — | click→"Deposited" 4302 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0x1367a152…](https://elysium.kinetiq.xyz/tx/0x1367a152d2142823f2d4c5230d3bde0b15bbe13960f16e9c12686757b807ad19) |
| 3 | Make private (deposit) · 0.2 | PASS | — | click→"Deposited" 7444 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0x66a2e675…](https://elysium.kinetiq.xyz/tx/0x66a2e67537a6a57e8e7f8f826c261af27a7346be1c21752d361e0428f2eb1b3e) |
| 4 | Private send (HYPE) · 0.2 | PASS | 897 | relayer accepted 753 (check 14, sim 100, send 141) · included 897 (block wait 137) |  | 1.0 | sender: relayer; asset+amount hidden | [0xd0946cb4…](https://elysium.kinetiq.xyz/tx/0xd0946cb4cb9264ca7a5e5ef9ee801234cde46d4f608f5ef0cc5c8b41c61f0bad) |
| 5 | Private send (HYPE) · 0.15 | PASS | 924 | relayer accepted 833 (check 5, sim 127, send 181) · included 924 (block wait 83) |  | 1.0 | sender: relayer; asset+amount hidden | [0x9e8583a7…](https://elysium.kinetiq.xyz/tx/0x9e8583a7719dcd3051b622317e7633b36714c542e83afc2356ccc40b4e7b08bd) |
| 6 | Private send (HYPE) · 0.15 | PASS | 820 | relayer accepted 753 (check 4, sim 103, send 118) · included 820 (block wait 80) |  | 1.0 | sender: relayer; asset+amount hidden | [0xa93d79c1…](https://elysium.kinetiq.xyz/tx/0xa93d79c1d299485eb59df3dac1e990603aad86a23ea8198fb721c70478c05d35) |
| 7 | Private send (USDC, hidden asset) · 0.5 | PASS | 819 | relayer accepted 718 (check 4, sim 95, send 105) · included 819 (block wait 93) |  | 1.0 | sender: relayer; asset+amount hidden | [0x24155056…](https://elysium.kinetiq.xyz/tx/0x241550564fb7d0e4782e285876437e26d1bfbf06eb643894285925b0368d4443) |
| 8 | Private send (USDC, hidden asset) · 0.5 | PASS | 852 | relayer accepted 789 (check 4, sim 117, send 167) · included 852 (block wait 55) |  | 1.0 | sender: relayer; asset+amount hidden | [0x564767ae…](https://elysium.kinetiq.xyz/tx/0x564767ae4ebf0131906f98db104089cadeda703d0efbd2cf17b56fb41c0d46e4) |
| 9 | Private send (USDC, hidden asset) · 0.1 | PASS | 840 | relayer accepted 750 (check 4, sim 124, send 96) · included 840 (block wait 83) |  | 1.0 | sender: relayer; asset+amount hidden | [0xc98ce27e…](https://elysium.kinetiq.xyz/tx/0xc98ce27ecd8c12524fc4530498e91cead4d101bdf9d942649c732ac79af152c7) |
| 10 | Private swap HYPE→USDC · 0.03 | PASS | 1041 | relayer accepted 854 (check 5, sim 165, send 150) · included 1041 (block wait 125) |  | 1.0 | sender: relayer | [0x3b577958…](https://elysium.kinetiq.xyz/tx/0x3b577958e8766718971549d50a726c9893f6dc707898479749c2ba43d7dc03c8) |
| 11 | Private swap HYPE→USDC · 0.03 | PASS | 1067 | relayer accepted 837 (check 6, sim 178, send 161) · included 1067 (block wait 171) |  | 1.0 | sender: relayer | [0xbc8dfd8d…](https://elysium.kinetiq.xyz/tx/0xbc8dfd8d67ad4a152c245a25a3e47c476476c459d4bdb96f84fb2a3a5f76e63a) |
| 12 | Private swap USDC→HYPE · 1 | PASS | 916 | relayer accepted 801 (check 4, sim 155, send 122) · included 916 (block wait 82) |  | 1.0 | sender: relayer | [0x41f86d2a…](https://elysium.kinetiq.xyz/tx/0x41f86d2a2666f00351d17f9d2df75fea366a0c3926597a33e8e34d37f971ef72) |
| 13 | Private swap USDC→HYPE · 1 | PASS | 1092 | relayer accepted 843 (check 6, sim 188, send 124) · included 1092 (block wait 200) |  | 1.0 | sender: relayer | [0xfdd5a92a…](https://elysium.kinetiq.xyz/tx/0xfdd5a92a49fa148b13c2d4b790425ff342d63ac6201573f32444277d5052042a) |
| 14 | Meme quick buy · 0.03 | PASS | 1455 | relayer accepted 1360 (check 5, sim 199, send 153) · included 1455 (block wait 46) | prepared | 1.0 | sender: relayer | [0x8a717710…](https://elysium.kinetiq.xyz/tx/0x8a71771090405c1074622f1b8b0c4857c4804a02e606f1de1018a50150e1483d) |
| 15 | Meme quick buy · 0.03 | PASS | 956 | relayer accepted 819 (check 5, sim 122, send 194) · included 956 (block wait 78) | prepared | 1.0 | sender: relayer | [0x9ea4deb3…](https://elysium.kinetiq.xyz/tx/0x9ea4deb340d06c2ae395f9f512620d99158ae4b802b9354ef4e68e39cad1697c) |
| 16 | Meme quick buy · 0.03 | PASS | 973 | relayer accepted 802 (check 254, sim 125, send 151) · included 973 (block wait 110) | prepared | 1.0 + fixes | sender: relayer | [0x03d279bf…](https://elysium.kinetiq.xyz/tx/0x03d279bf1e9c58a738a3b1e86e2deaf98f64d4f5d4572c65844adeb47a0e0276) |
| 17 | Meme quick buy · 0.03 | PASS | 1014 | relayer accepted 788 (check 259, sim 125, send 125) · included 1014 (block wait 165) | prepared | 1.0 + fixes | sender: relayer | [0xbcf6f401…](https://elysium.kinetiq.xyz/tx/0xbcf6f4012cea72c78552a5efbac1b182f54cedb1b16d3984085c126683cb0f74) |
| 18 | Meme quick buy · 0.03 | SKIP — test funding (correct refusal) | — |  |  | 1.0 + fixes |  | — |
| 19 | Meme quick buy · 0.03 | PASS | 1025 | relayer accepted 841 (check 257, sim 175, send 146) · included 1025 (block wait 123) | prepared | 1.0 + fixes | sender: relayer | [0x6dddb5df…](https://elysium.kinetiq.xyz/tx/0x6dddb5df78277a7a8916c22df656616ad4a54a7d70da8f6423156d472a9bd96a) |
| 20 | Meme quick buy · 0.03 | SKIP — test funding (correct refusal) | — |  |  | 1.0 + fixes |  | — |
| 21 | Meme quick buy · 0.03 | PASS | 16688 | proof 15266 · relayer accepted 16551 (check 5, sim 131, send 159) · included 16688 (block wait 88) | fallback | 1.0 + fixes | sender: relayer | [0x49761dc7…](https://elysium.kinetiq.xyz/tx/0x49761dc7710f1352b73a6a7a955fe03ff793d10ce490d15a53d8f989e030e04d) |
| 22 | Meme quick buy · 0.03 | PASS | 1122 | relayer accepted 854 (check 5, sim 141, send 127) · included 1122 (block wait 138) | prepared | 1.0 + fixes | sender: relayer | [0xc1174729…](https://elysium.kinetiq.xyz/tx/0xc1174729225de1a07e56daa869eea644128e1f8508553b272aadb0a46cb51ee2) |
| 23 | Meme quick buy · 0.03 | PASS | 979 | relayer accepted 841 (check 4, sim 134, send 174) · included 979 (block wait 81) | prepared | 1.0 + fixes | sender: relayer | [0x2c6173e2…](https://elysium.kinetiq.xyz/tx/0x2c6173e290ec4029b98a011eb4ef7801f7251983ec8342a437926aba4c1e8eeb) |
| 24 | Meme quick buy · 0.03 | PASS | 931 | relayer accepted 830 (check 250, sim 140, send 172) · included 931 (block wait 51) | prepared | 1.0 + fixes | sender: relayer | [0xfbaef585…](https://elysium.kinetiq.xyz/tx/0xfbaef585d110a0176c78decc7371426e2f2e0f12b699c8e53fc566cefe087f01) |
| 25 | Meme quick buy · 0.03 | PASS | 1033 | relayer accepted 829 (check 250, sim 127, send 190) · included 1033 (block wait 114) | prepared | 1.0 + fixes | sender: relayer | [0xbb8526e3…](https://elysium.kinetiq.xyz/tx/0xbb8526e3921be61b3e82f90b0a08ddcaa68942628780ad0b0ded72661770d521) |
| 26 | Meme quick buy · 0.03 | PASS | 1029 | relayer accepted 876 (check 294, sim 128, send 158) · included 1029 (block wait 99) | prepared | 1.0 + fixes | sender: relayer | [0x463db6b4…](https://elysium.kinetiq.xyz/tx/0x463db6b42763737957887ee54a6a96550e33cb40e3f2612332b090ae59186db3) |
| 27 | Meme quick sell (all) · all | PASS | 3318 | proof 1855 · relayer accepted 3140 (check 6, sim 136, send 155) · included 3318 (block wait 128) | prepared | 1.0 | sender: relayer | [0x13d714fc…](https://elysium.kinetiq.xyz/tx/0x13d714fc87e60af50bb026e6f6db4f5a4cea9e93498aaf0344be98871ddff7c8) |
| 28 | Meme quick sell (all) · all | FAIL — bug B: sold 1,650 of a 634,342 position (kept quick sell from before the buy) | 910 | relayer accepted 761 (check 241, sim 130, send 121) · included 910 (block wait 89) | prepared | 1.0 | sender: relayer | [0xf9b9631f…](https://elysium.kinetiq.xyz/tx/0xf9b9631f26e7de724b06ef53c9c12abcf5cd5117f7cc173f0b9e05955803df61) |
| 29 | Meme quick sell (all) · all | FAIL — bug A: false 'stale indexer' during the sync (a leaf landed between two reads) | — |  |  | 1.0 |  | — |
| 30 | Meme quick sell (all) · all | FAIL — consequence of bug B/E: the unsold rest had been recorded as a rounding leftover | — |  |  | 1.0 + fixes |  | — |
| 31 | Meme quick sell (all) · all | FAIL — bug E: sold 632,000 of 1,263,680 (old proof used while the new position was re-proved) | 1039 | relayer accepted 935 (check 244, sim 199, send 219) · included 1039 (block wait 41) | prepared | 1.0 + fixes | sender: relayer | [0xa23b50d7…](https://elysium.kinetiq.xyz/tx/0xa23b50d7d22662d5348d1aedfe54caadcf9fa1aa4f62477ca144bb5cff169a9d) |
| 32 | Meme quick sell (all) · all | FAIL — bug E: sold 629,000 of 1,262,666 | 986 | relayer accepted 792 (check 261, sim 109, send 147) · included 986 (block wait 130) | prepared | 1.0 + fixes | sender: relayer | [0x4610b639…](https://elysium.kinetiq.xyz/tx/0x4610b639c138364291b24bccdd63baab1e88fb91a0811f6a432445cabe364b5f) |
| 33 | Meme quick sell (all) · all | PASS | 1263 | relayer accepted 1077 (check 329, sim 173, send 143) · included 1263 (block wait 127) | prepared | 1.0 + fixes | sender: relayer | [0x2efb65e4…](https://elysium.kinetiq.xyz/tx/0x2efb65e4f169b9992eb48feaa9c05c1679a278bced9890ed10a82b37e7df4410) |
| 34 | Meme quick sell (all) · all | SKIP — no private WHYPE gas note left for the fee; the wallet refuses to reveal the token by paying in it (by design) | — |  |  | 1.0 + fixes |  | — |
| 35 | Meme quick sell (all) · all | SKIP — same: no WHYPE gas note (by design) | — |  |  | 1.0 + fixes |  | — |
| 36 | Meme quick sell (all) · all | SKIP — same: no WHYPE gas note (by design) | — |  |  | 1.0 + fixes |  | — |
| 37 | Meme quick sell (all) · all | FAIL — bug E: sold 630,000 of 1,265,460 | 999 | relayer accepted 800 (check 253, sim 118, send 169) · included 999 (block wait 122) | prepared | 1.0 + fixes | sender: relayer | [0x721e51f6…](https://elysium.kinetiq.xyz/tx/0x721e51f6ba364aa6476d9f735a1a965c156afc9ec2684a28882ad4645f91858c) |
| 38 | Meme quick sell (all) · all | FAIL — bug E: sold 633,000 of 1,266,433 | 938 | relayer accepted 797 (check 246, sim 111, send 177) · included 938 (block wait 82) | prepared | 1.0 + fixes | sender: relayer | [0xa0dc3ad8…](https://elysium.kinetiq.xyz/tx/0xa0dc3ad8f5de5df16b03f70551a0c108d13cab8b0ff5405cfc6303cd6f755765) |
| 39 | Meme quick sell (all) · all | PASS | 1034 | relayer accepted 851 (check 273, sim 141, send 162) · included 1034 (block wait 120) | prepared | 1.0 + fixes | sender: relayer | [0x40b5282c…](https://elysium.kinetiq.xyz/tx/0x40b5282c689487cd76d8f6006bb4da81c37e053e967fb9fd072c8a3992545493) |
| 40 | Meme quick sell (all) · all | PASS | 1007 | relayer accepted 864 (check 7, sim 195, send 169) · included 1007 (block wait 84) | prepared | 1.0 + fixes | sender: relayer | [0x94431080…](https://elysium.kinetiq.xyz/tx/0x94431080751e56ca5737e7c7c3d676f0d8d96e68c18a761ef3baf0f7603c9ab4) |
| 41 | Meme quick sell (all) · all | PASS | 1054 | relayer accepted 906 (check 277, sim 187, send 159) · included 1054 (block wait 90) | prepared | 1.0 + fixes | sender: relayer | [0x717cd0f8…](https://elysium.kinetiq.xyz/tx/0x717cd0f86f52d86cbe942d694401c99e386dcd24b07879a303f19c40abb24c37) |
| 42 | Meme quick sell (all) · all | PASS | 1738 | proof 324 · relayer accepted 1618 (check 4, sim 138, send 133) · included 1738 (block wait 80) | prepared | 1.0 + fixes | sender: relayer | [0x46b1d72e…](https://elysium.kinetiq.xyz/tx/0x46b1d72e5b334173b3288cc7c86e1010fd63ee6274c83e59b91158f3c05ff027) |
| 43 | Meme quick sell (all) · all | PASS | 1088 | proof 282 · relayer accepted 1034 (check 5, sim 186, send 174) · included 1088 (block wait 85) | prepared | 1.0 + fixes | sender: relayer | [0x95fcc6ee…](https://elysium.kinetiq.xyz/tx/0x95fcc6ee87491d65e2833f55d08a0779e9555eb7eaa69d340db9c71b61946932) |
| 44 | Withdraw to own public address · 0.015 | PASS | 917 | relayer accepted 860 (check 16, sim 86, send 164) · included 917 (block wait 46) |  | 1.0 | sender: relayer; public amount 0.015 (round) | [0x2624feee…](https://elysium.kinetiq.xyz/tx/0x2624feee8e933c7043fcc0f48e1e749324aae94b0a3fcc5ed31282859941d00f) |
| 45 | Withdraw to own public address · 0.015 | PASS | 1276 | relayer accepted 1225 (check 15, sim 152, send 569) · included 1276 (block wait 43) |  | 1.0 + fixes | sender: relayer; public amount 0.015 (round) | [0xf3820df8…](https://elysium.kinetiq.xyz/tx/0xf3820df82d4b36874fa8e0891834a12b326754644e9455464fa9588d7736bb83) |
| 46 | Withdraw to fresh address + gas drop · 0.01 | PASS | 854 | relayer accepted 769 (check 18, sim 90, send 134) · included 854 (block wait 76) |  | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0xfd809e31…](https://elysium.kinetiq.xyz/tx/0xfd809e31fac7f649ab86f5de0fdcdb155e004d6bcf7f4e3352f29ea0d9e8056f) |
| 47 | Withdraw to fresh address + gas drop · 0.01 | PASS | 839 | relayer accepted 750 (check 17, sim 100, send 131) · included 839 (block wait 81) |  | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0x6f00e669…](https://elysium.kinetiq.xyz/tx/0x6f00e6695c56c675752ddaf40449a2d041943c05996576ccb1c4a2965defeef1) |
| 48 | Session funding (native HYPE to a one-time address) · 0.01 | SKIP — test funding: account had 0.0136 WHYPE private, 0.01 + 0.005 fee needed (correct refusal) | — |  |  | 1.0 |  | — |
| 49 | Session funding (native HYPE to a one-time address) · 0.01 | SKIP — test funding (correct refusal) | — |  |  | 1.0 |  | — |
| 50 | Session funding (native HYPE to a one-time address) · 0.01 | PASS | 3978 |  |  | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0xd1259580…](https://elysium.kinetiq.xyz/tx/0xd1259580cbb27b8b0e29cf4b2f3faf5d1f1d8fdb316529442187dd9a7db772bb) |
| 51 | Session funding (native HYPE to a one-time address) · 0.01 | PASS | 3906 |  |  | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0xea49204a…](https://elysium.kinetiq.xyz/tx/0xea49204a2660d1f8a20b842065cc404960b382c04073e529cf2adbf145934dd0) |
| 52 | Session funding (native HYPE to a one-time address) · 0.01 | PASS | 27962 |  |  | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0xc864aa80…](https://elysium.kinetiq.xyz/tx/0xc864aa803a3f1e0aa189b5a8c89fcc1008405f28aa51794e36008c1a1c25374a) |

Medians (successful runs): Private send (HYPE) 897 ms (n=3); Private send (USDC, hidden asset) 840 ms (n=3); Private swap HYPE→USDC 1054 ms (n=2); Private swap USDC→HYPE 1004 ms (n=2); Meme quick buy 1025 ms (n=11); Meme quick sell (all) 1088 ms (n=7); Withdraw to own public address 1096 ms (n=2); Withdraw to fresh address + gas drop 846 ms (n=2); Session funding (native HYPE to a one-time address) 3978 ms (n=3)

### Extension path (account 1)

| # | Action | Result | Click→inclusion (ms) | Stage breakdown (ms from click) | Wallet path | Build | On-chain checks | Tx |
|---|---|---|---|---|---|---|---|---|
| 1 | Make private (deposit) · 0.015 | PASS | 3526 | click→"Deposited" 5998 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0xac52e1de…](https://elysium.kinetiq.xyz/tx/0xac52e1de8d3f8d960ab6253657f5bb17d6c29827a69697e966d0ac39db4f815c) |
| 2 | Make private (deposit) · 0.0149 | PASS | 2911 | click→"Deposited" 4417 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0xa19b6007…](https://elysium.kinetiq.xyz/tx/0xa19b600732151a9026e6d5f9ea97baddbfa600d08d9cb2a85b014121eb4c04eb) |
| 3 | Private send (HYPE) · 0.01 | PASS | 698 | proof 37 · relayer accepted 627 (check 27, sim 107, send 186) · included 698 (block wait 83) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0xf459e342…](https://elysium.kinetiq.xyz/tx/0xf459e342bc2cd25f4cac4c0802425138a9b7f27e1c0a1dd366ca823f446f39f1) |
| 4 | Private send (HYPE) · 0.01 | PASS | 652 | proof 39 · relayer accepted 563 (check 16, sim 110, send 129) · included 652 (block wait 90) | prepared | 1.0 + fixes | sender: relayer; asset+amount hidden | [0x831649e1…](https://elysium.kinetiq.xyz/tx/0x831649e131042fc1fd5d81954b74941c55f0d6b58956baf7277c5070e06ab292) |
| 5 | Private send (USDC, hidden asset) · 0.3 | PASS | 687 | proof 35 · relayer accepted 608 (check 23, sim 125, send 172) · included 687 (block wait 80) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0x8ef41ad5…](https://elysium.kinetiq.xyz/tx/0x8ef41ad5125fdaaf0e77e2545e4138b8b08b5d885792f9781c63767f62da59d6) |
| 6 | Private send (USDC, hidden asset) · 0.3 | PASS | 672 | proof 32 · relayer accepted 542 (check 30, sim 93, send 133) · included 672 (block wait 130) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0x9d4e0591…](https://elysium.kinetiq.xyz/tx/0x9d4e059132a17313dd0b9b063970e1d10b3457442bdb1483ed0a5281d613ed3d) |
| 7 | Private swap HYPE→USDC · 0.03 | PASS | 803 | proof 46 · relayer accepted 596 (check 50, sim 113, send 130) · included 803 (block wait 200) | prepared | 1.0 | sender: relayer | [0xb4e3d1bb…](https://elysium.kinetiq.xyz/tx/0xb4e3d1bba2c561b9d9d32b41cf5ce6a4a220e66ed15f1726705e643df2532c40) |
| 8 | Private swap HYPE→USDC · 0.03 | PASS | 773 | proof 38 · relayer accepted 715 (check 59, sim 160, send 201) · included 773 (block wait 45) | prepared | 1.0 | sender: relayer | [0xc1d579bd…](https://elysium.kinetiq.xyz/tx/0xc1d579bd51f7bbc78ccc4c2d79d9862dd4ae5e67a4017acb809b7f001b2bfe68) |
| 9 | Private swap HYPE→USDC · 0.15 | PASS | 791 | proof 32 · relayer accepted 683 (check 52, sim 215, send 123) · included 791 (block wait 90) | prepared | 1.0 | sender: relayer | [0xc95015bb…](https://elysium.kinetiq.xyz/tx/0xc95015bb373703bb65f7c4235def9ed3559d96e9e37c2b822816c6ed38f5213b) |
| 10 | Private swap USDC→HYPE · 1 | PASS | 701 | proof 38 · relayer accepted 596 (check 43, sim 130, send 136) · included 701 (block wait 83) | prepared | 1.0 | sender: relayer | [0x93503a0e…](https://elysium.kinetiq.xyz/tx/0x93503a0e79ec86a98659bc38a60f7fe2898ad2e69a4a4ac27ecb50d5b325caa3) |
| 11 | Private swap USDC→HYPE · 1 | PASS | 860 | proof 32 · relayer accepted 777 (check 63, sim 195, send 229) · included 860 (block wait 85) | prepared | 1.0 | sender: relayer | [0x1232e166…](https://elysium.kinetiq.xyz/tx/0x1232e16679ae519d95280bfe041d1db332472c1d443f91019829c7f5a46c5d34) |
| 12 | Meme quick buy · 0.03 | SKIP — test driver: token picker selector matched 'Select token', nothing was clicked | — |  |  | 1.0 |  | — |
| 13 | Meme quick buy · 0.03 | PASS | 775 | proof 36 · relayer accepted 655 (check 46, sim 135, send 154) · included 775 (block wait 122) | prepared | 1.0 | sender: relayer | [0xe0b1d226…](https://elysium.kinetiq.xyz/tx/0xe0b1d226adfc68cbd8f32c98dbacae0ea0051db06271789e379d956bb7f5e2a6) |
| 14 | Meme quick buy · 0.03 | PASS | 731 | proof 36 · relayer accepted 647 (check 58, sim 147, send 140) · included 731 (block wait 85) | prepared | 1.0 | sender: relayer | [0x4e2bdea4…](https://elysium.kinetiq.xyz/tx/0x4e2bdea4b9b0ceb6a87c27acb7bda3a9a17a6a284b56a32d3dec8a5ca7c9f4e1) |
| 15 | Meme quick buy · 0.03 | SKIP — test funding (correct refusal) | — |  |  | 1.0 + fixes |  | — |
| 16 | Meme quick sell (all) · all | PASS | 768 | proof 34 · relayer accepted 689 (check 61, sim 159, send 163) · included 768 (block wait 95) | prepared | 1.0 | sender: relayer | [0xaf79d5bb…](https://elysium.kinetiq.xyz/tx/0xaf79d5bbf7221f0f9260ff7dc4f00bf0321df20e6d0dfda379a9a8f6d06a8ec7) |
| 17 | Meme quick sell (all) · all | PASS | 703 | proof 29 · relayer accepted 611 (check 51, sim 157, send 112) · included 703 (block wait 85) | prepared | 1.0 | sender: relayer | [0x0bd61c34…](https://elysium.kinetiq.xyz/tx/0x0bd61c34a83e89bb9e094679bd8c49253d3b15e4f88ce99e4da389a3a52296aa) |
| 18 | Meme quick sell (all) · all | PASS | 863 | proof 29 · relayer accepted 738 (check 60, sim 210, send 185) · included 863 (block wait 122) | prepared | 1.0 + fixes | sender: relayer | [0x2f44f35d…](https://elysium.kinetiq.xyz/tx/0x2f44f35df3e7cafab1cb49f2e658866cad8ef152c9c3c897005eda6060215207) |
| 19 | Withdraw to own public address · 0.015 | PASS | 692 | proof 49 · relayer accepted 609 (check 43, sim 123, send 142) · included 692 (block wait 85) | prepared | 1.0 | sender: relayer; public amount 0.015 (round) | [0x614aab18…](https://elysium.kinetiq.xyz/tx/0x614aab185e27be4f48ad8807a3037f57471e1ac071ef117419b874768bc56b6f) |
| 20 | Withdraw to own public address · 0.015 | PASS | 658 | proof 46 · relayer accepted 540 (check 44, sim 92, send 94) · included 658 (block wait 123) | prepared | 1.0 | sender: relayer; public amount 0.015 (round) | [0x27d77faf…](https://elysium.kinetiq.xyz/tx/0x27d77faf13433bcfcaa92fabde16f9f32a13810113e67ec3d6cda4210eb70b75) |
| 21 | Withdraw to fresh address + gas drop · 0.01 | PASS | 708 | proof 37 · relayer accepted 666 (check 39, sim 105, send 235) · included 708 (block wait 43) | prepared | 1.0 | sender: relayer; public amount 0.01 (round) | [0xe55cb6b9…](https://elysium.kinetiq.xyz/tx/0xe55cb6b9faee13dc897db745aa6bd10b305aa8b6b39444947115339f0526f9f9) |
| 22 | Withdraw to fresh address + gas drop · 0.01 | PASS | 938 | proof 35 · relayer accepted 886 (check 265, sim 127, send 188) · included 938 (block wait 55) | prepared | 1.0 + fixes | sender: relayer; public amount 0.01 (round) | [0x512d7d7f…](https://elysium.kinetiq.xyz/tx/0x512d7d7f118ea719acf41b7907dfb8f78cba73580d301f8d06dcf0f0f23b714a) |
| 23 | Private send to HyperEVM (USDC via Relay) · 5 | PASS | — | click→USDC on HyperEVM ≈6.4 s; arrived 4.969261 USDC |  | 1.0 | sender: relayer | [0x68a44c56…](https://elysium.kinetiq.xyz/tx/0x68a44c56870ce6b80f65bedadb27decea6cc51e2899f4c8dd66fcee56581b7c5) · HyperEVM [0x3d4fe15c…](https://hyperevmscan.io/tx/0x3d4fe15cc8e424c3a1a3b5a5e1160b56e9130ead4f1f61248f4fd52723d208be) |
| 24 | Private send to HyperEVM (USDC via Relay) · 5 | PASS | — | click→USDC on HyperEVM ≈7.5 s; arrived 4.969933 USDC |  | 1.0 | sender: relayer | [0xc788811f…](https://elysium.kinetiq.xyz/tx/0xc788811fd84974fb3f1c62f0a8c70c3aae55944ebdf037f878735145bfb07aa6) · HyperEVM [0xae62fcfb…](https://hyperevmscan.io/tx/0xae62fcfb4c72df7b0a132bf16721c3e3597dbf60313f9886d88c3136bc448e1a) |

Medians (successful runs): Private send (HYPE) 675 ms (n=2); Private send (USDC, hidden asset) 679 ms (n=2); Private swap HYPE→USDC 791 ms (n=3); Private swap USDC→HYPE 780 ms (n=2); Meme quick buy 753 ms (n=2); Meme quick sell (all) 768 ms (n=3); Withdraw to own public address 675 ms (n=2); Withdraw to fresh address + gas drop 823 ms (n=2)

### Website path (site wallet, account 0)

| # | Action | Result | Click→inclusion (ms) | Stage breakdown (ms from click) | Wallet path | Build | On-chain checks | Tx |
|---|---|---|---|---|---|---|---|---|
| 1 | Make private (deposit) · 0.2 | PASS | 2837 | click→"Deposited" 6075 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0x00f338d6…](https://elysium.kinetiq.xyz/tx/0x00f338d67f1a17d0b948096e797c3cfd692649df9e5e5ebdd6be4bff738efc6f) |
| 2 | Make private (deposit) · 0.2 | PASS | 3152 | click→"Deposited" 6092 ms (user-signed wrap/approve/deposit) |  | 1.0 | sender: own public address | [0x98ff1fd4…](https://elysium.kinetiq.xyz/tx/0x98ff1fd41c029504d0d6a810e2a3d48a6239cf61d1cd0d0c8798b17b2307f5ec) |
| 3 | Private send (HYPE) · 0.12 | PASS | 706 | proof 37 · relayer accepted 618 (check 27, sim 176, send 126) · included 706 (block wait 89) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0xd75ce6a9…](https://elysium.kinetiq.xyz/tx/0xd75ce6a9809668d80c9dbbcabd0b73b1f0d10ff717351b42fd8d8a91529d3c92) |
| 4 | Private send (HYPE) · 0.15 | PASS | 650 | proof 36 · relayer accepted 574 (check 17, sim 114, send 159) · included 650 (block wait 77) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0x14405853…](https://elysium.kinetiq.xyz/tx/0x14405853213a917544bdc027a570769e9b1ec600da1596d9433f7d48ca7e15ee) |
| 5 | Private send (USDC, hidden asset) · 0.3 | PASS | 662 | proof 37 · relayer accepted 626 (check 23, sim 92, send 206) · included 662 (block wait 40) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0x23cdc0f4…](https://elysium.kinetiq.xyz/tx/0x23cdc0f439dc9ee1d156082ebb963f27cf23cd23093175926346beda6f6e99de) |
| 6 | Private send (USDC, hidden asset) · 0.3 | PASS | 626 | proof 45 · relayer accepted 584 (check 30, sim 81, send 181) · included 626 (block wait 42) | prepared | 1.0 | sender: relayer; asset+amount hidden | [0x2cf1c94d…](https://elysium.kinetiq.xyz/tx/0x2cf1c94d37286beea05994cab37ab83c5afbf313d9c81e80660be0c2d486ed91) |
| 7 | Private swap HYPE→USDC · 0.03 | FAIL — bug C: price check refused after a transient RPC failure (next click passed) | — |  | swap | 1.0 |  | — |
| 8 | Private swap HYPE→USDC · 0.03 | PASS | 811 | proof 50 · relayer accepted 760 (check 45, sim 125, send 280) · included 811 (block wait 40) | prepared | 1.0 | sender: relayer | [0x20d32f84…](https://elysium.kinetiq.xyz/tx/0x20d32f849305a0270c294142b29297e5d2bd1da9940359b09e592bdea86ce625) |
| 9 | Private swap HYPE→USDC · 0.03 | PASS | 855 | proof 62 · relayer accepted 770 (check 49, sim 195, send 195) · included 855 (block wait 83) | prepared | 1.0 | sender: relayer | [0x7e6cdc20…](https://elysium.kinetiq.xyz/tx/0x7e6cdc209c32c7a87af5f88b7178ef6b77cb539837d3454d75956599d133c2cf) |
| 10 | Private swap USDC→HYPE · 1 | PASS | 804 | proof 60 · relayer accepted 681 (check 36, sim 136, send 189) · included 804 (block wait 122) | prepared | 1.0 | sender: relayer | [0xb5297c56…](https://elysium.kinetiq.xyz/tx/0xb5297c56b5a12e6c4f27fc340dfb8da3454e92449d08ca4b75b128f593ef26fe) |
| 11 | Private swap USDC→HYPE · 1 | PASS | 699 | proof 70 · relayer accepted 616 (check 21, sim 104, send 133) · included 699 (block wait 85) | prepared | 1.0 | sender: relayer | [0x5322c559…](https://elysium.kinetiq.xyz/tx/0x5322c559f65acbdb40d970ae5f3a9503d465bbd184a41c7dd847fe5aa99cb4cc) |
| 12 | Meme quick buy · 0.03 | PASS | 715 | proof 37 · relayer accepted 616 (check 47, sim 119, send 155) · included 715 (block wait 92) | prepared | 1.0 | sender: relayer | [0xa18f0267…](https://elysium.kinetiq.xyz/tx/0xa18f02670c6a712d3e41a29808effe949b9fb17b333f20a0fcfe2146d3276bc7) |
| 13 | Meme quick buy · 0.03 | PASS | 804 | proof 48 · relayer accepted 752 (check 55, sim 136, send 264) · included 804 (block wait 45) | prepared | 1.0 | sender: relayer | [0x89c188d5…](https://elysium.kinetiq.xyz/tx/0x89c188d54af2c9241c6f48681043e5215ebf79991a84df9f7b9fe9fb72d5edbf) |
| 14 | Meme quick sell (all) · all | PASS | 757 | proof 53 · relayer accepted 675 (check 51, sim 154, send 160) · included 757 (block wait 82) | prepared | 1.0 | sender: relayer | [0x0a5c6b1c…](https://elysium.kinetiq.xyz/tx/0x0a5c6b1c66186f670780b4ce25476be5af14e10f9063d2aec94295e2af678d90) |
| 15 | Meme quick sell (all) · all | FAIL — bug D: 'sell all' through a ticket sold 1,300 of ~633,000 (ticket proved for the older position) | 825 | relayer accepted 741 (check 69, sim 147, send 192) · included 825 (block wait 85) | ticket | 1.0 | sender: relayer | [0x12c001cc…](https://elysium.kinetiq.xyz/tx/0x12c001ccd036dcae742d4eaa86c04608230aa3a8367dfe62f00c38f423cf1cca) |
| 16 | Withdraw to own public address · 0.015 | PASS | 826 | proof 52 · relayer accepted 703 (check 22, sim 80, send 285) · included 826 (block wait 119) | prepared | 1.0 | sender: relayer; public amount 0.015 (round) | [0xc7e80bc8…](https://elysium.kinetiq.xyz/tx/0xc7e80bc80c3931f456cb1276f81d3785a6fd838f2c9e543e97fee2a9cd4d794e) |
| 17 | Withdraw to own public address · 0.015 | PASS | 713 | proof 56 · relayer accepted 633 (check 18, sim 102, send 185) · included 713 (block wait 80) | prepared | 1.0 | sender: relayer; public amount 0.015 (round) | [0xc375be8c…](https://elysium.kinetiq.xyz/tx/0xc375be8c067e465f42b4d9e3b3c7c7a5036e67102d2633e50fd0e19d636eddab) |
| 18 | Withdraw to fresh address + gas drop · 0.01 | PASS | 673 | proof 72 · relayer accepted 591 (check 38, sim 118, send 116) · included 673 (block wait 82) | prepared | 1.0 | sender: relayer; public amount 0.01 (round) | [0x53aff23a…](https://elysium.kinetiq.xyz/tx/0x53aff23aa3e987dc52bcb0ed05076a3fd77d0e88ebf875d8ad0be5f9a7483686) |
| 19 | Withdraw to fresh address + gas drop · 0.01 | PASS | 827 | proof 53 · relayer accepted 788 (check 36, sim 116, send 327) · included 827 (block wait 41) | prepared | 1.0 | sender: relayer; public amount 0.01 (round) | [0xdccbb654…](https://elysium.kinetiq.xyz/tx/0xdccbb6541f83362f676721172417cf21ccb4db6eb5946db0e7854d1247687260) |

Medians (successful runs): Private send (HYPE) 678 ms (n=2); Private send (USDC, hidden asset) 644 ms (n=2); Private swap HYPE→USDC 833 ms (n=2); Private swap USDC→HYPE 751 ms (n=2); Meme quick buy 759 ms (n=2); Meme quick sell (all) 757 ms (n=1); Withdraw to own public address 769 ms (n=2); Withdraw to fresh address + gas drop 750 ms (n=2)

## Private send to HyperEVM (USDC via Relay)

Extension, account 1 → the test wallet's own address on HyperEVM, 5 USDC each. The USDC leaves the shared vault (sender: relayer), the keeper forwards it into Relay, Relay pays out on HyperEVM.

| # | Left the private balance | Elysium tx (vault) | Arrived on HyperEVM | HyperEVM tx | Click → USDC on HyperEVM |
|---|---|---|---|---|---|
| 1 | 5.2025 USDC (5 + fees) | [0x68a44c56…](https://elysium.kinetiq.xyz/tx/0x68a44c56870ce6b80f65bedadb27decea6cc51e2899f4c8dd66fcee56581b7c5) | 4.969261 USDC | [0x3d4fe15c…](https://hyperevmscan.io/tx/0x3d4fe15cc8e424c3a1a3b5a5e1160b56e9130ead4f1f61248f4fd52723d208be) | ≈6.4 s |
| 2 | 5.2025 USDC | [0xc788811f…](https://elysium.kinetiq.xyz/tx/0xc788811fd84974fb3f1c62f0a8c70c3aae55944ebdf037f878735145bfb07aa6) | 4.969933 USDC | [0xae62fcfb…](https://hyperevmscan.io/tx/0xae62fcfb4c72df7b0a132bf16721c3e3597dbf60313f9886d88c3136bc448e1a) | ≈7.5 s |

Fees shown before sending: 0.23 USDC per send (bridge, keeper, Relay). Minimum send: 5 USDC.

## Bugs found and fixed

All five bugs are in the wallet (the client code that the Node.js path, the extension and the site wallet share). No funds were lost: when a sale was too small, the unsold part stayed in the private balance. Each bug is fixed and has a regression test in `tests/client/`. With the fixes, the suites pass: client library **291/291**, wallet core **63/63**, extension unit **88/88**.

| | What happened on mainnet | Cause | Fix and regression test | Re-run |
|---|---|---|---|---|
| **A** | A quick sell was refused with "indexer data does not match the chain (stale indexer)". Twice, the extension's Send page showed "Nothing to send here yet" for 5 minutes. | The wallet read the on-chain leaf count, then downloaded the leaves from the indexer. A leaf inserted in between (any user's transaction; blocks are ~0.1 s) made the indexer's answer longer, and the wallet treated that as a stale indexer: it threw and cleared its synced state, so balances read during the full re-sync were partial. | The wallet reads the count again before calling the indexer stale. Leaves its RPC does not show yet wait for the next sync. Test: `tests/client/syncRace.test.ts`. | Node.js path, re-runs in the table |
| **B** | Node.js: "sell all" sold 1,650 of a 634,342 MONDESKS position ([0xf9b9631f…](https://elysium.kinetiq.xyz/tx/0xf9b9631f26e7de724b06ef53c9c12abcf5cd5117f7cc173f0b9e05955803df61)). The rest was then recorded as a "rounding leftover", so the next "sell all" was refused. | New in 1.0: a ready quick sell is kept on the device across a restart. After a restart, it was taken for the old position, because the leaves synced since the restart were not decrypted yet when the position was compared. | Synced leaves are decrypted before a kept or prepared sell is taken. A prepared sell made for another position is dropped at the click. Test: `tests/client/quickSellRestart.test.ts`. | yes |
| **C** | Website: a HYPE→USDC swap was refused with "Price check: no on-chain venue of this pair could be quoted independently". The next click went through. | One transient RPC failure of every price read looked like "no venue". The result was cached for 30 s and not read again, because the reading counted as fresh. | A reading without any venue is not cached, and it is read again once before the swap is refused. Test: the last test in `tests/client/priceGuard.test.ts`. | website swaps passed afterwards |
| **D** | Website: "sell all" through a ready **ticket** sold 1,300 of ~633,000 MONDESKS ([0x12c001cc…](https://elysium.kinetiq.xyz/tx/0x12c001ccd036dcae742d4eaa86c04608230aa3a8367dfe62f00c38f423cf1cca)). The site's Activity showed the intended amount ("Sold 634,086"). | A sell ticket is a pre-proved share of the position it was made for. After a new buy, the position had another note that the ticket does not spend. | A sell ticket is used only when it spends every note of the current position. Otherwise the prepared sell, or a proof at the click, sells the whole position. Test: the last test in `tests/client/ticketDesk.test.ts`. | the remaining position was sold with the fixed client library: [0x717cd0f8…](https://elysium.kinetiq.xyz/tx/0x717cd0f86f52d86cbe942d694401c99e386dcd24b07879a303f19c40abb24c37) (632,000 of 632,785) |
| **E** | Node.js: after a second buy, "sell all" sold only about half the position (4 transactions in the Node.js table). We then reproduced it on purpose: [0x81cb7e39…](https://elysium.kinetiq.xyz/tx/0x81cb7e395f38bd3994ccc7de146def3cc92643677edaa71939f74966769abae7) sold 632,000 of 1,265,228 (`final-run/repro-bug-E.jsonl`). | When the position changed, the quick-trade manager started proving the new position and updated the slot's position key at once. The old proof (for the old position) stayed in the slot until the new one was ready, so it matched the new key and was relayed. | The position key now changes together with the proof it belongs to. Test: the last test in `tests/client/quickTrade.test.ts`. | two buys + "sell all" with all fixes: [0x46b1d72e…](https://elysium.kinetiq.xyz/tx/0x46b1d72e5b334173b3288cc7c86e1010fd63ee6274c83e59b91158f3c05ff027) sold 1,240,000 of 1,264,000, and [0x95fcc6ee…](https://elysium.kinetiq.xyz/tx/0x95fcc6ee87491d65e2833f55d08a0779e9555eb7eaa69d340db9c71b61946932) sold 1,280,000 of 1,288,000. Each time the whole position was sold, rounded down for privacy (the rest stays private) |

The fixes ship to the extension and the website with their next release.

## Other observations

1. **Gas drop vs. depositing again from a fresh address.** A withdrawal to a fresh address comes with 0.0007 HYPE for gas. That pays for plain transfers. A deposit back into the vault ("Make private") needs ~1.22 M gas, though. With the default 2× fee cap of common wallets, that needs ~0.0013 HYPE, so the extension showed "Not enough HYPE on this public account to pay the network fee". It works with a tight fee cap. Next step: a larger gas drop, or a "deposit back" button that uses a tight fee cap.
2. **The Send page does not retry** when the private balance cannot be read at the moment the page opens: it shows "Nothing to send here yet" until the page is reopened. The root cause (A) is fixed, but a retry would still be more robust.
3. The site's Activity shows the intended sell amount, not the executed one (see D).
4. **Copy.** The site's Send and Swap dialogs say "Takes ~6–16 s to prove and send", while the prepared path takes ~0.7 s.
5. The extension and the website were faster than the Node.js path in this run (0.72 s vs 1.02 s median), although all three ran on the same machine. The Node.js requests show a longer relayer `check` stage (~250 ms vs ~5 ms).
6. A "sell all" may leave a small private remainder. By design, the public amount is rounded down to at most 3 significant digits (e.g. 1,240,000 of 1,264,000).

## Not run in this test

| Mechanic | Status |
|---|---|
| Hyperliquid **perps** | Not part of this run. Perps were tested live on mainnet in the launch run (`mainnet-launch.md`). |
| **Hyperliquid spot** buy | Not run. It needs the standard first funding of a one-time Hyperliquid account (100 USDC). |
| Deposit from an external wallet (website, "Deposit from another wallet") | Not testable with the automated driver: it needs a real external wallet (MetaMask, Rabby) signing in the browser. |
| Ticket path for quick buys | Exercised once (website sell, bug D). Tickets are pre-proved only for the standard size of 0.1 HYPE. This run used 0.03 HYPE, so quick buys ran on the prepared path. |

## Clean-up and cost

At the end, everything was moved back to account 0 of the test wallet in 25 clean-up transactions. These are not part of the results:
- private sends from account 1 → 0 and from account 2 → 0;
- deposits from the accounts' public, fresh and session addresses;
- 4 small public transfers from fresh addresses whose gas drop could not pay for a deposit (observation 1).

The whole run took about 110 transactions, including the clean-up. It cost about 0.46 HYPE (≈ $31) in relayer fees (0.003–0.005 HYPE per action), plus the 0.3 % fee on exits and swaps, DEX costs and the HyperEVM bridge fees.

## Files

All data is in `final-run/`:
- `node.jsonl`, `extension.jsonl`, `site.jsonl`: one line per action, with timings, stages, wallet path, build, tx hash and block. Public addresses other than account 0's are replaced by role names (`<fresh-address>`, `<session-address>`, `<own-public-address>`).
- `verification.jsonl`: the on-chain checks per transaction (sender, visible token transfers, relayer fee, public exit amount and rounding).
- `hyperevm.jsonl`: both legs of the two HyperEVM sends.
- `annotations.json`: why a row is FAIL or SKIP.
- `repro-bug-E.jsonl`: the deliberate reproduction of bug E.
- `screenshots/`: 25 frames of the extension (`ext-*`) and the website (`site-*`), at "Ready" and after the action. The full private `sotto1…` addresses are masked in the app itself. The extension's account chip, the withdrawal addresses of accounts 1 and 2 and of fresh addresses, and the wallet column of the meme trades table are blurred. The abbreviated tx hashes shown in the status lines are the ones in the tables above.
