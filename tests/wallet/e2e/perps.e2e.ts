/**
 * Perps screens end to end in Chromium, against a MOCKED Hyperliquid + keeper (Hyperliquid and Relay cannot run
 * locally): two local HTTP servers serve the simulator of test/fakes/perpsBackend.ts, the Hyperliquid one behind the
 * REAL hl-proxy request validation. The extension (dev build, "Local (anvil)" network, its test builder address) is
 * pointed at them in Settings. The one-time account #0 of the public test phrase is seeded with 1,000 USDC on the
 * mock, found with "Find my accounts", then the terminal places a market order and shows the position.
 *
 *   pnpm build:dev && node --import tsx --test test/e2e/perps.e2e.ts      (HEADED=1 to watch)
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Page } from 'playwright'
import { accountsFromMnemonic, perpsAccount } from '@sotto/client'
import { launch, importPhrase, pageText, TEST_PHRASE, type Ext } from './harness'
import { fakeBackend, FAKE_BUILDER } from '../fakes/perpsBackend'

const b = fakeBackend()
const servers: Server[] = []
let ext: Ext
let hlUrl = ''
let keeperUrl = ''

async function serve(handler: (method: string, path: string, body: string) => Promise<{ status: number; body: string }>): Promise<string> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end()
    let body = ''
    for await (const c of req) body += c
    const r = await handler(String(req.method), String(req.url).split('?')[0], body).catch((e) => ({ status: 500, body: JSON.stringify({ error: String(e) }) }))
    res.writeHead(r.status, { ...cors, 'content-type': 'application/json' }).end(r.body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  servers.push(server)
  return `http://localhost:${(server.address() as any).port}`
}

before(async () => {
  hlUrl = await serve(async (_m, path, body) => {
    const r = path === '/info' ? await b.proxy.info(body) : path === '/exchange' ? await b.proxy.exchange(body) : { status: 404, body: '{"error":"not found"}' }
    if (r.status === 400) b.refused.push({ path, status: r.status, body: body.slice(0, 300) })
    return r
  })
  keeperUrl = await serve(async (m, path, body) => {
    const r = await b.keeper.handle(m, path, body ? JSON.parse(body) : undefined)
    return { status: r.status, body: JSON.stringify(r.json) }
  })
  b.hl.requireBuilder = { b: FAKE_BUILDER, f: 25 } // like hl-proxy's REQUIRE_BUILDER: orders without our fee fail
  b.hl.credit(perpsAccount(accountsFromMnemonic(TEST_PHRASE).keys, 0).address, 1000)
  ext = await launch()
  await importPhrase(ext)
})

after(async () => {
  await ext?.close()
  for (const s of servers) s.close()
})

/** PERPS_SHOTS=<dir>: save screenshots of the screens for a visual check */
const shot = async (p: Page, name: string) => { if (process.env.PERPS_SHOTS) await p.screenshot({ path: `${process.env.PERPS_SHOTS}/${name}.png`, fullPage: true }) }
const fail = (p: Page) => async (e: Error) => { throw new Error(`${e.message}\n--- page ---\n${await pageText(p)}`) }

