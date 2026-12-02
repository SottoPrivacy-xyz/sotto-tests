/**
 * Mainnet speed driver: the WEBSITE with its own site wallet (keys in the browser worker), against the public
 * services. Drives the real UI like a user and reads the page's speed log (window.__sottoSpeed, enabled with
 * localStorage 'sotto.speedlog' = '1'); one JSON line per action in docs/speed/site-<label>.jsonl.
 *
 *   SITE_URL=<site build> SOTTO_SPEED_SECRET=<wallet json> node --import tsx test/speed/site.ts <action> <n> [label]
 *   actions: ticket-buy | ticket-sell | swap-w2u | swap-u2w | send | withdraw | setup | stock (stay on the meme panel)
 *
 * "click" = the driver's click on the submit button, after the form is filled and (for swap / send / withdraw) its
 * proof was prepared while the form was edited (the page shows "Ready"). Quick buy / sell run in the site wallet's
 * quick session (no confirm sheet within the limits). The browser profile is a temporary folder, deleted at the end.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { Page, BrowserContext } from 'playwright'
import { testWallet, freshWithdrawAddress, record, MEME, ROOT, sleep, type SpeedEntry } from './lib'

const localBrowsers = resolve(import.meta.dirname, '../../.playwright-browsers')
const { existsSync } = await import('node:fs')
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(localBrowsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = localBrowsers
const { chromium } = await import('playwright')

if (!process.env.SITE_URL) throw new Error('SITE_URL is not set')
const SITE = process.env.SITE_URL.replace(/\/+$/, '')
const [action = 'setup', nArg = '1', label = 'after'] = process.argv.slice(2)
const OUT = resolve(process.env.SOTTO_SPEED_OUT ?? `${ROOT}/docs/speed/site-${label}.jsonl`)
const W = testWallet()
const base = { path: 'site', label, action }

// a persistent profile for the whole run (the site wallet lives in IndexedDB); SOTTO_SPEED_PROFILE keeps it between runs
const profile = process.env.SOTTO_SPEED_PROFILE ?? mkdtempSync(join(tmpdir(), 'sotto-speed-site-'))
const ctx: BrowserContext = await chromium.launchPersistentContext(profile, { headless: !process.env.HEADED, viewport: { width: 1400, height: 1000 } })
const page: Page = ctx.pages()[0] ?? (await ctx.newPage())
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)))

async function speedLog(): Promise<SpeedEntry[]> {
  return page.evaluate(() => ((window as any).__sottoSpeed ?? []) as any[])
}

/** the next speed-log entry after `from` entries (the action finished), or null after `ms` */
async function nextEntry(from: number, ms = 120_000): Promise<SpeedEntry | null> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const log = await speedLog().catch(() => [])
    if (log.length > from) return log[from]
    await sleep(100)
  }
  return null
}

/** import the test phrase into the site wallet (once per profile) and unlock it */
async function ensureWallet() {
  await page.goto(`${SITE}/app/account`, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => localStorage.setItem('sotto.speedlog', '1'))
  const st = await siteCall('status')
  if (!st.result?.wallets?.length) {
    const r = await siteCall('import', { phrase: W.phrase, password: W.password, name: 'Speed test' })
    if (r.error) throw new Error(`import: ${r.error}`)
  }
  await page.reload({ waitUntil: 'domcontentloaded' })
  const pw = page.getByTestId('site-unlock-password')
  if (await pw.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)) {
    await pw.fill(W.password)
    await page.getByTestId('site-unlock').click()
  }
  await page.getByText(W.privateAddress.slice(0, 12)).first().waitFor({ timeout: 60_000 }).catch(() => {})
}

/** one request to a SEPARATE helper worker over the same IndexedDB (status / import only, before the page's wallet runs) */
async function siteCall(method: string, params?: unknown): Promise<any> {
  return page.evaluate(async ([m, p]) => {
    const w = new Worker('/wallet/worker.js', { type: 'module' })
    try {
      return await new Promise((resolve) => {
        w.onmessage = (e) => { if (e.data?.id === 1) resolve(e.data) }
        w.postMessage({ id: 1, kind: 'site', method: m, params: p })
      })
    } finally {
      w.terminate()
    }
  }, [method, params] as const)
}

