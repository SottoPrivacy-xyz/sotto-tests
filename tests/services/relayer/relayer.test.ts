/**
 * Relayer gas safety (security review HIGH-1) against a mocked RPC: the gas limit that is simulated is the one that is
 * sent, gas traps are refused, the fee covers the gas actually used, unpriceable fees count as 0, the rate limiter
 * cannot be dodged with a spoofed x-forwarded-for, and a reverted relayed tx cannot be replayed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeAbiParameters, encodeFunctionData, getAddress, isAddressEqual, parseAbi, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  VAULT_GAS, LEGACY_POOL_GAS, ORDER_ABI, bucketUp, encodeTicketData, ticketIdOf, signTicketOrder, ticketDomain, type TicketOrder,
  ramsesCall, swapExactInCall, encodeVaultOrder,
} from '@sotto/client'
import { createRelayer, relayerConfig, parseMargin, SIM_GAS_PRICE_FACTOR, type RelayerConfig, type RelayerPublicClient, type RelayerWalletClient } from '../src/relayer'
import { SaltedExpiringSet } from '../src/salted'
import { RelayerState, STATE_FILE } from '../src/state'
import { swapDeadlineOf, MAX_CALLDATA_BYTES } from '../src/calldata'

const CHAIN_ID = 31337
const GP = 1_000_000_000n // 1 gwei
const account = privateKeyToAccount(('0x' + '11'.repeat(32)) as Hex)
const RELAYER = account.address
const addr = (n: number) => getAddress('0x' + n.toString(16).padStart(40, '0'))
const ZERO = addr(0)
const HUB = addr(0x1001)
const WHYPE = addr(0x1002)
const USDC = addr(0x1003)
const VAULT = addr(0x1004)
const ADAPTER = addr(0x1005)
const POOL = addr(0x1006)
const MEME = addr(0x1007) // a token nobody can price (like a trap token admitted by AnyTokenVerifier)
const USER = addr(0xbeef)
const ENC = ('0x' + '00'.repeat(159)) as Hex
const h32 = (n: bigint | number) => ('0x' + BigInt(n).toString(16).padStart(64, '0')) as Hex
let seq = 1000
const fresh = () => h32(++seq)

const margin = 15_000n
const L = (table: Record<string, bigint>, kind: string) => (table[kind] * margin) / 10_000n
const withFeeMargin = (wei: bigint) => (wei * 13_000n) / 10_000n
const vaultQuote = (kind: string) => bucketUp(withFeeMargin(VAULT_GAS[kind] * GP))

// ---------------------------------------------------------------- fake chain
type Status = 'success' | 'reverted'
interface ChainOpts {
  /** eth_call succeeds only with at least this much gas (a gas trap needs ~the whole block) */
  minGas: bigint
  /** what eth_createAccessList reports (it does not enforce minGas: it was the unbounded path of the old code) */
  gasUsed: bigint
  status: Status
  /** receipts never arrive (tx pending) */
  hangReceipts: boolean
  /** hub.poolOf(token) */
  poolOf: Address
  /** vault/pool.isSpent(nullifier) */
  spent: boolean
  /** base fee of the block the simulation runs in: eth_call / createAccessList refuse a lower gas price (Nitro) */
  baseFee: bigint
}
function fakeChain(init: Partial<ChainOpts> = {}) {
  const o: ChainOpts = { minGas: 0n, gasUsed: 2_710_000n, status: 'success', hangReceipts: false, poolOf: POOL, spent: false, baseFee: 0n, ...init }
  const log = { call: [] as any[], accessList: [] as any[], estimate: [] as any[], sent: [] as any[], isSpent: [] as any[], blockNumber: 0 }
  const receipt = async () => {
    if (o.hangReceipts) return new Promise<never>(() => {})
    return { status: o.status, logs: [], blockNumber: 1n }
  }
  const pub = {
    getGasPrice: async () => GP,
    getBalance: async () => 10n ** 21n,
    getCode: async () => undefined,
    getBlockNumber: async () => (log.blockNumber++, 1n),
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
      switch (functionName) {
        case 'isSpent': log.isSpent.push({ address, args }); return o.spent
        case 'decimals': return isAddressEqual(address, USDC) ? 6 : 18
        case 'symbol': return 'TOK'
        case 'isPool': return true
        case 'token': return WHYPE
        case 'poolOf': return o.poolOf
      }
      throw new Error(`unexpected readContract ${functionName}`)
    },
    call: async (a: any) => {
      log.call.push(a)
      if (a.gasPrice !== undefined && a.gasPrice < o.baseFee) throw new Error('max fee per gas less than block base fee')
      if (a.gas === undefined || a.gas < o.minGas) throw new Error('execution reverted: out of gas')
      return { data: undefined }
    },
    createAccessList: async (a: any) => {
      log.accessList.push(a)
      if (a.gasPrice !== undefined && a.gasPrice < o.baseFee) throw new Error('max fee per gas less than block base fee')
      return { accessList: [], gasUsed: o.gasUsed }
    },
    estimateGas: async (a: any) => {
      log.estimate.push(a)
      return o.gasUsed
    },
    waitForTransactionReceipt: receipt,
    getTransactionReceipt: receipt,
  }
  const wallet = {
    sendTransaction: async (a: any) => {
      log.sent.push(a)
      return h32(0xa000 + log.sent.length)
    },
  }
  return { o, log, pub: pub as unknown as RelayerPublicClient, wallet: wallet as unknown as RelayerWalletClient }
}

