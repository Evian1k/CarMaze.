/**
 * CARMAZE isolated load test — measures REAL throughput/latency of this
 * deployment against read-only public endpoints. No writes, no destructive
 * traffic, safe against a dev server and against a production build alike.
 *
 * Usage:  node verification/load-test.mjs [seconds-per-level]
 * Levels: 20 → 100 → 500 → 1000 concurrent virtual users.
 *
 * Metrics per level: requests/sec, median, p95, p99, error rate.
 * Also samples the server process RSS periodically (best effort).
 *
 * NOTE (honesty): results are only comparable per environment. A dev server
 * (Turbopack, per-request compile checks) is NOT representative of a
 * production build; run this against `bun run start` for capacity evidence.
 */
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'

const BASE = process.env.BASE ?? 'http://localhost:3000'
const url = new URL(BASE)
const SECONDS = Number(process.argv[2] ?? 20)

const TARGETS = [
  { name: 'GET / (homepage shell)', path: '/' },
  { name: 'GET /api/vehicles (DB query)', path: '/api/vehicles' },
  { name: 'GET /api/spotlight/current (rotation)', path: '/api/spotlight/current' },
  { name: 'GET /api/health', path: '/api/health' },
]

function findServerPid() {
  // Prefer the real server process over shell wrappers: `next dev` runs as a
  // node child of `bash -c "… next dev …"`, whose cmdline also contains the
  // pattern. Sampling the wrapper would report ~3MB RSS instead of the server's.
  try {
    let fallback = null
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue
      try {
        const cmd = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8')
        const isServer = cmd.includes('next') && (cmd.includes('dev') || cmd.includes('server.js'))
        if (!isServer) continue
        // A cmdline that *starts with* a node executable is the actual server
        // process; a bash -c wrapper keeps the pattern anywhere in the line.
        if (cmd.startsWith('node') || cmd.includes('server.js')) return d
        if (fallback === null) fallback = d
      } catch { /* process vanished */ }
    }
    return fallback
  } catch { /* ignore */ }
  return null
}

async function sampleRss(pid) {
  if (!pid) return null
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    const m = status.match(/VmRSS:\s+(\d+)\s+kB/)
    return m ? Number(m[1]) / 1024 : null
  } catch { return null }
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 4096 })

function requestOnce(path) {
  return new Promise((resolve) => {
    const started = performance.now()
    const req = http.request(
      { hostname: url.hostname, port: url.port, path, method: 'GET', agent },
      (res) => {
        res.resume()
        res.on('end', () => resolve({ ms: performance.now() - started, ok: res.statusCode >= 200 && res.statusCode < 500 }))
      },
    )
    req.setTimeout(15000, () => { req.destroy(new Error('timeout')) })
    req.on('error', () => resolve({ ms: performance.now() - started, ok: false }))
    req.end()
  })
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx]
}

async function runLevel(target, vus, seconds) {
  const latencies = []
  let okCount = 0
  let errCount = 0
  let stop = false

  async function worker() {
    while (!stop) {
      const r = await requestOnce(target.path)
      latencies.push(r.ms)
      if (r.ok) okCount++; else errCount++
    }
  }

  const t0 = performance.now()
  const workers = Array.from({ length: vus }, () => worker())
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  stop = true
  await Promise.allSettled(workers)
  const wall = (performance.now() - t0) / 1000

  latencies.sort((a, b) => a - b)
  const total = okCount + errCount
  return {
    vus,
    rps: Math.round(total / wall),
    p50: Math.round(percentile(latencies, 50)),
    p95: Math.round(percentile(latencies, 95)),
    p99: Math.round(percentile(latencies, 99)),
    errors: errCount,
    total,
    errRate: total ? ((errCount / total) * 100).toFixed(2) : '0.00',
  }
}

async function main() {
  const pid = findServerPid()
  console.log(`═══ CARMAZE LOAD TEST — target ${BASE} · ${SECONDS}s per level ══`)
  console.log(`server pid: ${pid ?? 'unknown'} · cores: ${os.cpus().length}`)

  for (const target of TARGETS) {
    console.log(`\n── ${target.name} ──`)
    for (const vus of [20, 100, 500, 1000]) {
      const rssBefore = await sampleRss(pid)
      const r = await runLevel(target, vus, SECONDS)
      const rssAfter = await sampleRss(pid)
      console.log(
        `  ${String(vus).padStart(4)} VU · ${String(r.rps).padStart(6)} rps · p50 ${String(r.p50).padStart(5)}ms · p95 ${String(r.p95).padStart(6)}ms · p99 ${String(r.p99).padStart(6)}ms · errors ${r.errRate}% (${r.errors}/${r.total})${rssAfter ? ` · rss ${Math.round(rssBefore ?? 0)}→${Math.round(rssAfter)}MB` : ''}`,
      )
      // cooldown so the next level starts from a quiet server
      await new Promise((res) => setTimeout(res, 3000))
    }
  }
  console.log('\nDone. Read-only test — no data was written.')
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
