/**
 * Site wallet host (src/siteWallet.ts): keystore crypto, the page boundary (allowlist, no key material out), backup,
 * lock / unlock / passkey, and that a phrase gives the same wallet here and in the extension's keyring.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decryptVault } from '@sotto/client'

import { Keyring } from '../src/keyring'
import { MemoryKV } from '../src/kv'
import { SITE_METHODS, SITE_STORE, SiteWalletHost, prefixedKV } from '../src/siteWallet'

/** small scrypt so the tests run in seconds (the real default is N=2^17) */
const kdf = { N: 1024, r: 8, p: 1 }
const PHRASE = 'test test test test test test test test test test test junk'
let n = 0
const host = (kv = new MemoryKV()) => new SiteWalletHost(kv, { kdf, newId: () => `w${++n}` })

/** every string the page could see, flattened */
const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []

test('only the allowlisted methods run; unknown ones are refused before anything happens', async () => {
  const h = host()
  for (const m of ['eval', 'signer', 'sottoKeys', 'privateKey', '__proto__', 'constructor', '']) {
    await assert.rejects(h.handle({ method: m }), /unknown method/)
  }
  assert.ok(SITE_METHODS.includes('status'))
  assert.ok(!(SITE_METHODS as readonly string[]).some((m) => /privatekey|secret|sign|export|seed|mnemonic/i.test(m)), 'no key-returning method in the allowlist')
})

test('create: the phrase is returned once; status never carries it; vault at rest is the extension format', async () => {
  const kv = new MemoryKV()
  const h = host(kv)
  const r = (await h.handle({ method: 'create', params: { password: 'correct horse', name: 'Main' } })) as { id: string; phrase: string; publicAddress: string }
  assert.equal(r.phrase.split(' ').length, 12)
  const st = await h.handle({ method: 'status' })
  const seen = strings(st).join(' ')
  for (const w of r.phrase.split(' ').slice(0, 4)) assert.ok(!seen.includes(r.phrase), `phrase leaked via status (${w})`)
  assert.deepEqual((st as { wallets: { name: string; backedUp: boolean }[] }).wallets.map((w) => [w.name, w.backedUp]), [['Main', false]])
  // the vault decrypts with the password and the client library (same format the extension stores)
  const vault = await kv.get<Parameters<typeof decryptVault>[0]>(`w/${r.id}/wx.vault.v1`)
  assert.ok(vault)
  assert.equal(await decryptVault(vault!, 'correct horse'), r.phrase)
  await assert.rejects(decryptVault(vault!, 'wrong'))
  // nothing in storage holds the phrase or the password in clear
  const raw = JSON.stringify([...kv.data.entries()])
  assert.ok(!raw.includes(r.phrase) && !raw.includes('correct horse'))
})

test('backup: three right words mark it backed up; wrong or too few do not', async () => {
  const h = host()
  const r = (await h.handle({ method: 'create', params: { password: 'pw-123456' } })) as { id: string; phrase: string }
  const words = r.phrase.split(' ')
  assert.deepEqual(await h.handle({ method: 'confirmBackup', params: { id: r.id, words: [{ index: 0, word: words[0] }, { index: 5, word: words[5] }] } }), { ok: false })
  assert.deepEqual(await h.handle({ method: 'confirmBackup', params: { id: r.id, words: [{ index: 0, word: words[0] }, { index: 5, word: 'zoo' }, { index: 11, word: words[11] }] } }), { ok: false })
  assert.deepEqual(await h.handle({ method: 'confirmBackup', params: { id: r.id, words: [{ index: 0, word: words[0] }, { index: 5, word: ` ${words[5].toUpperCase()} ` }, { index: 11, word: words[11] }] } }), { ok: true })
  const st = (await h.handle({ method: 'status' })) as { wallets: { backedUp: boolean }[] }
  assert.equal(st.wallets[0].backedUp, true)
})

