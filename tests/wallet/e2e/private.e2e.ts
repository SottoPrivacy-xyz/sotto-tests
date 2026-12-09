/**
 * Private flows through the extension UI against a LOCAL stack only (anvil 31337 + indexer + relayer):
 * Make private (HYPE -> WHYPE), send privately to a throwaway private address and withdraw to a fresh public address
 * (Send page), swap WHYPE -> a meme (Swap page); each private form is proved while edited and relayed at the click.
 * Started by test/e2e/local-stack.sh (which brings the stack up and builds the dev extension with its deployment).
 * Skipped unless LOCAL_STACK=1.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createPublicClient, defineChain, erc20Abi, http, parseEther, type Address } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { SottoKeys, SottoVaultWallet, encodeAddress, vaultArtifactFiles } from '@sotto/client'
import { launch, importPhrase, pageText, PASSWORD, type Ext } from './harness'

const enabled = process.env.LOCAL_STACK === '1'
const RPC = 'http://127.0.0.1:8545'
let ext: Ext

before(async () => {
  if (!enabled) return
  ext = await launch()
  await importPhrase(ext)
})
after(async () => { await ext?.close() })

test('make private → send privately → withdraw → swap on the local vault (new popup, prepared proofs)', { skip: !enabled && 'LOCAL_STACK=1 not set', timeout: 900_000 }, async () => {
  const dep = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../packages/contracts/deployments/31337.json'), 'utf8'))
  assert.equal(Number(dep.chainId), 31337, 'local deployment only')
  const chain = defineChain({ id: 31337, name: 'anvil', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
  const pub = createPublicClient({ chain, transport: http(RPC) })

  const p = await ext.ctx.newPage()
  p.on('console', (m) => { if (m.type() === 'error') console.log('[popup]', m.text()) })
  await p.goto(ext.url('popup.html'))
  const ui = (action: string, args?: unknown) => p.evaluate(([a, x]) => chrome.runtime.sendMessage({ ui: a, args: x }), [action, args] as const)
  assert.ok((await ui('setNetwork', { chainId: 31337 })).ok)
  // route quotes read through the keeper's read-only RPC proxy (POST /v1/swap/rpc); the local stack runs no keeper, so
  // a stand-in forwards those reads to anvil
  const keeper = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      if (req.method !== 'POST' || !String(req.url).startsWith('/v1/swap/rpc')) { res.writeHead(404).end(); return }
      try {
        const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) })
        res.writeHead(r.status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }).end(await r.text())
      } catch (e) { res.writeHead(502).end(String(e)) }
    })
  })
  await new Promise<void>((r) => keeper.listen(0, '127.0.0.1', r))
  after(() => keeper.close())
  assert.ok((await ui('setSettings', { services: { keeperUrl: `http://localhost:${(keeper.address() as any).port}` } })).ok)
  await p.reload()
  const fail = async (e: Error) => { throw new Error(`${e.message}
${await pageText(p)}`) }
  let loads = 0
  const home = async () => {
    await p.goto(ext.url(`popup.html?n=${++loads}#home`)) // a new document each time (a hash change alone keeps the sub-page)
    await p.getByTestId('action-send').waitFor({ timeout: 60_000 })
  }
  /** a form's proof made while it is edited (speed path): "Ready" before the click */
  const prepared = (id: string) => p.locator(`[data-testid=${id}][data-ready="1"]`).waitFor({ timeout: 300_000 }).catch(fail)
  const privateWhype = async (min: bigint) => {
    for (let i = 0; i < 120; i++) {
      const r = await ui('portfolio', { sync: true })
      const row = r.ok ? (r.result.rows as any[]).find((x) => x.symbol === 'WHYPE') : undefined
      const v = row ? BigInt(row.private?.$big ?? row.private) : 0n // bigints travel as { $big } (shared/json)
      if (v >= min) return v
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error('private WHYPE never arrived')
  }

  // 1. Make private 0.5 HYPE (native HYPE is wrapped to WHYPE by the SDK)
  await home()
  await p.getByTestId('action-shield').click()
  await p.getByTestId('token-field').filter({ hasText: 'HYPE' }).waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('shield-amount').fill('0.5')
  await p.getByTestId('shield').click()
  await p.getByTestId('shield-done').filter({ hasText: 'Deposited' }).waitFor({ timeout: 180_000 }).catch(fail)
  console.log('private WHYPE after shield:', (await privateWhype(parseEther('0.5'))).toString())

  // 2. send 0.1 WHYPE privately to a throwaway private address: proved while the form is edited, the click relays it
  const bob = new SottoKeys(crypto.getRandomValues(new Uint8Array(32)))
  const bobWallet = new SottoVaultWallet({
    keys: bob, publicClient: pub as any, deployment: dep, indexerUrl: 'http://localhost:8081', relayerUrl: 'http://localhost:8082',
    artifacts: vaultArtifactFiles(resolve(import.meta.dirname, '../../../../packages/circuits/artifacts/noir')), // balance only: never proves
  })
  await bobWallet.publishPqKey() // a real recipient's wallet does this at start; without it nobody can pay the address
  await home()
  await p.getByTestId('action-send').click()
  await p.getByTestId('token-field').filter({ hasText: 'WHYPE' }).waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('send-to').fill(encodeAddress(bob.address))
  await p.getByTestId('send-amount').fill('0.1')
  await prepared('send-prepared')
  const t0 = Date.now()
  await p.getByTestId('send').click()
  const sent = p.getByTestId('send-done').filter({ hasText: 'Sent privately' })
  await sent.waitFor({ timeout: 600_000 }).catch(fail)
  console.log(`private send (prepared proof, click -> relayed): ${Date.now() - t0} ms;`, await sent.textContent())
  let bobBal = 0n
  for (let i = 0; i < 30 && bobBal === 0n; i++) {
    bobBal = await bobWallet.balance(dep.WHYPE as Address)
    if (bobBal === 0n) await new Promise((r) => setTimeout(r, 1000))
  }
  assert.equal(bobBal, parseEther('0.1'), 'the recipient sees exactly the amount sent')

  // 3. withdraw 0.05 WHYPE to a fresh public address (Send page, 0x recipient; rounded-amount preview first)
  await privateWhype(parseEther('0.3'))
  const fresh = privateKeyToAccount(generatePrivateKey()).address
  await home()
  await p.getByTestId('action-send').click()
  await p.getByTestId('token-field').filter({ hasText: 'WHYPE' }).waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('send-to').fill(fresh)
  await p.getByTestId('send-amount').fill('0.05')
  await p.getByTestId('unshield-preview').filter({ hasText: 'Withdraws' }).waitFor({ timeout: 60_000 }).catch(fail)
  await prepared('send-prepared')
  await p.getByTestId('send').click()
  await p.getByTestId('send-done').filter({ hasText: 'Withdrawn' }).waitFor({ timeout: 600_000 }).catch(fail)
  const got = await pub.readContract({ address: dep.WHYPE, abi: erc20Abi, functionName: 'balanceOf', args: [fresh] })
  console.log('fresh address received', got.toString(), 'wei WHYPE')
  assert.ok(got > 0n && got <= parseEther('0.05'))
  // an empty address gets a gas drop from the relayer (paid in its fee), so it can move what it received
  let hype = 0n
  for (let i = 0; i < 100 && hype === 0n; i++) {
    hype = await pub.getBalance({ address: fresh })
    if (hype === 0n) await new Promise((r) => setTimeout(r, 200))
  }
  console.log('fresh address gas drop', hype.toString(), 'wei HYPE')
  assert.ok(hype > 0n, 'no gas drop on the fresh address')

  // 4. Swap privately on Elysium: WHYPE -> the test meme (pasted address), proved while edited
  await privateWhype(parseEther('0.1'))
  // the Swap page on its own (no Home visit, no cached private balance: lock + unlock drops it, like a fresh profile
  // or a restarted worker) must still offer the private WHYPE to pay with (mainnet 2026-12-01: it offered nothing)
  assert.ok((await ui('lock')).ok)
  assert.ok((await ui('unlock', { password: PASSWORD })).ok)
  await p.goto(ext.url(`popup.html?n=${++loads}#swap`))
  await p.getByTestId('swap-from').filter({ hasText: 'WHYPE' }).waitFor({ timeout: 120_000 }).catch(fail)
  await home()
  await p.getByTestId('action-swap').click()
  await p.getByTestId('swap-from').filter({ hasText: 'WHYPE' }).waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('swap-to').click()
  await p.getByTestId('token-search').fill(dep.memeLTM)
  await p.getByRole('button', { name: /Use this address/ }).click({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('swap-amount').fill('0.03')
  await p.getByTestId('swap-quote').filter({ hasText: /\d/ }).filter({ hasNotText: /^0$/ }).waitFor({ timeout: 60_000 }).catch(fail)
  // the least the swap returns is on screen (the click keeps to it)
  await p.getByText(/^at least [\d.,]+ · via .* · 0\.3% fee included$/).waitFor({ timeout: 10_000 }).catch(fail)
  // what leaves the balance, the fee included
  await p.getByText(/^up to 0\.0[34]\d* WHYPE$/).waitFor({ timeout: 10_000 }).catch(fail)
  await p.getByText(/^up to 0\.\d+ WHYPE \(included above\)$/).waitFor({ timeout: 10_000 }).catch(fail)
  await prepared('swap-prepared')
  await p.getByTestId('swap').click()
  const swapped = p.getByTestId('swap-done').filter({ hasText: 'Swapped' })
  await swapped.waitFor({ timeout: 600_000 }).catch(fail)
  console.log('swap:', await swapped.textContent())

  // a finished swap returns to Home, the result on top
  await p.getByTestId('home-notice').waitFor({ timeout: 10_000 }).catch(fail)
  await p.getByTestId('action-swap').waitFor({ timeout: 10_000 }).catch(fail)

  // 5. the same without a ready proof: clicked as soon as the new numbers are there (it proves at the click, within them)
  const first = await swapped.textContent()
  await p.getByTestId('action-swap').click()
  await p.getByTestId('swap-from').filter({ hasText: 'WHYPE' }).waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('swap-to').click()
  await p.getByTestId('token-search').fill(dep.memeLTM)
  await p.getByRole('button', { name: /Use this address/ }).click({ timeout: 60_000 }).catch(fail)
  const least = p.getByText(/^at least [\d.,]+ · via /)
  await p.getByTestId('swap-amount').fill('0.02')
  // clicked before the numbers are there: nothing is sent, the page says to look first
  await p.getByTestId('swap').click()
  await p.getByText(/The price is still loading\. Check the amounts when they appear/).waitFor({ timeout: 10_000 }).catch(fail)
  await least.waitFor({ timeout: 60_000 }).catch(fail)
  await p.getByTestId('swap').click()
  await swapped.filter({ hasNotText: first! }).waitFor({ timeout: 180_000 }).catch(fail)
  console.log('swap at the click:', await swapped.textContent())
})
