// Live mainnet test of the 1.0.15 public-address code (small real amounts), run from packages/wallet-core of
// https://github.com/SottoPrivacy-xyz/sotto-client:
//   SOTTO_TEST_MNEMONIC="..." node --import tsx update-1-0-15.mts <bal | buy | sell | wrap | unwrap>
// The phrase is read from the environment only and never printed. Use a wallet that holds only small test amounts.
import { createPublicClient, createWalletClient, defineChain, erc20Abi, formatUnits, http, parseUnits, type Address } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { quotePublicSwap, executePublicSwap, publicSwapChain } from './src/publicSwap.ts'
import { unwrapWhype, planUnwrap } from './src/unwrapWhype.ts'

const phrase = process.env.SOTTO_TEST_MNEMONIC
if (!phrase) throw new Error('set SOTTO_TEST_MNEMONIC')
const account = mnemonicToAccount(phrase)

const RPC = 'https://rpc.elysium.kinetiq.xyz'
const WHYPE = '0xbA876237B0F021A6c6D852d6c26E107997cC5E81' as Address
const USDC = '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65' as Address
const QUOTE_PROXY = 'https://bridge.sottoprivacy.xyz'
const chain = defineChain({ id: 99901, name: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const client = createPublicClient({ chain, transport: http(RPC) })
const wallet = createWalletClient({ account, chain, transport: http(RPC) })
const network = { chainId: 99901, name: 'Elysium', rpcUrl: RPC, currency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, tokens: [], private: { deployment: { WHYPE } } } as any

const deps = { chain: publicSwapChain(client as any), whype: WHYPE, quoteProxyUrl: QUOTE_PROXY }
const send = (tx: any) => wallet.sendTransaction({ account, chain, ...tx })
const tx = (h?: string) => (h ? `https://elysium.kinetiq.xyz/tx/${h}` : '-')

async function bal(label: string) {
  const [h, w, u] = await Promise.all([
    client.getBalance({ address: account.address }),
    client.readContract({ address: WHYPE, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
    client.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
  ])
  console.log(`${label}: HYPE ${formatUnits(h, 18)} | WHYPE ${formatUnits(w, 18)} | USDC ${formatUnits(u, 6)}`)
  return { h, w, u }
}

async function swap(name: string, tokenIn: any, tokenOut: any, amountIn: bigint, decIn: number, decOut: number) {
  const q = await quotePublicSwap(deps, { account: account.address, tokenIn, tokenOut, amountIn })
  console.log(`[${name}] quote: ${formatUnits(q.amountIn, decIn)} -> ${formatUnits(q.amountOut, decOut)} (min ${formatUnits(q.minOut, decOut)}) via ${q.route}; approval: ${q.needsApproval}; gas <= ${formatUnits(q.gasCostWei, 18)} HYPE; problem: ${q.problem?.message ?? 'none'}`)
  const r = await executePublicSwap({ ...deps, send }, { account: account.address, tokenIn, tokenOut, amountIn, minOut: q.minOut })
  console.log(`[${name}] OK swap ${tx(r.hash)}${r.approveHash ? ` | approve ${tx(r.approveHash)}` : ''}`)
}

const step = process.argv[2] ?? 'bal'
const before = await bal('before')
if (step === 'buy') await swap('HYPE->USDC', 'native', USDC, parseUnits('0.004', 18), 18, 6)
if (step === 'sell') {
  const u = (await client.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] })) as bigint
  const amt = u < 600000n ? u : 600000n // at most 0.6 USDC
  if (amt === 0n) throw new Error('no USDC to sell')
  await swap('USDC->HYPE', USDC, 'native', amt, 6, 18)
}
if (step === 'wrap') await swap('HYPE->WHYPE (wrap)', 'native', WHYPE, parseUnits('0.003', 18), 18, 18)
if (step === 'unwrap') {
  const amt = parseUnits('0.003', 18)
  const plan = await planUnwrap(client as any, network, account.address, amt)
  console.log(`[unwrap] plan: gas ${plan.gas}, fee cap ${formatUnits(plan.gas * plan.maxFeePerGas, 18)} HYPE`)
  console.log(`[unwrap] OK ${tx(await unwrapWhype(client as any, network, account, amt))}`)
}
const after = await bal('after')
console.log(`delta: HYPE ${formatUnits(after.h - before.h, 18)} | WHYPE ${formatUnits(after.w - before.w, 18)} | USDC ${formatUnits(after.u - before.u, 6)}`)
const allowance = await client.readContract({ address: USDC, abi: erc20Abi, functionName: 'allowance', args: [account.address, '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'] })
console.log(`USDC allowance left to the KyberSwap router: ${formatUnits(allowance as bigint, 6)}`)