const fakeFetch = (async (url: string) => {
  if (String(url).includes('hyperliquid')) return new Response(JSON.stringify({ HYPE: '40' }))
  return new Response('not found', { status: 404 })
}) as unknown as typeof fetch

const dep = { hub: HUB, WHYPE, USDC, vault: VAULT, ticketSwapAdapter: ADAPTER }
function setup(chainInit: Partial<ChainOpts> = {}, cfg: Partial<RelayerConfig> = {}, env: Record<string, string> = {}) {
  const chain = fakeChain(chainInit)
  const config = { ...relayerConfig({ RATE_LIMIT_PER_MIN: '0', ...env }, dep, CHAIN_ID), ...cfg }
  const relayer = createRelayer({ pub: chain.pub, wallet: chain.wallet, account, config, fetch: fakeFetch })
  return { ...chain, relayer, config }
}

async function serve(handle: Parameters<typeof createServer>[1]) {
  const server: Server = createServer(handle)
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    get: async (path: string, headers: Record<string, string> = {}) => {
      const r = await fetch(base + path, { headers })
      return { status: r.status, body: (await r.json()) as any }
    },
    post: async (path: string, body: unknown, headers: Record<string, string> = {}) => {
      const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
      return { status: r.status, body: (await r.json()) as any }
    },
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  }
}

// ---------------------------------------------------------------- request builders
function vaultBody(o: {
  nullifiers?: Hex[]; extAmount?: bigint; token?: Address; fee?: bigint; gasToken?: Address; gasFee?: bigint
  recipient?: Address; adapterData?: Hex; gasDrop?: boolean
} = {}) {
  return {
    proof: {
      proof: ('0x' + 'ab'.repeat(64)) as Hex,
      root: h32(1),
      inputNullifiers: o.nullifiers ?? [fresh(), fresh(), fresh()],
      outputCommitments: [h32(4), h32(5), h32(6)],
      publicAmount: '0',
      extDataHash: h32(7),
    },
    extData: {
      recipient: o.recipient ?? USER,
      extAmount: String(o.extAmount ?? 0n),
      token: o.token ?? WHYPE,
      relayer: RELAYER,
      fee: String(o.fee ?? 0n),
      gasToken: o.gasToken ?? (o.gasFee ? WHYPE : ZERO),
      gasFee: String(o.gasFee ?? 0n),
      encryptedOutput1: ENC,
      encryptedOutput2: ENC,
      encryptedGasOutput: ENC,
      adapterData: o.adapterData ?? '0x',
    },
    ...(o.gasDrop ? { gasDrop: true } : {}),
  }
}
/** a private MEME transfer whose relayer fee comes from a WHYPE gas note (the normal wallet path) */
const transferBody = (nullifiers?: Hex[]) => vaultBody({ nullifiers, token: MEME, gasFee: vaultQuote('transfer') })

async function ticketBody(o: {
  fee?: bigint; nullifiers?: Hex[]; deadlineIn?: bigint; expiryIn?: bigint; callData?: Hex; callData2?: Hex
} = {}) {
  const orderKey = ('0x' + '22'.repeat(32)) as Hex
  const now = BigInt(Math.floor(Date.now() / 1000))
  const adapterData = encodeTicketData({
    orderSigner: privateKeyToAccount(orderKey).address, notePubkey: 1n, blinding: 2n, tokenOut: ZERO, expiry: now + (o.expiryIn ?? 3600n),
  })
  const two = o.callData2 !== undefined
  const order: TicketOrder = {
    ticket: ticketIdOf(adapterData), executor: ZERO, target: addr(0x2001), callData: o.callData ?? '0x1234', nativeIn: false, nativeOut: false,
    usePermit2: false, tokenOut: MEME, minOut: 1n, deadline: now + (o.deadlineIn ?? 60n), encryptedOutput: ENC,
    // single-leg order unless callData2 is given
    mid: two ? USDC : ZERO, target2: two ? addr(0x2002) : ZERO, callData2: o.callData2 ?? '0x', amountOffset2: two ? 164n : 0n, usePermit2Leg2: false,
  }
  const signature = await signTicketOrder(orderKey, ticketDomain(CHAIN_ID, ADAPTER), order)
  const b = vaultBody({ nullifiers: o.nullifiers, recipient: ADAPTER, extAmount: -(10n ** 17n), token: WHYPE, fee: o.fee ?? vaultQuote('ticket'), adapterData })
  b.extData.relayer = ADAPTER // an open ticket
  return { ...b, order: { ...order, minOut: String(order.minOut), deadline: String(order.deadline), amountOffset2: String(order.amountOffset2) }, signature }
}

function legacyBody(o: { nullifiers?: Hex[]; fee: bigint; extAmount?: bigint; adapterData?: Hex }) {
  return {
    pool: POOL,
    proof: {
      a: ['1', '2'], b: [['3', '4'], ['5', '6']], c: ['7', '8'],
      root: h32(1),
      inputNullifiers: o.nullifiers ?? [fresh(), fresh()],
      outputCommitments: [h32(4), h32(5)],
      publicAmount: '0',
      extDataHash: h32(7),
    },
    extData: {
      recipient: USER, extAmount: String(o.extAmount ?? -(10n ** 18n)), relayer: RELAYER, fee: String(o.fee),
      encryptedOutput1: ENC, encryptedOutput2: ENC, adapterData: o.adapterData ?? '0x',
    },
  }
}
const legacyQuote = (kind: string) => bucketUp(withFeeMargin(LEGACY_POOL_GAS[kind] * GP)) // pool token = WHYPE