/** open a page of the app; a full navigation restarts the wallet worker, which comes up locked: unlock it */
async function go(path: string) {
  await page.goto(`${SITE}${path}`, { waitUntil: 'domcontentloaded' })
  const pw = page.getByTestId('site-unlock-password')
  if (await pw.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)) {
    await pw.fill(W.password)
    await page.getByTestId('site-unlock').click()
    await pw.waitFor({ state: 'hidden', timeout: 60_000 })
  }
}

/** the meme panel with an unlocked site wallet and a live quick session (unlock on the account page, then an in-app
 * navigation so the wallet worker keeps running; start the trading session if the panel offers it) */
async function memePanel() {
  await go('/app/account')
  await page.evaluate((path) => (window as any).next.router.push(path), `/app/memes/${MEME}`)
  const form = page.locator('form').filter({ has: page.getByTestId('meme-trade-submit') }).first()
  await form.waitFor({ timeout: 60_000 })
  // the site wallet starts its quick session (within the user's limits) on its own after unlock; only without one
  // the panel's "Start trading session" dialog is used (one approval)
  if (!(await form.getByText('Session active').waitFor({ timeout: 12_000 }).then(() => true, () => false))) {
    await form.getByText('Start trading session').click()
    const dlg = page.getByRole('dialog').filter({ hasText: 'Trading session' })
    if (await dlg.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) await dlg.getByRole('button', { name: /^Approve/ }).click()
    const sheet = page.locator('dialog[aria-labelledby="confirm-title"][open]')
    if (await sheet.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)) await sheet.getByRole('button', { name: 'Confirm', exact: true }).click()
    await form.getByText('Session active').waitFor({ timeout: 30_000 })
  }
  return form
}

async function memeTrade(side: 'buy' | 'sell') {
  const form = await memePanel()
  await form.getByRole('button', { name: side === 'buy' ? 'Buy' : 'Sell', exact: true }).first().click()
  if (side === 'buy') await form.getByRole('group', { name: 'Amount in HYPE' }).getByRole('button', { name: '0.1', exact: true }).click()
  else await form.getByRole('group', { name: 'Share of position' }).getByRole('button', { name: 'All', exact: true }).click()
  // the trade panel watches quotes + warms the wallet while it is open and keeps the selected quick buy / sell proved
  // ahead (option F): wait until the button shows ready (a ticket or the prepared swap; data-ready="1"), at most
  // SOTTO_SPEED_READY_MS (default 60 s), then click anyway (the click then proves: path 'fallback')
  const submit = page.getByTestId('meme-trade-submit')
  await submit.waitFor({ state: 'visible' })
  const t0 = Date.now()
  await sleep(2_000)
  const ready = await page.locator('[data-testid=meme-trade-submit][data-ready="1"]')
    .waitFor({ timeout: Number(process.env.SOTTO_SPEED_READY_MS ?? 60_000) }).then(() => true, () => false)
  const readyWaitMs = Date.now() - t0
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await submit.click()
  const e = await nextEntry(before)
  return record(OUT, base, clickAt, e, { readyWaitMs, readyBeforeClick: ready })
}

async function openAction(key: 'swap' | 'send' | 'withdraw') {
  await go('/app/account')
  await page.getByTestId(`action-${key}`).click()
  return page.locator('dialog[open]').last()
}

