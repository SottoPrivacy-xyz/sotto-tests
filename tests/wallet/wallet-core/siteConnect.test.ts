/** Sotto Connect over the site wallet (src/siteConnect.ts): connect without a sheet, sessions and trades via the page. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '@sotto/client'

import { Keyring } from '../src/keyring'
import { MemoryKV } from '../src/kv'
import type { NetworkConfig } from '../src/networkTypes'
import { SiteConnect } from '../src/siteConnect'

const kdf = { N: 1024, r: 8, p: 1 }
const PHRASE = 'test test test test test test test test test test test junk'
const NET: NetworkConfig = {
  chainId: 99901, name: 'Elysium', rpcUrl: 'http://127.0.0.1:1', currency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  tokens: [], builtin: true, private: { deployment: {} },
}

async function setup() {
  const ring = new Keyring(new MemoryKV(), { kdf })
  await ring.create(PHRASE, 'pw-123456')
  const asked: string[] = []
  const events: string[] = []
  let current: Keyring | null = ring
  const sc = new SiteConnect({
    origin: 'http://localhost:3300', ring: () => current, network: NET, prover: { prove: async () => { throw new Error('no prover in tests') } } as never,
    store: new MemoryStore(),
    approve: async (kind) => {
      asked.push(kind)
      return true as never
    },
    emit: (e) => events.push(e),
  })
  return { sc, ring, asked, events, lock: () => { current = null } }
}

test('connect is automatic with balances shared (the user\'s own wallet), no sheet', async () => {
  const { sc, ring, asked } = await setup()
  const r = (await sc.request('sotto_connect', { wantBalances: true })) as { publicAddress: string; balancesShared: boolean }
  assert.equal(r.balancesShared, true)
  assert.equal(r.publicAddress, ring.selected.address)
  assert.deepEqual(asked, [])
  const st = (await sc.request('sotto_getState')) as { connected: boolean; balancesShared: boolean }
  assert.deepEqual([st.connected, st.balancesShared], [true, true])
})

test('a session the user asks for goes to the confirm sheet; the quick-buy session does not', async () => {
  const { sc, asked } = await setup()
  await sc.request('sotto_connect', { wantBalances: true })
  await sc.request('sotto_startSession', { maxSpendUsd: 100, ttlSec: 600, kinds: ['swap'] })
  assert.deepEqual(asked, ['sottoSession'])
  const s = (await sc.quickSession(250)) as { maxSpendUsd: number; kinds: string[] }
  assert.deepEqual([s.maxSpendUsd, s.kinds], [250, ['ticket']])
  assert.deepEqual(asked, ['sottoSession'], 'no sheet for the limits session')
  assert.equal(await sc.quickSession(0), null)
})

test('locked: sotto_getState reports it and private calls answer 4900', async () => {
  const { sc, lock } = await setup()
  await sc.request('sotto_connect', { wantBalances: true })
  lock()
  const st = (await sc.request('sotto_getState')) as { locked: boolean }
  assert.equal(st.locked, true)
  await assert.rejects(sc.request('sotto_getBalances'), (e: { code?: number }) => e.code === 4900)
})

test('no indexer / relayer configured: balances fail with a readable 5003, not a crash', async () => {
  const { sc } = await setup()
  await sc.request('sotto_connect', { wantBalances: true })
  await assert.rejects(sc.request('sotto_getBalances'), (e: { code?: number; message?: string }) => e.code === 5003 && /vault|indexer|Private/i.test(e.message ?? ''))
})