// ---------------------------------------------------------------- (a) (b) (c) gas limit
test('(a) gas trap: a call that only succeeds with ~the block gas limit is refused, nothing is sent', async () => {
  const { relayer, log } = setup({ minGas: 30_000_000n })
  const s = await serve(relayer.handle)
  const r = await s.post('/v1/vault/transact', transferBody())
  await s.close()
  assert.equal(r.status, 400)
  assert.equal(log.sent.length, 0)
  assert.equal(log.call.length, 1)
  assert.equal(log.call[0].gas, L(VAULT_GAS, 'transfer'))
  assert.equal(log.call[0].accessList, undefined)
  assert.equal(relayer.stats().inflight, 0, 'a refused request releases its notes')
})

test('a revert in the bounded simulation reaches the client (the wallet re-proves on a stale root)', async () => {
  const { relayer, log, pub } = setup()
  ;(pub as any).call = async () => { throw new Error('execution reverted: Invalid merkle root') }
  const s = await serve(relayer.handle)
  const r = await s.post('/v1/vault/transact', transferBody())
  await s.close()
  assert.equal(r.status, 400)
  assert.match(r.body.error, /invalid merkle root/i)
  assert.equal(log.sent.length, 0)
})

test('(b) the sent gas limit is exactly the simulated one (table x margin), without an access list', async () => {
  const { relayer, log } = setup()
  const s = await serve(relayer.handle)
  const r = await s.post('/v1/vault/transact', transferBody())
  await s.close()
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.match(r.body.hash, /^0x[0-9a-f]{64}$/)
  const limit = L(VAULT_GAS, 'transfer')
  assert.equal(log.sent.length, 1)
  assert.equal(log.sent[0].gas, limit)
  assert.equal(log.call[0].gas, limit)
  assert.equal(log.accessList[0].gas, limit)
  assert.equal(log.sent[0].accessList, undefined)
  assert.equal(log.sent[0].to, VAULT)
  assert.equal(log.sent[0].data, log.call[0].data)
  assert.equal(log.call[0].account, RELAYER)
  assert.equal(log.call[0].gasPrice, GP * SIM_GAS_PRICE_FACTOR) // headroom over the cached gas price (mainnet 2026-12-01)
  await relayer.idle()
  assert.equal(relayer.stats().inflight, 0)
})

