import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { TOKEN_PROBE_CODE } from '../src'

const artifact = new URL('../../contracts/out/TokenProbe.sol/TokenProbe.json', import.meta.url)

test('embedded TokenProbe bytecode matches the compiled contract', { skip: !existsSync(artifact) && 'contracts not built' }, () => {
  const a = JSON.parse(readFileSync(artifact, 'utf8'))
  // compare without the CBOR metadata tail: it hashes the source text, which differs with CRLF checkouts (Windows)
  const strip = (h: string) => h.slice(0, h.length - (parseInt(h.slice(-4), 16) * 2 + 4))
  assert.equal(strip(TOKEN_PROBE_CODE), strip(a.deployedBytecode.object), 'regenerate src/tokenProbeCode.ts (forge inspect TokenProbe deployedBytecode)')
})