async function swap(dir: 'w2u' | 'u2w') {
  const dlg = await openAction('swap')
  await dlg.getByLabel('From').selectOption({ label: dir === 'w2u' ? 'HYPE' : 'USDC' }).catch(async () => dlg.getByLabel('From').selectOption({ label: dir === 'w2u' ? 'WHYPE' : 'USDC' }))
  await dlg.getByLabel('To').selectOption({ label: dir === 'w2u' ? 'USDC' : 'HYPE' }).catch(async () => dlg.getByLabel('To').selectOption({ label: dir === 'w2u' ? 'USDC' : 'WHYPE' }))
  await dlg.getByLabel(/^Amount in /).fill(dir === 'w2u' ? '0.02' : '1')
  const t0 = Date.now()
  await dlg.locator('[data-testid=swap-prepared][data-ready="1"]').waitFor({ timeout: 120_000 })
  const prepareMs = Date.now() - t0
  const before = (await speedLog()).length
  const buttonAt = Date.now()
  await dlg.getByRole('button', { name: /^Swap privately/ }).click()
  // outside a trading session a swap asks for confirmation in the site wallet's sheet (same rule as before): the
  // user's commit is the Confirm click, so the clock starts there; the sheet's own time is recorded separately
  const sheet = page.locator('dialog[aria-labelledby="confirm-title"][open]')
  let clickAt = buttonAt
  let sheetMs: number | null = null
  if (await sheet.waitFor({ state: 'visible', timeout: 6_000 }).then(() => true, () => false)) {
    sheetMs = Date.now() - buttonAt
    clickAt = Date.now()
    await sheet.getByRole('button', { name: 'Confirm', exact: true }).click()
  }
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs, confirmSheet: sheetMs !== null, sheetShownAfterMs: sheetMs })
}

async function send() {
  const dlg = await openAction('send')
  await dlg.getByPlaceholder('sotto1… or @name').fill(W.privateAddress)
  await dlg.locator('select').first().selectOption({ index: 0 })
  await dlg.getByPlaceholder('0.0').fill('0.01')
  const t0 = Date.now()
  await dlg.locator('[data-testid=send-prepared][data-ready="1"]').waitFor({ timeout: 120_000 })
  const prepareMs = Date.now() - t0
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await dlg.getByRole('button', { name: 'Send privately' }).click()
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs })
}

async function withdraw() {
  const dlg = await openAction('withdraw')
  await dlg.getByTestId('withdraw-amount').fill('0.01')
  await dlg.getByTestId('withdraw-to').fill(freshWithdrawAddress(W))
  const fresh = dlg.getByTestId('withdraw-fresh')
  if (!(await fresh.isChecked())) await fresh.check()
  const t0 = Date.now()
  await dlg.locator('[data-testid=withdraw-prepared][data-ready="1"]').waitFor({ timeout: 120_000 })
  const prepareMs = Date.now() - t0
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await dlg.getByTestId('withdraw-submit').click()
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs })
}

try {
  await ensureWallet()
  for (let i = 0; i < Number(nArg); i++) {
    try {
      if (action === 'ticket-buy') await memeTrade('buy')
      else if (action === 'ticket-sell') await memeTrade('sell')
      else if (action === 'swap-w2u') await swap('w2u')
      else if (action === 'swap-u2w') await swap('u2w')
      else if (action === 'send') await send()
      else if (action === 'withdraw') await withdraw()
      else if (action === 'setup') { console.log('wallet ready'); break }
      else if (action === 'stock') {
        // open the meme trade panel and stay (the site wallet proves its quick-buy tickets in the background), no trade
        await memePanel()
        await sleep(Number(process.env.SOTTO_SPEED_STOCK_MS ?? 90_000))
        console.log('ticket stock:', (await page.locator('body').innerText()).match(/tickets? ready: *[0-9…]+/i)?.[0] ?? '(no stock line)')
        break
      }
      else throw new Error(`unknown action ${action}`)
    } catch (e) {
      console.log(`${action} driver error: ${String((e as Error).message).split('\n')[0].slice(0, 200)}`)
      await page.screenshot({ path: resolve(W.dir, `site-${action}-${Date.now()}.png`) }).catch(() => {})
    }
    await sleep(3_000)
  }
} finally {
  await ctx.close()
  if (!process.env.SOTTO_SPEED_PROFILE) rmSync(profile, { recursive: true, force: true })
}
