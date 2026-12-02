import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateMnemonic, validateMnemonic, accountsFromMnemonic, encryptVault, decryptVault, encodeAddress } from '../src'

const TEST = 'test test test test test test test test test test test junk' // the standard dev mnemonic

test('same words = same EVM address as MetaMask / Hardhat / Anvil', () => {
  const { evm } = accountsFromMnemonic(TEST)
  assert.equal(evm.address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
  assert.equal(accountsFromMnemonic(TEST, { accountIndex: 1 }).evm.address, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8')
})

test('Sotto keys are deterministic, independent of the EVM key, and change with the passphrase', () => {
  const a = accountsFromMnemonic(TEST).keys
  const b = accountsFromMnemonic('  TEST test test test test test test test test test test junk ').keys // case/space insensitive
  assert.equal(encodeAddress(a.address), encodeAddress(b.address))
  assert.notEqual(encodeAddress(accountsFromMnemonic(TEST, { passphrase: 'x' }).keys.address), encodeAddress(a.address))
})

test('generate / validate', () => {
  const m = generateMnemonic()
  assert.equal(m.split(' ').length, 12)
  assert.ok(validateMnemonic(m))
  assert.equal(generateMnemonic(256).split(' ').length, 24)
  assert.ok(!validateMnemonic('test test test test test test test test test test test test'))
  assert.throws(() => accountsFromMnemonic('not a seed phrase'))
})

test('vault round trip; wrong password fails', async () => {
  const fast = { N: 2 ** 10, r: 8, p: 1 } // tests only; real vaults use N = 2^17
  const v = await encryptVault(TEST, 'correct horse battery', fast)
  assert.equal(await decryptVault(v, 'correct horse battery'), TEST)
  await assert.rejects(decryptVault(v, 'wrong password!'), /wrong password/)
  await assert.rejects(encryptVault(TEST, 'short'), /too short/)
  assert.ok(!JSON.stringify(v).includes('junk'), 'no plaintext in the vault')
})
