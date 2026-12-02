/**
 * Mainnet speed driver (Node.js path): click -> inclusion of private actions against the PUBLIC Sotto services, with the
 * stage breakdown. Results are appended as JSON lines to docs/speed/ (publishable: action, path, stage timestamps,
 * tx hash, block; never keys, seeds, RPC URLs or IPs. The published copies in results/speed/ omit tx hash and block).
 *
 *   cd packages/client
 *   SOTTO_SPEED_SECRET=<wallet json> SOTTO_SPEED_STORE=<state file> node --import tsx bench/speed.ts <command>
 *
 * Commands
 *   status                      public + private balances, ticket stock, vault tree size
 *   shield <hype>               wrap native HYPE and deposit it into the vault (public deposit of the test wallet)
 *   provision [rounds]          background ticket upkeep (one proof per round; the privacy rules apply unchanged:
 *                               random nonces, minInsertsBeforeProve 30 + random jitter)
 *   tickets <buy|sell> <n> [rounds]  upkeep until n tickets of that kind are ready (or nothing more can be done)
 *   quote [hype]                routes for a meme buy (venue, description, amountOut) and the quoting time
 *   run <action> <n> [label]    n timed runs of: ticket-buy | ticket-sell | quick-buy | quick-sell | swap-w2u | swap-u2w |
 *                               send | withdraw. quick-buy / quick-sell: the token is "on screen" (w.quick.set, option F)
 *                               until its prepared quick buy (0.1 WHYPE) / sell (100 %) is ready, then buyFast / sellFast
 *                               (ticket first if one is ready). Lines carry path (ticket | prepared | fallback) and
 *                               retryReason.
 *
 * The wallet JSON holds { mnemonic } (BIP39, same derivation as the extension / site wallet); it never leaves this
 * process and nothing derived from it but public addresses is printed. The state file is the client library's encrypted store.
 *
 * Mode (SOTTO_SPEED_MODE)
 *   fast (default)  the fast path: quotes via the keeper's /v1/swap/rpc, watched quotes + warm loop for tickets,
 *                   swaps / sends / withdrawals proved ahead of the click (prepare*), streamed relayer submit.
 *                   "click" is the moment the user would press the button: after the form is filled and its
 *                   prepared proof is ready (that is what prepare-on-edit buys); prepare time is recorded separately.
 *   baseline        the calls the wallet made before (quote + proof at click), for a before/after on the same setup.
 *
 * Env: SOTTO_RPC_URL (the wallet's own RPC, default the public Elysium RPC), SOTTO_INDEXER_URL, SOTTO_RELAYER_URL,
 * SOTTO_KEEPER_URL (the public Sotto services), SOTTO_SPEED_MEME (meme token address),
 * SOTTO_SPEED_OUT (output file, default docs/speed/node-<mode>.jsonl).
 */
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { createPublicClient, createWalletClient, http, formatUnits, parseUnits, defineChain, type Address, type Hex } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import * as client from '../src/index'

const { SottoVaultWallet, accountsFromMnemonic, vaultArtifactFiles } = client as any

const env = process.env
const need = (k: string) => {
  const v = env[k]
  if (!v) throw new Error(`${k} is not set`)
  return v
}
const MODE = (env.SOTTO_SPEED_MODE ?? 'fast') as 'fast' | 'baseline'
const RPC = env.SOTTO_RPC_URL ?? 'https://rpc.elysium.kinetiq.xyz'
const INDEXER = need('SOTTO_INDEXER_URL')
const RELAYER = need('SOTTO_RELAYER_URL')
const KEEPER = need('SOTTO_KEEPER_URL')
const MEME = need('SOTTO_SPEED_MEME') as Address // the meme token traded (MONDESKS, a Montra launch, in the published runs)
const ROOT = resolve(import.meta.dirname, '../../..')
const OUT = resolve(env.SOTTO_SPEED_OUT ?? `${ROOT}/docs/speed/node-${MODE}.jsonl`)
const dep = JSON.parse(readFileSync(`${ROOT}/packages/contracts/deployments/99901.json`, 'utf8'))
const WHYPE = dep.WHYPE as Address
const USDC = dep.USDC as Address

