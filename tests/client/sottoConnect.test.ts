/** Sotto Connect client (src/sottoConnect.ts): EIP-6963 discovery by rdns and the typed request wrapper. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findSottoProvider, SottoConnectClient, SottoConnectError, SOTTO_ERRORS, SOTTO_RDNS, type EventHost } from '../src/index'

function host(announce: { rdns: string; provider: any }[]): EventHost {
  const t = new EventTarget()
  t.addEventListener('eip6963:requestProvider', () => {
    for (const a of announce) {
      const e = new Event('eip6963:announceProvider') as any
      e.detail = { info: { uuid: crypto.randomUUID(), name: a.rdns, icon: 'data:,', rdns: a.rdns }, provider: a.provider }
      t.dispatchEvent(e)
    }
  })
  return t
}

const fakeProvider = (answer: (m: string, p: any) => any) => {
  const listeners = new Map<string, Set<(d: any) => void>>()
  return {
    calls: [] as any[],
    request(args: { method: string; params?: unknown }) {
      ;(this as any).calls.push(args)
      return Promise.resolve().then(() => answer(args.method, args.params))
    },
    on(e: string, fn: (d: any) => void) { (listeners.get(e) ?? listeners.set(e, new Set()).get(e)!).add(fn) },
    removeListener(e: string, fn: (d: any) => void) { listeners.get(e)?.delete(fn) },
    fire(e: string, d: any) { for (const fn of listeners.get(e) ?? []) fn(d) },
  }
}

test('findSottoProvider: picks the Sotto announcement among other wallets, null when absent', async () => {
  const mm = fakeProvider(() => null)
  const sotto = fakeProvider(() => null)
  const found = await findSottoProvider({ host: host([{ rdns: 'io.metamask', provider: mm }, { rdns: SOTTO_RDNS, provider: sotto }]) })
  assert.equal(found?.provider, sotto)
  assert.equal(found?.info.rdns, 'xyz.sottoprivacy.wallet')
  assert.equal(await findSottoProvider({ host: host([{ rdns: 'io.metamask', provider: mm }]), timeoutMs: 30 }), null)
  assert.equal(await findSottoProvider({ host: undefined, timeoutMs: 10 }), null, 'no window (server side)')
})

test('client: typed calls pass params as one object; errors keep the spec codes; on() unsubscribes', async () => {
  const p = fakeProvider((m) => {
    if (m === 'sotto_getState') return { locked: false, connected: true, balancesShared: false, session: null }
    if (m === 'sotto_ticket') throw Object.assign(new Error('Session limit'), { code: 5001, data: { spentUsd: 10 } })
    return true
  })
  const c = new SottoConnectClient(p)
  assert.deepEqual(await c.getState(), { locked: false, connected: true, balancesShared: false, session: null })
  assert.deepEqual(p.calls[0], { method: 'sotto_getState' })
  await c.startSession({ maxSpendUsd: 100, ttlSec: 3600, kinds: ['ticket'] })
  assert.deepEqual(p.calls[1], { method: 'sotto_startSession', params: { maxSpendUsd: 100, ttlSec: 3600, kinds: ['ticket'] } })
  await assert.rejects(c.ticket({ side: 'buy', token: '0x1111111111111111111111111111111111111111', amountIn: '100000000000000000' }), (e: any) =>
    e instanceof SottoConnectError && e.code === SOTTO_ERRORS.limitExceeded && (e.data as any).spentUsd === 10)
  const got: any[] = []
  const off = c.on('sotto_sessionChanged', (s) => got.push(s))
  p.fire('sotto_sessionChanged', null)
  off()
  p.fire('sotto_sessionChanged', null)
  assert.deepEqual(got, [null])
})
