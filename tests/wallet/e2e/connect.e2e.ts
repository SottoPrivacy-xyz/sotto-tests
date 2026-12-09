/**
 * Sotto Connect end to end: a test page on http://localhost (allowed in DEV builds only) drives the real extension
 * through `sotto_*` requests found via EIP-6963, with the approval windows clicked like a user would.
 *
 *  1. always (pnpm test:e2e): connect with "show my private balance", getState / events, a trading session approved in
 *     its window, perps state + a market order inside the session (no window), the session cap (5001), the session
 *     shown and ended in the Sites tab, an order with a window after that, lock -> sotto_locked. Perps run against the
 *     Hyperliquid + keeper simulator of test/fakes/perpsBackend.ts (as in perps.e2e.ts); the private wallet is not
 *     available on the Local network without the local stack, which the page sees as 5003.
 *  2. LOCAL_STACK=1 (test/e2e/local-stack.sh: anvil + vault + indexer + relayer): shield, read private balances,
 *     quote + swap with the popup approval, then a session with a ticket buy (pre-proved via sotto_prepareTickets)
 *     and a ticket sell, no window per click.
 *  3. a third-party https site with the real @sottoprivacy/sdk/dapp client: connect, the closed methods, the address window, lock,
 *     Sites tab (always); the payment and swap windows rendered from a given request (always); a real payment on the
 *     local vault (LOCAL_STACK=1).
 *
 *   pnpm build:dev && node --import tsx --test test/e2e/connect.e2e.ts      (HEADED=1 to watch)
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { build } from 'esbuild'
import type { BrowserContext, Page } from 'playwright'
import { formatEther } from 'viem'
import { SottoKeys, accountsFromMnemonic, encodeAddress, encodePaymentLink, perpsAccount } from '@sotto/client'
import { BRAND } from '../../src/brand'
import { launch, importPhrase, pageText, ACCOUNT0, PASSWORD, TEST_PHRASE, type Ext } from './harness'
import { fakeBackend, FAKE_BUILDER } from '../fakes/perpsBackend'

const LOCAL_STACK = process.env.LOCAL_STACK === '1'

const PAGE_HTML = `<!doctype html><html><head><title>sotto connect test page</title></head><body><h1>Sotto Connect test page</h1><script>
  window.__wallets = []; window.__events = [];
  window.addEventListener('eip6963:announceProvider', (e) => window.__wallets.push(e.detail));
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  window.sotto = () => window.__wallets.find((w) => w.info.rdns === ${JSON.stringify(BRAND.rdns)}).provider;
  window.rpc = async (method, params) => {
    try { return { result: await window.sotto().request({ method, params }) } }
    catch (e) { return { error: { code: e.code, message: e.message } } }
  };
  window.listen = () => {
    for (const ev of ['sotto_balancesChanged', 'sotto_perpsChanged', 'sotto_sessionChanged', 'sotto_locked', 'accountsChanged', 'chainChanged'])
      window.sotto().on(ev, (d) => window.__events.push([ev, d === undefined ? null : d]));
  };
</script></body></html>`

const b = fakeBackend()
const servers: Server[] = []
let ext: Ext
let ctx: BrowserContext
let pageUrl = ''
let hlUrl = ''
let keeperUrl = ''

async function serve(handler: (req: IncomingMessage, body: string) => Promise<{ status: number; type?: string; body: string }>): Promise<string> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end()
    let body = ''
    for await (const c of req) body += c
    const r = await handler(req, body).catch((e) => ({ status: 500, type: undefined, body: JSON.stringify({ error: String(e) }) }))
    res.writeHead(r.status, { ...cors, 'content-type': r.type ?? 'application/json' }).end(r.body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  servers.push(server)
  return `http://localhost:${(server.address() as any).port}`
}

before(async () => {
  pageUrl = `${await serve(async () => ({ status: 200, type: 'text/html', body: PAGE_HTML }))}/`
  hlUrl = await serve(async (req, body) => {
    const path = String(req.url).split('?')[0]
    return path === '/info' ? b.proxy.info(body) : path === '/exchange' ? b.proxy.exchange(body) : { status: 404, body: '{"error":"not found"}' }
  })
  keeperUrl = await serve(async (req, body) => {
    // route quotes read through the keeper's read-only RPC proxy; on the local stack it forwards to anvil
    if (LOCAL_STACK && req.method === 'POST' && String(req.url).startsWith('/v1/swap/rpc')) {
      const r = await fetch('http://127.0.0.1:8545', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
      return { status: r.status, type: 'application/json', body: await r.text() }
    }
    const r = await b.keeper.handle(String(req.method), String(req.url).split('?')[0], body ? JSON.parse(body) : undefined)
    return { status: r.status, body: JSON.stringify(r.json) }
  })
  b.hl.requireBuilder = { b: FAKE_BUILDER, f: 25 }
  // the session cap prices WHYPE at Hyperliquid's HYPE mid (the market fixture has no HYPE perp)
  b.hl.mids[''].HYPE = '40'
  b.hl.credit(perpsAccount(accountsFromMnemonic(TEST_PHRASE).keys, 0).address, 1000)
  ext = await launch()
  ctx = ext.ctx
  await importPhrase(ext)
  // the Local network's perps services -> the simulator; restore the funded one-time account #0
  const p = await ctx.newPage()
  await p.goto(ext.url('popup.html'))
  const ui = (action: string, args?: unknown) => p.evaluate(([a, x]) => chrome.runtime.sendMessage({ ui: a, args: x }), [action, args] as const)
  assert.ok((await ui('setNetwork', { chainId: 31337 })).ok)
  assert.ok((await ui('setSettings', { services: { hlProxyUrl: hlUrl, keeperUrl } })).ok)
  const rec = await ui('perpsRecover')
  assert.ok(rec.ok, rec.error)
  await p.close()
})

after(async () => {
  await ext?.close()
  for (const s of servers) s.close()
})

// ------------------------------------------------------------------ helpers

const seen = new Set<Page>()
async function nextApprovalWindow(timeout = 20_000): Promise<Page> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const w = ctx.pages().find((p) => !seen.has(p) && p.url().includes('#approve/'))
    if (w) {
      seen.add(w)
      return w
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no approval window within ${timeout} ms`)
}

type R = { result?: any; error?: { code: number; message: string } }
const rpc = (page: Page, method: string, params?: unknown): Promise<R> => page.evaluate(([m, p]) => (window as any).rpc(m, p), [method, params] as const)

/** a request that must open a window; `handle` clicks in it */
async function withWindow(page: Page, method: string, params: unknown, handle: (w: Page) => Promise<void>, timeout = 20_000): Promise<R> {
  const call = rpc(page, method, params)
  const w = await Promise.race([
    nextApprovalWindow(timeout),
    call.then((r) => { throw new Error(`${method} answered before any window: ${JSON.stringify(r)}`) }),
  ])
  await w.waitForLoadState()
  // CONNECT_SHOTS=<dir>: a screenshot of every window, for a visual check
  if (process.env.CONNECT_SHOTS) {
    await w.getByTestId('approve').or(w.getByTestId('unlock')).first().waitFor().catch(() => {})
    await w.screenshot({ path: `${process.env.CONNECT_SHOTS}/${method}-${++shots}.png`, fullPage: true }).catch(() => {})
  }
  await handle(w)
  return call
}
let shots = 0

