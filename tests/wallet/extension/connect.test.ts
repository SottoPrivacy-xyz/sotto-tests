/**
 * Sotto Connect (src/background/connect.ts): origin gate, connect + balance-sharing permission, trading sessions
 * (kinds, USD spend cap, expiry, origin, lock), param validation and error codes. The wallet and perps service are
 * fakes that record what was called: the point is what the router lets through, not the trades themselves (those
 * are the popup's own code paths, tested in perps.test.ts and the e2e tests).
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { Address } from 'viem'
import {
  SottoConnect, connectOriginAllowed, connectError, parsePerpsOrder, QUOTE_TTL_MS, TICKET_SIZES,
  type ConnectBackend, type ConnectGrants, type ConnectWallet, type ConnectPerps,
} from '../src/background/connect'
import { ERR } from '../src/shared/errors'
import { BRAND } from '../src/brand'
import mainnet from '../../../packages/contracts/deployments/99901.json'

const SITE = 'https://sottoprivacy.xyz'
const DEV = 'http://localhost:5173'
const EVIL = 'https://evil.example'
const WHYPE = '0x5555555555555555555555555555555555555555' as Address
const USDC = '0xb88339CB7199b77E23DB6E890353E22632Ba630f' as Address
const MEME = '0x1111111111111111111111111111111111111111' as Address
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const E18 = 10n ** 18n
const HYPE_USD = 40 // fake Hyperliquid mid

interface Fake extends ConnectBackend {
  t: number
  locked: boolean
  data: ConnectGrants
  approvals: { origin: string; kind: string; payload: any }[]
  answer: (kind: string, payload: any) => any
  events: { origin: string; event: string; data: any }[]
  calls: string[]
  granted: Record<string, string[]>
  failNext?: Error
  rate: bigint // meme per WHYPE (quote)
  provisioned: number
}

function fakeWallet(f: Fake): ConnectWallet {
  return {
    ticketsAvailable: true,
    async balances() {
      f.calls.push('balances')
      return [
        { token: WHYPE, symbol: 'WHYPE', decimals: 18, balance: 3n * E18 },
        { token: USDC, symbol: 'USDC', decimals: 6, balance: 250n * 10n ** 6n },
        { token: MEME, symbol: 'MEME', decimals: 18, balance: 1000n * E18 },
      ]
    },
    async quote(tin, tout, amountIn) {
      f.calls.push(`quote ${tin.slice(0, 6)}>${tout.slice(0, 6)}`)
      if (tin === WHYPE && tout === MEME) return { amountOut: (amountIn * f.rate * 997n) / 1000n, route: 'test pool' }
      if (tin === MEME && tout === WHYPE) return { amountOut: (amountIn * 997n) / 1000n / f.rate, route: 'test pool' }
      return { amountOut: 0n, route: '' }
    },
    async fee() { return 10n ** 15n },
    async swap(tin, tout, amountIn, o) {
      f.calls.push(`swap ${amountIn} slip ${o?.slippageBps}`)
      if (f.failNext) { const e = f.failNext; f.failNext = undefined; throw e }
      return { hash: '0xswap', viaTicket: false }
    },
    async buyFast(token, amount) {
      f.calls.push(`buy ${amount}`)
      if (f.failNext) { const e = f.failNext; f.failNext = undefined; throw e }
      return { hash: '0xbuy', viaTicket: true }
    },
    async sellFast(token, bps) {
      f.calls.push(`sell ${bps}`)
      return { hash: '0xsell', viaTicket: false }
    },
    async tickets() {
      return [
        { kind: 'buy', tokenIn: WHYPE, amount: E18 / 10n, health: 'ok' },
        { kind: 'buy', tokenIn: WHYPE, amount: E18 / 10n, health: 'stale' },
        { kind: 'buy', tokenIn: WHYPE, amount: E18 / 2n, health: 'refresh' },
      ]
    },
    async warmTickets() { f.calls.push('warm') },
  }
}

function fakePerps(f: Fake): ConnectPerps {
  return {
    fundingAvailability: () => ({ ok: true }),
    async status() {
      return {
        notionalCapUsd: 5000, funding: { ok: true }, jobs: [],
        active: { index: 0, address: '0x00000000000000000000000000000000000000a1' },
        summary: { accountValueUsd: 1000, exposureUsd: 0, openOrders: [], perps: [{ dex: '', withdrawable: 900, positions: [{ coin: 'ETH' }] }] },
      }
    },
    async fills() { return [] },
    async mids() { return { HYPE: String(HYPE_USD), ETH: '2000' } },
    async fundQuote(a) {
      if (!['100', '500', '1000', '5000'].includes(a)) throw new Error('Choose a standard amount: 100 / 500 / 1000 / 5000 USDC')
      return { id: 'fq1', newAccount: true, expiresAt: f.t + 60_000, costs: { amount: a, vaultOutflow: String(Number(a) + 0.25), bridgeFee: '0.05', bridgeFeePct: '0.05', keeperFee: '0.2', relayFee: '0.1', expectedCredit: a, minCredit: a } }
    },
    async fund(id) { f.calls.push(`fund ${id}`); return { id: 'job1', stage: 'vault-sent' } },
    async order(r) {
      f.calls.push(`order ${r.coin} ${r.side} ${r.size} ${r.sizeIn} lev ${r.leverage} ${r.marginMode}${r.reduceOnly ? ' ro' : ''}`)
      if (Number(r.size) > 5000) throw new Error('Notional cap: this order would take the account to $6000.00 of exposure, above the $5,000 limit per one-time account.')
      return { entry: { status: 'filled', oid: 7, totalSz: '0.05', avgPx: '2000' }, coin: r.coin, name: r.coin }
    },
    async cancel(coin, oid) {
      f.calls.push(`cancel ${coin} ${oid}`)
      return oid === 99 ? [{ status: 'error', error: 'Order was never placed, already canceled, or filled.' }] : [{ status: 'waiting', detail: 'success' }]
    },
    async closePosition(coin, size) { f.calls.push(`close ${coin} ${size}`); return { entry: { status: 'filled', oid: 8, totalSz: '0.05', avgPx: '2001' } } },
    async returnFunds(o) { f.calls.push(`return ${o.amount} ${o.timing}`); return { id: 'job2', stage: 'scheduled' } },
    async endSession(o) { f.calls.push(`end ${o.timing}`); return { job: { id: 'job3', stage: 'scheduled' } } },
  }
}

function fake(): Fake {
  const f: Fake = {
    t: 1_000_000, locked: false, data: {}, approvals: [], events: [], calls: [], granted: {}, rate: 1000n, provisioned: 0,
    answer: (kind) => (kind === 'sottoConnect' ? { balancesShared: false } : true),
    unlocked: () => !f.locked,
    async ensureUnlocked(origin) {
      if (!f.locked) return
      f.approvals.push({ origin, kind: 'unlock', payload: {} })
      f.locked = false
    },
    grants: () => (f.locked ? null : f.data),
    saveGrants: async () => {},
    async approve(origin, kind, payload) {
      f.approvals.push({ origin, kind, payload })
      const r = f.answer(kind, payload)
      if (r instanceof Error) throw r
      return r
    },
    publicAddress: () => ME,
    async grantAccount(origin, a) { f.granted[origin] = [a] },
    async revokeAccounts(origin) { delete f.granted[origin] },
    network: async () => ({ chainId: 31337, name: 'Local', whype: WHYPE, usdc: USDC }),
    wallet: () => fakeWallet(f),
    perps: () => fakePerps(f),
    tokenInfo: async (_c, t) => (t === WHYPE ? { symbol: 'WHYPE', decimals: 18 } : t === USDC ? { symbol: 'USDC', decimals: 6 } : { symbol: 'MEME', decimals: 18 }),
    provisionTickets: () => { f.provisioned++ },
    run: (fn) => fn(),
    emit: (origin, event, data) => { f.events.push({ origin, event, data }) },
    now: () => f.t,
  }
  return f
}

const rejected = () => Object.assign(new Error('User rejected the request'), { code: ERR.userRejected })
let b: Fake
let c: SottoConnect
beforeEach(() => {
  b = fake()
  c = new SottoConnect(b, { officialDomains: ['sottoprivacy.xyz', 'www.sottoprivacy.xyz'], dev: true })
})
const req = (origin: string, method: string, params?: unknown) => c.handle(origin, { method, params })
const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return (e as any).code
  }
  return 'resolved'
}
const connected = async (origin = SITE, share = true) => {
  b.answer = (kind) => (kind === 'sottoConnect' ? { balancesShared: share } : true)
  await req(origin, 'sotto_connect', { wantBalances: share })
  b.approvals.length = 0
}
const session = async (p: Record<string, unknown> = {}, origin = SITE) => req(origin, 'sotto_startSession', { maxSpendUsd: 100, ttlSec: 3600, kinds: ['ticket', 'swap', 'perps'], ...p })

// ------------------------------------------------------------------ origin gate

test('origin gate: official https hosts only; localhost / 127.0.0.1 only in dev builds', async () => {
  const off = { officialDomains: ['sottoprivacy.xyz', 'www.sottoprivacy.xyz'], dev: false }
  const dev = { ...off, dev: true }
  assert.equal(connectOriginAllowed('https://sottoprivacy.xyz', off), true)
  assert.equal(connectOriginAllowed('https://www.sottoprivacy.xyz', off), true)
  for (const bad of ['http://sottoprivacy.xyz', 'https://sottoprivacy.xyz:8443', 'https://app.sottoprivacy.xyz', 'https://sottoprivacy.xyz.evil.example', 'https://evilsottoprivacy.xyz',
    'https://sottoprivacy.xyz/', 'http://localhost:5173', 'http://127.0.0.1:3000', 'https://localhost', 'null', '', 'chrome-extension://abc']) {
    assert.equal(connectOriginAllowed(bad, off), false, `production: ${bad}`)
  }
  assert.equal(connectOriginAllowed('http://localhost:5173', dev), true)
  assert.equal(connectOriginAllowed('http://127.0.0.1:3000', dev), true)
  assert.equal(connectOriginAllowed('http://localhost', dev), true)
  for (const bad of ['http://localhost.evil.example', 'http://192.168.1.2:3000', 'http://[::1]:3000', 'https://evil.example']) {
    assert.equal(connectOriginAllowed(bad, dev), false, `dev: ${bad}`)
  }
  // the store build has no official domain yet: nothing at all reaches sotto_*
  assert.equal(connectOriginAllowed('https://sottoprivacy.xyz', { officialDomains: [], dev: false }), false)
})

test('other origins get 4100 for every sotto_* method (even unknown ones), before anything runs', async () => {
  for (const m of ['sotto_connect', 'sotto_getState', 'sotto_getBalances', 'sotto_swap', 'sotto_ticket', 'sotto_endSession', 'sotto_whatever']) {
    assert.equal(await code(req(EVIL, m, {})), ERR.unauthorized, m)
  }
  assert.equal(b.approvals.length, 0)
  assert.equal(b.calls.length, 0)
  // a production gate refuses localhost
  const prod = new SottoConnect(b, { officialDomains: ['sottoprivacy.xyz'], dev: false })
  assert.equal(await code(prod.handle(DEV, { method: 'sotto_getState' })), ERR.unauthorized)
  // allowed origin, unknown method: 4200
  assert.equal(await code(req(SITE, 'sotto_whatever')), ERR.unsupportedMethod)
})

// ------------------------------------------------------------------ connect + balance sharing

test('connect: one window, "show private balance" defaults off; balances need it; reconnect asks again', async () => {
  const r: any = await req(SITE, 'sotto_connect', { wantBalances: true })
  assert.equal(b.approvals.length, 1)
  assert.equal(b.approvals[0].kind, 'sottoConnect')
  assert.equal(b.approvals[0].payload.wantBalances, true)
  assert.equal(b.approvals[0].payload.publicAddress, ME)
  assert.deepEqual({ ...r, capabilities: undefined }, { version: '1', publicAddress: ME, balancesShared: false, capabilities: undefined })
  assert.deepEqual(r.capabilities, ['swap', 'tickets', 'perps', 'perpsFunding'])
  assert.deepEqual(b.granted[SITE], [ME], 'the shown public account is granted for eth_accounts too')
  assert.equal(await code(req(SITE, 'sotto_getBalances')), ERR.unauthorized, 'not shared')
  assert.equal(await code(req(SITE, 'sotto_perpsState')), ERR.unauthorized, 'perps account is private too')
  assert.equal(b.calls.includes('balances'), false)

  // connecting again without asking for balances: no window
  await req(SITE, 'sotto_connect', { wantBalances: false })
  assert.equal(b.approvals.length, 1)
  // asking for balances again: a window (reconnect), the user ticks the box this time
  b.answer = () => ({ balancesShared: true })
  const r2: any = await req(SITE, 'sotto_connect', { wantBalances: true })
  assert.equal(b.approvals.length, 2)
  assert.equal(b.approvals[1].payload.reconnect, true)
  assert.equal(r2.balancesShared, true)
  assert.ok(r2.capabilities.includes('balances'))

  const bal: any = await req(SITE, 'sotto_getBalances')
  assert.deepEqual(bal.map((x: any) => [x.symbol, x.amount, x.usd]), [
    ['WHYPE', (3n * E18).toString(), 3 * HYPE_USD], ['USDC', '250000000', 250], ['MEME', (1000n * E18).toString(), undefined],
  ])
  const ps: any = await req(SITE, 'sotto_perpsState')
  assert.equal(ps.accountValue, 1000)
  assert.equal(ps.withdrawable, 900)
  assert.deepEqual(ps.positions, [{ coin: 'ETH' }])

  // revoked from the Sites tab
  await c.setBalancesShared(SITE, false)
  assert.equal(await code(req(SITE, 'sotto_getBalances')), ERR.unauthorized)
  assert.deepEqual(await req(SITE, 'sotto_getState'), { locked: false, connected: true, balancesShared: false, session: null })
})

test('connect: rejection is 4001 and stores nothing; locked wallet: unlock first; 4900 for calls while locked', async () => {
  b.answer = () => rejected()
  assert.equal(await code(req(SITE, 'sotto_connect', {})), ERR.userRejected)
  assert.deepEqual(b.data, {})
  assert.equal(await code(req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: '1' })), ERR.unauthorized, 'not connected')

  b.locked = true
  assert.deepEqual(await req(SITE, 'sotto_getState'), { locked: true, connected: false, balancesShared: false, session: null })
  assert.equal(await code(req(SITE, 'sotto_getBalances')), ERR.disconnected)
  assert.equal(await code(req(SITE, 'sotto_startSession', { maxSpendUsd: 1, ttlSec: 60, kinds: ['swap'] })), ERR.disconnected)
  b.answer = () => ({ balancesShared: true })
  await req(SITE, 'sotto_connect', { wantBalances: true })
  assert.deepEqual(b.approvals.slice(-2).map((x) => x.kind), ['unlock', 'sottoConnect'])

  // disconnect from the site: grant + eth_accounts gone, session ended
  await session()
  assert.equal(await req(SITE, 'sotto_disconnect'), true)
  assert.deepEqual(b.data, {})
  assert.equal(b.granted[SITE], undefined)
  assert.deepEqual(b.events.at(-1), { origin: SITE, event: 'sotto_sessionChanged', data: null })
})

test('connect: wantBalances must be boolean (-32602)', async () => {
  assert.equal(await code(req(SITE, 'sotto_connect', { wantBalances: 'yes' })), ERR.invalidParams)
  assert.equal(await code(req(SITE, 'sotto_connect', [{}, {}])), ERR.invalidParams)
  assert.equal(await code(req(SITE, 'sotto_connect', 'x')), ERR.invalidParams)
})

// ------------------------------------------------------------------ sessions

test('sessions: validated, approved in a window, max 8 h, one per origin, visible in getState', async () => {
  await connected()
  for (const bad of [
    { ttlSec: 28_801 }, { ttlSec: 30 }, { ttlSec: 1.5 }, { maxSpendUsd: 0 }, { maxSpendUsd: -5 }, { maxSpendUsd: 'lots' }, { maxSpendUsd: 1e9 },
    { kinds: [] }, { kinds: ['ticket', 'withdraw'] }, { kinds: 'ticket' },
  ]) assert.equal(await code(session(bad)), ERR.invalidParams, JSON.stringify(bad))
  assert.equal(b.approvals.length, 0)

  b.answer = () => rejected()
  assert.equal(await code(session()), ERR.userRejected)
  assert.equal((await req(SITE, 'sotto_getState') as any).session, null)

  b.answer = () => true
  const s: any = await session({ kinds: ['perps', 'ticket', 'ticket'], maxSpendUsd: '250.5', ttlSec: 28_800 })
  assert.deepEqual(b.approvals.at(-1)!.payload, { chainId: 31337, network: 'Local', kinds: ['ticket', 'perps'], maxSpendUsd: 250.5, ttlSec: 28_800 })
  assert.deepEqual({ ...s, id: 'x' }, { id: 'x', origin: SITE, kinds: ['ticket', 'perps'], maxSpendUsd: 250.5, spentUsd: 0, expiresAt: b.t + 28_800_000 })
  assert.deepEqual((await req(SITE, 'sotto_getState') as any).session, s)
  assert.deepEqual(b.events.at(-1), { origin: SITE, event: 'sotto_sessionChanged', data: s })
  assert.equal(await req(SITE, 'sotto_endSession'), true)
  assert.equal((await req(SITE, 'sotto_getState') as any).session, null)
})

test('tickets: session only, kind enforced, USD cap at quote time, no window per click', async () => {
  await connected()
  const buy = (amountIn: string) => req(SITE, 'sotto_ticket', { side: 'buy', token: MEME, amountIn })
  assert.equal(await code(buy(String(E18 / 10n))), ERR.unauthorized, 'no session')
  assert.equal(await code(req(SITE, 'sotto_prepareTickets', { token: MEME, sizes: [TICKET_SIZES[0]] })), ERR.unauthorized)
  await session({ kinds: ['swap'] })
  assert.equal(await code(buy(String(E18 / 10n))), ERR.limitExceeded, 'kind not allowed')
  b.approvals.length = 0

  await session({ kinds: ['ticket'], maxSpendUsd: 30 }) // HYPE at $40: 0.5 WHYPE = $20
  b.approvals.length = 0
  const r: any = await buy(String(E18 / 2n))
  assert.equal(r.hash, '0xbuy')
  assert.equal(r.status, 'included')
  assert.equal(r.viaTicket, true)
  assert.equal(typeof r.ms, 'number')
  assert.equal(b.approvals.length, 0, 'no window inside the session')
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 20)
  // $20 more would exceed $30: refused before the wallet is called
  const before = b.calls.filter((x) => x.startsWith('buy')).length
  assert.equal(await code(buy(String(E18 / 2n))), ERR.limitExceeded)
  assert.equal(b.calls.filter((x) => x.startsWith('buy')).length, before)
  // a failed trade gives its reservation back
  b.failNext = new Error('relayer 400: simulation reverted')
  assert.notEqual(await code(buy(String(E18 / 10n))), 'resolved')
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 20)
  await buy(String(E18 / 10n)) // $4
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 24)
  // sells do not spend
  const s1: any = await req(SITE, 'sotto_ticket', { side: 'sell', token: MEME, sellAll: true })
  assert.equal(s1.hash, '0xsell')
  await req(SITE, 'sotto_ticket', { side: 'sell', token: MEME, fractionBps: 5_000 })
  await req(SITE, 'sotto_ticket', { side: 'sell', token: MEME, amountIn: String(250n * E18) })
  assert.deepEqual(b.calls.filter((x) => x.startsWith('sell')), ['sell 10000', 'sell 5000', 'sell 2500'])
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 24)
  // spend changes are announced
  assert.ok(b.events.some((e) => e.event === 'sotto_sessionChanged' && e.data?.spentUsd === 24))
  assert.ok(b.events.some((e) => e.event === 'sotto_balancesChanged' && e.origin === SITE))

  // params
  for (const bad of [
    { side: 'hold', token: MEME, amountIn: '1' }, { side: 'buy', token: 'meme', amountIn: '1' }, { side: 'buy', token: MEME, amountIn: '0.1' },
    { side: 'buy', token: MEME, amountIn: '-1' }, { side: 'buy', token: MEME, amountIn: 100 }, { side: 'buy', token: WHYPE, amountIn: '1' },
    { side: 'buy', token: MEME, sellAll: true }, { side: 'sell', token: MEME, sellAll: true, amountIn: '1' }, { side: 'sell', token: MEME, fractionBps: 0 },
    { side: 'sell', token: MEME, fractionBps: 10_001 }, { side: 'sell', token: MEME, amountIn: String(2000n * E18) },
  ]) assert.equal(await code(req(SITE, 'sotto_ticket', bad)), ERR.invalidParams, JSON.stringify(bad))
})

test('sessions end at expiry, on lock, on idle, from the Sites tab, and are per origin', async () => {
  await connected()
  await connected(DEV)
  await session()
  await session({}, DEV)
  const buy = (o = SITE) => req(o, 'sotto_ticket', { side: 'buy', token: MEME, amountIn: String(E18 / 10n) })
  await buy()
  // ending one origin's session leaves the other one alone
  c.sessions.end(DEV)
  assert.equal(await code(buy(DEV)), ERR.unauthorized)
  await buy()
  // expiry
  b.t += 3600_000
  assert.equal(await code(buy()), ERR.unauthorized)
  assert.equal((await req(SITE, 'sotto_getState') as any).session, null)
  // lock
  await session()
  c.onLock([SITE, EVIL])
  assert.equal(c.sessions.get(SITE), null)
  assert.ok(b.events.some((e) => e.origin === SITE && e.event === 'sotto_locked'))
  assert.ok(!b.events.some((e) => e.origin === EVIL), 'other sites hear nothing')
  // idle
  await session()
  c.onIdle()
  assert.equal(c.sessions.get(SITE), null)
  // revoke from the extension
  await session()
  await c.revoke(SITE)
  assert.equal(c.sessions.get(SITE), null)
  assert.equal(await code(req(SITE, 'sotto_getBalances')), ERR.unauthorized)
})

test('prepareTickets: standard sizes only, counts usable tickets, asks the background prover, warms the click path', async () => {
  await connected()
  await session({ kinds: ['ticket'] })
  for (const bad of [{ token: MEME, sizes: ['123'] }, { token: MEME, sizes: [] }, { token: MEME, sizes: '1' }, { token: 'x', sizes: [TICKET_SIZES[0]] }]) {
    assert.equal(await code(req(SITE, 'sotto_prepareTickets', bad)), ERR.invalidParams, JSON.stringify(bad))
  }
  const r: any = await req(SITE, 'sotto_prepareTickets', { token: MEME, sizes: [TICKET_SIZES[0], TICKET_SIZES[1]] })
  assert.deepEqual(r, { ready: 2, available: true }, 'stale tickets are not counted')
  assert.equal(b.provisioned, 0, 'every requested size has a usable ticket: no proof competes with the click')
  const r2: any = await req(SITE, 'sotto_prepareTickets', { token: MEME, sizes: [TICKET_SIZES[0], TICKET_SIZES[2]] })
  assert.equal(r2.ready, 1)
  assert.equal(b.provisioned, 1, 'the 1 WHYPE size is missing: the background prover is asked')
  assert.ok(b.calls.includes('warm'))
})

// ------------------------------------------------------------------ swaps

test('swap: quote -> approval window with the re-quoted numbers; single use; expiry and price moves are 5002', async () => {
  await connected()
  const q: any = await req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18), slippageBps: 100 })
  assert.equal(q.amountOut, String(997n * E18))
  assert.equal(q.minOut, String((997n * E18 * 9900n) / 10000n))
  assert.equal(q.feeAmount, String((E18 * 30n) / 10000n))
  assert.equal(q.gasFee, String(10n ** 15n))
  assert.equal(q.usd, 40)
  assert.equal(q.expiresAt, b.t + QUOTE_TTL_MS)
  const r: any = await req(SITE, 'sotto_swap', { quoteId: q.quoteId })
  assert.equal(r.hash, '0xswap')
  assert.equal(b.approvals.length, 1)
  assert.equal(b.approvals[0].kind, 'sottoAction')
  assert.equal(b.approvals[0].payload.action, 'swap')
  assert.deepEqual(b.approvals[0].payload.rows[0], ['You pay', '1 WHYPE'])
  assert.ok(b.calls.includes(`swap ${E18} slip 100`), 'slippage passed to the wallet')
  assert.equal(await code(req(SITE, 'sotto_swap', { quoteId: q.quoteId })), ERR.quoteExpired, 'single use')

  const q2: any = await req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18) })
  b.t += QUOTE_TTL_MS + 1
  assert.equal(await code(req(SITE, 'sotto_swap', { quoteId: q2.quoteId })), ERR.quoteExpired)

  const q3: any = await req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18), slippageBps: 50 })
  b.rate = 990n // price moved 1 % against the user, slippage 0.5 %
  assert.equal(await code(req(SITE, 'sotto_swap', { quoteId: q3.quoteId })), ERR.quoteExpired)
  b.rate = 1000n

  // the price moves while the window is open: the "at least" shown must still hold after approval
  const q5: any = await req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18), slippageBps: 50 })
  const swaps = b.calls.filter((x) => x.startsWith('swap')).length
  b.answer = () => { b.rate = 990n; return true }
  assert.equal(await code(req(SITE, 'sotto_swap', { quoteId: q5.quoteId })), ERR.quoteExpired)
  assert.equal(b.calls.filter((x) => x.startsWith('swap')).length, swaps)
  b.rate = 1000n
  b.answer = () => true

  // another origin cannot use this site's quote
  await connected(DEV)
  const q4: any = await req(SITE, 'sotto_quote', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18) })
  assert.equal(await code(req(DEV, 'sotto_swap', { quoteId: q4.quoteId })), ERR.quoteExpired)

  // rejected window: nothing traded
  const n = b.calls.filter((x) => x.startsWith('swap')).length
  b.answer = () => rejected()
  assert.equal(await code(req(SITE, 'sotto_swap', { quoteId: q4.quoteId })), ERR.userRejected)
  assert.equal(b.calls.filter((x) => x.startsWith('swap')).length, n)
})

test('swap: inside a session with "swap" no window, USD cap applies; params validated', async () => {
  await connected()
  await session({ kinds: ['swap'], maxSpendUsd: 50 })
  b.approvals.length = 0
  await req(SITE, 'sotto_swap', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18), slippageBps: 300 }) // $40
  assert.equal(b.approvals.length, 0)
  assert.equal(await code(req(SITE, 'sotto_swap', { tokenIn: WHYPE, tokenOut: MEME, amountIn: String(E18) })), ERR.limitExceeded)
  for (const bad of [
    { tokenIn: WHYPE, tokenOut: WHYPE, amountIn: '1' }, { tokenIn: WHYPE, tokenOut: MEME, amountIn: '1e18' }, { tokenIn: WHYPE, tokenOut: MEME, amountIn: '0' },
    { tokenIn: WHYPE, tokenOut: MEME, amountIn: '1', slippageBps: 5000 }, { tokenIn: WHYPE, tokenOut: MEME, amountIn: '1', slippageBps: 0 },
    { tokenIn: '0x12', tokenOut: MEME, amountIn: '1' }, { quoteId: 5 },
  ]) assert.equal(await code(req(SITE, 'sotto_swap', bad)), ERR.invalidParams, JSON.stringify(bad))
  // no route: 5003
  assert.equal(await code(req(SITE, 'sotto_quote', { tokenIn: USDC, tokenOut: MEME, amountIn: '1000' })), ERR.serviceUnavailable)
})

// ------------------------------------------------------------------ perps

test('perps: window without a session; session(perps) caps margin; $5k cap is 5001; withdraw always asks', async () => {
  await connected()
  const order = { coin: 'ETH', isBuy: true, sizeUsd: 100, leverage: 5, marginMode: 'cross', type: 'market' }
  const r: any = await req(SITE, 'sotto_perpsOrder', order)
  assert.deepEqual(r, { status: 'filled', oid: 7, filled: '0.05', avgPx: '2000' })
  assert.equal(b.approvals.at(-1)!.payload.action, 'perpsOrder')
  assert.ok(b.calls.includes('order ETH buy 100 usd lev 5 cross'))

  await session({ kinds: ['perps'], maxSpendUsd: 50 })
  b.approvals.length = 0
  await req(SITE, 'sotto_perpsOrder', order) // $20 margin
  await req(SITE, 'sotto_perpsOrder', { ...order, isBuy: false, reduceOnly: true, sizeUsd: 10_000 / 4 }) // reduce-only: no margin
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 20)
  assert.equal(await code(req(SITE, 'sotto_perpsOrder', { ...order, sizeUsd: 200 })), ERR.limitExceeded, '$40 margin > $30 left')
  assert.equal(await code(req(SITE, 'sotto_perpsOrder', { ...order, sizeUsd: 6000, leverage: 100 })), ERR.limitExceeded, 'the $5k notional cap')
  assert.equal((await req(SITE, 'sotto_getState') as any).session.spentUsd, 20, 'refused order released its margin')
  assert.equal(await req(SITE, 'sotto_perpsCancel', { coin: 'ETH', oid: 7 }), true)
  // a cancel Hyperliquid refused (per-order error status) is an error, not `true`
  await assert.rejects(req(SITE, 'sotto_perpsCancel', { coin: 'ETH', oid: 99 }), (e: any) => e.code === ERR.internal && /refused the cancel/.test(e.message))
  assert.deepEqual(await req(SITE, 'sotto_perpsClose', { coin: 'ETH', sizeUsd: 100 }), { status: 'filled', avgPx: '2001' })
  assert.ok(b.calls.includes('close ETH 0.05'))
  assert.equal(b.approvals.length, 0)

  // funding: standard amounts, valued at what leaves the vault
  assert.equal(await code(req(SITE, 'sotto_perpsFund', { amountUsd: 150 })), ERR.invalidParams)
  assert.equal(await code(req(SITE, 'sotto_perpsFund', { amountUsd: 100 })), ERR.limitExceeded, '$100.25 > $30 left')
  await c.sessions.end(SITE)
  assert.deepEqual(await req(SITE, 'sotto_perpsFund', { amountUsd: '100' }), { jobId: 'job1', status: 'vault-sent' })
  assert.equal(b.approvals.at(-1)!.payload.action, 'perpsFund')

  // withdraw: a window even inside a session
  await session({ kinds: ['perps'] })
  b.approvals.length = 0
  assert.deepEqual(await req(SITE, 'sotto_perpsWithdraw', { amountUsd: 25.5 }), { jobId: 'job2', status: 'scheduled' })
  assert.deepEqual(await req(SITE, 'sotto_perpsWithdraw', { all: true, timing: 'now' }), { jobId: 'job3', status: 'scheduled' })
  assert.deepEqual(b.approvals.map((x) => x.payload.action), ['perpsWithdraw', 'perpsWithdraw'])
  assert.deepEqual(b.calls.slice(-2), ['return 25.5 private', 'end now'])
  for (const bad of [{}, { all: true, amountUsd: 5 }, { amountUsd: 5, timing: 'later' }]) {
    assert.equal(await code(req(SITE, 'sotto_perpsWithdraw', bad)), ERR.invalidParams, JSON.stringify(bad))
  }
})

test('perps order params are validated before any window', async () => {
  await connected()
  const ok = { coin: 'BTC', isBuy: true, sizeUsd: 100, leverage: 3, marginMode: 'isolated', type: 'limit', limitPx: '50000', tp: 60000, sl: '45000' }
  const { req: r } = parsePerpsOrder(ok)
  assert.deepEqual(r, { coin: 'BTC', side: 'buy', type: 'limit', size: '100', sizeIn: 'usd', reduceOnly: false, price: '50000', leverage: 3, marginMode: 'isolated', tp: '60000', sl: '45000' })
  for (const bad of [
    { coin: 'BTC<script>' }, { isBuy: 'yes' }, { sizeUsd: 0 }, { sizeUsd: 'x' }, { leverage: 0 }, { leverage: 2.5 }, { leverage: 101 },
    { marginMode: 'portfolio' }, { type: 'stop' }, { limitPx: undefined }, { limitPx: '-1' }, { tp: 'moon' }, { reduceOnly: 'no' },
  ]) {
    assert.equal(await code(req(SITE, 'sotto_perpsOrder', { ...ok, ...bad })), ERR.invalidParams, JSON.stringify(bad))
  }
  assert.equal(b.approvals.length, 0)
  assert.equal(await code(req(SITE, 'sotto_perpsCancel', { coin: 'ETH', oid: '7' })), ERR.invalidParams)
})

// ------------------------------------------------------------------ errors

test('error codes: relayer / network trouble is 5003, the perps cap 5001, user rejection 4001', () => {
  const guard = Object.assign(new Error('the relayer asks 5 (swap) in WHYPE, the wallet\'s cap is 1'), { name: 'RelayGuardError' })
  assert.equal(connectError(guard).code, ERR.serviceUnavailable)
  assert.equal(connectError(new TypeError('Failed to fetch')).code, ERR.serviceUnavailable)
  assert.equal(connectError(Object.assign(new Error('HTTP request failed.\n\nURL: http://127.0.0.1:8545'), { name: 'HttpRequestError', shortMessage: 'HTTP request failed.' })).code, ERR.serviceUnavailable, 'RPC down')
  assert.equal(connectError(new Error('indexer 502: bad gateway')).code, ERR.serviceUnavailable)
  assert.equal(connectError(new Error('relayer 503: busy')).code, ERR.serviceUnavailable)
  assert.equal(connectError(new Error('Set the Hyperliquid proxy URL for Local in Settings')).code, ERR.serviceUnavailable)
  assert.equal(connectError(new Error('Notional cap: this order would take the account to $6000.00')).code, ERR.limitExceeded)
  assert.equal(connectError(new Error('This quote expired. Get a new quote.')).code, ERR.quoteExpired)
  assert.equal(connectError(rejected()).code, ERR.userRejected)
  const other = connectError(new Error('something odd\n    at stack line'))
  assert.equal(other.code, ERR.internal)
  assert.equal(other.message, 'something odd', 'first line only')
})

test('a relayer cooldown (NOTES_COOLDOWN) is 5003 with the time to retry, so the site can say when', () => {
  const retryAfter = 1_900_000_000
  const cool = Object.assign(new Error('temporarily refused after a failed attempt; retry after 10:00:00'), { code: 'NOTES_COOLDOWN', retryAfter })
  const e = connectError(cool)
  assert.equal(e.code, ERR.serviceUnavailable)
  assert.deepEqual((e as any).data, { reason: 'NOTES_COOLDOWN', retryAfter })
})

test('the site client in the client library matches the extension (rdns, ticket sizes)', async () => {
  const client = await import('@sotto/client')
  const { BRAND } = await import('../src/brand')
  assert.equal(client.SOTTO_RDNS, BRAND.rdns)
  assert.deepEqual([...client.SOTTO_TICKET_SIZES], [...TICKET_SIZES])
  assert.deepEqual(client.TICKET_SIZES.map(String), [...TICKET_SIZES])
  assert.equal(client.SOTTO_ERRORS.limitExceeded, ERR.limitExceeded)
  assert.equal(client.SOTTO_ERRORS.quoteExpired, ERR.quoteExpired)
  assert.equal(client.SOTTO_ERRORS.serviceUnavailable, ERR.serviceUnavailable)
})