test('(b) a swap gets the swap limit; withdraw_gas keeps its drop (21k transfer of the bucketed amount)', async () => {
  const { relayer, log } = setup({ gasUsed: 3_430_000n })
  const swap = await relayer.vaultTransact(vaultBody({ extAmount: -(10n ** 18n), recipient: addr(0x3001), adapterData: '0x1234', gasFee: vaultQuote('swap') }))
  assert.ok(swap.hash)
  assert.equal(log.sent[0].gas, L(VAULT_GAS, 'swap'))
  const fee = bucketUp(withFeeMargin(VAULT_GAS.withdraw * GP) + withFeeMargin(21_000n * GP) + bucketUp(1_000_000n * GP))
  const w = await relayer.vaultTransact(vaultBody({ extAmount: -(10n ** 18n), token: WHYPE, fee, gasDrop: true }))
  assert.equal(w.gasDrop, bucketUp(1_000_000n * GP).toString())
  assert.equal(log.sent[1].gas, L(VAULT_GAS, 'withdraw'))
  await relayer.idle()
  for (let i = 0; i < 50 && log.sent.length < 3; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(log.sent.length, 3)
  assert.equal(log.sent[2].to, USER)
  assert.equal(log.sent[2].value, bucketUp(1_000_000n * GP))
  assert.equal(log.sent[2].gas, 21_000n)
})

test('(c) gasUsed above the table x margin is refused', async () => {
  const limit = L(VAULT_GAS, 'transfer')
  const { relayer, log } = setup({ gasUsed: limit + 1n })
  await assert.rejects(relayer.vaultTransact(transferBody()), /more than the \d+ allowed/)
  assert.equal(log.sent.length, 0)
})

test('(c) without eth_createAccessList the gas is measured with eth_estimateGas capped at the limit', async () => {
  const { relayer, log, pub } = setup()
  ;(pub as any).createAccessList = async () => { throw new Error('method not found') }
  const r = await relayer.vaultTransact(transferBody())
  assert.ok(r.hash)
  assert.equal(log.estimate[0].gas, L(VAULT_GAS, 'transfer'))
  assert.equal(log.sent[0].gas, L(VAULT_GAS, 'transfer'))
})

// ---------------------------------------------------------------- (d) fee from gas used
test('(d) the fee must cover the gas the simulation used, not only the quote of the kind', async () => {
  // pays the transfer quote exactly, but the transaction burns 4.5M gas (still under the 4.65M limit)
  const heavy = setup({ gasUsed: 4_500_000n })
  await assert.rejects(heavy.relayer.vaultTransact(transferBody()), /fee too low for the gas this transaction uses/)
  assert.equal(heavy.log.sent.length, 0)
  assert.equal(heavy.relayer.stats().inflight, 0)
  // the same request at the measured 2.71M passes
  const normal = setup({ gasUsed: 2_710_000n })
  assert.ok((await normal.relayer.vaultTransact(transferBody())).hash)
  // and a fee below 90% of the quote never reaches the simulation
  const cheap = setup()
  await assert.rejects(cheap.relayer.vaultTransact(vaultBody({ token: MEME, gasFee: vaultQuote('transfer') / 2n })), /fee too low: need/)
  assert.equal(cheap.log.call.length, 0)
})

// ---------------------------------------------------------------- (e) unpriceable fee tokens
test('(e) a fee in a token the relayer cannot price counts as 0: refused unless the WHYPE gas note covers', async () => {
  const { relayer, log } = setup()
  await assert.rejects(
    relayer.vaultTransact(vaultBody({ token: MEME, fee: 10n ** 24n })),
    (e: Error) => /fee too low/.test(e.message) && /cannot price/.test(e.message) && /WHYPE gas note/.test(e.message),
  )
  assert.equal(log.call.length, 0)
  // half the gas from WHYPE + a huge MEME fee: still refused (MEME counts as 0)
  await assert.rejects(relayer.vaultTransact(vaultBody({ token: MEME, fee: 10n ** 24n, gasFee: vaultQuote('transfer') / 2n })), /fee too low/)
  // the WHYPE gas note alone covers: accepted
  assert.ok((await relayer.vaultTransact(vaultBody({ token: MEME, fee: 10n ** 24n, gasFee: vaultQuote('transfer') }))).hash)
  // USDC is priced through the oracle (HYPE = 40 USD): 0.2 USDC covers a 0.005 HYPE transfer fee
  assert.ok((await relayer.vaultTransact(vaultBody({ token: USDC, fee: 200_000n }))).hash)
  await assert.rejects(relayer.vaultTransact(vaultBody({ token: USDC, fee: 100_000n })), /fee too low/)
  assert.equal(log.sent.length, 2)
})

test('fee endpoints keep their shapes', async () => {
  const { relayer } = setup()
  const s = await serve(relayer.handle)
  const f = await s.get('/v1/vault/fees')
  const q = await s.get(`/v1/vault/quote?token=${WHYPE}&kind=transfer`)
  const lq = await s.get(`/v1/quote?pool=${POOL}&kind=swap_new_pool`)
  const bad = await s.get(`/v1/vault/quote?token=${MEME}&kind=transfer`)
  await s.close()
  assert.deepEqual(Object.keys(f.body).sort(), ['chainId', 'fees', 'gasDrop', 'ladder', 'relayer', 'validForSeconds', 'vault'])
  assert.equal(f.body.fees.transfer[WHYPE], vaultQuote('transfer').toString())
  assert.equal(f.body.fees.ticket[WHYPE], vaultQuote('ticket').toString())
  assert.ok(f.body.fees.withdraw_gas[USDC])
  assert.deepEqual(f.body.ladder, ['10', '15', '20', '30', '50', '70'])
  assert.equal(q.body.fee, vaultQuote('transfer').toString())
  assert.deepEqual(Object.keys(q.body).sort(), ['fee', 'feeFormatted', 'kind', 'relayer', 'token', 'validForSeconds', 'vault'])
  assert.equal(lq.body.fee, legacyQuote('swap_new_pool').toString())
  assert.equal(bad.status, 400)
})

// ---------------------------------------------------------------- (f) rate limit
test('(f) rate limit: a spoofed x-forwarded-for is ignored without TRUST_PROXY', async () => {
  const { relayer } = setup({}, { rateLimitPerMin: 2 })
  const s = await serve(relayer.handle)
  const codes: number[] = []
  for (let i = 0; i < 3; i++) codes.push((await s.get('/v1/metrics', { 'x-forwarded-for': `9.9.9.${i}, 8.8.8.${i}` })).status)
  await s.close()
  assert.deepEqual(codes, [200, 200, 429])
})

test('(f) rate limit with TRUST_PROXY: keyed on the LAST hop (our proxy), never the client-chosen first one', async () => {
  const { relayer } = setup({}, {}, { TRUST_PROXY: '1', RATE_LIMIT_PER_MIN: '2' })
  const s = await serve(relayer.handle)
  const codes: number[] = []
  for (let i = 0; i < 3; i++) codes.push((await s.get('/v1/metrics', { 'x-forwarded-for': `9.9.9.${i}, 10.0.0.1` })).status)
  const other = (await s.get('/v1/metrics', { 'x-forwarded-for': '9.9.9.1, 10.0.0.2' })).status
  await s.close()
  assert.deepEqual(codes, [200, 200, 429])
  assert.equal(other, 200)
})

// ---------------------------------------------------------------- (g) bans
test('(g) a relayed tx that reverts on-chain bans its nullifiers and request: replays are refused before simulation', async () => {
  const { relayer, log, o } = setup({ status: 'reverted' })
  const s = await serve(relayer.handle)
  const nulls = [fresh(), fresh(), fresh()]
  const body = transferBody(nulls)
  assert.equal((await s.post('/v1/vault/transact', body)).status, 200)
  await relayer.idle()
  assert.equal(relayer.stats().reverted, 1)
  const calls = log.call.length
  // the exact same request
  const again = await s.post('/v1/vault/transact', body)
  assert.equal(again.status, 409)
  assert.match(again.body.error, /temporarily refused after a failed attempt.*retry after/)
  assert.equal(again.body.code, 'NOTES_COOLDOWN')
  const left = again.body.retryAfter - Date.now() / 1000
  assert.ok(left > 14 * 60 && left <= 15 * 60 + 1, `1st revert: 15 min cool-down (${left} s)`)
  // another request reusing one of its notes
  const reuse = await s.post('/v1/vault/transact', transferBody([fresh(), nulls[1], fresh()]))
  assert.equal(reuse.status, 409)
  assert.equal(reuse.body.code, 'NOTES_COOLDOWN')
  assert.equal(log.call.length, calls, 'refused before any simulation')
  assert.equal(log.sent.length, 1)
  // unrelated notes still go through
  o.status = 'success'
  assert.equal((await s.post('/v1/vault/transact', transferBody())).status, 200)
  await s.close()
  assert.equal(log.sent.length, 2)
})

test('(g) the same notes are never relayed twice at the same time', async () => {
  const { relayer, log } = setup({ hangReceipts: true })
  const nulls = [fresh(), fresh(), fresh()]
  const [a, b] = await Promise.allSettled([relayer.vaultTransact(transferBody(nulls)), relayer.vaultTransact(transferBody(nulls))])
  assert.equal(a.status, 'fulfilled')
  assert.equal(b.status, 'rejected')
  assert.match(String((b as PromiseRejectedResult).reason), /already being relayed/)
  assert.equal(log.sent.length, 1)
})

test('ban list: salted entries expire after their TTL and survive one salt rotation', () => {
  const set = new SaltedExpiringSet(1000, 0)
  set.add('n:1', 1000, 900)
  assert.equal(set.has('n:1', 1500), true) // rotated once at 1500: found under the previous salt
  assert.equal(set.has('n:1', 1899), true)
  assert.equal(set.has('n:1', 1901), false)
  set.add('n:2', 500, 2000)
  assert.equal(set.has('n:2', 2400), true)
  assert.equal(set.has('n:2', 2600), false)
  assert.equal(set.has('n:3', 2600), false)
  set.add('n:4', 1000, 2600)
  assert.equal(set.has('n:4', 9000), false) // long idle gap: everything dropped
})

// ---------------------------------------------------------------- (h) tickets and legacy pools
test('(h) ticket: bounded simulation, same gas sent, gas trap refused, revert bans the replay', async () => {
  const trap = setup({ minGas: 30_000_000n })
  await assert.rejects(trap.relayer.vaultTicket(await ticketBody()))
  assert.equal(trap.log.sent.length, 0)
  assert.equal(trap.log.call[0].gas, L(VAULT_GAS, 'ticket'))

  const { relayer, log } = setup({ status: 'reverted', gasUsed: 3_500_000n })
  const s = await serve(relayer.handle)
  const body = await ticketBody()
  const r = await s.post('/v1/vault/ticket', body)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(log.sent[0].to, ADAPTER)
  assert.equal(log.sent[0].gas, L(VAULT_GAS, 'ticket'))
  assert.equal(log.call[0].gas, L(VAULT_GAS, 'ticket'))
  await relayer.idle()
  const again = await s.post('/v1/vault/ticket', body)
  await s.close()
  assert.equal(again.status, 409)
  assert.equal(again.body.code, 'NOTES_COOLDOWN')
  assert.equal(log.sent.length, 1)

  // the fee must cover the gas used here too
  const heavy = setup({ gasUsed: L(VAULT_GAS, 'ticket') })
  await assert.rejects(heavy.relayer.vaultTicket(await ticketBody()), /fee too low for the gas/)
  assert.equal(heavy.log.sent.length, 0)
})

test('(h) legacy pools: LEGACY_POOL_GAS x margin, gas trap refused, revert bans the replay', async () => {
  const trap = setup({ minGas: 30_000_000n })
  await assert.rejects(trap.relayer.transact(legacyBody({ fee: legacyQuote('withdraw') })))
  assert.equal(trap.log.sent.length, 0)
  assert.equal(trap.log.call[0].gas, L(LEGACY_POOL_GAS, 'withdraw'))

  const { relayer, log } = setup({ status: 'reverted', gasUsed: 1_250_000n })
  const s = await serve(relayer.handle)
  const body = legacyBody({ fee: legacyQuote('withdraw') })
  const r = await s.post('/v1/transact', body)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(log.sent[0].to, POOL)
  assert.equal(log.sent[0].gas, L(LEGACY_POOL_GAS, 'withdraw'))
  await relayer.idle()
  const again = await s.post('/v1/transact', body)
  const reuse = await s.post('/v1/transact', legacyBody({ fee: legacyQuote('withdraw'), nullifiers: [body.proof.inputNullifiers[0], fresh()] }))
  await s.close()
  assert.equal(again.status, 409)
  assert.equal(reuse.status, 409)
  assert.equal(log.sent.length, 1)

  // the fee floor from gas used holds on legacy pools as well
  const heavy = setup({ gasUsed: L(LEGACY_POOL_GAS, 'withdraw') })
  await assert.rejects(heavy.relayer.transact(legacyBody({ fee: legacyQuote('withdraw') })), /fee too low for the gas/)
})

test('(h) legacy swap into a token without a pool: swap_new_pool limit and fee', async () => {
  const order = {
    target: addr(0x2001), callData: '0x' as Hex, nativeIn: false, nativeOut: false, usePermit2: false, tokenOut: MEME, minOut: 1n,
    notePubkey: 1n, blinding: 2n, encryptedOutput: ENC,
  }
  const adapterData = encodeAbiParameters(ORDER_ABI, [order])
  const { relayer, log } = setup({ poolOf: ZERO, gasUsed: 6_000_000n })
  // the plain swap fee is not enough for a pool creation
  await assert.rejects(relayer.transact(legacyBody({ fee: legacyQuote('swap'), adapterData })), /fee too low/)
  const r = await relayer.transact(legacyBody({ fee: legacyQuote('swap_new_pool'), adapterData }))
  assert.ok(r.hash)
  assert.equal(log.sent.length, 1)
  assert.equal(log.sent[0].gas, L(LEGACY_POOL_GAS, 'swap_new_pool'))
})

// ---------------------------------------------------------------- review 2: M-4 time-dependent reverts
const nowS = () => BigInt(Math.floor(Date.now() / 1000))
const urAbi = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable'])
const urCall = (deadline: bigint) => encodeFunctionData({ abi: urAbi, functionName: 'execute', args: ['0x00', ['0x1234'], deadline] })
const ramses = (deadline: bigint) => ramsesCall({ tokenIn: WHYPE, tokenOut: MEME, tickSpacing: 50, recipient: ADAPTER, deadline, amountIn: 0n, minOut: 1n })
const launchpadAbi = parseAbi(['function swapExactIn(address token, bool buy, uint256 amountIn, uint256 minOut, address recipient, uint256 deadline) payable returns (uint256)'])
const tmp = () => mkdtempSync(join(tmpdir(), 'sotto-relayer-'))

test('M-4a ticket: the order deadline needs 30 s of headroom and the ticket expiry 60 s; refused before simulation', async () => {
  const { relayer, log } = setup()
  await assert.rejects(relayer.vaultTicket(await ticketBody({ deadlineIn: 29n })), /order deadline expired or too close/)
  await assert.rejects(relayer.vaultTicket(await ticketBody({ deadlineIn: 0n })), /order deadline expired/)
  await assert.rejects(relayer.vaultTicket(await ticketBody({ expiryIn: 59n })), /ticket expired or about to expire/)
  assert.equal(log.call.length, 0)
  assert.equal(relayer.stats().inflight, 0)
  assert.ok((await relayer.vaultTicket(await ticketBody({ deadlineIn: 40n, expiryIn: 120n }))).hash)
  assert.equal(log.sent.length, 1)
})

test('M-4b swapDeadlineOf: Universal Router, Ramses, Montra launch router, launchpad; others have none', () => {
  assert.equal(swapDeadlineOf(urCall(123n)), 123n)
  assert.equal(swapDeadlineOf(ramses(456n)), 456n)
  const key = { currency0: ZERO, currency1: MEME, fee: 0x800000, tickSpacing: 200, hooks: addr(0x3003) }
  assert.equal(swapDeadlineOf(swapExactInCall(key, true, 10n, 1n, ADAPTER, 789n)), 789n)
  assert.equal(swapDeadlineOf(encodeFunctionData({ abi: launchpadAbi, functionName: 'swapExactIn', args: [MEME, true, 1n, 1n, ADAPTER, 1011n] })), 1011n)
  assert.equal(swapDeadlineOf('0x1234'), null)
  assert.equal(swapDeadlineOf('0x'), null)
  assert.equal(swapDeadlineOf(('0xdeadbeef' + '00'.repeat(64)) as Hex), null)
  assert.throws(() => swapDeadlineOf(('0x3593564c' + 'ff'.repeat(8)) as Hex), /malformed/)
})

test('M-4b ticket: router deadlines in callData and callData2 need 30 s of headroom', async () => {
  const { relayer, log } = setup()
  const now = nowS()
  await assert.rejects(relayer.vaultTicket(await ticketBody({ callData: urCall(now + 5n) })), /order\.callData: swap deadline/)
  await assert.rejects(relayer.vaultTicket(await ticketBody({ callData: ramses(now + 10n) })), /order\.callData: swap deadline/)
  await assert.rejects(
    relayer.vaultTicket(await ticketBody({ callData: urCall(now + 600n), callData2: ramses(now + 10n) })), /order\.callData2: swap deadline/,
  )
  await assert.rejects(relayer.vaultTicket(await ticketBody({ callData: ('0x3593564c' + 'ff'.repeat(8)) as Hex })), /malformed swap calldata/)
  assert.equal(log.call.length, 0)
  // enough headroom on both legs, and an unknown selector (no deadline to read) are fine
  assert.ok((await relayer.vaultTicket(await ticketBody({ callData: urCall(now + 120n), callData2: ramses(now + 120n) }))).hash)
  assert.ok((await relayer.vaultTicket(await ticketBody({ callData: '0xabcdef01' }))).hash)
  assert.equal(log.sent.length, 2)
})

test('M-4b vault and legacy swaps: router deadline in the order calldata needs headroom too', async () => {
  const { relayer, log } = setup({ gasUsed: 3_430_000n })
  const vaultSwap = (deadline: bigint) => vaultBody({
    extAmount: -(10n ** 18n), recipient: addr(0x3001), gasFee: vaultQuote('swap'),
    adapterData: encodeVaultOrder({
      target: addr(0x2001), callData: urCall(deadline), nativeIn: true, nativeOut: false, usePermit2: false, tokenOut: MEME, minOut: 1n,
      notePubkey: 1n, blinding: 2n, encryptedOutput: ENC, mid: USDC, target2: addr(0x2002), callData2: ramses(nowS() + 900n), amountOffset2: 164n,
    }),
  })
  await assert.rejects(relayer.vaultTransact(vaultSwap(nowS() + 5n)), /swap deadline expired or too close/)
  assert.equal(log.call.length, 0)
  assert.ok((await relayer.vaultTransact(vaultSwap(nowS() + 900n))).hash)

  const legacyOrder = (deadline: bigint) => encodeAbiParameters(ORDER_ABI, [{
    target: addr(0x2001), callData: urCall(deadline), nativeIn: false, nativeOut: false, usePermit2: false, tokenOut: WHYPE, minOut: 1n,
    notePubkey: 1n, blinding: 2n, encryptedOutput: ENC,
  }])
  await assert.rejects(relayer.transact(legacyBody({ fee: legacyQuote('swap'), adapterData: legacyOrder(nowS() + 5n) })), /swap deadline/)
})

test('M-4c ticket order calldata is capped at 16 KB (callData and callData2)', async () => {
  const { relayer, log } = setup()
  const big = ('0x' + '12'.repeat(MAX_CALLDATA_BYTES + 1)) as Hex
  await assert.rejects(relayer.vaultTicket(await ticketBody({ callData: big })), /order\.callData is too large/)
  await assert.rejects(relayer.vaultTicket(await ticketBody({ callData2: big })), /order\.callData2 is too large/)
  assert.equal(log.call.length, 0)
  assert.ok((await relayer.vaultTicket(await ticketBody({ callData: ('0x' + '12'.repeat(MAX_CALLDATA_BYTES)) as Hex }))).hash)
})

test('M-4d persistent note ban: salted hashes on disk (no nullifier), survives a restart, dropped once seen spent', async () => {
  const dir = tmp()
  try {
    const a = setup({ status: 'reverted' }, { stateDir: dir })
    const nulls = [fresh(), fresh(), fresh()]
    await a.relayer.vaultTransact(transferBody(nulls))
    await a.relayer.idle()
    const file = readFileSync(join(dir, STATE_FILE), 'utf8')
    for (const n of nulls) assert.ok(!file.toLowerCase().includes(BigInt(n).toString(16)), 'no nullifier in the clear')
    assert.equal(Object.keys(JSON.parse(file).bans).length, 3)
    assert.equal(a.relayer.stats().bannedNotes, 3)

    // restart; the isSpent view cannot be read: still refused
    const b = setup({}, { stateDir: dir })
    ;(b.pub as any).readContract = async () => { throw new Error('rpc down') }
    await assert.rejects(b.relayer.vaultTransact(transferBody([fresh(), nulls[2], fresh()])), /temporarily refused/)
    assert.equal(b.log.call.length, 0)
    assert.equal(b.relayer.stats().inflight, 0, 'a refused claim releases its notes')

    // the note has been spent on-chain (by someone else's relayer, or the user): the ban is moot and dropped; the
    // simulation then refuses the spent note as before
    const c = setup({ spent: true }, { stateDir: dir })
    ;(c.pub as any).call = async () => { throw new Error('execution reverted: Input is already spent') }
    await assert.rejects(c.relayer.vaultTransact(transferBody([fresh(), nulls[1], fresh()])), /already spent/)
    assert.deepEqual(c.log.isSpent.map((x) => x.address), [VAULT])
    assert.equal(c.relayer.stats().bannedNotes, 2)
    assert.equal(c.log.sent.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M-4d state file: expiry is a GC bound; an unreadable file stops the start instead of dropping the bans', () => {
  const dir = tmp()
  try {
    const s = new RelayerState(dir, 0)
    s.ban(['n:1', 'n:2'], 1000, 0)
    assert.equal(new RelayerState(dir, 500).banned('n:1', 500), true)
    assert.equal(new RelayerState(dir, 1500).banned('n:1', 1500), false)
    assert.equal(new RelayerState(dir, 1500).size(1500), 0)
    s.recordRevert('ticket', 3_600_000, 10)
    s.recordRevert('ticket', 3_600_000, 20)
    assert.deepEqual(new RelayerState(dir).revertTimes('ticket', 3_600_000, 3_600_015), [20])
    writeFileSync(join(dir, STATE_FILE), '{not json')
    assert.throws(() => new RelayerState(dir), /unreadable/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- review 2: L-e Montra prices
function priceSetup(montra: (url: string, init: any) => Promise<Response>, cfg: Partial<RelayerConfig> = {}) {
  const chain = fakeChain()
  const seen: any[] = []
  const fetch = (async (url: string, init: any = {}) => {
    seen.push({ url: String(url), init })
    if (String(url).includes('hyperliquid')) return new Response(JSON.stringify({ HYPE: '40' }))
    return montra(String(url), init)
  }) as unknown as typeof globalThis.fetch
  const config = { ...relayerConfig({ RATE_LIMIT_PER_MIN: '0' }, dep, CHAIN_ID), ...cfg }
  return { ...chain, seen, relayer: createRelayer({ pub: chain.pub, wallet: chain.wallet, account, config, fetch }) }
}
const json = (x: unknown) => async () => new Response(JSON.stringify(x))
/** the vault fee for `kind` in a token worth `per` HYPE wei per whole token (18 decimals) */
const feeAt = (kind: string, per: bigint) => bucketUp((vaultQuote(kind) * 10n ** 18n + per - 1n) / per)

test('L-e Montra price: every fetch has a timeout signal; the price is cut by the haircut before it values a fee', async () => {
  const hype = priceSetup(json({ quote: ZERO, price: '0.5' }))
  const q = await hype.relayer.vaultQuote(MEME, 'transfer')
  assert.equal(q.fee, feeAt('transfer', 4n * 10n ** 17n).toString()) // 0.5 HYPE x (1 - 20%)
  // a launch quoted in another token: USD card price / HYPE mid, then the haircut
  const usd = priceSetup(json({ quote: { address: addr(0x4004) }, priceUsd: '2' }))
  assert.equal((await usd.relayer.vaultQuote(MEME, 'transfer')).fee, feeAt('transfer', 4n * 10n ** 16n).toString()) // 2/40 x 0.8
  for (const s of [hype, usd]) {
    assert.ok(s.seen.length > 0)
    for (const f of s.seen) assert.ok(f.init.signal instanceof AbortSignal, `${f.url} has a timeout`)
  }
  // a fee paid in MEME is valued with the same cut price: the plain (uncut) amount no longer covers
  const pay = priceSetup(json({ quote: ZERO, price: '0.5' }))
  // exactly the transfer cost at the uncut 0.5 HYPE: worth only 80% of it at the cut price
  await assert.rejects(pay.relayer.vaultTransact(vaultBody({ token: MEME, fee: withFeeMargin(VAULT_GAS.transfer * GP) * 2n })), /fee too low/)
  assert.ok((await pay.relayer.vaultTransact(vaultBody({ token: MEME, fee: feeAt('transfer', 4n * 10n ** 17n) }))).hash)
})

test('L-e Montra price: non-finite, <= 0, absurd prices and a hanging price source mean "cannot price"', async () => {
  for (const body of [
    { quote: ZERO, price: 'NaN' }, { quote: ZERO, price: '-1' }, { quote: ZERO, price: '0' }, { quote: ZERO, price: '1e12' },
    { quote: ZERO, price: '1e-30' }, { quote: { address: addr(0x4004) }, priceUsd: 'Infinity' }, { quote: { address: addr(0x4004) }, priceUsd: '1e40' },
  ]) {
    const s = priceSetup(json(body))
    await assert.rejects(s.relayer.vaultQuote(MEME, 'transfer'), /price/, JSON.stringify(body))
  }
  const hang = priceSetup((_url, init) => new Promise((_ok, fail) => init.signal.addEventListener('abort', () => fail(init.signal.reason))), { priceTimeoutMs: 50 })
  const t0 = Date.now()
  await assert.rejects(hang.relayer.vaultQuote(MEME, 'transfer'))
  assert.ok(Date.now() - t0 < 2_000)
  // and a fee in that token counts as 0
  await assert.rejects(hang.relayer.vaultTransact(vaultBody({ token: MEME, fee: 10n ** 24n })), /cannot price/)
})

// ---------------------------------------------------------------- review 2: M-5 /v1/status
test('M-5 /v1/status: hash format checked before any RPC; its own rate-limit bucket', async () => {
  const { relayer, pub } = setup({}, { rateLimitPerMin: 1, statusRateLimitPerMin: 3 })
  let lookups = 0
  ;(pub as any).getTransactionReceipt = async () => { lookups++; return { status: 'success', logs: [], blockNumber: 7n } }
  const s = await serve(relayer.handle)
  assert.equal((await s.get('/v1/metrics')).status, 200)
  assert.equal((await s.get('/v1/metrics')).status, 429) // main bucket used up
  const bad = await s.get('/v1/status/0x1234?wait=20000')
  assert.equal(bad.status, 400)
  assert.equal((await s.get(`/v1/status/${h32(1)}/x`)).status, 400)
  assert.equal(lookups, 0, 'nothing looked up for a bad hash')
  const ok = await s.get(`/v1/status/${h32(1)}`)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.status, 'success')
  assert.equal((await s.get(`/v1/status/${h32(1)}`)).status, 429) // status bucket (3) used up
  await s.close()
})

test('M-5 concurrent long polls share ONE block watcher (no per-request polling loop)', async () => {
  const { relayer, pub } = setup()
  const included = new Set<string>()
  let blocks = 0
  let lookups = 0
  ;(pub as any).getBlockNumber = async () => BigInt(++blocks)
  ;(pub as any).waitForTransactionReceipt = async () => { throw new Error('no per-request watcher') }
  ;(pub as any).getTransactionReceipt = async ({ hash }: { hash: Hex }) => {
    lookups++
    if (!included.has(hash.toLowerCase())) throw new Error('TransactionReceiptNotFoundError')
    return { status: 'success', logs: [], blockNumber: 9n }
  }
  const s = await serve(relayer.handle)
  const hashes = [h32(0xb1), h32(0xb2), h32(0xb3), h32(0xb4)]
  const polls = Array.from({ length: 24 }, (_, i) => s.get(`/v1/status/${hashes[i % 4]}?wait=5000`))
  await new Promise((ok) => setTimeout(ok, 300))
  assert.equal(relayer.stats().waiting, 4, 'one waiter entry per distinct hash')
  const before = blocks
  for (const h of hashes) included.add(h.toLowerCase())
  const res = await Promise.all(polls)
  for (const r of res) assert.deepEqual([r.status, r.body.status, r.body.blockNumber], [200, 'success', '9'])
  // ~one eth_blockNumber per 50 ms tick for all 24 polls together (24 separate loops would be 24x that)
  assert.ok(before <= 12, `${before} block polls in 300 ms`)
  assert.ok(lookups <= 24 + 4 * (blocks + 1), `${lookups} receipt lookups`)
  assert.equal(relayer.stats().waiting, 0)
  // a hash that never lands answers `pending` after its wait and leaves nothing behind
  const pending = await s.get(`/v1/status/${h32(0xb5)}?wait=120`)
  assert.equal(pending.body.status, 'pending')
  assert.equal(relayer.stats().waiting, 0)
  await s.close()
})

test('mainnet 2026-12-01: a base fee that rose above the cached eth_gasPrice does not fail the simulation', async () => {
  // live: maxFeePerGas 501100000 (cached eth_gasPrice) < block base fee 501250000 -> relayer 400 on a valid transfer
  const { relayer, log } = setup({ baseFee: GP + GP / 10n })
  const s = await serve(relayer.handle)
  const r = await s.post('/v1/vault/transact', transferBody())
  await s.close()
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(log.sent.length, 1)
  assert.ok(log.call[0].gasPrice > GP + GP / 10n)
  await relayer.idle()
})