test('lock / unlock: names and addresses only while unlocked; wrong password refused and throttled', async () => {
  const h = host()
  const a = (await h.handle({ method: 'import', params: { phrase: PHRASE, password: 'pw-123456', name: 'Imported' } })) as { publicAddress: string }
  await h.handle({ method: 'create', params: { password: 'pw-123456', name: 'Second' } })
  await assert.rejects(h.handle({ method: 'create', params: { password: 'other-password' } }), /wrong password/, 'one account password for every wallet')
  let st = (await h.handle({ method: 'lock' })) as { locked: boolean; wallets: { name: string | null; publicAddress: string | null }[] }
  assert.equal(st.locked, true)
  assert.deepEqual(st.wallets.map((w) => [w.name, w.publicAddress]), [[null, null], [null, null]])
  for (let i = 0; i < 5; i++) await assert.rejects(h.handle({ method: 'unlock', params: { password: 'nope' } }))
  await assert.rejects(h.handle({ method: 'unlock', params: { password: 'pw-123456' } }), /too many attempts/)
  // a fresh host on the same storage (page reload) unlocks both wallets with the one password
  const kv = (h as unknown as { kv: MemoryKV }).kv
  const h2 = host(kv)
  st = (await h2.handle({ method: 'unlock', params: { password: 'pw-123456' } })) as typeof st
  assert.deepEqual(st.wallets.map((w) => w.name), ['Imported', 'Second'])
  assert.equal(st.wallets[0].publicAddress, a.publicAddress)
})

test('export needs the password again; remove forgets one wallet', async () => {
  const h = host()
  const a = (await h.handle({ method: 'import', params: { phrase: PHRASE, password: 'pw-123456' } })) as { id: string }
  await assert.rejects(h.handle({ method: 'reveal', params: { id: a.id, password: 'wrong' } }))
  assert.deepEqual(await h.handle({ method: 'reveal', params: { id: a.id, password: 'pw-123456' } }), { phrase: PHRASE })
  const st = (await h.handle({ method: 'remove', params: { id: a.id, password: 'pw-123456' } })) as { hasWallets: boolean; locked: boolean }
  assert.equal(st.hasWallets, false)
  assert.equal(st.locked, true)
})

test('passkey: the PRF secret unwraps the password; another secret does not; disable removes it', async () => {
  const kv = new MemoryKV()
  const h = host(kv)
  await h.handle({ method: 'import', params: { phrase: PHRASE, password: 'pw-123456' } })
  const prf = 'ab'.repeat(32)
  await h.handle({ method: 'enablePasskey', params: { credentialId: 'cred-1', prf, salt: 'cd'.repeat(16) } })
  assert.ok(!JSON.stringify(await kv.get(SITE_STORE.passkey)).includes('pw-123456'))
  await h.handle({ method: 'lock' })
  await assert.rejects(h.handle({ method: 'unlockWithPasskey', params: { prf: 'ef'.repeat(32) } }), /does not unlock/)
  const st = (await h.handle({ method: 'unlockWithPasskey', params: { prf } })) as { locked: boolean; passkey: boolean }
  assert.equal(st.locked, false)
  assert.equal(st.passkey, true)
  await h.handle({ method: 'disablePasskey' })
  assert.equal(await kv.get(SITE_STORE.passkey), undefined)
})

test('same phrase = same wallet in the site and in the extension keyring (public and private address)', async () => {
  const h = host()
  const site = (await h.handle({ method: 'import', params: { phrase: PHRASE, password: 'pw-123456' } })) as { publicAddress: string; privateAddress: string }
  const ext = new Keyring(new MemoryKV(), { kdf })
  await ext.create(PHRASE, 'another-password')
  assert.equal(site.publicAddress, ext.selected.address)
  assert.equal(site.privateAddress, ext.privateAddress())
  // and a site-created phrase imported into the extension
  const made = (await h.handle({ method: 'create', params: { password: 'pw-123456' } })) as { phrase: string; publicAddress: string; privateAddress: string }
  const ext2 = new Keyring(prefixedKV(new MemoryKV(), 'x/'), { kdf })
  await ext2.create(made.phrase, 'pw-654321')
  assert.equal(made.publicAddress, ext2.selected.address)
  assert.equal(made.privateAddress, ext2.privateAddress())
})

test('quick-buy limits: defaults, validated, stored', async () => {
  const h = host()
  assert.deepEqual(await h.handle({ method: 'getLimits' }), { perTradeUsd: 50, dailyUsd: 300 })
  await assert.rejects(h.handle({ method: 'setLimits', params: { perTradeUsd: 500, dailyUsd: 100 } }))
  await h.handle({ method: 'setLimits', params: { perTradeUsd: 25, dailyUsd: 200 } })
  assert.deepEqual(await h.handle({ method: 'getLimits' }), { perTradeUsd: 25, dailyUsd: 200 })
})