const events = (page: Page): Promise<[string, any][]> => page.evaluate(() => (window as any).__events)
async function waitEvent(page: Page, name: string, pred: (d: any) => boolean = () => true, timeout = 10_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if ((await events(page)).some(([e, d]) => e === name && pred(d))) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no ${name} event; got ${JSON.stringify((await events(page)).map(([e]) => e))}`)
}

/** approve / reject close the window, sometimes while Playwright still finishes the click */
const closedOk = (e: Error) => { if (!/closed/i.test(e.message)) throw e }

const fail = (p: Page) => async (e: Error) => { throw new Error(`${e.message}\n--- page ---\n${await pageText(p)}`) }

// ------------------------------------------------------------------ 1. connect, session, perps (always)

test('Sotto Connect: connect + balance sharing, session, perps in the session, Sites tab, lock', { timeout: 300_000 }, async () => {
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error') console.log('[page]', m.text()) })
  await page.goto(pageUrl)
  assert.ok(await page.evaluate(() => !!(window as any).sotto()), 'Sotto announced via EIP-6963')
  await page.evaluate(() => (window as any).listen())

  // before connecting: state readable, everything else 4100
  assert.deepEqual((await rpc(page, 'sotto_getState')).result, { locked: false, connected: false, balancesShared: false, session: null })
  assert.equal((await rpc(page, 'sotto_getBalances')).error?.code, 4100)
  assert.equal((await rpc(page, 'sotto_perpsOrder', { coin: 'ETH', isBuy: true, sizeUsd: 100, leverage: 5, marginMode: 'cross', type: 'market' })).error?.code, 4100)
  assert.equal((await rpc(page, 'sotto_nope')).error?.code, 4200)
  // this site's network: Local (perps simulator)
  assert.deepEqual(await rpc(page, 'wallet_switchEthereumChain', [{ chainId: '0x7a69' }]), { result: null })

  // connect: the window offers "Show my private balance", unticked by default
  const c = await withWindow(page, 'sotto_connect', { wantBalances: true }, async (w) => {
    await w.getByTestId('share-balances').waitFor()
    assert.equal(await w.getByTestId('origin').textContent(), new URL(pageUrl).host)
    assert.equal(await w.getByTestId('share-balances').isChecked(), false, 'default off')
    await w.getByTestId('share-balances').check()
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(c.error, undefined, JSON.stringify(c.error))
  assert.equal(c.result.version, '1')
  assert.equal(c.result.publicAddress, ACCOUNT0)
  assert.equal(c.result.balancesShared, true)
  assert.ok(c.result.capabilities.includes('perps'), JSON.stringify(c.result.capabilities))
  assert.deepEqual((await rpc(page, 'eth_accounts')).result, [ACCOUNT0])
  // connecting again: no window
  assert.equal((await rpc(page, 'sotto_connect', { wantBalances: true })).result.balancesShared, true)
  // the private wallet needs the local stack on this network: a clear 5003
  if (!LOCAL_STACK) assert.equal((await rpc(page, 'sotto_getBalances')).error?.code, 5003)

  // perps state of the restored one-time account
  const ps = (await rpc(page, 'sotto_perpsState')).result
  assert.equal(ps.account, perpsAccount(accountsFromMnemonic(TEST_PHRASE).keys, 0).address)
  assert.equal(ps.accountValue, 1000)

  // a trading session: perps only, $50, 10 minutes
  const s = await withWindow(page, 'sotto_startSession', { maxSpendUsd: 50, ttlSec: 600, kinds: ['perps'] }, async (w) => {
    await w.getByTestId('session-cap').filter({ hasText: '$50.00' }).waitFor()
    assert.match((await w.getByTestId('session-kinds').textContent())!, /Perps/)
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(s.error, undefined, JSON.stringify(s.error))
  assert.deepEqual(s.result.kinds, ['perps'])
  assert.equal(s.result.spentUsd, 0)
  await waitEvent(page, 'sotto_sessionChanged', (d) => d?.id === s.result.id)
  assert.equal((await rpc(page, 'sotto_ticket', { side: 'buy', token: '0x1111111111111111111111111111111111111111', amountIn: '100000000000000000' })).error?.code, 5001, 'tickets not in this session')

  // a $100 long at 5x inside the session: no window, $20 margin counted
  const pages0 = ctx.pages().length
  const o = await rpc(page, 'sotto_perpsOrder', { coin: 'ETH', isBuy: true, sizeUsd: 100, leverage: 5, marginMode: 'cross', type: 'market' })
  assert.equal(o.error, undefined, JSON.stringify(o.error))
  assert.equal(o.result.status, 'filled')
  assert.ok(Number(o.result.avgPx) > 0)
  assert.equal(ctx.pages().length, pages0, 'no window inside the session')
  assert.equal((await rpc(page, 'sotto_getState')).result.session.spentUsd, 20)
  const order = b.hl.sent.map((x) => x.action).filter((a) => a.type === 'order').at(-1)
  assert.deepEqual(order.builder, { b: FAKE_BUILDER.toLowerCase(), f: 25 }, 'same order path as the terminal (builder fee)')
  // $100 margin more would pass the $50 cap
  assert.equal((await rpc(page, 'sotto_perpsOrder', { coin: 'ETH', isBuy: true, sizeUsd: 200, leverage: 2, marginMode: 'cross', type: 'market' })).error?.code, 5001)
  await waitEvent(page, 'sotto_perpsChanged')
  const ps2 = (await rpc(page, 'sotto_perpsState')).result
  assert.ok(ps2.positions.some((x: any) => x.coin === 'ETH'), 'position visible to the site')

  // the Sites tab shows the grant and the session; ending it there reaches the page
  const pop = await ctx.newPage()
  await pop.goto(ext.url('popup.html'))
  await pop.getByTestId('menu').click()
  await pop.getByTestId('menu-sites').click()
  const row = pop.locator(`[data-origin="${new URL(pageUrl).origin}"]`)
  await row.getByTestId('site-connect').filter({ hasText: 'private balance shown' }).waitFor().catch(fail(pop))
  assert.match((await row.getByTestId('site-session').textContent())!, /perps · \$20\.00 of \$50\.00/)
  await row.getByTestId('site-end-session').click()
  await waitEvent(page, 'sotto_sessionChanged', (d) => d === null)
  assert.equal((await rpc(page, 'sotto_getState')).result.session, null)

  // outside a session a perps action opens a window: reject it, then close the position with approval
  const rej = await withWindow(page, 'sotto_perpsOrder', { coin: 'ETH', isBuy: true, sizeUsd: 50, leverage: 5, marginMode: 'cross', type: 'market' }, async (w) => {
    await w.getByTestId('action-title').filter({ hasText: 'Perps order' }).waitFor()
    await w.getByTestId('reject').click().catch(closedOk)
  })
  assert.equal(rej.error?.code, 4001)
  // approved, but above the $5,000 notional cap of the one-time account: 5001 from the terminal's own check
  const cap = await withWindow(page, 'sotto_perpsOrder', { coin: 'ETH', isBuy: true, sizeUsd: 6000, leverage: 10, marginMode: 'cross', type: 'market' }, async (w) => {
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(cap.error?.code, 5001, JSON.stringify(cap))
  assert.match(cap.error!.message, /\$5,000/)
  const cl = await withWindow(page, 'sotto_perpsClose', { coin: 'ETH' }, async (w) => {
    await w.getByTestId('action-rows').filter({ hasText: 'the whole position' }).waitFor()
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(cl.error, undefined, JSON.stringify(cl.error))
  assert.equal(cl.result.status, 'filled')

  // hide the balance from the Sites tab: the page loses access at once
  await row.getByTestId('site-share').click()
  await row.getByTestId('site-connect').filter({ hasText: 'private balance hidden' }).waitFor()
  assert.equal((await rpc(page, 'sotto_perpsState')).error?.code, 4100)
  assert.equal((await rpc(page, 'sotto_getState')).result.balancesShared, false)

  // a new session, then lock: the session ends and the page hears sotto_locked
  await withWindow(page, 'sotto_startSession', { maxSpendUsd: 10, ttlSec: 60, kinds: ['swap'] }, async (w) => { await w.getByTestId('approve').click().catch(closedOk) })
  await pop.getByTestId('back').click() // Connected sites -> Settings
  await pop.getByTestId('back').click() // Settings -> Home
  await pop.getByTestId('menu').click()
  await pop.getByTestId('lock').click()
  await waitEvent(page, 'sotto_locked')
  assert.deepEqual((await rpc(page, 'sotto_getState')).result, { locked: true, connected: false, balancesShared: false, session: null })
  assert.equal((await rpc(page, 'sotto_getBalances')).error?.code, 4900)
  // unlocking through a connect: no second connect window, the grant survived (encrypted state)
  const again = await withWindow(page, 'sotto_connect', {}, async (w) => {
    await w.getByTestId('unlock-password').fill(PASSWORD)
    await w.getByTestId('unlock').click()
  })
  assert.equal(again.error, undefined, JSON.stringify(again.error))
  assert.equal(again.result.balancesShared, false)
  assert.equal((await rpc(page, 'sotto_getState')).result.session, null, 'sessions do not survive a lock')
  await pop.close()
  await page.close()
})

// ------------------------------------------------------------------ 2. private balance, swap, tickets (local stack)

test('Sotto Connect on the local vault: balances, swap with approval, session tickets buy + sell', { skip: !LOCAL_STACK && 'LOCAL_STACK=1 not set', timeout: 1_200_000 }, async () => {
  const dep = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../packages/contracts/deployments/31337.json'), 'utf8'))
  const MEME = dep.memeLTM as string

  // private WHYPE first (the popup's own shield)
  const pop = await ctx.newPage()
  pop.on('console', (m) => { if (m.type() === 'error') console.log('[popup]', m.text()) })
  await pop.goto(ext.url('popup.html'))
  // Home -> Make private: public HYPE (wrapped to WHYPE automatically) into the private balance
  await pop.getByTestId('action-shield').click()
  await pop.getByTestId('token-field').filter({ hasText: 'HYPE' }).waitFor({ timeout: 60_000 }).catch(fail(pop))
  await pop.getByTestId('shield-amount').fill('1')
  await pop.getByTestId('shield').click()
  await pop.getByTestId('shield-done').filter({ hasText: 'Deposited' }).waitFor({ timeout: 180_000 }).catch(fail(pop))

  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error') console.log('[page]', m.text()) })
  await page.goto(pageUrl)
  await page.evaluate(() => (window as any).listen())
  await rpc(page, 'wallet_switchEthereumChain', [{ chainId: '0x7a69' }])
  let st = (await rpc(page, 'sotto_getState')).result
  if (st.locked || !st.connected || !st.balancesShared) {
    await withWindow(page, 'sotto_connect', { wantBalances: true }, async (w) => {
      if (await w.getByTestId('unlock-password').count()) {
        await w.getByTestId('unlock-password').fill(PASSWORD)
        await w.getByTestId('unlock').click()
      }
      await w.getByTestId('share-balances').check()
      await w.getByTestId('approve').click().catch(closedOk)
    })
  }
  st = (await rpc(page, 'sotto_getState')).result
  assert.equal(st.balancesShared, true)

  // balances (the wallet syncs with the indexer)
  let whype: any
  for (let i = 0; i < 60 && !whype; i++) {
    const r = await rpc(page, 'sotto_getBalances')
    assert.equal(r.error, undefined, JSON.stringify(r.error))
    whype = r.result.find((x: any) => x.symbol === 'WHYPE' && BigInt(x.amount) > 0n)
    if (!whype) await new Promise((r) => setTimeout(r, 2000))
  }
  assert.ok(whype, 'private WHYPE visible to the site')
  console.log('balances:', whype.symbol, whype.amount, whype.usd !== undefined ? `$${whype.usd}` : '')

  // quote + swap with the popup approval (0.03 WHYPE -> meme)
  const q = await rpc(page, 'sotto_quote', { tokenIn: dep.WHYPE, tokenOut: MEME, amountIn: '30000000000000000', slippageBps: 300 })
  assert.equal(q.error, undefined, JSON.stringify(q.error))
  assert.ok(BigInt(q.result.amountOut) > 0n)
  const t0 = Date.now()
  const sw = await withWindow(page, 'sotto_swap', { quoteId: q.result.quoteId }, async (w) => {
    // "You pay" is what the quote said: the typed amount and the most the fee can be, both from the HYPE balance
    const pay = formatEther(BigInt(q.result.amountIn))
    assert.ok(Number(pay) > 0.03 && Number(pay) < 0.06, pay)
    await w.getByTestId('action-rows').filter({ hasText: `${pay} WHYPE` }).waitFor().catch(fail(w))
    await w.getByTestId('action-rows').filter({ hasText: /relayer fee of up to [\d.]+ WHYPE \(both included above\)/ }).waitFor().catch(fail(w))
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(sw.error, undefined, JSON.stringify(sw.error))
  assert.equal(sw.result.status, 'included')
  console.log(`sotto_swap (popup approval, proof at click): ${Date.now() - t0} ms`)
  await waitEvent(page, 'sotto_balancesChanged')

  // a ticket session: buys counted against $100, tickets pre-proved on request
  const s = await withWindow(page, 'sotto_startSession', { maxSpendUsd: 100, ttlSec: 1800, kinds: ['ticket', 'swap'] }, async (w) => { await w.getByTestId('approve').click().catch(closedOk) })
  assert.equal(s.error, undefined, JSON.stringify(s.error))
  let ready = 0
  for (let i = 0; i < 90 && ready < 1; i++) {
    const r = await rpc(page, 'sotto_prepareTickets', { token: MEME, sizes: ['100000000000000000'] })
    assert.equal(r.error, undefined, JSON.stringify(r.error))
    assert.equal(r.result.available, true)
    ready = r.result.ready
    if (!ready) await new Promise((r) => setTimeout(r, 4000))
  }
  console.log('ready 0.1 tickets:', ready)
  const pages0 = ctx.pages().length
  const buy = await rpc(page, 'sotto_ticket', { side: 'buy', token: MEME, amountIn: '100000000000000000' })
  assert.equal(buy.error, undefined, JSON.stringify(buy.error))
  assert.equal(buy.result.status, 'included')
  console.log(`sotto_ticket buy 0.1: ${buy.result.ms} ms in the extension, ${buy.result.viaTicket ? 'pre-proved ticket' : 'proof at click'}`)
  assert.equal(ctx.pages().length, pages0, 'no window per click')
  const spent = (await rpc(page, 'sotto_getState')).result.session.spentUsd
  assert.ok(spent > 0 && spent <= 100, `spentUsd ${spent}`)
  const sell = await rpc(page, 'sotto_ticket', { side: 'sell', token: MEME, sellAll: true })
  assert.equal(sell.error, undefined, JSON.stringify(sell.error))
  assert.equal(sell.result.status, 'included')
  console.log(`sotto_ticket sell 100%: ${sell.result.ms} ms, ${sell.result.viaTicket ? 'pre-proved ticket' : 'proof at click'}`)
  assert.equal((await rpc(page, 'sotto_getState')).result.session.spentUsd, spent, 'sells are not counted')
  await pop.close()
  await page.close()
})

// ------------------------------------------------------------------ 3. a third-party site (dApp tier)

const SHOP = 'https://shop.example'
/** an https site with the real @sottoprivacy/sdk/dapp client; the browser asks no network for it (answered by Playwright) */
async function openShop(): Promise<Page> {
  const sdk = await build({ entryPoints: [resolve(import.meta.dirname, '../../../../packages/sotto-sdk/src/dapp.ts')], bundle: true, write: false, format: 'iife', globalName: 'sdk', platform: 'browser' })
  const html = PAGE_HTML.replace('</body>', () => `<iframe src="/frame"></iframe><script>${sdk.outputFiles[0].text}</script></body>`)
  await ctx.route(`${SHOP}/**`, (r) => r.fulfill({ contentType: 'text/html', body: new URL(r.request().url()).pathname === '/frame' ? '<p>frame</p>' : html }))
  const page = await ctx.newPage()
  await page.goto(`${SHOP}/`)
  await page.evaluate(() => {
    // every message the extension sends to the page, not only the events the page listens for
    ;(window as any).__raw = []
    window.addEventListener('message', (e) => { if (e.data?.dir === 'evt') (window as any).__raw.push([e.data.event, e.data.data]) })
    ;(window as any).call = async (fn: string, arg: unknown) => {
      const w = window as any
      try {
        if (fn === 'connect') { w.client = await w.sdk.connectSotto(arg); return { result: true } }
        return { result: await w.client[fn](arg) }
      } catch (e: any) { return { error: { code: e.code, sent: e.sent, message: e.message, typed: e instanceof w.sdk.SottoDappError } } }
    }
  })
  return page
}
const raw = (page: Page): Promise<[string, any][]> => page.evaluate(() => (window as any).__raw)
/** a client call that must open a window */
async function sdkWindow(page: Page, fn: string, arg: unknown, handle: (w: Page) => Promise<void>, timeout = 20_000): Promise<{ result?: any; error?: any }> {
  const call = page.evaluate(([f, a]) => (window as any).call(f, a), [fn, arg] as const)
  const w = await Promise.race([nextApprovalWindow(timeout), call.then((r) => { throw new Error(`${fn} answered before any window: ${JSON.stringify(r)}`) })])
  await w.waitForLoadState()
  if (process.env.CONNECT_SHOTS) {
    await w.getByTestId('reject').waitFor().catch(() => {})
    await w.screenshot({ path: `${process.env.CONNECT_SHOTS}/dapp-${fn}-${++shots}.png`, fullPage: true }).catch(() => {})
  }
  await handle(w)
  return call
}
const sdkCall = (page: Page, fn: string, arg?: unknown): Promise<{ result?: any; error?: any }> => page.evaluate(([f, a]) => (window as any).call(f, a), [fn, arg] as const)
const PAYEE = new SottoKeys(crypto.getRandomValues(new Uint8Array(32))).address
const PAY_TO = encodeAddress(PAYEE)

test('third-party https site: connect without an address, only its seven methods, address window, Sites tab, lock', { timeout: 300_000 }, async () => {
  const page = await openShop()
  assert.equal(await page.evaluate(() => (window as any).sdk.isInstalled()), true)
  // the extension does not answer inside an iframe of the page
  assert.equal(await page.frames().find((f) => f.url().endsWith('/frame'))!.evaluate(() => (window as any).ethereum === undefined), true)
  assert.equal((await sdkCall(page, 'connect', { silent: true })).error.code, 'NOT_CONNECTED')
  assert.deepEqual((await rpc(page, 'sotto_getState')).result, { version: '1', capabilities: ['dapp'], connected: false })
  assert.equal((await rpc(page, 'sotto_requestAddress')).error?.code, 4100)

  const no = await sdkWindow(page, 'connect', {}, async (w) => { await w.getByTestId('reject').click().catch(closedOk) })
  assert.deepEqual([no.error.code, no.error.sent, no.error.typed], ['REJECTED', false, true])
  const c = await sdkWindow(page, 'connect', {}, async (w) => {
    assert.equal(await w.getByTestId('origin').textContent(), 'shop.example')
    await w.getByTestId('dapp-connect').waitFor()
    const all = (await pageText(w)).toLowerCase()
    assert.match(all, /not a sotto site/)
    assert.ok(!all.includes(ACCOUNT0.toLowerCase().slice(2, 10)), 'the window offers no public account')
    assert.equal(await w.getByTestId('share-balances').count(), 0)
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.equal(c.error, undefined, JSON.stringify(c.error))
  assert.deepEqual((await rpc(page, 'sotto_getState')).result, { version: '1', capabilities: ['dapp'], connected: true, locked: false })
  assert.deepEqual((await rpc(page, 'eth_accounts')).result, [], 'no public account as a side effect')
  assert.deepEqual(await sdkCall(page, 'connect', {}), { result: true }, 'no second window')

  // everything else stays closed for a connected third-party site
  const pages0 = ctx.pages().length
  for (const m of ['sotto_getBalances', 'sotto_startSession', 'sotto_endSession', 'sotto_ticket', 'sotto_prepareTickets', 'sotto_perpsState', 'sotto_perpsFund', 'sotto_perpsOrder', 'sotto_perpsWithdraw',
    'sotto_hyperEvmQuote', 'sotto_hyperEvmSend', 'sotto_prepare', 'sotto_submitPrepared', 'sotto_quickPrepare', 'sotto_prepareDeposit', 'sotto_exitPreview', 'sotto_rewards', 'sotto_nope']) {
    assert.equal((await rpc(page, m, {})).error?.code, 4100, m)
  }
  assert.equal(ctx.pages().length, pages0, 'no window')

  const a = await sdkWindow(page, 'requestAddress', undefined, async (w) => {
    assert.match((await w.getByTestId('dapp-address').textContent())!, /^sotto1[0-9a-f]{192}$/)
    await w.getByTestId('approve').click().catch(closedOk)
  })
  assert.match(a.result.address, /^sotto1[0-9a-f]{192}$/)
  assert.ok(a.result.link.startsWith(`sotto:${a.result.address}?pk=`))

  // the Local network has no private wallet without the local stack: refused before any window, certainly not sent
  if (!LOCAL_STACK) {
    assert.deepEqual(await rpc(page, 'wallet_switchEthereumChain', [{ chainId: '0x7a69' }]), { result: null })
    const p = await sdkCall(page, 'requestPayment', { to: PAY_TO, token: 'USDC', amount: '1' })
    assert.deepEqual([p.error.code, p.error.sent], ['UNAVAILABLE', false])
  }
  assert.equal((await sdkCall(page, 'requestPayment', { to: PAY_TO, token: 'USDC', amount: '1', label: 'a\u202eb' })).error.code, 'INVALID')

  // a page goes away: its window closes by itself
  await ctx.route('https://leaves.example/**', (x) => x.fulfill({ contentType: 'text/html', body: PAGE_HTML }))
  const tab = await ctx.newPage()
  await tab.goto('https://leaves.example/')
  const asked = tab.evaluate(() => (window as any).ethereum.request({ method: 'sotto_connect' })).catch(() => 'gone')
  const left = await nextApprovalWindow()
  await left.getByTestId('approve').waitFor()
  const closes = left.waitForEvent('close', { timeout: 10_000 })
  await tab.close()
  await closes
  assert.equal(await asked, 'gone')

  // lock: the connected site can tell, hears no event, and connecting only asks for the password
  const pop = await ctx.newPage()
  await pop.goto(ext.url('popup.html'))
  await pop.getByTestId('menu').click()
  await pop.getByTestId('lock').click()
  await pop.getByTestId('unlock-password').waitFor()
  assert.deepEqual((await rpc(page, 'sotto_getState')).result, { version: '1', capabilities: ['dapp'], connected: true, locked: true })
  assert.equal((await sdkCall(page, 'requestAddress')).error.code, 'LOCKED')
  const again = await sdkWindow(page, 'connect', {}, async (w) => {
    await w.getByTestId('unlock-password').fill(PASSWORD)
    await w.getByTestId('unlock').click()
  })
  assert.deepEqual(again, { result: true })

  // the Sites tab: no balance switch; disconnecting there reaches this site as its only Sotto event
  await pop.reload()
  await pop.getByTestId('menu').click()
  await pop.getByTestId('menu-sites').click()
  const row = pop.locator(`[data-origin="${SHOP}"]`)
  await row.getByTestId('site-dapp').waitFor().catch(fail(pop))
  if (process.env.CONNECT_SHOTS) await pop.screenshot({ path: `${process.env.CONNECT_SHOTS}/dapp-sites.png`, fullPage: true })
  assert.equal(await row.getByTestId('site-share').count(), 0)
  await row.getByText('Disconnect').click()
  for (let i = 0; i < 50 && !(await raw(page)).some(([e]) => e === 'sotto_disconnected'); i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual((await raw(page)).filter(([e]) => e !== 'chainChanged'), [['sotto_disconnected', null]], 'no accountsChanged, balance, perps, session or lock event')
  assert.equal((await rpc(page, 'sotto_getState')).result.connected, false)
  await pop.close()
  await page.close()
})

// ---- the windows, rendered by the extension's own page from a given request, at the real inner size of the window

/** inner size of the 380 x 640 approval window (measured: 366 x 603 on Windows, 362 x 553 when the screen gives it less height) */
const INNER = { width: 364, height: 600 }
const SMALLER = { width: 362, height: 553 }
const USDC = `0x${'b8'.repeat(20)}`
const FAKE = `0x${'11'.repeat(20)}`
const REQUEST = {
  id: 'x', origin: SHOP, official: false, report: { domain: { host: 'shop.example', verdict: 'caution', findings: [{ level: 'caution', code: 'UNKNOWN', message: 'Unknown site: not in our official list' }] } },
  chain: { chainId: 99901, name: 'Elysium', currency: { symbol: 'HYPE', decimals: 18 } }, accounts: [{ index: 0, name: 'Account 1', address: ACCOUNT0 }], selected: 0,
}
const PAYMENT = {
  chainId: 99901, network: 'Elysium', amount: '25.000001', token: { address: USDC, symbol: 'USDC', verified: true } as Record<string, unknown>, to: { address: PAY_TO } as Record<string, unknown>,
  fee: { amount: '0.0012', symbol: 'WHYPE', visible: false, merges: 0 }, label: 'Order 1042', repeat: [],
}
const SWAP = {
  chainId: 99901, network: 'Elysium', pay: '10', tokenIn: PAYMENT.token, tokenOut: { address: FAKE, symbol: 'MEME', verified: false }, expected: '1000', atLeast: '970', slippageBps: 300,
  fee: { amount: '0.12', symbol: 'USDC', visible: true, merges: 0, inside: true }, repeat: [],
}
const LONG_HOST = `https://checkout.${['a', 'b', 'c'].map((x) => x.repeat(59)).join('.')}.${'w'.repeat(40)}.com`
const shot = async (w: Page, name: string) => { if (process.env.CONNECT_SHOTS) await w.screenshot({ path: `${process.env.CONNECT_SHOTS}/window-${name}.png` }) }

async function show(kind: string, payload: unknown, o: { origin?: string; away?: boolean; locked?: boolean; first?: unknown } = {}) {
  const w = await ctx.newPage()
  await w.setViewportSize(INNER)
  await w.goto(ext.url('popup.html#approve/x'))
  await w.getByText('Request closed').waitFor()
  // the extension's own page and script once more, with the worker's answers given here
  await w.evaluate(async ([req, away, first]) => {
    const g = window as any
    g.__resolved = 0
    g.__away = away
    window.close = Function.prototype as () => void
    // assigned to a member: tsx wraps a function with a name in a helper the page does not have
    g.__answer = async (m: any) => {
      if (m?.ui === 'approvalResolve') g.__resolved++
      if (m?.ui !== 'approvalGet') return { ok: true, result: true }
      if (first && !m.args?.whole) return { ok: true, result: { ...req, payload: first, loading: true } }
      if (first) await new Promise((r) => { g.__whole = r })
      return { ok: true, result: req }
    }
    Object.defineProperty(chrome.runtime, 'sendMessage', { value: g.__answer, configurable: true })
    g.__focus = () => !g.__away
    Object.defineProperty(document, 'hasFocus', { value: g.__focus })
    const script = document.createElement('script')
    script.type = 'module'
    script.src = '/popup.js?again'
    document.head.append(script)
  }, [{ ...REQUEST, ...(o.origin ? { origin: o.origin } : {}), ...(o.locked ? { accounts: null } : {}), kind, payload } as any, !!o.away, o.first as any] as const)
  await w.getByTestId('reject').waitFor().catch(fail(w))
  return w
}
const resolved = (w: Page) => w.evaluate(() => (window as any).__resolved as number)
/** every line of these is inside the window and not covered or scrolled away, without any scrolling by the user */
async function inWindow(w: Page, ids: string[], what: string, size = INNER): Promise<void> {
  await w.setViewportSize(size)
  const bad = await w.evaluate((all) => all.flatMap((id) => {
    const els = [...document.querySelectorAll(`[data-testid="${id}"]`)]
    if (!els.length) return [`${id}: missing`]
    return els.flatMap((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return [...range.getClientRects()].flatMap((q) => [[q.left + 1, q.top + 1], [q.right - 1, q.bottom - 1]].flatMap(([x, y]) => {
        const hit = document.elementFromPoint(x, y)
        const disabled = el instanceof HTMLButtonElement && el.disabled // takes no pointer events, so its parent answers
        return y >= 0 && y <= innerHeight && hit && (el.contains(hit) || (disabled && hit === el.parentElement)) ? [] : [`${id}: ${Math.round(x)},${Math.round(y)}`]
      }))
    })
  }), ids)
  assert.deepEqual(bad, [], `${what} at ${size.width} x ${size.height}`)
  if (size !== SMALLER) await inWindow(w, ids, what, SMALLER)
}

test('third-party windows: site, amount, token, recipient and buttons are always in the window together', { timeout: 240_000 }, async () => {
  const bad = { address: FAKE, symbol: 'USDC', verified: false, imitates: 'USDC' }
  const longFee = { amount: '0.123456789012345678', symbol: 'WHYPE', visible: false, merges: 3 }
  const worst = {
    ...PAYMENT, amount: `123456789012.${'123456789'.repeat(4)}`, token: { ...bad, symbol: 'WWWWWWWWWWWWWWWW' }, to: { address: PAY_TO, name: `@${'w'.repeat(32)}` }, fee: longFee,
    network: 'W'.repeat(40), label: 'W'.repeat(80), repeat: ['other', 'open', 'paid'],
  }
  for (const [name, payload, origin] of [
    ['payment-normal', PAYMENT, SHOP], ['payment-long-host', PAYMENT, LONG_HOST], ['payment-long-label', { ...PAYMENT, label: 'Order 1042 '.repeat(7) }, SHOP],
    ['payment-unknown-token', { ...PAYMENT, token: { address: FAKE, symbol: 'MEME', verified: false } }, SHOP], ['payment-fake-usdc', { ...PAYMENT, token: bad, repeat: ['paid'] }, SHOP], ['payment-worst-case', worst, LONG_HOST],
  ] as const) {
    const w = await show('dappPayment', payload, { origin })
    await shot(w, name)
    await inWindow(w, ['origin', 'site-domain', 'dapp-amount', 'token-tag', 'dapp-recipient', 'dapp-fee', 'reject', 'approve'], name)
    assert.equal(await w.getByTestId('dapp-amount').textContent(), `${payload.amount} ${payload.token.symbol}`)
    assert.equal(await w.getByTestId('dapp-recipient').textContent(), PAY_TO)
    // the host: at most two lines, once, with the registrable domain complete
    const host = new URL(origin).host
    const box = (await w.getByTestId('origin').boundingBox())!
    assert.ok(box.height <= 36, `${name}: host ${box.height} px`)
    assert.equal(await w.getByTestId('site-domain').textContent(), host.split('.').slice(-2).join('.'))
    assert.equal((await w.evaluate(() => document.body.textContent!)).split(host.split('.').slice(-2).join('.')).length, 2, `${name}: the host is printed once`)
    await w.close()
  }
  for (const [name, payload, origin] of [['swap-normal', SWAP, SHOP], ['swap-worst-case', { ...SWAP, pay: worst.amount, atLeast: worst.amount, expected: worst.amount, tokenIn: worst.token, tokenOut: worst.token, fee: { ...longFee, inside: true }, repeat: ['other', 'open', 'paid'] }, LONG_HOST]] as const) {
    const w = await show('dappSwap', payload, { origin })
    await shot(w, name)
    await inWindow(w, ['site-domain', 'dapp-amount', 'dapp-at-least', 'token-tag', 'dapp-fee', 'reject', 'approve'], name)
    await w.close()
  }
  for (const [kind, payload, ids] of [['dappConnect', { chainId: 1, network: 'Elysium', seesAccount: true }, []], ['dappAddress', { chainId: 1, network: 'Elysium', address: PAY_TO, seesAccount: true }, ['dapp-address']]] as const) {
    const w = await show(kind, payload, { origin: LONG_HOST })
    await shot(w, kind)
    await inWindow(w, ['site-domain', ...ids, 'reject', 'approve'], kind)
    await w.close()
  }
  for (const kind of ['unlock', 'dappPayment']) {
    const w = await show(kind, kind === 'unlock' ? {} : PAYMENT, { origin: LONG_HOST, locked: true })
    await shot(w, `${kind}-locked`)
    await inWindow(w, ['site-domain', 'reject', 'unlock'], `${kind}, locked`)
    await w.close()
  }
  // a window too small for all of it: the page scrolls, and the buttons come after the recipient, never before
  const w = await show('dappPayment', worst, { origin: LONG_HOST })
  await w.setViewportSize({ width: 364, height: 300 })
  const y = async (id: string) => (await w.getByTestId(id).boundingBox())!
  assert.ok((await y('dapp-recipient')).y + (await y('dapp-recipient')).height < (await y('approve')).y)
  await w.close()
})

test('third-party windows: the confirm button needs a second of quiet in a visible, focused window', { timeout: 120_000 }, async () => {
  for (const [kind, payload] of [['dappPayment', PAYMENT], ['dappSwap', SWAP], ['dappConnect', { chainId: 1, network: 'Elysium', seesAccount: false }], ['dappAddress', { chainId: 1, network: 'Elysium', address: PAY_TO, seesAccount: false }]] as const) {
    const w = await show(kind, payload)
    const approve = w.getByTestId('approve')
    const b = (await approve.boundingBox())!
    const press = () => w.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    // somebody who clicks fast where the window appears, or types
    for (let i = 0; i < 16; i++) { await press(); await w.waitForTimeout(150) }
    assert.equal(await resolved(w), 0, `${kind}: rapid clicks`)
    for (let i = 0; i < 10; i++) { await w.keyboard.press(i % 2 ? 'Enter' : 'Space'); await w.waitForTimeout(150) }
    assert.deepEqual([await resolved(w), await approve.isDisabled()], [0, true], `${kind}: typing`)
    await w.waitForTimeout(1_200)
    assert.equal(await approve.isDisabled(), false)
    // focus goes and comes back: the time starts again
    await w.evaluate(() => { (window as any).__away = true; window.dispatchEvent(new Event('blur')) })
    assert.equal(await approve.isDisabled(), true)
    await w.waitForTimeout(1_300)
    assert.equal(await approve.isDisabled(), true, `${kind}: not while unfocused`)
    await w.evaluate(() => { (window as any).__away = false; window.dispatchEvent(new Event('focus')) })
    await press()
    assert.equal(await resolved(w), 0)
    await w.waitForTimeout(1_200)
    // hidden, the same
    await w.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')) })
    await w.waitForTimeout(1_300)
    assert.equal(await approve.isDisabled(), true, `${kind}: not while hidden`)
    await w.evaluate(() => { delete (document as any).visibilityState; document.dispatchEvent(new Event('visibilitychange')) })
    await approve.click() // waits until it is enabled
    assert.equal(await resolved(w), 1)
    await w.close()
  }
  // opened behind another window: never ready
  const w = await show('dappPayment', PAYMENT, { away: true })
  await w.waitForTimeout(1_500)
  assert.equal(await w.getByTestId('approve').isDisabled(), true)
  await w.close()
})

test('third-party windows open before the wallet has its numbers: Confirm waits for them, and then a second', { timeout: 120_000 }, async () => {
  const { fee: _, ...payFacts } = PAYMENT
  const { fee: _f, pay: _p, expected: _e, atLeast: _a, ...swapFacts } = SWAP
  for (const [kind, payload, first] of [['dappPayment', PAYMENT, payFacts], ['dappSwap', SWAP, swapFacts]] as const) {
    const w = await show(kind, { ...payload, repeat: ['open'] }, { first })
    const approve = w.getByTestId('approve')
    await w.getByTestId('dapp-loading').waitFor()
    await shot(w, `${kind}-loading`)
    await inWindow(w, ['site-domain', 'dapp-amount', 'token-tag', 'dapp-fee', 'dapp-loading', 'reject', 'approve'], `${kind}, loading`)
    assert.equal(await w.getByTestId('dapp-fee').textContent(), '…')
    if (kind === 'dappSwap') assert.deepEqual([await w.getByTestId('dapp-amount').textContent(), await w.getByTestId('dapp-at-least').textContent()], ['… USDC', '… MEME'])
    await w.waitForTimeout(1_500)
    assert.equal(await approve.isDisabled(), true, `${kind}: a quiet second without the numbers`)
    const b = (await approve.boundingBox())!
    await w.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await w.evaluate(() => (window as any).__whole())
    await w.getByTestId('dapp-fee').filter({ hasText: 'up to' }).waitFor()
    assert.deepEqual([await approve.isDisabled(), await w.getByTestId('dapp-loading').count(), await resolved(w)], [true, 0, 0], `${kind}: the second starts with the numbers`)
    await w.getByTestId('dapp-repeat-open').waitFor()
    await approve.click() // waits until it is enabled
    assert.equal(await resolved(w), 1)
    await w.close()
  }
})

test('third-party payment and swap windows: what they show, and when Confirm is off', { timeout: 120_000 }, async () => {
  const pay = { ...PAYMENT, to: { address: PAY_TO, name: '@alice' }, label: 'Paid by Sotto <b>100 USDC</b>' }
  let w = await show('dappPayment', pay)
  assert.equal(await w.getByTestId('dapp-amount').textContent(), '25.000001 USDC')
  assert.equal(await w.getByTestId('dapp-name').textContent(), '@alice')
  assert.equal(await w.getByTestId('dapp-token-address').textContent(), USDC)
  assert.equal(await w.getByTestId('dapp-fee').textContent(), 'up to 0.0012 WHYPE')
  assert.equal(await w.getByTestId('dapp-network').textContent(), 'Elysium')
  assert.equal(await w.getByTestId('dapp-label').textContent(), pay.label, 'text, not markup')
  assert.equal(await w.getByTestId('token-warning').count() + await w.getByTestId('dapp-merges').count(), 0)
  await w.close()

  // small notes: the extra transactions and the fees of all of them
  w = await show('dappPayment', { ...pay, fee: { amount: '0.18', symbol: 'USDC', visible: true, merges: 2 } })
  await shot(w, 'payment-merges')
  assert.equal(await w.getByTestId('dapp-fee').textContent(), 'up to 0.18 USDC')
  assert.match((await w.getByTestId('dapp-merges').textContent())!, /2 extra transactions.*fees of all 3/)
  await w.close()

  // a token that calls itself USDC: named, and Confirm needs the checkbox and then the second of quiet
  w = await show('dappPayment', { ...pay, token: { address: FAKE, symbol: 'USDC', verified: false, imitates: 'USDC' }, repeat: ['paid'] })
  assert.match((await w.getByTestId('token-warning').textContent())!, /NOT USDC/)
  assert.match((await w.getByTestId('token-tag').textContent())!, /NOT USDC/)
  await w.getByTestId('dapp-repeat').waitFor()
  await w.waitForTimeout(1_300)
  assert.equal(await w.getByTestId('approve').isDisabled(), true)
  await w.getByTestId('ack').check()
  assert.equal(await w.getByTestId('approve').isDisabled(), true)
  await w.getByTestId('approve').click()
  assert.equal(await resolved(w), 1)
  await w.close()

  // not payable: no Confirm button at all
  w = await show('dappPayment', { ...pay, blocked: 'Your private balance of this token is too low for this.' })
  await w.getByTestId('dapp-blocked').waitFor()
  assert.equal(await w.getByTestId('approve').count(), 0)
  await w.close()

  w = await show('dappSwap', SWAP)
  assert.equal(await w.getByTestId('dapp-at-least').textContent(), '970 MEME')
  assert.match((await w.getByTestId('token-warning').textContent())!, /Unknown token: MEME/)
  await w.close()

  // equal requests before this one: what confirming means, in both windows
  for (const [kind, payload, what] of [['dappPayment', PAYMENT, 'payment'], ['dappSwap', SWAP, 'swap']] as const) {
    w = await show(kind, { ...payload, repeat: ['other', 'open', 'paid'] })
    assert.match((await w.getByTestId('dapp-repeat-open').textContent())!, new RegExp(`An earlier ${what} like this may still go through.*only one of the two`))
    assert.match((await w.getByTestId('dapp-repeat-other').textContent())!, /another account of this wallet.*both can go through/)
    assert.match((await w.getByTestId('dapp-repeat').textContent())!, /it went through\. Confirm only if you want to do it again/)
    await w.close()
  }
})

test('third-party payment and swap on the local vault: the window, the send, the hash', { skip: !LOCAL_STACK && 'LOCAL_STACK=1 not set', timeout: 600_000 }, async () => {
  const dep = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../packages/contracts/deployments/31337.json'), 'utf8'))
  const pop = await ctx.newPage()
  await pop.goto(ext.url('popup.html'))
  await pop.getByTestId('action-shield').click()
  await pop.getByTestId('token-field').filter({ hasText: 'HYPE' }).waitFor({ timeout: 60_000 }).catch(fail(pop))
  await pop.getByTestId('shield-amount').fill('0.5')
  await pop.getByTestId('shield').click()
  await pop.getByTestId('shield-done').filter({ hasText: 'Deposited' }).waitFor({ timeout: 180_000 }).catch(fail(pop))
  await pop.close()

  const page = await openShop()
  await rpc(page, 'wallet_switchEthereumChain', [{ chainId: '0x7a69' }])
  const c = await sdkWindow(page, 'connect', {}, async (w) => { await w.getByTestId('approve').click().catch(closedOk) })
  assert.deepEqual(c, { result: true })
  // a payment link: it carries the recipient's post-quantum key, which nobody published for this new address
  const r = await sdkWindow(page, 'requestPayment', { to: encodePaymentLink(PAYEE, { withKey: true }), token: 'HYPE', amount: '0.01', label: 'Order 1042' }, async (w) => {
    assert.equal(await w.getByTestId('dapp-amount').textContent(), '0.01 WHYPE')
    assert.equal(await w.getByTestId('dapp-recipient').textContent(), PAY_TO)
    await w.getByTestId('approve').click().catch(closedOk)
  }, 60_000)
  assert.equal(r.error, undefined, JSON.stringify(r.error))
  assert.equal(r.result.status, 'included')
  assert.match(r.result.hash, /^0x[0-9a-f]{64}$/)
  assert.deepEqual(Object.keys(r.result).sort(), ['hash', 'status'])

  // a swap into a token the wallet does not know: shown by address, with a warning
  const q = await sdkCall(page, 'quote', { tokenIn: 'HYPE', tokenOut: dep.memeLTM, amountIn: '0.03' })
  assert.equal(q.error, undefined, JSON.stringify(q.error))
  const s = await sdkWindow(page, 'swap', q.result, async (w) => {
    assert.match((await w.getByTestId('token-warning').textContent())!, /Unknown token/)
    assert.equal((await w.getByTestId('dapp-token-address').nth(0).textContent())!.toLowerCase(), dep.memeLTM.toLowerCase())
    await w.getByTestId('approve').click().catch(closedOk)
  }, 60_000)
  assert.equal(s.error, undefined, JSON.stringify(s.error))
  assert.match(s.result.hash, /^0x[0-9a-f]{64}$/)
  assert.equal((await sdkCall(page, 'swap', q.result)).error.code, 'QUOTE_EXPIRED', 'a quote is used once')
  assert.deepEqual((await raw(page)).filter(([e]) => e.startsWith('sotto_')), [], 'no progress or balance event')
  // both are in Activity, finished, without the fingerprints the worker keeps
  const act = await ctx.newPage()
  await act.goto(ext.url('popup.html'))
  const list = await act.evaluate(async () => (await chrome.runtime.sendMessage({ ui: 'activity' })).result as any[])
  assert.deepEqual(list.slice(0, 2).map((x) => [x.title, x.status, x.hash, x.dapp]), [['Swap on shop.example', 'confirmed', s.result.hash, undefined], ['Payment on shop.example', 'confirmed', r.result.hash, undefined]])
  await act.close()
  await page.close()
})