test('perps: settings -> recover the funded one-time account -> terminal market order -> position', { timeout: 300_000 }, async () => {
  const account = perpsAccount(accountsFromMnemonic(TEST_PHRASE).keys, 0).address
  const p = await ext.ctx.newPage()
  p.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_CONNECTION|127\.0\.0\.1:8545/.test(m.text())) console.log('[popup]', m.text()) })
  await p.goto(ext.url('popup.html'))
  await p.getByTestId('total-balance').waitFor()

  // Settings -> Network: the Local network; Settings -> Services: its perps services -> the mocks
  await p.getByTestId('menu').click()
  await p.getByTestId('menu-settings').click()
  await p.getByTestId('set-network').click()
  await p.getByTestId('networks').getByText('Local (anvil)').click()
  await p.getByTestId('total-balance').waitFor()
  await p.getByTestId('menu').click()
  await p.getByTestId('menu-settings').click()
  await p.getByTestId('set-services').click()
  await p.waitForFunction(() => (document.querySelector('[data-testid=hl-proxy-url]') as HTMLInputElement | null)?.value === 'http://localhost:8085')
  await p.getByTestId('hl-proxy-url').fill(hlUrl)
  await p.getByTestId('keeper-url').fill(keeperUrl)
  await p.getByTestId('save-settings').click()
  await p.getByText('Saved').waitFor()
  await p.getByTestId('back').click()
  await p.getByTestId('back').click()

  // Perps tab: no session yet; funding needs the perps bridge + vault, which the local network does not have
  await p.getByTestId('tab-perps').click()
  await p.getByTestId('perps-account').filter({ hasText: '$0.00' }).waitFor({ timeout: 30_000 }).catch(fail(p))
  await p.getByTestId('perps-public-note').waitFor()
  await p.getByTestId('perps-add-funds').click()
  await p.getByTestId('fund-unavailable').waitFor()
  await p.keyboard.press('Escape')

  // restore: account #0 holds 1,000 USDC on (mock) Hyperliquid
  await p.getByTestId('perps-recover').click()
  await p.locator(`[data-testid=perps-address][data-address="${account}"]`).waitFor({ timeout: 60_000 }).catch(fail(p))
  await p.getByTestId('perps-value').filter({ hasText: '$1,000.00' }).waitFor({ timeout: 30_000 }).catch(fail(p))
  // the simple ticket: market chips, leverage slider, Long / Short
  await p.getByTestId('perps-leverage').waitFor()
  await p.getByTestId('perps-long').waitFor()
  await shot(p, 'popup-perps')

  // the full-page terminal
  const t = await ext.ctx.newPage()
  await t.setViewportSize({ width: 1360, height: 900 })
  t.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_CONNECTION/.test(m.text())) console.log('[terminal]', m.text()) })
  await t.goto(ext.url('popup.html#perps'))
  await t.getByTestId('market').first().waitFor({ timeout: 60_000 }).catch(fail(t))
  for (const c of ['perp', 'hip3', 'spot']) {
    await t.getByTestId(`cat-${c}`).click()
    assert.ok(await t.getByTestId('market').count() > 0, `${c} markets listed`)
  }
  await t.getByTestId('cat-all').click()
  await t.getByTestId('market-search').fill('TSLA')
  assert.ok(await t.locator('[data-testid=market][data-coin="xyz:TSLA"]').count() === 1, 'HIP-3 stock found by search')
  await t.getByTestId('market-search').fill('ETH')
  await t.locator('[data-testid=market][data-coin="ETH"]').click()
  await t.getByTestId('market-name').filter({ hasText: 'ETH' }).waitFor()
  await t.getByTestId('market-price').filter({ hasText: /\d/ }).waitFor({ timeout: 20_000 })

  // the $5,000 notional cap is shown clearly
  await t.getByTestId('order-size').fill('6000')
  await t.getByTestId('order-submit').click()
  await t.getByTestId('cap-error').filter({ hasText: '$5,000' }).waitFor({ timeout: 30_000 }).catch(fail(t))
  await shot(t, 'terminal-cap')

  // a $100 long at 5x: the confirmation shows market, asset id and price before anything is signed
  const ordersBefore = b.hl.sent.filter((x) => x.action.type === 'order').length
  await t.getByTestId('order-size').fill('100')
  await t.getByTestId('order-leverage').fill('5')
  await t.getByTestId('order-submit').click()
  await t.getByTestId('order-confirm').waitFor({ timeout: 30_000 }).catch(fail(t))
  assert.match((await t.getByTestId('confirm-market').textContent())!, /^ETH · perp/)
  assert.match((await t.getByTestId('confirm-asset').textContent())!, /ETH · #1$/)
  assert.match((await t.getByTestId('confirm-price').textContent())!, /\d/)
  assert.match((await t.getByTestId('order-confirm').textContent())!, /Confirm: Long ETH at ≈ [\d,.]+/)
  assert.equal(b.hl.sent.filter((x) => x.action.type === 'order').length, ordersBefore, 'nothing signed before the confirmation')
  await shot(t, 'terminal-confirm')
  await t.getByTestId('order-confirm').click()
  await t.getByTestId('order-done').filter({ hasText: 'Filled' }).waitFor({ timeout: 30_000 }).catch(fail(t))
  const pos = t.locator('[data-testid=position][data-coin="ETH"]')
  await pos.waitFor({ timeout: 30_000 }).catch(fail(t))
  const row = await pos.textContent()
  assert.match(row!, /ETH/)
  assert.match(row!, /5x cross/)
  assert.match((await pos.getByTestId('liq').textContent())!, /\d/)

  await shot(t, 'terminal-position')
  const order = b.hl.sent.map((x) => x.action).find((a) => a.type === 'order')
  assert.deepEqual(order.builder, { b: FAKE_BUILDER.toLowerCase(), f: 25 }, 'builder fee attached')
  assert.ok(b.hl.sent.some((x) => x.action.type === 'approveBuilderFee'), 'the account approved the builder fee first')
  assert.ok(b.hl.sent.some((x) => x.action.type === 'userSetAbstraction'), 'standard account mode')

  // the popup tab shows it too, and closes it
  await p.getByTestId('tab-perps').click()
  const small = p.locator('[data-testid=position][data-coin="ETH"]')
  // (the tab re-renders on open; the position comes with the account summary)
  await small.waitFor({ timeout: 30_000 }).catch(fail(p))
  await shot(p, 'popup-position')
  await p.getByTestId('close-ETH').click()
  await p.getByTestId('no-positions').waitFor({ timeout: 30_000 }).catch(fail(p))
  assert.deepEqual(b.refused, [], 'every Hyperliquid request passed the hl-proxy validation')
  await t.close()
  await p.close()
})
