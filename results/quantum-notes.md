# Post-quantum notes: live mainnet test

**Run on:** 2026-12-03, Elysium mainnet (chain 99901), real funds, a test wallet with two accounts of one recovery phrase.
**Code:** the post-quantum release of the client library, with self-notes on and every encrypted output 1,224 bytes.
**Raw report:** [`quantum-notes/mainnet-run-2026-12-03.json`](quantum-notes/mainnet-run-2026-12-03.json). **Result: 15 of 15 checks passed.**

Re-check everything below yourself, with no keys and no Sotto code:

```
node tests/quantum/verify-onchain.mjs
```

It reads the transactions, receipts, nonces and balances from the public RPC and prints one line per claim (11 checks).

## Each claim and its evidence

| Claim | On chain | In code | In tests |
|---|---|---|---|
| **Spend keys are hash-based.** Spending proves knowledge of a Poseidon preimage; there is no signature on an elliptic curve. | A private send whose sender is the relayer, not the note owner: [0xd75ce6a9…](https://elysium.kinetiq.xyz/tx/0xd75ce6a9809668d80c9dbbcabd0b73b1f0d10ff717351b42fd8d8a91529d3c92) | `pubkey = Poseidon(privKey)` in the vault circuit (sotto-contracts, `circuits/`) | `tests/circuits`, `tests/contracts/SottoVault.t.sol` |
| **The pool stores only hashes.** Commitments, nullifiers and the tree are Poseidon2. | The same send: three 32-byte nullifiers, three commitments | `SottoVault.sol`, `VaultMerkleTree.sol`, `Poseidon2.sol` | `tests/contracts/Poseidon2Diff.t.sol`, `VaultMerkleTree.t.sol` |
| **Notes to yourself are post-quantum.** A 256-bit key from the seed, no public key. | Deposit: one 1,224-byte v2 output, readable with the self-note key and **not** with the viewing key: [0xae002601…](https://elysium.kinetiq.xyz/tx/0xae0026012373375000df7dc4e041e1b03e61b9d10417d4ce0d08b1d1b8ad7ae7) | self-note format in the client library | `tests/client/selfNotes.test.ts`, `tests/wallet/wallet-core/selfNotes.test.ts` |
| **Notes to others are hybrid X25519 + ML-KEM-768.** Reading needs both secrets. | Send to account 1: three 1,224-byte v2 outputs; account 1 opens exactly one, as hybrid; account 1's x25519 viewing key **alone cannot** open it; account 0's keys cannot either: [0x50b29d3b…](https://elysium.kinetiq.xyz/tx/0x50b29d3b881f65c29996dba9d3b22faea2414cfb3a21f645bb69d756e4275aef) | hybrid format, `HKDF-SHA256(x25519 ‖ ML-KEM)` | `tests/client/pq.test.ts`, `pqIntegration.test.ts` |
| **Every output has the same size.** A payment can't be told from change. | All outputs of the deposit, the send and 18 withdrawals: 1,224 bytes | uniform note size in the client library; the relayer accepts only 1,224 | `tests/client/privacy.test.ts`, `tests/services/relayer/relayer.test.ts` |
| **The address carries the ML-KEM key fingerprint.** | Account 1's address (198 characters) and its ML-KEM public key (1,184 bytes): `SHA3-256(key)` equals the last 64 hex of the address ([`tests/quantum/account1-link.txt`](../tests/quantum/account1-link.txt)) | address format | `tests/client/pq.test.ts` (a swapped directory key is refused) |
| **Fresh exits show no public key.** | `0x08c6407e01a348AB3D29670e1c5220Cf671843E1`: funded from the pool ([0x95229d02…](https://elysium.kinetiq.xyz/tx/0x95229d02fe8ec54a32045792c25224c6f213ef5ad99a8b6f7b8de1c22f055326)), nonce 0 | — | — |
| **Restore from the recovery phrase finds post-quantum notes.** | A fresh process restored both accounts to the exact balances (0.041985576005323064 and 0.015) | key derivation from the seed | `tests/client/selfNotes.test.ts`, `pq.test.ts` |

## The run

| Step | Transaction | Gas | Result |
|---|---|---|---|
| a. Deposit 0.03 HYPE into account 0 | [0xae002601…](https://elysium.kinetiq.xyz/tx/0xae0026012373375000df7dc4e041e1b03e61b9d10417d4ce0d08b1d1b8ad7ae7) | 1,232,313 | one 1,224-byte self-note |
| b. Private send of 0.015 to account 1 | [0x50b29d3b…](https://elysium.kinetiq.xyz/tx/0x50b29d3b881f65c29996dba9d3b22faea2414cfb3a21f645bb69d756e4275aef) | 3,207,859 | three 1,224-byte outputs; calldata 12,644 bytes |
| c. Restore both accounts in a new process | — | — | balances match exactly |
| d. Withdraw everything of both accounts to the public address | 17 from account 0, 1 from account 1 (listed in the raw report) | — | 0 left in both |

**How the transactions were sent.** At the time of the run the production relayer still accepted only the older 159-byte notes, so steps b and d were submitted by the test wallet itself. The pool accepts a valid proof from any address; with the post-quantum relayer, the relayer submits them as usual. Because of this, the fresh-address step of the script, which needs the relayer's gas drop, was taken from the first post-quantum run of the same day (the address above).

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
