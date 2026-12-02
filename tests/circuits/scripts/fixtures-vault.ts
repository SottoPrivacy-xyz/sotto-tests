/**
 * Real UltraHonk proofs for the multi-asset vault test (packages/contracts/test/SottoVault.t.sol).
 * One vault, one tree, three tokens: A (USDC-like), B (meme), W (WHYPE, gas).
 *  1. Alice deposits 100 A with a deposit proof (token A public)
 *  2. Alice shields 1 W proofless under one-time key #3: her gas note
 *  3. Carol shields 50 A proofless under one-time key #7
 *  4. Alice privately sends 40 A to Bob (change 60). The relayer is paid 0.01 W from the gas note,
 *     so the transaction does NOT reveal that A moved (extData.token = 0)
 *  5. Bob withdraws 40 A to RECIPIENT, relayer fee 1 A from the main notes
 *  6. Carol swaps her 50 A -> B through VaultSwapAdapter + MockRouter (2x), output shielded back into the vault
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { encodeFunctionData, parseAbi, getAddress } from 'viem'
import { SottoKeys, Note, buildVaultTree, buildVaultTransaction, vaultCommitment, vaultArtifactFiles, poseidonV2, getHonkProver, prepareVaultTransaction, noirInputs, releaseHonkProvers, randomField, ZERO_VALUE, toHex, assetOf, encodeVaultOrder } from '../src'

const artifacts = vaultArtifactFiles(resolve(import.meta.dirname, '../../circuits/artifacts/noir'))
const raw = {
  adapter: '0x000000000000000000000000000000000000ad02',
  router: '0x000000000000000000000000000000000000b001',
  tokenA: '0x000000000000000000000000000000000000a0a0',
  tokenB: '0x000000000000000000000000000000000000b0b0',
  whype: '0x000000000000000000000000000000000000e3e3',
  relayer: '0x0000000000000000000000000000000000007e1a',
  recipient: '0x000000000000000000000000000000000000beef',
} as const
const ADDR = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, getAddress(v)])) as Record<keyof typeof raw, `0x${string}`>

const E18 = 10n ** 18n
const seed = (s: string) => new TextEncoder().encode(s.padEnd(32, '_'))
const alice = new SottoKeys(seed('alice'))
const bob = new SottoKeys(seed('bob'))
const carol = new SottoKeys(seed('carol'))
const A = assetOf(ADDR.tokenA)
const W = assetOf(ADDR.whype)

const leaves: bigint[] = []
const steps: Record<string, unknown> = {}
const ser = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))
const push = (tx: { args: { outputCommitments: string[] } }) => {
  for (const c of tx.args.outputCommitments) leaves.push(BigInt(c))
  leaves.push(ZERO_VALUE) // the vault pads each transaction to 4 leaves
}

// 1. Alice deposits 100 A
const a100 = new Note({ amount: 100n * E18, owner: alice, asset: A })
let tx = await buildVaultTransaction({ tree: buildVaultTree(leaves), token: ADDR.tokenA, outputs: [a100], artifacts })
steps.deposit = ser(tx)
push(tx)
console.log('1. deposit proof ok')

// 2. Alice gas note: 1 W proofless
const gas = new Note({ amount: 1n * E18, owner: alice, keyIndex: 3, asset: W })
steps.shieldGas = ser({ amount: gas.amount, notePubkey: gas.pubkey, blinding: gas.blinding, encryptedOutput: gas.encrypt(), commitment: toHex(gas.commitment) })
leaves.push(gas.commitment, ZERO_VALUE)

// 3. Carol: 50 A proofless under key 7
const c50 = new Note({ amount: 50n * E18, owner: carol, keyIndex: 7, asset: A })
if (c50.commitment !== vaultCommitment(c50.amount, c50.pubkey, c50.blinding, A)) throw new Error('commitment mismatch')
steps.shield = ser({ amount: c50.amount, notePubkey: c50.pubkey, blinding: c50.blinding, encryptedOutput: c50.encrypt(), commitment: toHex(c50.commitment) })
leaves.push(c50.commitment, ZERO_VALUE)

// Economy lane fixture: two independent transactions against the same root (after steps 1-3), each proved in
// both lanes from the same inputs: alice -> bob 40 A (gas note pays) and carol withdraws her 50 A.
// Their economy proofs go to packages/circuits/build/aggregate-inputs.json for scripts/build-aggregate.mjs.
{
  const prover = await getHonkProver(artifacts)
  const hexOf = (b: Uint8Array) => ('0x' + Buffer.from(b).toString('hex')) as `0x${string}`
  const both = async (o: Parameters<typeof prepareVaultTransaction>[0]) => {
    const p = prepareVaultTransaction(o)
    const fast = await prover.prove(noirInputs(p.inputs))
    const econ = await prover.prove(noirInputs(p.inputs), 'economy')
    return {
      fast: { args: { ...p.args, proof: hexOf(fast.proof) }, extData: p.extData },
      econ: { proof: (Buffer.from(econ.proof).toString('hex').match(/.{64}/g) ?? []).map((x) => '0x' + x), publicInputs: econ.publicInputs },
    }
  }
  const aliceIn = new Note({ amount: a100.amount, owner: alice, asset: A, blinding: a100.blinding })
  const gasIn = new Note({ amount: gas.amount, owner: alice, keyIndex: 3, asset: W, blinding: gas.blinding })
  const carolIn = new Note({ amount: c50.amount, owner: carol, keyIndex: 7, asset: A, blinding: c50.blinding })
  const e1 = await both({
    tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [aliceIn],
    outputs: [new Note({ amount: 40n * E18, recipient: bob.address, asset: A }), new Note({ amount: 60n * E18, owner: alice, asset: A })],
    gasInput: gasIn, gasFee: E18 / 100n, owner: alice, relayer: ADDR.relayer,
  })
  const e2 = await both({ tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [carolIn], recipient: ADDR.recipient })
  steps.economy = ser({ items: [e1.fast, e2.fast] })
  const key = await prover.recursiveKey()
  const buildDir = resolve(import.meta.dirname, '../../circuits/build')
  mkdirSync(buildDir, { recursive: true })
  writeFileSync(`${buildDir}/aggregate-inputs.json`, JSON.stringify({ vk: key.fields, vkHash: key.hash, proofs: [e1.econ, e2.econ] }))
  console.log('economy lane: 2 transactions proved in both lanes')
}

// 4. Alice -> Bob 40 A (hidden asset), gas fee 0.01 W
const b40 = new Note({ amount: 40n * E18, recipient: bob.address, asset: A })
const a60 = new Note({ amount: 60n * E18, owner: alice, asset: A })
tx = await buildVaultTransaction({
  tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [a100], outputs: [b40, a60],
  gasInput: gas, gasFee: E18 / 100n, owner: alice, relayer: ADDR.relayer, artifacts,
})
if (tx.extData.token !== '0x0000000000000000000000000000000000000000') throw new Error('transfer revealed its token')
steps.transfer = ser(tx)
const transferStart = leaves.length
push(tx)
console.log('4. hidden-asset transfer proof ok')

// Bob finds his note by decrypting the outputs
const t = steps.transfer as any
const found = [t.extData.encryptedOutput1, t.extData.encryptedOutput2]
  .map((enc: string, i: number) => Note.tryDecrypt(bob, enc, BigInt(t.args.outputCommitments[i]), transferStart + i))
  .find((n) => n)
if (!found || found.amount !== 40n * E18 || found.asset !== A) throw new Error('bob could not decrypt his note')

// 5. Bob withdraws 40 A to RECIPIENT, fee 1 A
tx = await buildVaultTransaction({
  tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [found], fee: E18, recipient: ADDR.recipient, relayer: ADDR.relayer, artifacts,
})
steps.withdraw = ser(tx)
push(tx)
console.log('5. withdraw proof ok')

// 6. Carol swaps 50 A -> B (spends the proofless note at index 4)
c50.index = 4
const outBlinding = randomField()
const outPubkey = carol.pubkeyFor(8)
const swapCall = encodeFunctionData({
  abi: parseAbi(['function swap(address tokenIn, address tokenOut, uint256 amountIn)']),
  functionName: 'swap',
  args: ['0x0000000000000000000000000000000000000000', ADDR.tokenB, 0n],
})
// VaultSwapAdapter.Order (single leg: the leg-2 fields stay empty)
const order = encodeVaultOrder({
  target: ADDR.router, callData: swapCall, nativeIn: false, nativeOut: false, usePermit2: false, tokenOut: ADDR.tokenB,
  minOut: 90n * E18, notePubkey: outPubkey, blinding: outBlinding, encryptedOutput: '0x',
})
tx = await buildVaultTransaction({ tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [c50], recipient: ADDR.adapter, adapterData: order, artifacts })
steps.swap = ser({ ...tx, expectedOutPubkey: outPubkey, expectedOutBlinding: outBlinding })
push(tx)
console.log('6. swap proof ok')

// negative fixture: an honest withdrawal of Alice's 60 A; the test re-labels it as B and the verifier must refuse
const bad = await buildVaultTransaction({ tree: buildVaultTree(leaves), token: ADDR.tokenA, inputs: [a60], recipient: ADDR.recipient, artifacts })
steps.badAsset = ser(bad)

const outDir = resolve(import.meta.dirname, '../../contracts/test/fixtures')
mkdirSync(outDir, { recursive: true })
const vectors = { p2_1_2: toHex(poseidonV2([1n, 2n])), emptyRoot: toHex(BigInt(buildVaultTree([]).root.toString())) }
writeFileSync(`${outDir}/vault.json`, JSON.stringify({ addresses: ADDR, vectors, ...steps }, null, 2))
console.log('fixtures written', `${outDir}/vault.json`)
await releaseHonkProvers()
process.exit(0)