const chain = defineChain({ id: 99901, name: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const pub = createPublicClient({ chain, transport: http(RPC, { retryCount: 4, retryDelay: 400 }) })

/** the client library's string store in one JSON file (values are encrypted by the client library with the wallet's viewing key) */
function fileStore(path: string) {
  let m: Record<string, string> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  let t: ReturnType<typeof setTimeout> | undefined
  const flush = () => writeFileSync(path, JSON.stringify(m))
  const save = () => { clearTimeout(t); t = setTimeout(flush, 50) }
  process.on('exit', flush)
  return {
    get: async (k: string) => m[k] ?? null,
    set: async (k: string, v: string) => { m[k] = v; save() },
    delete: async (k: string) => { delete m[k]; save() },
  }
}

const secret = JSON.parse(readFileSync(need('SOTTO_SPEED_SECRET'), 'utf8')) as { mnemonic: string }
const { keys } = accountsFromMnemonic(secret.mnemonic)
const evm = mnemonicToAccount(secret.mnemonic)

/** stage marks of the action in flight (client progress events) */
let marks: { mark: string; at: number; extra?: Record<string, unknown> }[] = []
const quoteClient = MODE === 'fast' ? createPublicClient({ chain, transport: http(`${KEEPER}/v1/swap/rpc`, { batch: true, retryCount: 2 }) }) : undefined
const w = new SottoVaultWallet({
  keys,
  publicClient: pub,
  deployment: dep,
  indexerUrl: INDEXER,
  relayerUrl: RELAYER,
  quoteProxyUrl: KEEPER,
  ...(quoteClient ? { quoteClient } : {}),
  artifacts: vaultArtifactFiles(`${ROOT}/packages/circuits/artifacts/noir`),
  store: fileStore(need('SOTTO_SPEED_STORE')),
  // SOTTO_SPEED_TICKETS="0.1:4": ready buy tickets per size (default: the client library's DEFAULT_TICKETS_PER_SIZE). The
  // privacy rules (random nonces, minInsertsBeforeProve 30 + jitter) are NOT changed by this driver.
  ...(env.SOTTO_SPEED_TICKETS ? { tickets: { targets: Object.fromEntries(env.SOTTO_SPEED_TICKETS.split(',').map((x) => { const [a, n] = x.split(':'); return [String(parseUnits(a, 18)), Number(n)] })) } } : {}),
  onProgress: (p: any) => {
    const at = Date.now()
    if (p.stage === 'mark') marks.push({ mark: p.mark, at, extra: { ...(p.timings ? { timings: p.timings } : {}), ...(p.reason ? { reason: p.reason } : {}) } })
    else if (p.stage === 'route' || p.stage === 'proving' || p.stage === 'relaying' || p.stage === 'included') marks.push({ mark: `progress:${p.stage}`, at, extra: p.stage === 'route' ? { route: p.description, rejected: p.rejected } : undefined })
    else if (p.stage === 'ticket' && process.argv[2] === 'provision') console.log('ticket', p.action, p.detail ?? '')
  },
})

// SOTTO_SPEED_TRACE=1: log every HTTP request made during a click (host + path + ms; no bodies)
let tracing = false
if (env.SOTTO_SPEED_TRACE === '1') {
  const f0 = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const a = Date.now()
    const r = await f0(input, init)
    if (tracing) { const u = new URL(String(input?.url ?? input)); console.log(`  fetch ${init?.method ?? "GET"} ${u.host}${u.pathname} body ${typeof init?.body === "string" ? init.body.length : 0} B headers@${Date.now() - a}ms`) }
    return r
  }) as typeof fetch
}

