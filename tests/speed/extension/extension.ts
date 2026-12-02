/**
 * Mainnet speed driver: the EXTENSION popup (dev build with mainnet service URLs: SOTTO_INDEXER_URL / RELAYER / KEEPER /
 * HL_PROXY = the public Sotto services, `pnpm build:live`), driven like a user, reading the popup's speed log
 * (window.__sottoSpeed). One JSON line per action in docs/speed/extension-<label>.jsonl.
 *
 *   SOTTO_SPEED_SECRET=<wallet json> node --import tsx test/speed/extension.ts <action> <n> [label]
 *   actions: ticket-buy | ticket-sell | swap-w2u | swap-u2w | send | withdraw | setup
 *
 * "click" = the driver's click on the action button after the form is filled and its proof prepared (send / swap /
 * withdraw show "Ready"); the trade card warms the wallet while open. Profile: a temporary folder, deleted at the end.
 */
import { resolve } from 'node:path'
import type { Page } from 'playwright'
import { mkdirSync, existsSync } from 'node:fs'
import { launch, importPhrase, DIST, type Ext } from '../e2e/harness'
import { testWallet, freshWithdrawAddress, record, MEME, ROOT, dep, sleep, type SpeedEntry } from './lib'

const [action = 'setup', nArg = '1', label = 'after'] = process.argv.slice(2)
const OUT = resolve(process.env.SOTTO_SPEED_OUT ?? `${ROOT}/docs/speed/extension-${label}.jsonl`)
const W = testWallet()
const base = { path: 'extension', label, action }

/**
 * SOTTO_SPEED_EXT_PROFILE: a persistent browser profile (the imported wallet and its synced private state survive
 * between runs, like a user's browser); without it a temporary profile per run (the e2e harness).
 */
async function launchPersistent(dir: string): Promise<Ext & { fresh: boolean }> {
  const fresh = !existsSync(dir)
  mkdirSync(dir, { recursive: true })
  const { chromium } = await import('playwright')
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: 'chromium', headless: !process.env.HEADED,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  })
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
  const id = new URL(sw.url()).host
  return { ctx, id, fresh, url: (path) => `chrome-extension://${id}/${path}`, close: () => ctx.close() }
}
const PROFILE = process.env.SOTTO_SPEED_EXT_PROFILE
const ext: Ext & { fresh?: boolean } = PROFILE ? await launchPersistent(PROFILE) : await launch()
let pop!: Page

async function speedLog(): Promise<SpeedEntry[]> {
  return pop.evaluate(() => ((window as any).__sottoSpeed ?? []) as any[])
}
async function nextEntry(from: number, ms = 120_000): Promise<SpeedEntry | null> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const log = await speedLog().catch(() => [])
    if (log.length > from) return log[from]
    await sleep(100)
  }
  return null
}

async function openPrivate() {
  pop = await ext.ctx.newPage()
  await pop.goto(ext.url('popup.html'))
  await pop.evaluate(() => chrome.storage.local.set({ 'sotto.speedlog': '1' }))
  await pop.reload()
  await pop.getByRole('button', { name: 'Private', exact: true }).click()
  await pop.getByTestId('private-balances').waitFor({ timeout: 120_000 })
  // the popup re-renders (and closes open cards) when its sync finishes: start once it is done
  await pop.getByText('Syncing your private balance').waitFor({ state: 'hidden', timeout: 180_000 }).catch(() => {})
  await sleep(1_500)
}

/**
 * Open a form card, fill it and wait for its prepared proof. The popup re-renders its forms after a balance sync
 * (closing open cards and cancelling their prepared proofs), so a card that closes is opened and filled again.
 * Returns the time from the last fill to "Ready" (ms).
 */
async function prepareForm(openId: string, fill: () => Promise<void>, preparedId: string): Promise<number> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const card = pop.locator('details').filter({ has: pop.getByTestId(openId) })
    if (!(await card.evaluate((d) => (d as HTMLDetailsElement).open).catch(() => false))) await pop.getByTestId(openId).click()
    await fill()
    const t0 = Date.now()
    const end = t0 + 90_000
    while (Date.now() < end) {
      if (!(await card.evaluate((d) => (d as HTMLDetailsElement).open).catch(() => false))) break // re-rendered: again
      if (await pop.locator(`[data-testid=${preparedId}][data-ready="1"]`).count()) return Date.now() - t0
      await sleep(200)
    }
  }
  throw new Error(`${preparedId}: never ready`)
}

