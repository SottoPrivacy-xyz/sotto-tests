/**
 * Shared bits of the mainnet speed drivers (site.ts, extension.ts): the test wallet (read from a local JSON file
 * outside the repo, never printed), fresh withdrawal addresses of that wallet, and the publishable result lines
 * (docs/speed/*.jsonl: action, path, stage timestamps relative to the click, relayer stage timings, tx hash, block;
 * the published copies in results/speed/ omit tx hash and block).
 */
import { readFileSync, appendFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createPublicClient, http, type Hex } from 'viem'
import { accountsFromMnemonic, encodeAddress, SottoVaultWallet } from '@sotto/client'

export const ROOT = resolve(import.meta.dirname, '../../../..')
export const RPC = process.env.SOTTO_RPC_URL ?? 'https://rpc.elysium.kinetiq.xyz'
const MEME_ENV = process.env.SOTTO_SPEED_MEME
if (!MEME_ENV) throw new Error('SOTTO_SPEED_MEME is not set')
export const MEME = MEME_ENV as `0x${string}` // the meme token traded (MONDESKS in the published runs)
export const dep = JSON.parse(readFileSync(`${ROOT}/packages/contracts/deployments/99901.json`, 'utf8'))
const pub = createPublicClient({ transport: http(RPC, { retryCount: 4, retryDelay: 400 }) })

export function testWallet() {
  const file = process.env.SOTTO_SPEED_SECRET
  if (!file) throw new Error('SOTTO_SPEED_SECRET is not set')
  const s = JSON.parse(readFileSync(file, 'utf8')) as { mnemonic: string; password: string }
  const { keys, evm } = accountsFromMnemonic(s.mnemonic)
  return { phrase: s.mnemonic, password: s.password, publicAddress: evm.address, privateAddress: encodeAddress(keys.address), keys, dir: dirname(file) }
}

/**
 * A fresh one-time withdrawal address of the test wallet (the client library's withdrawAccount(i) with a random index, the same
 * derivation the wallet uses), so withdrawn test funds stay recoverable. The index is kept next to the wallet file.
 */
export function freshWithdrawAddress(w: ReturnType<typeof testWallet>): `0x${string}` {
  const i = Math.floor(Math.random() * 0x7fffffff)
  const acct = (SottoVaultWallet.prototype as any).withdrawAccount.call({ keys: w.keys }, i)
  const f = resolve(w.dir, 'withdraw-indexes.json')
  const list: number[] = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []
  writeFileSync(f, JSON.stringify([...list, i]))
  return acct.address
}

export interface SpeedEntry {
  action: string
  op?: string
  timeline?: { mark: string; at: number }[]
  relayer?: Record<string, number> | null
  hash?: Hex
  blockNumber?: string | number | null
  viaTicket?: boolean | null
  reproved?: boolean | null
  /** quick buy / sell: 'ticket' | 'prepared' | 'fallback' (the wallet's own path); forms: the page's */
  path?: string
  /** why the wallet retried (relayer refusal text, no user data) */
  retryReason?: string
  readyAtClick?: boolean
  pageClickAt?: number
  pageIncludedAt?: number
  pageDoneAt?: number
  ok?: boolean
  error?: string
}

/** one result line: everything relative to the driver's click (ms); absolute times only as the ISO start */
export async function record(out: string, base: { path: string; label: string; action: string }, clickAt: number, e: SpeedEntry | null, extra: Record<string, unknown> = {}) {
  const rel = (t?: number) => (typeof t === 'number' ? t - clickAt : null)
  let block: { number: string; timestamp: string } | null = null
  if (e?.hash) {
    const rc = await pub.getTransactionReceipt({ hash: e.hash }).catch(() => null)
    if (rc) {
      const b = await pub.getBlock({ blockNumber: rc.blockNumber }).catch(() => null)
      block = { number: rc.blockNumber.toString(), timestamp: b ? b.timestamp.toString() : '' }
    }
  }
  const included = e?.timeline?.find((m) => m.mark === 'included')?.at ?? e?.pageIncludedAt
  const line = {
    v: 1, ...base, at: new Date(clickAt).toISOString(),
    ok: !!e?.ok && !!e?.hash, error: e?.error ?? (e ? undefined : 'no speed-log entry'),
    clickToIncludedMs: rel(included),
    clickToDoneMs: rel(e?.pageDoneAt),
    pageClickMs: rel(e?.pageClickAt),
    stages: (e?.timeline ?? []).map((m) => ({ mark: m.mark, ms: rel(m.at) })),
    relayer: e?.relayer ?? null,
    viaTicket: e?.viaTicket ?? null,
    reproved: e?.reproved ?? null,
    walletPath: e?.path ?? null,
    path: e?.path ?? null,
    retryReason: e?.retryReason ?? null,
    readyAtClick: e?.readyAtClick ?? null,
    hash: e?.hash ?? null,
    block,
    ...extra,
  }
  mkdirSync(dirname(out), { recursive: true })
  appendFileSync(out, JSON.stringify(line) + '\n')
  console.log(`${base.action} ${line.ok ? 'OK' : 'FAIL'} click->included ${line.clickToIncludedMs ?? '-'} ms (${line.walletPath ?? '?'}${line.viaTicket ? ', ticket' : ''}) ${line.hash ?? ''} ${line.error ?? ''}${line.retryReason ? ` retry: ${line.retryReason}` : ''}`)
  return line
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
