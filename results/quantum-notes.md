# Post-quantum notes: live mainnet test

**Run on:** 2026-12-03, Elysium mainnet (chain 99901), real funds, a test wallet with two accounts of one recovery phrase.
**Code:** the post-quantum release of the client library, with self-notes on and every encrypted output 1,224 bytes.
Two runs on the same day:

- **Run 1, before the relayer update:** [`quantum-notes/mainnet-run-2026-12-03.json`](quantum-notes/mainnet-run-2026-12-03.json). **15 of 15 checks passed.**
- **Run 2, through the post-quantum relayer, as a user would:** [`quantum-notes/mainnet-run-2026-12-03-relayer.json`](quantum-notes/mainnet-run-2026-12-03-relayer.json). **18 of 18 checks passed**, including a withdrawal to a fresh address with the gas drop.

Re-check everything below yourself, with no keys and no Sotto code:

```
node tests/quantum/verify-onchain.mjs
```

It reads the transactions, receipts, nonces and balances from the public RPC and prints one line per claim (15 checks).

## Each claim and its evidence

| Claim | On chain | In code | In tests |
|---|---|---|---|
| **Spend keys are hash-based.** Spending proves knowledge of a Poseidon preimage; there is no signature on an elliptic curve. | A private send whose sender is the relayer, not the note owner: [0xd75ce6a9…](https://elysium.kinetiq.xyz/tx/0xd75ce6a9809668d80c9dbbcabd0b73b1f0d10ff717351b42fd8d8a91529d3c92) | `pubkey = Poseidon(privKey)` in the vault circuit (sotto-contracts, `circuits/`) | `tests/circuits`, `tests/contracts/SottoVault.t.sol` |
| **The pool stores only hashes.** Commitments, nullifiers and the tree are Poseidon2. | The same send: three 32-byte nullifiers, three commitments | `SottoVault.sol`, `VaultMerkleTree.sol`, `Poseidon2.sol` | `tests/contracts/Poseidon2Diff.t.sol`, `VaultMerkleTree.t.sol` |
| **Notes to yourself are post-quantum.** A 256-bit key from the seed, no public key. | Deposit: one 1,224-byte v2 output, readable with the self-note key and **not** with the viewing key: [0xae002601…](https://elysium.kinetiq.xyz/tx/0xae0026012373375000df7dc4e041e1b03e61b9d10417d4ce0d08b1d1b8ad7ae7) | self-note format in the client library | `tests/client/selfNotes.test.ts`, `tests/wallet/wallet-core/selfNotes.test.ts` |
| **Notes to others are hybrid X25519 + ML-KEM-768.** Reading needs both secrets. | Send to account 1: three 1,224-byte v2 outputs; account 1 opens exactly one, as hybrid; account 1's x25519 viewing key **alone cannot** open it; account 0's keys cannot either: [0x50b29d3b…](https://elysium.kinetiq.xyz/tx/0x50b29d3b881f65c29996dba9d3b22faea2414cfb3a21f645bb69d756e4275aef) | hybrid format, `HKDF-SHA256(x25519 ‖ ML-KEM)` | `tests/client/pq.test.ts`, `pqIntegration.test.ts` |
| **Every output has the same size.** A payment can't be told from change. | All outputs of the deposit, the send and 18 withdrawals: 1,224 bytes | uniform note size in the client library; the relayer accepts only 1,224 | `tests/client/privacy.test.ts`, `tests/services/relayer/relayer.test.ts` |
| **The address carries the ML-KEM key fingerprint.** | Account 1's address (198 characters) and its ML-KEM public key (1,184 bytes): `SHA3-256(key)` equals the last 64 hex of the address ([`tests/quantum/account1-link.txt`](../tests/quantum/account1-link.txt)) | address format | `tests/client/pq.test.ts` (a swapped directory key is refused) |
| **Fresh exits show no public key.** | `0x42303Af7AC08e72221E8c63A5A0C069240529B9F`: funded from the pool with 0.00997 WHYPE plus a 0.002 HYPE gas drop ([0x0f59196e…](https://elysium.kinetiq.xyz/tx/0x0f59196e00755d640324439f024f809e093be92a96eab1ffece12f9c6edc6b2a)), nonce 0 | fresh-address derivation in the client library | `tests/services/relayer/relayer.test.ts` (gas drop) |
| **The relayer sends post-quantum transactions.** | Private send with three 1,224-byte outputs, sent by the relayer: [0x9a9c4179…](https://elysium.kinetiq.xyz/tx/0x9a9c4179146c05c0b74ed8b1fbd4d0fd4f11bd854556c1adf1c984a3cd22bb01) | the relayer accepts only 1,224-byte outputs from post-quantum clients | `tests/services/relayer/relayer.test.ts` |
| **Restore from the recovery phrase finds post-quantum notes.** | A fresh process restored both accounts to the exact balances (0.041985576005323064 and 0.015) | key derivation from the seed | `tests/client/selfNotes.test.ts`, `pq.test.ts` |

## Run 1 (before the relayer update)

| Step | Transaction | Gas | Result |
|---|---|---|---|
| a. Deposit 0.03 HYPE into account 0 | [0xae002601…](https://elysium.kinetiq.xyz/tx/0xae0026012373375000df7dc4e041e1b03e61b9d10417d4ce0d08b1d1b8ad7ae7) | 1,232,313 | one 1,224-byte self-note |
| b. Private send of 0.015 to account 1 | [0x50b29d3b…](https://elysium.kinetiq.xyz/tx/0x50b29d3b881f65c29996dba9d3b22faea2414cfb3a21f645bb69d756e4275aef) | 3,207,859 | three 1,224-byte outputs; calldata 12,644 bytes |
| c. Restore both accounts in a new process | — | — | balances match exactly |
| d. Withdraw everything of both accounts to the public address | 17 from account 0, 1 from account 1 (listed in the raw report) | — | 0 left in both |

## Run 2 (through the post-quantum relayer)

| Step | Transaction | Gas | Result |
|---|---|---|---|
| a. Deposit 0.04 HYPE into account 0 | [0x4e6b3e19…](https://elysium.kinetiq.xyz/tx/0x4e6b3e19152e1deb22aeaf3d2ce5c4810408beb55b19a2be338b0211c3097cae) | 1,229,157 | one 1,224-byte self-note |
| b. Private send of 0.02 to account 1, by the relayer | [0x9a9c4179…](https://elysium.kinetiq.xyz/tx/0x9a9c4179146c05c0b74ed8b1fbd4d0fd4f11bd854556c1adf1c984a3cd22bb01) | 3,220,567 | three 1,224-byte outputs; account 1 opens its note as hybrid |
| f. Withdraw 0.01 to a fresh address, with gas drop | [0x0f59196e…](https://elysium.kinetiq.xyz/tx/0x0f59196e00755d640324439f024f809e093be92a96eab1ffece12f9c6edc6b2a) | — | the address holds 0.00997 WHYPE and 0.002 HYPE, nonce 0 |
| c. Restore both accounts in a new process | — | — | balances match exactly |
| d. Withdraw the rest to the public address | [0xc4b5f70c…](https://elysium.kinetiq.xyz/tx/0xc4b5f70ce914894f1a6d278477144c7e8936c4e47c63a06c1a9d85c7080dee1a) | — | account 1 empty; account 0 keeps 0.002 of dust, less than one withdrawal fee |

**How run 1 was sent.** At the time of the run the production relayer still accepted only the older 159-byte notes, so in run 1 steps b and d were submitted by the test wallet itself (the pool accepts a valid proof from any address) and the fresh-address step, which needs the relayer's gas drop, was skipped. Run 2 repeats everything through the updated relayer.

**Sizes and cost.** A 1,224-byte output is `0x02` ‖ x25519 public key (32) ‖ ML-KEM-768 ciphertext (1,088) ‖ ciphertext (87) ‖ tag (16). Compared with the 159-byte notes of release 1.0: about +2.4% gas per transaction (+4% per deposit), calldata 9,380 → 12,644 bytes per transfer.

## Unit and integration tests

Run on 2026-12-03 on the post-quantum branch (Node.js 24, `node --import tsx --test`):

| Suite | Result |
|---|---|
| Client library | 356 / 356 |
| Site wallet core | 137 / 137 |
| Relayer | 78 / 78 |
| Indexer | 19 / 19 |

New or updated files in this repository: `tests/client/pq.test.ts`, `selfNotes.test.ts`, `pqIntegration.test.ts`, `drain.test.ts`, `privacy.test.ts`, `mockVault.ts`; `tests/wallet/wallet-core/selfNotes.test.ts`; `tests/services/relayer/relayer.test.ts`; `tests/services/indexer/pqKeys.test.ts`; `tests/contracts/PqNoteGas.t.sol`; `tests/quantum/verify-onchain.mjs`.

## Not covered

- **Spend proofs** use UltraHonk on BN254 and are not quantum-resistant yet. This is about the safety of funds, not privacy. A quantum emergency exit (prototype built) and hash-based proofs are on the roadmap.
- **Wallet signatures** (public wallets, the relayer, Elysium itself) use ECDSA, as on every EVM chain.