const fmt = (x: bigint, d = 18) => formatUnits(x, d)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function status() {
  await w.sync()
  const [native, nextIndex] = await Promise.all([
    pub.getBalance({ address: evm.address }),
    pub.readContract({ address: dep.vault, abi: [{ type: 'function', name: 'nextIndex', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint32' }] }], functionName: 'nextIndex' }),
  ])
  console.log('public', evm.address, 'HYPE', fmt(native))
  for (const b of await w.balances()) console.log('private', b.symbol, formatUnits(b.balance, b.decimals), `(${b.notes} notes)`)
  console.log('vault leaves', nextIndex)
  for (const t of await w.tickets.stock()) console.log('ticket', t.kind, t.tokenIn === WHYPE ? 'WHYPE' : t.tokenIn, fmt(t.amount, t.kind === 'buy' ? 18 : 18), t.sellFractionBps ?? '', t.health)
}

async function shield(amount: string) {
  await w.sync()
  const wallet = createWalletClient({ account: evm, chain, transport: http(RPC) })
  const h = await w.deposit(wallet, WHYPE, parseUnits(amount, 18))
  console.log('shielded', amount, 'WHYPE', h)
}

async function provision(rounds: number) {
  for (let i = 0; i < rounds; i++) {
    await w.sync()
    const done = await w.provisionTickets({ maxProofs: 1 })
    console.log(new Date().toISOString(), 'round', i, done.join('; ') || 'nothing to do')
    if (!done.length) break
  }
}

type Run = Record<string, unknown>

/** one timed action. `prep` runs before the click (fast mode: prepare / warm); `click` is the user's button press */
async function timed(action: string, label: string, prep: () => Promise<unknown>, click: (p: unknown) => Promise<any>): Promise<Run> {
  await w.sync()
  const p0 = Date.now()
  const prepared = await prep()
  const p1 = Date.now()
  marks = []
  const t0 = Date.now()
  let r: any
  let error: string | undefined
  tracing = true
  try {
    r = await click(prepared)
  } catch (e) {
    error = String((e as Error)?.message ?? e).slice(0, 300)
  }
  const t1 = Date.now()
  tracing = false
  const hash: Hex | undefined = r?.hash ?? (typeof r === 'string' ? r : undefined)
  let block: { number: string; timestamp: string } | undefined
  if (hash) {
    const rc = await pub.getTransactionReceipt({ hash }).catch(() => null)
    if (rc) {
      const b = await pub.getBlock({ blockNumber: rc.blockNumber }).catch(() => null)
      block = { number: rc.blockNumber.toString(), timestamp: b ? b.timestamp.toString() : '' }
    }
  }
  const rel = (at: number) => at - t0
  const clientTimeline = (r?.timeline ?? []).map((m: any) => ({ mark: m.mark, ms: rel(m.at) }))
  const includedAt = (r?.timeline ?? []).find((m: any) => m.mark === 'included')?.at ?? marks.find((m) => m.mark === 'progress:included' || m.mark === 'included')?.at
  const run: Run = {
    v: 1, path: 'node', mode: MODE, label, action, at: new Date(t0).toISOString(),
    ok: !error && !!hash, error,
    prepareMs: p1 - p0,
    clickToIncludedMs: includedAt ? includedAt - t0 : null,
    clickToDoneMs: t1 - t0,
    stages: marks.map((m) => ({ mark: m.mark, ms: rel(m.at), ...(m.extra ?? {}) })),
    clientTimeline,
    relayer: r?.relayer ?? null,
    viaTicket: r?.viaTicket ?? null,
    reproved: r?.reproved ?? null,
    walletPath: r?.path ?? null,
    retryReason: r?.retryReason ?? null,
    route: r?.route?.description ?? null,
    hash: hash ?? null,
    block: block ?? null,
  }
  mkdirSync(dirname(OUT), { recursive: true })
  appendFileSync(OUT, JSON.stringify(run) + '\n')
  console.log(`${action} ${run.ok ? 'OK' : 'FAIL'} click->included ${run.clickToIncludedMs ?? '-'} ms, click->done ${run.clickToDoneMs} ms, prepare ${run.prepareMs} ms ${hash ?? ''} ${error ?? ''}`)
  return run
}

/** fast mode: keep the trade screen "open" (quotes watched, warm every 1.5 s) for `ms` before the click */
/** fast mode: what an open form does right before the click (relayer keep-alive, tree counters) */
async function warmNow() {
  if (MODE === 'fast') await w.warm().catch(() => {})
}

async function warmFor(token: Address, ms: number) {
  if (MODE !== 'fast') return
  await w.tickets.watchToken(token)
  const end = Date.now() + ms
  while (Date.now() < end) {
    await w.warm().catch(() => {})
    await sleep(1_500)
  }
}

const AMOUNTS = {
  ticketBuy: parseUnits('0.1', 18), // a standard ticket size
  swapW2U: parseUnits('0.02', 18),
  swapU2W: parseUnits('1', 6),
  send: parseUnits(env.SOTTO_SPEED_SEND_AMOUNT ?? '0.01', 18),
  withdraw: parseUnits('0.01', 18),
}

async function run(action: string, n: number, label: string) {
  for (let i = 0; i < n; i++) {
    switch (action) {
      case 'ticket-buy':
        await timed(action, label, () => warmFor(MEME, 8_000), () => w.buyFast(MEME, AMOUNTS.ticketBuy))
        break
      case 'ticket-sell':
        await timed(action, label, () => warmFor(MEME, 8_000), () => w.sellFast(MEME, 10_000))
        break
      case 'quick-buy':
      case 'quick-sell': {
        const buy = action === 'quick-buy'
        await timed(action, label, async () => {
          await w.tickets.watchToken(MEME)
          w.quick.set(MEME, buy ? { buy: AMOUNTS.ticketBuy } : { sellBps: 10_000 })
          const end = Date.now() + 120_000
          while (Date.now() < end && w.quick.status(MEME)[buy ? 'buy' : 'sell']?.state !== 'ready') {
            w.quick.renew(MEME)
            await w.warm().catch(() => {})
            await sleep(1_000)
          }
        }, async () => {
          try {
            return await (buy ? w.buyFast(MEME, AMOUNTS.ticketBuy) : w.sellFast(MEME, 10_000))
          } finally {
            w.quick.stop(MEME)
          }
        })
        break
      }
      case 'swap-w2u':
      case 'swap-u2w': {
        const [a, b, amt] = action === 'swap-w2u' ? [WHYPE, USDC, AMOUNTS.swapW2U] : [USDC, WHYPE, AMOUNTS.swapU2W]
        if (MODE === 'fast') {
          await timed(action, label, async () => {
            const p = w.prepareSwap(a, b, amt, { includeFee: action === 'swap-u2w' })
            await p.ready
            await warmNow()
            return p
          }, (p: any) => p.submit())
        } else {
          await timed(action, label, async () => undefined, () => w.swap(a, b, amt, { includeFee: action === 'swap-u2w' }))
        }
        break
      }
      case 'send':
        if (MODE === 'fast') {
          await timed(action, label, async () => { const p = w.prepareSend(WHYPE, keys.address, AMOUNTS.send); await p.ready; await warmNow(); return p }, (p: any) => p.submit())
        } else {
          await timed(action, label, async () => undefined, () => w.send(WHYPE, keys.address, AMOUNTS.send))
        }
        break
      case 'withdraw':
        // to a fresh one-time address of this wallet, with the relayer's gas drop (the default for fresh addresses)
        if (MODE === 'fast') {
          await timed(action, label, async () => { const p = w.prepareWithdraw(WHYPE, AMOUNTS.withdraw); await p.ready; await warmNow(); return p }, (p: any) => p.submit())
        } else {
          await timed(action, label, async () => undefined, () => w.withdraw(WHYPE, AMOUNTS.withdraw))
        }
        break
      default:
        throw new Error(`unknown action ${action}`)
    }
    await sleep(3_000)
  }
}

/** ticket upkeep until `want` ready tickets of `kind` exist (one proof per round), or `rounds` rounds */
async function provisionUntil(kind: 'buy' | 'sell', want: number, rounds: number) {
  for (let i = 0; i < rounds; i++) {
    await w.sync()
    const ready = (await w.tickets.stock()).filter((t: any) => t.kind === kind && t.health !== 'stale').length
    if (ready >= want) return console.log(`${ready} ${kind} tickets ready`)
    const done = await w.provisionTickets({ maxProofs: 1 })
    console.log(new Date().toISOString(), `${kind} ready ${ready}/${want}:`, done.join('; ') || 'nothing to do')
    if (!done.length || done.every((d: string) => d.startsWith('wait') || d.startsWith('sell: no spare'))) return
  }
}

const [cmd, a1, a2, a3] = process.argv.slice(2)
try {
  if (cmd === 'status') await status()
  else if (cmd === 'shield') await shield(a1 ?? '0.5')
  else if (cmd === 'provision') await provision(Number(a1 ?? 10))
  else if (cmd === 'run') await run(a1, Number(a2 ?? 1), a3 ?? MODE)
  else if (cmd === 'quote') {
    // the routes the wallet would use for a buy of `a1` WHYPE of the meme (and the time it took)
    for (const amt of [a1 ?? '0.1']) {
      const t = Date.now()
      const routes = await w.quoteSwap(WHYPE, MEME, parseUnits(amt, 18))
      console.log(amt, `${Date.now() - t} ms`, routes.map((r: any) => `${r.venue}: ${r.description} -> ${r.amountOut}`).join(' | ') || 'no route')
    }
  }
  else if (cmd === 'tickets') await provisionUntil(a1 as 'buy' | 'sell', Number(a2 ?? 1), Number(a3 ?? 20))
  else console.log('usage: status | shield <hype> | provision [rounds] | run <action> <n> [label]')
} finally {
  w.quotes?.stop?.()
  w.stopLiveSync?.()
  setTimeout(() => process.exit(process.exitCode ?? 0), 200)
}
