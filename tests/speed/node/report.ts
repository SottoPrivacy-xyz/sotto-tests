/**
 * Summary tables of the speed runs in docs/speed/*.jsonl (Markdown on stdout): per path / label / action, n, ok,
 * click -> included p50 / p90 (and min / max), click -> done p50, and the median stage breakdown.
 *
 *   node --import tsx bench/report.ts [files...]   (default: every docs/speed/*.jsonl)
 */
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const dir = resolve(import.meta.dirname, '../../../docs/speed')
const files = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => resolve(dir, f))
const rows: any[] = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))

/** nearest-rank percentile */
const pct = (xs: number[], p: number) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
}
const sec = (ms: number | null) => (ms === null || ms === undefined ? '–' : (ms / 1000).toFixed(2))
const med = (xs: (number | null | undefined)[]) => pct(xs.filter((x): x is number => typeof x === 'number'), 0.5)

const groups = new Map<string, any[]>()
for (const r of rows) {
  if (r.label === 'smoke' || r.label === 'churn' || r.excluded) continue
  // ticket actions that found no ready ticket ran the fallback (a normal private swap, proof at the click): own row
  const action = String(r.action).startsWith('ticket') && r.ok && r.viaTicket === false ? `${r.action} (no ticket → fallback)` : r.action
  const k = `${r.path}|${r.label}|${action}`
  groups.set(k, [...(groups.get(k) ?? []), r])
}

console.log('| path | label | action | n ok/all | click→included p50 | p90 | min | max | click→done p50 | via ticket | stages (median ms after click) | relayer check / sim / send / include (median ms) |')
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const [k, rs] of [...groups].sort()) {
  const [path, label, action] = k.split('|')
  const ok = rs.filter((r) => r.ok)
  // the baseline client library had no "included" mark: click -> done (inclusion + the own receipt read) is its upper bound
  const inc = ok.map((r) => r.clickToIncludedMs).filter((x: unknown): x is number => typeof x === 'number')
  const done = ok.map((r) => r.clickToDoneMs).filter((x: unknown): x is number => typeof x === 'number')
  const marks = new Map<string, number[]>()
  // fast-path runs carry the client library's timeline marks; baseline runs only the older progress events (route / proving / relaying)
  const hasMarks = ok.some((r) => (r.stages ?? []).some((s: any) => !String(s.mark).startsWith('progress:')))
  for (const r of ok) {
    const seen = new Set<string>()
    for (const s of r.stages ?? []) {
      const m = String(s.mark)
      if (hasMarks === m.startsWith('progress:') || typeof s.ms !== 'number' || seen.has(m)) continue
      seen.add(m) // first occurrence per run (a re-proved swap passes some marks twice)
      marks.set(m, [...(marks.get(m) ?? []), s.ms])
    }
  }
  const stages = [...marks].map(([m, xs]) => `${m} ${med(xs)}`).join(', ')
  const rel = ['checkMs', 'simMs', 'sendMs', 'includeMs'].map((f) => med(ok.map((r) => r.relayer?.[f]))).map((x) => x ?? '–').join(' / ')
  const tickets = ok.filter((r) => r.viaTicket === true).length
  console.log(`| ${path} | ${label} | ${action} | ${ok.length}/${rs.length} | ${sec(pct(inc, 0.5))} | ${sec(pct(inc, 0.9))} | ${sec(inc.length ? Math.min(...inc) : null)} | ${sec(inc.length ? Math.max(...inc) : null)} | ${sec(pct(done, 0.5))} | ${action.startsWith('ticket') ? `${tickets}/${ok.length}` : '–'} | ${stages || '–'} | ${rel} |`)
}
