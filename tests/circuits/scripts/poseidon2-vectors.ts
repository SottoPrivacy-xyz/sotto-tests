/**
 * Poseidon2 differential vectors for the on-chain Yul implementation (packages/contracts/src/vault/Poseidon2.sol,
 * poseidon2-evm, not audited). Checked by packages/contracts/test/Poseidon2Diff.t.sol.
 *
 * Reference = the vault circuit's own code: packages/circuits/noir/p2ref (the vendored noir-lang/poseidon sponge with
 * the exact p2_2 / p2_3 / commitment functions of noir/vault), executed with noir_js (ACVM's BN254 Poseidon2
 * permutation). Every output is cross-checked against two more independent implementations, and the script fails on
 * any disagreement:
 *   - @zkpassport/poseidon2 (`poseidonV2`, what the client library uses for commitments and the tree)
 *   - Barretenberg (bb.js `poseidon2Hash`, the C++ native hash of the proving backend)
 *
 * Inputs are not stored: item i's inputs x0..x3 are derived from i (`inputOf`, mirrored in the Foundry test), which
 * keeps the fixture small (96 bytes per item: hash2(x0,x1), hash3(x0,x1,x2), commitment(x0,x1,x2,x3)).
 * Items 0..4095 enumerate every combination of 16 edge values for x0, x1, x2 (all hash2 / hash3 edge pairs and
 * triples); the rest mix uniform field elements, edge values, random bit lengths, values just below p, 160-bit
 * (asset) and 248-bit (amount) values.
 *
 *   node --import tsx scripts/poseidon2-vectors.ts [--n 10000]
 * Writes packages/contracts/test/fixtures/poseidon2-vectors.bin and poseidon2-vectors.json.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { encodeAbiParameters, keccak256, toHex } from 'viem'
import { poseidonV2 } from '../src'

export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
const ZERO_VALUE = 21663839004416932945382355908790599225266501822907911457504978515578255421292n
/** 16 edge values, all canonical (< p); the same list is in Poseidon2Diff.t.sol */
export const EDGE: bigint[] = [
  0n, 1n, 2n, 3n, P - 1n, P - 2n, (P - 1n) / 2n, (P + 1n) / 2n,
  2n ** 64n, 2n ** 128n, 2n ** 160n - 1n, 2n ** 248n - 1n, 2n ** 252n, 2n ** 253n, ZERO_VALUE, P - 2n ** 128n,
]
const U256 = [{ type: 'uint256' }, { type: 'uint256' }] as const
const h = (...xs: bigint[]) => BigInt(keccak256(encodeAbiParameters(xs.length === 2 ? U256 : [{ type: 'uint256' }], xs as any)))

/** k-th input (k = 0..3) of item i. Mirrors Poseidon2DiffTest._inputOf exactly. */
export function inputOf(i: number, k: number): bigint {
  if (i < 4096 && k < 3) return EDGE[(i >> (4 * k)) & 15]
  const r = h(BigInt(i), BigInt(k))
  const s = h(r)
  const shift = r >> 248n
  switch (Number(r % 8n)) {
    case 0: case 1: case 2: return s % P // uniform field element
    case 3: return EDGE[Number(s % 16n)]
    case 4: return (s >> shift) % P // random bit length (small values)
    case 5: return P - 1n - ((s >> shift) % P) // just below p
    case 6: return s % 2n ** 160n // asset-like (token address)
    default: return s % 2n ** 248n // amount-like
  }
}

const hex32 = (x: bigint) => toHex(x, { size: 32 })
const be32 = (x: bigint) => Buffer.from(hex32(x).slice(2), 'hex')

const argN = process.argv.indexOf('--n')
const N = argN > 0 ? Number(process.argv[argN + 1]) : 10_000
const B = 250 // batch size of the Noir program (global B in p2ref/src/main.nr)
if (N % B !== 0) throw new Error(`--n must be a multiple of ${B}`)

const here = import.meta.dirname
const circuits = resolve(here, '../../circuits')
const fixtures = resolve(here, '../../contracts/test/fixtures')
const circuitsRequire = createRequire(resolve(circuits, 'package.json'))
const importFrom = async (p: string): Promise<any> => import(pathToFileURL(p).href)

// ---- 1. compile the reference Noir program (same toolchain as build-noir.mjs: noir_wasm 1.0.0)
const fm = await importFrom(resolve(circuits, 'scripts/noir-fm.mjs'))
const { compile_program } = await importFrom(circuitsRequire.resolve('@noir-lang/noir_wasm'))
const { Noir } = await import('@noir-lang/noir_js')
const compiled = await fm.withPosixPath(() => compile_program(fm.noirFileManager(), '/p2ref', () => {}, () => {}))
const noir = new Noir(compiled.program)
const noirVersion: string = compiled.program.noir_version

// ---- 2. Barretenberg
const { BarretenbergSync } = await import('@aztec-foundation/bb.js')
await BarretenbergSync.initSingleton()
const bb = BarretenbergSync.getSingleton()
const bbHash = (xs: bigint[]) => BigInt(toHex(bb.poseidon2Hash({ inputs: xs.map((x) => new Uint8Array(be32(x))) }).hash))

