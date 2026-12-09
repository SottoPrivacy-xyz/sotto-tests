/**
 * The v2 wallet screens in Chromium (dev build): accounts and wallets each change BOTH addresses, the auto-lock window
 * survives a service-worker restart (no password) and ends on Lock, the swap picker groups tokens (Main first).
 * Read-only: nothing is signed or broadcast.
 *
 *   pnpm build:dev && node --import tsx --test test/e2e/wallet.e2e.ts      (HEADED=1 to watch)
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { accountsFromMnemonic, encodeAddress } from '@sotto/client'
import { launch, importPhrase, pageText, TEST_PHRASE, ACCOUNT0, PASSWORD, type Ext } from './harness'

const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
let ext: Ext

before(async () => {
  ext = await launch()
  await importPhrase(ext)
})
after(async () => { await ext?.close() })

const fail = (p: Page) => async (e: Error) => { throw new Error(`${e.message}\n--- page ---\n${await pageText(p)}`) }
const ui = (p: Page, action: string, args?: unknown) => p.evaluate(([a, x]) => chrome.runtime.sendMessage({ ui: a, args: x }), [action, args] as const)
const addresses = async (p: Page) => {
  const s = (await ui(p, 'status')).result
  return { pub: s.accounts.find((a: any) => a.index === s.selected).address as string, priv: s.privateAddress as string }
}
const priv = (i: number, phrase = TEST_PHRASE) => encodeAddress(accountsFromMnemonic(phrase, { accountIndex: i }).keys.address)

test('wallet v2: switching accounts and wallets changes both addresses; auto-lock survives a worker restart', { timeout: 300_000 }, async (t) => {
  const p = await ext.ctx.newPage()
  await p.goto(ext.url('popup.html'))
  await p.getByTestId('private-address').waitFor()

  await t.test('account 1: public + private address of index 0', async () => {
    const a = await addresses(p)
    assert.equal(a.pub, ACCOUNT0)
    assert.equal(a.priv, priv(0))
    assert.equal(await p.getByTestId('private-address').textContent(), `sotto1…${priv(0).slice(-4)}`)
  })

  await t.test('switcher -> Add account: new public AND new private address (regression)', async () => {
    await p.getByTestId('wallet-switcher').click()
    await p.getByTestId('add-account').click()
    await p.getByTestId('private-address').filter({ hasText: priv(1).slice(-4) }).waitFor().catch(fail(p))
    const a = await addresses(p)
    assert.notEqual(a.pub, ACCOUNT0)
    assert.equal(a.priv, priv(1))
    assert.notEqual(a.priv, priv(0))
    await p.getByTestId('wallet-switcher').click()
    await p.getByTestId('account-0').click()
    await p.getByTestId('private-address').filter({ hasText: priv(0).slice(-4) }).waitFor().catch(fail(p))
  })

  await t.test('import a second wallet: both addresses change; switching back restores them', async () => {
    await p.getByTestId('wallet-switcher').click()
    await p.getByTestId('wallet-import').click()
    await p.getByTestId('wallet-add-phrase').fill(OTHER)
    await p.getByTestId('wallet-add-name').fill('Second')
    await p.getByTestId('wallet-add-password').fill(PASSWORD)
    await p.getByTestId('wallet-add').click()
    await p.getByTestId('private-address').filter({ hasText: priv(0, OTHER).slice(-4) }).waitFor({ timeout: 30_000 }).catch(fail(p))
    const a = await addresses(p)
    assert.equal(a.priv, priv(0, OTHER))
    assert.equal(a.pub, accountsFromMnemonic(OTHER).evm.address)
    await p.getByTestId('wallet-switcher').click()
    await p.getByTestId('wallet-use-main').click()
    await p.getByTestId('private-address').filter({ hasText: priv(0).slice(-4) }).waitFor().catch(fail(p))
  })

  await t.test('Settings -> Auto-lock: the six choices, default 20 minutes; pick 5 minutes', async () => {
    await p.getByTestId('menu').click()
    await p.getByTestId('menu-settings').click()
    await p.getByTestId('set-autolock').click()
    const labels = await p.getByTestId('autolock-options').locator('label').allTextContents()
    assert.deepEqual(labels, ['5 minutes', '10 minutes', '20 minutes', '1 hour', '4 hours', 'When the browser closes'])
    assert.equal(await p.getByTestId('autolock-options').locator('input:checked').getAttribute('value'), '20')
    await p.getByTestId('autolock-options').getByText('5 minutes').click()
    await p.getByText('Saved').waitFor()
    assert.equal((await ui(p, 'status')).result.settings.autoLockMinutes, 5)
  })

  await t.test('the worker is stopped and restarted: the popup opens unlocked, no password', async () => {
    await p.close()
    const page = await ext.ctx.newPage()
    await page.goto(ext.url('popup.html'))
    const cdp = await ext.ctx.newCDPSession(page)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await page.close()
    const q = await ext.ctx.newPage()
    await q.goto(ext.url('popup.html'))
    await q.getByTestId('private-address').waitFor({ timeout: 30_000 }).catch(fail(q))
    assert.equal(await q.getByTestId('unlock-password').count(), 0, 'no password prompt inside the window')
    // the session record is in chrome.storage.session only, never on disk
    const disk = await q.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)))
    for (const w of ['test test test test', 'test junk', 'wave sausage worth']) { // whole-phrase fragments (the phishing list holds domains like *junk*.com)
      const i = disk.indexOf(w)
      assert.equal(i, -1, `phrase word "${w}" in chrome.storage.local: …${disk.slice(Math.max(0, i - 80), i + 40)}…`)
    }

    // swap picker: Main pinned first, every row tagged (a subtest here would wait for this one: inline)
    await q.getByTestId('action-swap').click()
    await q.getByTestId('swap-to').click()
    await q.getByTestId('token-list').locator('.pick-section').first().waitFor({ timeout: 30_000 }).catch(fail(q))
    assert.equal(await q.getByTestId('token-list').locator('.pick-section').first().textContent(), 'Main')
    assert.ok(await q.getByTestId('token-list').locator('.tag.g-main').count() >= 3, 'Main tags')
    await q.getByTestId('token-search').fill('usdc')
    await q.getByTestId('token-list').locator('.pick-row', { hasText: 'USDC' }).first().waitFor().catch(fail(q))
    await q.keyboard.press('Escape')
    await q.getByTestId('back').click()

    // Lock ends the window at once: the next open asks for the password, also after another worker restart
    await q.getByTestId('menu').click()
    await q.getByTestId('lock').click()
    await q.getByTestId('unlock-password').waitFor()
    await q.close()
    const r = await ext.ctx.newPage()
    await r.goto(ext.url('popup.html'))
    await r.getByTestId('unlock-password').waitFor({ timeout: 30_000 })
    await r.getByTestId('unlock-password').fill(PASSWORD)
    await r.getByTestId('unlock').click()
    await r.getByTestId('private-address').waitFor({ timeout: 30_000 })
    await r.close()
  })
})
