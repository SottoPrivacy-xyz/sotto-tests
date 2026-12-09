/**
 * Loads the unpacked extension (dist/, `pnpm build:dev` first) in Playwright's Chromium, imports the public anvil test
 * phrase, and drives a local test dapp through EIP-6963 discovery, connect, signatures, chain switching, a rejected
 * transaction and revocation. No transaction is ever broadcast; read-only calls go to the public Elysium RPC.
 *
 *   pnpm test:e2e            (HEADED=1 to watch)
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { BrowserContext, Page } from 'playwright'
import { verifyMessage, verifyTypedData, toHex } from 'viem'
import { SOTTO_SEED_MESSAGE } from '@sotto/client'
import { BRAND } from '../../src/brand'
import { launch, importPhrase, ACCOUNT0, PASSWORD, type Ext } from './harness'

const DAPP_HTML = `<!doctype html><html><body><h1>test dapp</h1><script>
  window.__wallets = []; window.__events = [];
  window.addEventListener('eip6963:announceProvider', (e) => window.__wallets.push(e.detail));
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  window.wallet = () => window.__wallets.find((w) => w.info.rdns === ${JSON.stringify(BRAND.rdns)}).provider;
  window.rpc = async (method, params) => {
    try { return { result: await window.wallet().request({ method, params }) } }
    catch (e) { return { error: { code: e.code, message: e.message } } }
  };
  window.listen = () => { const p = window.wallet(); for (const ev of ['accountsChanged', 'chainChanged', 'connect']) p.on(ev, (d) => window.__events.push([ev, d])) };
</script></body></html>`

let ext: Ext
let ctx: BrowserContext
let server: Server
let dappUrl: string

before(async () => {
  server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(DAPP_HTML))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  dappUrl = `http://localhost:${(server.address() as any).port}/`
  ext = await launch()
  ctx = ext.ctx
})

after(async () => {
  await ext?.close()
  server?.close()
})

/** the next approval window (its first URL can still be about:blank when the `page` event fires) */
async function nextApprovalWindow(seen: Set<Page>, timeout = 20_000): Promise<Page> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const w = ctx.pages().find((p) => !seen.has(p) && p.url().includes('#approve/'))
    if (w) {
      seen.add(w)
      return w
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no approval window within ${timeout} ms; pages: ${ctx.pages().map((p) => p.url()).join(', ')}`)
}
const seenWindows = new Set<Page>()
/** approve / reject / unlock close their window: the click can race the close (as in connect.e2e.ts) */
const closedOk = (e: Error) => { if (!/closed/i.test(e.message)) throw e }

/** runs a provider call in the dapp and handles the approval window that it opens */
async function withApproval(dapp: Page, method: string, params: unknown, handle: (w: Page) => Promise<void>) {
  const call = dapp.evaluate(([m, p]) => (window as any).rpc(m, p), [method, params] as const)
  const w = await Promise.race([
    nextApprovalWindow(seenWindows),
    call.then((r) => { throw new Error(`${method} answered before any approval window: ${JSON.stringify(r)}`) }),
  ])
  await w.waitForLoadState()
  await handle(w)
  return call as Promise<{ result?: any; error?: { code: number; message: string } }>
}

test('extension wallet end to end', { timeout: 600_000 }, async (t) => {
  await t.test('onboarding: import the phrase and set a password', () => importPhrase(ext))

  await t.test('provers: a real vault UltraHonk proof (offline, throwaway keys) in the worker and in the offscreen document', async () => {
    const p = await ctx.newPage()
    await p.goto(ext.url('popup.html'))
    for (const mode of ['in-worker', 'offscreen']) {
      const r = await p.evaluate((m) => chrome.runtime.sendMessage({ ui: 'proverBench', args: { mode: m } }), mode)
      assert.ok(r.ok, r.error)
      const x = r.result
      console.log(`prover ${x.mode}: ${x.ms} ms warm (witness ${x.witnessMs} ms + prove ${x.proveMs} ms), load ${x.startupMs} ms, ${x.proofBytes} B proof`)
      assert.equal(x.mode, mode)
      assert.equal(x.verified, true, 'the UltraHonk proof verifies against the packaged verification key')
      assert.equal(x.tamperedRejected, true, 'a proof with one flipped bit does not verify')
      assert.equal(x.hiddenToken, true)
    }
    await p.close()
  })

  const dapp = await ctx.newPage()
  await dapp.goto(dappUrl)

  await t.test('EIP-6963 announce + EIP-1193 basics without permission', async () => {
    const info = await dapp.evaluate(() => (window as any).__wallets.map((w: any) => w.info))
    const mine = info.find((i: any) => i.rdns === BRAND.rdns)
    assert.ok(mine, 'provider announced')
    assert.equal(mine.name, BRAND.name)
    assert.match(mine.icon, /^data:image\/svg\+xml;base64,/)
    assert.equal(await dapp.evaluate((flag) => (window as any).ethereum?.[flag], BRAND.providerFlag), true)
    await dapp.evaluate(() => (window as any).listen())
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_chainId')), { result: '0x1863d' })
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_accounts')), { result: [] })
    const sign = await dapp.evaluate((a) => (window as any).rpc('personal_sign', ['0x68656c6c6f', a]), ACCOUNT0)
    assert.equal(sign.error?.code, 4100)
    assert.equal((await dapp.evaluate(() => (window as any).rpc('eth_sign', []))).error?.code, 4200)
  })

  await t.test('connect: approval window shows the origin, grants the chosen account', async () => {
    const r = await withApproval(dapp, 'eth_requestAccounts', [], async (w) => {
      await w.getByTestId('approve').waitFor()
      assert.equal(await w.getByTestId('origin').textContent(), new URL(dappUrl).host)
      await w.getByTestId('approve').click().catch(closedOk)
    })
    assert.deepEqual(r.result, [ACCOUNT0])
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_accounts')), { result: [ACCOUNT0] })
    const events = await dapp.evaluate(() => (window as any).__events)
    assert.ok(events.some(([e, d]: any) => e === 'accountsChanged' && d[0] === ACCOUNT0))
  })

  await t.test('personal_sign: readable message, valid signature', async () => {
    const r = await withApproval(dapp, 'personal_sign', ['0x68656c6c6f', ACCOUNT0], async (w) => {
      await w.getByTestId('message').waitFor()
      assert.equal(await w.getByTestId('message').textContent(), 'hello')
      await w.getByTestId('approve').click().catch(closedOk)
    })
    assert.ok(await verifyMessage({ address: ACCOUNT0, message: 'hello', signature: r.result }))
  })

  await t.test('the private-key message is hard-blocked', async () => {
    const data = toHex(new TextEncoder().encode(SOTTO_SEED_MESSAGE))
    const r = await withApproval(dapp, 'personal_sign', [data, ACCOUNT0], async (w) => {
      await w.getByTestId('reject').waitFor()
      await w.locator('[data-code="PRIVATE_KEY_MESSAGE"]').waitFor()
      assert.equal(await w.getByTestId('approve').count(), 0)
      await w.getByTestId('reject').click().catch(closedOk)
    })
    assert.equal(r.error?.code, 4001)
  })

  await t.test('unlimited Permit: danger, needs an explicit acknowledgement, signature verifies', async () => {
    const td = {
      types: {
        EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
        Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
      },
      primaryType: 'Permit',
      domain: { name: 'USD Coin', version: '2', chainId: 99901, verifyingContract: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65' },
      message: { owner: ACCOUNT0, spender: '0x1111111111111111111111111111111111111111', value: (2n ** 256n - 1n).toString(), nonce: '0', deadline: '4102444800' },
    }
    const r = await withApproval(dapp, 'eth_signTypedData_v4', [ACCOUNT0, JSON.stringify(td)], async (w) => {
      await w.locator('[data-code="UNLIMITED_PERMIT"]').waitFor()
      assert.equal(await w.getByTestId('approve').isDisabled(), true)
      await w.getByTestId('ack').check()
      await w.getByTestId('approve').click().catch(closedOk)
    })
    const { EIP712Domain: _, ...types } = td.types
    assert.ok(await verifyTypedData({ address: ACCOUNT0, domain: td.domain as any, types, primaryType: 'Permit', message: { ...td.message, value: BigInt(td.message.value), nonce: 0n, deadline: BigInt(td.message.deadline) } as any, signature: r.result }))
  })

  await t.test('chains: unknown is 4902, switching emits chainChanged, other sites unaffected', async () => {
    assert.equal((await dapp.evaluate(() => (window as any).rpc('wallet_switchEthereumChain', [{ chainId: '0x1' }]))).error?.code, 4902)
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('wallet_switchEthereumChain', [{ chainId: '0x185d9' }])), { result: null })
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_chainId')), { result: '0x185d9' })
    const events = await dapp.evaluate(() => (window as any).__events)
    assert.ok(events.some(([e, d]: any) => e === 'chainChanged' && d === '0x185d9'))
    await dapp.evaluate(() => (window as any).rpc('wallet_switchEthereumChain', [{ chainId: '0x1863d' }]))
  })

  await t.test('transaction: explained in the window, rejected (nothing is broadcast)', async () => {
    const r = await withApproval(dapp, 'eth_sendTransaction', [{ from: ACCOUNT0, to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', value: '0x2386f26fc10000' }], async (w) => {
      await w.getByTestId('tx-value').waitFor({ timeout: 20_000 })
      assert.match((await w.getByTestId('tx-value').textContent())!, /^0\.01 HYPE/)
      await w.getByTestId('reject').click().catch(closedOk)
    })
    assert.equal(r.error?.code, 4001)
  })

  await t.test('closing the approval window rejects the request', async () => {
    const r = await withApproval(dapp, 'personal_sign', ['0x6869', ACCOUNT0], async (w) => {
      await w.getByTestId('approve').waitFor()
      await w.close()
    })
    assert.equal(r.error?.code, 4001)
  })

  await t.test('popup: connected sites list the dapp; disconnect revokes; lock hides accounts', async () => {
    const p = await ctx.newPage()
    await p.goto(ext.url('popup.html'))
    await p.getByTestId('address').waitFor()
    assert.equal(await p.getByTestId('address').textContent(), `${ACCOUNT0.slice(0, 6)}…${ACCOUNT0.slice(-4)}`)
    // Home: public + private address, total, the coin list (or a plain error if the RPC cannot be reached from here)
    await p.getByTestId('private-address').waitFor()
    await p.getByTestId('coins').locator('.coin').first().or(p.getByTestId('public-error')).waitFor({ timeout: 60_000 })
    await p.getByTestId('menu').click()
    await p.getByTestId('menu-sites').click()
    await p.getByTestId('sites').waitFor()
    assert.ok((await p.getByTestId('sites').textContent())!.includes(new URL(dappUrl).host), 'the dapp is listed')
    await p.locator(`[data-origin="${new URL(dappUrl).origin}"]`).waitFor()
    const prover = await p.evaluate(() => chrome.runtime.sendMessage({ ui: 'proverInfo' }))
    console.log('offscreen prover:', JSON.stringify(prover.result))
    assert.equal(prover.result.crossOriginIsolated, true, 'offscreen document is cross-origin isolated (SharedArrayBuffer for threaded provers)')
    assert.equal(prover.result.state, 'ready', 'bb.js loaded and kept warm in the offscreen document')
    assert.ok(prover.result.threads > 1 || prover.result.cores === 1, 'offscreen bb.js is multithreaded')
    const row = p.locator(`[data-origin="${new URL(dappUrl).origin}"]`)
    const before = (await dapp.evaluate(() => (window as any).__events)).length
    await row.getByRole('button', { name: 'Disconnect' }).click()
    // the list re-renders only after revokeSite has answered: the site is gone from it
    await row.waitFor({ state: 'detached' })
    await p.getByText('No connected sites').waitFor()
    // ... and has lost access: no accounts, no signature (4100 at once, no window)
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_accounts')), { result: [] })
    assert.equal((await dapp.evaluate((a) => (window as any).rpc('personal_sign', ['0x68656c6c6f', a]), ACCOUNT0)).error?.code, 4100)
    // the page hears accountsChanged [] through its port, after the grant is saved: wait for it instead of reading
    // the event list at once (that raced with the delivery and saw the chains test's last chainChanged instead)
    const since = async () => ((await dapp.evaluate(() => (window as any).__events)) as [string, unknown][]).slice(before)
    for (let i = 0; i < 50 && !(await since()).some(([e]) => e === 'accountsChanged'); i++) await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual(await since(), [['accountsChanged', []]], 'exactly one accountsChanged [] and nothing else')
    // reconnect, then lock
    await withApproval(dapp, 'eth_requestAccounts', [], async (w) => { await w.getByTestId('approve').click().catch(closedOk) })
    await p.getByTestId('back').click() // Connected sites -> Settings
    await p.getByTestId('back').click() // Settings -> Home
    await p.getByTestId('menu').click()
    await p.getByTestId('lock').click()
    assert.deepEqual(await dapp.evaluate(() => (window as any).rpc('eth_accounts')), { result: [] })
    // a locked, previously connected site gets an unlock window, not a second connect prompt
    const r = await withApproval(dapp, 'eth_requestAccounts', [], async (w) => {
      await w.getByTestId('unlock-password').fill(PASSWORD)
      await w.getByTestId('unlock').click().catch(closedOk)
    })
    assert.deepEqual(r.result, [ACCOUNT0])
    await p.close()
  })
})