// ---- 3. vectors
const out = Buffer.alloc(N * 96)
const t0 = Date.now()
let mismatches = 0
const fail = (what: string) => {
  mismatches++
  if (mismatches <= 20) console.error(`MISMATCH ${what}`)
}
for (let start = 0; start < N; start += B) {
  const x = [0, 1, 2, 3].map((k) => Array.from({ length: B }, (_, j) => inputOf(start + j, k)))
  const { returnValue } = await noir.execute({ x: x.map((col) => col.map(hex32)) })
  const [h2, h3, cm] = (returnValue as string[][]).map((col) => col.map((v) => BigInt(v)))
  for (let j = 0; j < B; j++) {
    const i = start + j
    const [a, b, c, d] = [x[0][j], x[1][j], x[2][j], x[3][j]]
    const ref = [h2[j], h3[j], cm[j]]
    const zk = [poseidonV2([a, b]), poseidonV2([a, b, c]), poseidonV2([a, b, poseidonV2([c, d])])]
    const nat = [bbHash([a, b]), bbHash([a, b, c]), bbHash([a, b, bbHash([c, d])])]
    for (let f = 0; f < 3; f++) {
      if (ref[f] >= P) fail(`item ${i} fn ${f}: Noir output not canonical`)
      if (zk[f] !== ref[f]) fail(`item ${i} fn ${f}: @zkpassport/poseidon2 ${zk[f]} != Noir ${ref[f]}`)
      if (nat[f] !== ref[f]) fail(`item ${i} fn ${f}: bb.js ${nat[f]} != Noir ${ref[f]}`)
      be32(ref[f]).copy(out, i * 96 + f * 32)
    }
  }
  if ((start / B) % 8 === 7) console.log(`${start + B}/${N} items (${Date.now() - t0} ms)`)
}
if (mismatches) throw new Error(`${mismatches} reference mismatches: the off-chain implementations disagree`)

// ---- 4. inputs >= p: what each reference does with them (the vault never hashes them: it requires < p first)
const probe = async (xs: bigint[]) => {
  const res: Record<string, string> = {}
  try {
    const col = (v: bigint) => Array(B).fill(hex32(v))
    const r = await noir.execute({ x: [col(xs[0]), col(xs[1]), col(0n), col(0n)] })
    res.noir = hex32(BigInt((r.returnValue as string[][])[0][0]))
  } catch (e) {
    res.noir = `rejected: ${String((e as Error).message ?? e).split('\n')[0].slice(0, 120)}`
  }
  try {
    res.zkpassport = hex32(poseidonV2(xs))
  } catch (e) {
    res.zkpassport = `rejected: ${String((e as Error).message ?? e).slice(0, 120)}`
  }
  try {
    res.bb = hex32(bbHash(xs))
  } catch (e) {
    res.bb = `rejected: ${String((e as Error).message ?? e).slice(0, 120)}`
  }
  res.reduced = hex32(poseidonV2(xs.map((v) => v % P)))
  return res
}
const nonCanonical = []
for (const xs of [[P, 0n], [P + 1n, 2n], [5n, 2n * P - 1n], [2n ** 256n - 1n, 7n], [P + ZERO_VALUE, P]]) {
  nonCanonical.push({ inputs: xs.map(hex32), ...(await probe(xs)) })
}

// ---- 5. write
const bin = resolve(fixtures, 'poseidon2-vectors.bin')
writeFileSync(bin, out)
const pkgVersion = (name: string) => JSON.parse(readFileSync(resolve(here, '../node_modules', name, 'package.json'), 'utf8')).version
const manifest = {
  description: 'Poseidon2 (BN254, t=4) differential vectors; see packages/client/scripts/poseidon2-vectors.ts',
  items: N,
  vectors: { hash2: N, hash3: N, commitment: N, total: 3 * N },
  layout: 'per item i (96 bytes): hash2(x0,x1) | hash3(x0,x1,x2) | commitment(x0,x1,x2,x3) = hash3(x0,x1,hash2(x2,x3)); big-endian; inputs from inputOf(i, k)',
  edgeValues: EDGE.map(hex32),
  sha256: createHash('sha256').update(out).digest('hex'),
  reference: {
    noir: `packages/circuits/noir/p2ref (vendored noir-lang/poseidon v0.4.0 sponge), noir ${noirVersion}, executed with @noir-lang/noir_js ${pkgVersion('@noir-lang/noir_js')}`,
    crossChecked: [
      `@zkpassport/poseidon2 ${pkgVersion('@zkpassport/poseidon2')}`,
      `@aztec-foundation/bb.js ${pkgVersion('@aztec-foundation/bb.js')} (poseidon2Hash)`,
    ],
    mismatches: 0,
  },
  /** inputs >= p: what each reference does (`reduced` = hash of the inputs mod p, what the Yul library returns) */
  nonCanonical,
  sample: [0, 1, 17, 4095, 4096, N - 1].map((i) => ({
    i,
    inputs: [0, 1, 2, 3].map((k) => hex32(inputOf(i, k))),
    hash2: '0x' + out.subarray(i * 96, i * 96 + 32).toString('hex'),
    hash3: '0x' + out.subarray(i * 96 + 32, i * 96 + 64).toString('hex'),
    commitment: '0x' + out.subarray(i * 96 + 64, i * 96 + 96).toString('hex'),
  })),
}
writeFileSync(resolve(fixtures, 'poseidon2-vectors.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(`${3 * N} vectors (${N} items) written to ${bin} in ${Date.now() - t0} ms; Noir = zkpassport = bb.js on every one`)
console.log('inputs >= p:', JSON.stringify(nonCanonical, null, 1))
process.exit(0)
