/**
 * Privacy audit #1, the other seed-derived counters: anything numbered by a device-local counter restarts at 0 on a
 * second install of the same seed and re-uses a PUBLIC address (fresh withdrawal address, session address, one-time
 * Hyperliquid account). Each now either draws a random index or skips indexes that public data shows as used.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SottoKeys, HlAccountBook, deriveSessionAccount, nextUnusedSessionIndex, planSessionFunding, recoveryIndexes,
} from '../src'
import { mockVault } from './mockVault'

const seed = (s: string) => new TextEncoder().encode(s.padEnd(32, '_'))
const alice = new SottoKeys(seed('alice'))
const E18 = 10n ** 18n

test('fresh withdrawal addresses: two installs of the same seed never hand out the same one', async () => {
  const a = mockVault({ owner: 'alice' }).w
  const b = mockVault({ owner: 'alice' }).w
  const seen = new Set<string>()
  for (const w of [a, b, a, b]) {
    for (let i = 0; i < 5; i++) {
      const f = await w.freshAddress()
      assert.ok(!seen.has(f.address), 'a fresh address repeated')
      seen.add(f.address)
      assert.equal(w.withdrawAccount(f.index).address, f.address, 'still derived from the seed')
    }
  }
})

test('sessions: an address already funded on chain (SessionFunded) is never planned again; indexes stay sequential', () => {
  const used = new Set([0, 1, 3].map((i) => deriveSessionAccount(alice, i).address.toLowerCase()))
  assert.equal(nextUnusedSessionIndex(alice, 0, used), 2)
  assert.equal(nextUnusedSessionIndex(alice, 3, used), 4)
  assert.equal(nextUnusedSessionIndex(alice, 0), 0)
  // a fresh install (empty store) with the chain's SessionFunded list
  let x = 1
  const rng = () => ((x = (x * 48271) % 2147483647) / 2147483647)
  const plan = planSessionFunding({ keys: alice, sessions: [], nowSec: 1_700_000_000, freeBalance: 100n * E18, rng, usedAddresses: used })
  assert.deepEqual(plan.map((p) => p.index), [2, 4, 5])
  for (const p of plan) assert.ok(!used.has(p.address.toLowerCase()))
  // recovery still scans sequential indexes (gap limit)
  assert.ok(recoveryIndexes(5).includes(5))
})

test('one-time Hyperliquid accounts: skipTo never hands out an index used elsewhere', () => {
  const book = new HlAccountBook(alice)
  book.skipTo(3)
  assert.equal(book.allocate('session').record.index, 3)
  book.skipTo(1) // never backwards
  assert.equal(book.allocate('session').record.index, 4)
})