async function trade(side: 'buy' | 'sell') {
  await pop.getByTestId('open-trade').click()
  await pop.getByTestId('trade-token').fill(MEME)
  // the trade card warms the wallet (quotes for this token, relayer keep-alive) and keeps the quick buy (0.1 HYPE,
  // the default size) / quick sell (100 %) proved ahead while open (option F): wait until the button shows ready
  // (a ticket or the prepared swap; data-ready="1"), at most SOTTO_SPEED_READY_MS (default 60 s), then click anyway
  const btn = pop.getByTestId(side === 'buy' ? 'buy-0.1' : 'sell-100')
  await btn.waitFor({ state: 'visible', timeout: 60_000 })
  const t0 = Date.now()
  await sleep(2_000)
  const ready = await pop.locator(`[data-testid=${side === 'buy' ? 'buy-0.1' : 'sell-100'}][data-ready="1"]`)
    .waitFor({ timeout: Number(process.env.SOTTO_SPEED_READY_MS ?? 60_000) }).then(() => true, () => false)
  const readyWaitMs = Date.now() - t0
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await btn.click()
  return record(OUT, base, clickAt, await nextEntry(before), { readyWaitMs, readyBeforeClick: ready })
}

async function swap(dir: 'w2u' | 'u2w') {
  const prepareMs = await prepareForm('open-swap', async () => {
    await pop.getByTestId('swap-from').selectOption(dir === 'w2u' ? dep.WHYPE : dep.USDC)
    await pop.getByTestId('swap-to').fill(dir === 'w2u' ? 'USDC' : 'WHYPE')
    await pop.getByTestId('swap-amount').fill(dir === 'w2u' ? '0.02' : '1')
  }, 'swap-prepared')
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await pop.getByTestId('swap').click()
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs })
}

async function send() {
  const prepareMs = await prepareForm('open-send', async () => {
    await pop.getByTestId('send-to').fill(W.privateAddress)
    await pop.getByTestId('send-amount').fill('0.01')
  }, 'send-prepared')
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await pop.getByTestId('send').click()
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs })
}

async function withdraw() {
  const to = freshWithdrawAddress(W)
  const prepareMs = await prepareForm('open-unshield', async () => {
    await pop.getByTestId('unshield-to').fill(to)
    await pop.getByTestId('unshield-amount').fill('0.01')
    const gas = pop.getByTestId('unshield-gasdrop')
    if (!(await gas.isChecked())) await gas.check()
  }, 'unshield-prepared')
  const before = (await speedLog()).length
  const clickAt = Date.now()
  await pop.getByTestId('unshield').click()
  return record(OUT, base, clickAt, await nextEntry(before), { prepareMs })
}

try {
  if (!PROFILE || ext.fresh) await importPhrase(ext, W.phrase, W.password)
  else {
    const p = await ext.ctx.newPage()
    await p.goto(ext.url('popup.html'))
    const pw = p.getByTestId('unlock-password')
    if (await pw.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)) {
      await pw.fill(W.password)
      await p.getByTestId('unlock').click()
      await pw.waitFor({ state: 'hidden', timeout: 60_000 })
    }
    await p.close()
  }
  for (let i = 0; i < Number(nArg); i++) {
    try {
      await openPrivate()
      if (action === 'ticket-buy') await trade('buy')
      else if (action === 'ticket-sell') await trade('sell')
      else if (action === 'swap-w2u') await swap('w2u')
      else if (action === 'swap-u2w') await swap('u2w')
      else if (action === 'send') await send()
      else if (action === 'withdraw') await withdraw()
      else if (action === 'setup') { console.log('wallet ready'); break }
      else throw new Error(`unknown action ${action}`)
    } catch (e) {
      console.log(`${action} driver error: ${String((e as Error).message).split('\n')[0].slice(0, 200)}`)
      await pop?.screenshot({ path: resolve(W.dir, `ext-${action}-${Date.now()}.png`) }).catch(() => {})
    } finally {
      await pop?.close().catch(() => {})
    }
    await sleep(3_000)
  }
} finally {
  await ext.close()
}
