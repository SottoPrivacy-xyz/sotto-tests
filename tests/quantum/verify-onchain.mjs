// Checks the quantum-resistance claims of Sotto against Elysium mainnet, with nothing but Node.js 20+ and the public RPC.
// No keys, no Sotto code, no dependencies.
//
//   node tests/quantum/verify-onchain.mjs [--rpc https://rpc.elysium.kinetiq.xyz]
//
// Every check reads public chain data (transactions, receipts, nonces, balances) or public values listed below.
import { createHash } from 'node:crypto'

const RPC = process.argv.includes('--rpc') ? process.argv[process.argv.indexOf('--rpc') + 1] : 'https://rpc.elysium.kinetiq.xyz'
const VAULT = '0x1529da6884ef79aa8c585d91170c289931371afc'
const RELAYER = '0x8fe13be3cd49fd8298982518fcdbd57ba9343cfb'
const WHYPE = '0xba876237b0f021a6c6d852d6c26e107997cc5e81'
// event topics, first 4 bytes of keccak-256 (node:crypto has no keccak): NewCommitment(bytes32,uint256,bytes), NewNullifier(bytes32)
const T_COMMITMENT = '0xf3843edd'
const T_NULLIFIER = '0x5e58f77b'

// public values from results/quantum-notes.md
const TX = {
  relayedSend: '0xd75ce6a9809668d80c9dbbcabd0b73b1f0d10ff717351b42fd8d8a91529d3c92', // release 1.0 private send (2026-12-02)
  pqDeposit: '0xae0026012373375000df7dc4e041e1b03e61b9d10417d4ce0d08b1d1b8ad7ae7',
  pqSend: '0x50b29d3b881f65c29996dba9d3b22faea2414cfb3a21f645bb69d756e4275aef',
  pqWithdraw: '0xdd6728162842a5640a679452ed297b45d2c755558e4dcb40c053dafbc72474c3',
  pqSendRelayed: '0x9a9c4179146c05c0b74ed8b1fbd4d0fd4f11bd854556c1adf1c984a3cd22bb01', // same, submitted by the post-quantum relayer
  pqFreshExit: '0x0f59196e00755d640324439f024f809e093be92a96eab1ffece12f9c6edc6b2a',
}
const FRESH = { address: '0x42303af7ac08e72221e8c63a5a0c069240529b9f', fundedBy: TX.pqFreshExit }
const PAYMENT_LINK = process.env.SOTTO_LINK ?? (await import('node:fs')).readFileSync(new URL('./account1-link.txt', import.meta.url), 'utf8').trim()

let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); if (!ok) failed++ }

async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const j = await r.json(); if (j.error) throw new Error(`${method}: ${j.error.message}`); return j.result
}
const outputsOf = (rc) => rc.logs.filter((l) => l.address.toLowerCase() === VAULT && l.topics[0].startsWith(T_COMMITMENT)).map((l) => {
  const d = l.data.slice(2); const len = parseInt(d.slice(192, 256), 16); return { bytes: len, version: d.slice(256, 258) }
}).filter((o) => o.bytes > 0) // the vault pads the tree with one zero leaf per transaction, emitted with an empty output: not a note
const nullifiersOf = (rc) => rc.logs.filter((l) => l.address.toLowerCase() === VAULT && l.topics[0].startsWith(T_NULLIFIER)).map((l) => (l.data.length - 2) / 2)

// 1. hash-based spend keys: a private send carries no signature of the user; the relayer is the sender
{
  const tx = await rpc('eth_getTransactionByHash', [TX.relayedSend]); const rc = await rpc('eth_getTransactionReceipt', [TX.relayedSend])
  check('spend keys: the private send was submitted by the relayer, not by the note owner', tx.from.toLowerCase() === RELAYER && tx.to.toLowerCase() === VAULT, `from ${tx.from}`)
  const nul = nullifiersOf(rc)
  check('pool state: every spend leaves 32-byte nullifier hashes', nul.length === 3 && nul.every((n) => n === 32), `${nul.length} nullifiers`)
}
// 2. post-quantum notes: every encrypted output in the new format is 1,224 bytes and starts with version 0x02
for (const [name, h] of [['deposit (note to yourself)', TX.pqDeposit], ['private send (note to another person)', TX.pqSend], ['withdrawal (change)', TX.pqWithdraw],
  ['relayed private send', TX.pqSendRelayed], ['withdrawal to a fresh address', TX.pqFreshExit]]) {
  const rc = await rpc('eth_getTransactionReceipt', [h]); const outs = outputsOf(rc)
  check(`post-quantum notes: ${name} outputs are 1,224-byte v2 ciphertexts`, rc.status === '0x1' && outs.length > 0 && outs.every((o) => o.bytes === 1224 && o.version === '02'),
    outs.map((o) => `${o.bytes} B v${o.version}`).join(', '))
}
{
  const tx = await rpc('eth_getTransactionByHash', [TX.pqSendRelayed])
  check('relayer: the post-quantum send was submitted by the relayer', tx.from.toLowerCase() === RELAYER, `from ${tx.from}`)
}
// 3. uniform size: the send's three outputs (recipient, change, gas change) can't be told apart by length
{
  const outs = outputsOf(await rpc('eth_getTransactionReceipt', [TX.pqSend]))
  check('uniform size: a payment and its change have the same length', outs.length === 3 && new Set(outs.map((o) => o.bytes)).size === 1)
}
// 4. the address carries a fingerprint of the ML-KEM-768 key: SHA3-256(key) = the last 64 hex of the address
{
  const m = /^sotto:(sotto1[0-9a-f]{192})\?pk=([A-Za-z0-9_-]+)$/.exec(PAYMENT_LINK)
  const addr = m?.[1]; const pk = m && Buffer.from(m[2], 'base64url')
  const fp = pk && createHash('sha3-256').update(pk).digest('hex')
  check('address: 198 characters, sotto1 + note key + x25519 key + ML-KEM fingerprint', addr?.length === 198)
  check('address: the ML-KEM-768 public key is 1,184 bytes', pk?.length === 1184, pk ? `${pk.length} B` : 'no key')
  check('address: SHA3-256(ML-KEM key) equals the fingerprint in the address', fp === addr?.slice(134), fp ? fp.slice(0, 16) + '…' : '')
}
// 5. fresh-address exits: the address received funds and has never signed, so its public key is not on chain
{
  const nonce = parseInt(await rpc('eth_getTransactionCount', [FRESH.address, 'latest']), 16)
  const bal = BigInt(await rpc('eth_call', [{ to: WHYPE, data: '0x70a08231' + FRESH.address.slice(2).padStart(64, '0') }, 'latest']))
  const rc = await rpc('eth_getTransactionReceipt', [FRESH.fundedBy])
  const paid = rc.logs.some((l) => l.address.toLowerCase() === WHYPE && l.topics[2] && l.topics[2].slice(26) === FRESH.address.slice(2))
  const gas = BigInt(await rpc('eth_getBalance', [FRESH.address, 'latest']))
  check('fresh exit: funded from the pool', paid)
  check('fresh exit: received the gas drop, so it can move without a top-up', gas > 0n, `${Number(gas) / 1e18} HYPE`)
  check('fresh exit: has never sent a transaction (nonce 0), so no public key on chain', nonce === 0, `nonce ${nonce}, WHYPE ${Number(bal) / 1e18}`)
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
