/**
 * CARMAZE SPOTLIGHT verification suite — run against a LOCAL dev server.
 *
 *   bun verification/spotlight-tests.ts
 *
 * Mirrors the conventions of verification/security-tests.ts (plain fetch +
 * cookie jar + honest pass/fail counters). Destructive only to SPOTLIGHT
 * fixtures it creates itself; restores scheduler settings at the end.
 *
 * Covers (PART 9 of the Spotlight brief):
 *  - API validation + RBAC (advertiser isolation, staff gates, demo sandbox)
 *  - Campaign approval / rejection lifecycle (advertisers CANNOT self-approve)
 *  - Media validation (format sniffing, video duration, poster requirement)
 *  - The server-authoritative rotation with CONFIGURABLE TEST DURATIONS
 *    (slotMinutes=1): same slot for multiple simultaneous visitors, browser
 *    refresh never restarts a window, fair rotation avoids consecutive same
 *    advertiser, pause/resume/cancel/expiry handled correctly
 *  - Honest payment: unpaid campaigns NEVER display; PENDING invoice only
 *    becomes exposure after FINANCE reconciliation (mark-paid) — and the
 *    M-Pesa-unconfigured path fails honestly (501)
 *  - Impressions dedupe + click tracking (real counters only)
 *  - No-eligible-ad path → homepage shows the normal hero (active: null)
 */

const BASE = process.env.SPOTLIGHT_TEST_BASE ?? 'http://localhost:3000'

type Jar = Record<string, string>

let pass = 0
let fail = 0
const failures: string[] = []

function check(name: string, ok: boolean, evidence: string): void {
  if (ok) {
    pass++
    console.log(`PASS — ${name}  (${evidence})`)
  } else {
    fail++
    failures.push(`${name} — ${evidence}`)
    console.log(`FAIL — ${name}  (${evidence})`)
  }
}

function section(title: string): void {
  console.log(`\n━━━ ${title} ━━━`)
}

async function req(
  method: string,
  path: string,
  jar?: Jar,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; json: any; setCookie: string | null }> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (jar) {
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
    if (cookie) headers['cookie'] = cookie
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie && jar) {
    for (const part of setCookie.split(',(?=[^;]+=)') as unknown as string[]) {
      const m = /([^=]+)=([^;]*)/.exec(part)
      if (m) jar[m[1].trim()] = m[2]
    }
  }
  let json: any = null
  try { json = await res.json() } catch { /* empty body ok */ }
  return { status: res.status, json, setCookie }
}

async function upload(
  jar: Jar,
  file: { bytes: Uint8Array; name: string; type: string },
  kind: string,
  purpose = 'spotlight-campaign',
): Promise<{ status: number; json: any }> {
  const fd = new FormData()
  fd.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name)
  fd.append('kind', kind)
  fd.append('purpose', purpose)
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
  const res = await fetch(`${BASE}/api/upload`, {
    method: 'POST',
    headers: { cookie },
    body: fd,
  })
  let json: any = null
  try { json = await res.json() } catch { /* */ }
  return { status: res.status, json }
}

async function loginAs(email: string): Promise<Jar> {
  const jar: Jar = {}
  const r = await req('POST', '/api/auth/login', jar, { email, password: 'CarmazeDemo2025!' })
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status}`)
  return jar
}

async function demoAs(roleKey: string): Promise<Jar> {
  const jar: Jar = {}
  const r = await req('POST', '/api/auth/demo', jar, { role: roleKey })
  if (r.status !== 200) throw new Error(`demo login failed for ${roleKey}: ${r.status}`)
  return jar
}

// ── fixture bytes ────────────────────────────────────────────────────────────

/** 1x1 PNG (inert, magic-byte valid). */
const PNG_1PX = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
), (c) => c.charCodeAt(0))

/** Structural MP4: ftyp + moov/mvhd with real timescale/duration — enough for
 *  the server-side duration parser (playback is not exercised here). */
function minimalMp4(durationSec: number, timescale = 1000): Uint8Array {
  const buf = new Uint8Array(16 + 116)
  const dv = new DataView(buf.buffer)
  // ftyp box (16 bytes)
  dv.setUint32(0, 16)
  buf.set([0x66, 0x74, 0x79, 0x70], 4) // 'ftyp'
  buf.set([0x69, 0x73, 0x6f, 0x6d], 8) // 'isom'
  dv.setUint32(12, 0x200)
  // moov box (116 bytes) → mvhd box (108) version 0
  const moov = 16
  const mvhd = moov + 8
  dv.setUint32(moov, 116)
  buf.set([0x6d, 0x6f, 0x6f, 0x76], moov + 4) // 'moov'
  dv.setUint32(mvhd, 108)
  buf.set([0x6d, 0x76, 0x68, 0x64], mvhd + 4) // 'mvhd'
  buf[mvhd + 8] = 0 // version 0; flags 0
  // body starts at mvhd+8: ctime(4) mtime(4) timescale(4)@+8? layout:
  // version+flags(4) ctime(4) mtime(4) timescale(4) duration(4) →
  // timescale at mvhd+8+8=+16? body=mvhd+8 → ctime@body mtime@body+4
  // timescale@body+8 duration@body+12 — matches parseMvhd (timescale body+12,
  // duration body+16) only if body starts AFTER version+flags:
  // parseMvhd: body = off + header; version@body; timescale@body+12;
  // duration@body+16 → version(1)+flags(3)=4 → ctime@body+4 mtime@body+8
  // timescale@body+12 duration@body+16. So write accordingly:
  dv.setUint32(mvhd + 8 + 12, timescale)
  dv.setUint32(mvhd + 8 + 16, durationSec * timescale)
  dv.setUint32(mvhd + 8 + 20, 0x00010000) // rate 1.0
  buf[mvhd + 8 + 24] = 0x40 // volume 0x4000 high byte
  return buf
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(
  name: string,
  fn: () => Promise<{ ok: boolean; evidence: string }>,
  timeoutMs: number,
  intervalMs = 2500,
): Promise<void> {
  const started = Date.now()
  let last = { ok: false, evidence: 'no attempt' }
  while (Date.now() - started < timeoutMs) {
    last = await fn()
    if (last.ok) {
      check(name, true, `${last.evidence} (waited ${Math.round((Date.now() - started) / 1000)}s)`)
      return
    }
    await sleep(intervalMs)
  }
  check(name, false, `${last.evidence} (timeout ${Math.round(timeoutMs / 1000)}s)`)
}

function fmtWindow(startsAt: string, endsAt: string): string {
  return `${Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 1000)}s window`
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`CARMAZE SPOTLIGHT verification — ${BASE}`)

  // Isolation guard (same posture as security-tests.ts).
  const health = await req('GET', '/api/health')
  if (health.status !== 200 || health.json?.service !== 'carmaze') {
    console.error('Guard refusal: /api/health is not a healthy CARMAZE dev server.')
    process.exit(3)
  }

  // ═══ 1. RBAC & validation gates ═══
  section('1. RBAC & API validation gates')
  let r = await req('GET', '/api/spotlight/campaigns')
  check('unauthenticated campaign list rejected', r.status === 401, `status ${r.status}`)
  r = await req('GET', '/api/admin/spotlight')
  check('unauthenticated admin overview rejected', r.status === 401, `status ${r.status}`)

  const customer = await demoAs('customer')
  r = await req('GET', '/api/spotlight/campaigns', customer)
  check('customer sees honest ineligible eligibility (not an error)',
    r.status === 200 && r.json?.eligibility?.eligible === false,
    `status ${r.status}, eligible=${r.json?.eligibility?.eligible}`)
  r = await req('POST', '/api/spotlight/campaigns', customer, {
    orgId: 'x', title: 'Customer ad attempt', message: 'Should not be allowed at all',
    ctaLabel: 'Go', destinationUrl: '#/showrooms/x', mediaKind: 'IMAGE',
    mediaUrl: '/api/spotlight/media/x.0000000000000000.png',
  })
  check('customer cannot create campaigns', r.status === 403, `status ${r.status} code=${r.json?.error}`)
  r = await req('GET', '/api/admin/spotlight', customer)
  check('customer blocked from admin spotlight', r.status === 401 || r.status === 403, `status ${r.status}`)
  r = await req('PATCH', '/api/admin/spotlight/settings', customer, { slotMinutes: 1 })
  check('customer cannot change scheduler settings', r.status === 401 || r.status === 403, `status ${r.status}`)

  const dealer = await demoAs('showroom-owner')
  const garage = await demoAs('garage-owner')
  const admin = await loginAs('admin@carmaze.co.ke')
  const finance = await loginAs('finance@carmaze.co.ke')

  // Idempotency: cancel any campaigns left over from previous suite runs so
  // rotation waits only ever see THIS run's fixtures.
  for (const actor of [dealer, garage]) {
    const list = await req('GET', '/api/spotlight/campaigns', actor)
    for (const c of list.json?.campaigns ?? []) {
      if (!['CANCELLED', 'ENDED'].includes(c.status)) {
        await req('PATCH', `/api/spotlight/campaigns/${c.id}`, actor, { action: 'cancel', reason: 'Spotlight suite: pre-run cleanup' })
      }
    }
  }
  const preState = await req('GET', '/api/spotlight/current')
  check('pre-run: leftover-free rotation shows normal hero', preState.json?.active === null, `active=${preState.json?.active === null ? 'null' : preState.json?.active?.campaign?.refCode}`)

  r = await req('GET', '/api/spotlight/campaigns', dealer)
  const dealerElig = r.json?.eligibility
  check('dealer org eligible for Spotlight',
    r.status === 200 && dealerElig?.eligible === true && !!dealerElig?.orgId,
    `status ${r.status}, org=${dealerElig?.orgName ?? '—'}, verified=${dealerElig?.verified}`)
  const dealerOrgId = dealerElig?.orgId as string
  const dealerOrgName = dealerElig?.orgName as string

  const gr = await req('GET', '/api/spotlight/campaigns', garage)
  const garageElig = gr.json?.eligibility
  check('garage org eligible for Spotlight',
    gr.status === 200 && garageElig?.eligible === true && !!garageElig?.orgId,
    `status ${gr.status}, org=${garageElig?.orgName ?? '—'}`)
  const garageOrgId = garageElig?.orgId as string

  r = await req('GET', '/api/admin/spotlight', admin)
  check('real admin can open Spotlight control center',
    r.status === 200 && typeof r.json?.settings?.slotMinutes === 'number' && Array.isArray(r.json?.packages),
    `status ${r.status}, slotMinutes=${r.json?.settings?.slotMinutes}, packages=${r.json?.packages?.length}`)
  const originalSettings = r.json?.settings as { slotMinutes: number } | undefined
  void originalSettings

  // ═══ 2. Media validation ═══
  section('2. Spotlight media validation')
  r = await upload(dealer, { bytes: new TextEncoder().encode('definitely not an image'), name: 'evil.png', type: 'image/png' }, 'spotlight')
  check('non-image bytes refused for spotlight kind', r.status === 415, `status ${r.status} code=${r.json?.error}`)
  r = await upload(dealer, { bytes: new TextEncoder().encode('GIF89a fake'), name: 'fake.mp4', type: 'video/mp4' }, 'spotlight')
  check('GIF bytes posing as mp4 refused (magic bytes)', r.status === 415, `status ${r.status} code=${r.json?.error}`)
  r = await upload(dealer, { bytes: minimalMp4(120), name: 'toolong.mp4', type: 'video/mp4' }, 'spotlight')
  check('over-length video refused (server-parsed duration)', r.status === 415, `status ${r.status} code=${r.json?.error}`)
  r = await upload(dealer, { bytes: minimalMp4(0.2), name: 'tooshort.mp4', type: 'video/mp4' }, 'spotlight')
  check('sub-half-second video refused', r.status === 415, `status ${r.status} code=${r.json?.error}`)
  r = await upload(dealer, { bytes: PNG_1PX, name: 'creative.png', type: 'image/png' }, 'spotlight')
  const dealerImage = r.json
  check('valid PNG accepted for spotlight (inert image servable)',
    r.status === 201 && dealerImage?.url?.startsWith('/api/spotlight/media/') && dealerImage?.viewable === true,
    `status ${r.status}, url=${dealerImage?.url}, scan=${dealerImage?.scanStatus}`)
  r = await upload(dealer, { bytes: minimalMp4(3), name: 'clip.mp4', type: 'video/mp4' }, 'spotlight')
  const dealerVideo = r.json
  check('valid 3s MP4 accepted with server-parsed duration',
    r.status === 201 && dealerVideo?.kind === 'VIDEO' && typeof dealerVideo?.durationMs === 'number' && dealerVideo.durationMs >= 2800 && dealerVideo.durationMs <= 3200,
    `status ${r.status}, kind=${dealerVideo?.kind}, durationMs=${dealerVideo?.durationMs}`)
  check('MP4 honest quarantine (no scanner installed → fail-closed, not servable yet)',
    dealerVideo?.viewable === false && dealerVideo?.scanStatus === 'SCANNER_UNAVAILABLE',
    `viewable=${dealerVideo?.viewable}, scan=${dealerVideo?.scanStatus}`)
  r = await fetch(`${BASE}${dealerVideo.url}`)
  check('quarantined video NOT served (423 fail-closed)', r.status === 423, `status ${r.status}`)

  // ═══ 3. Campaign creation + destination security ═══
  section('3. Campaign creation & destination ownership')
  r = await req('POST', '/api/spotlight/campaigns', dealer, {
    orgId: dealerOrgId, title: 'Foreign destination attempt', message: 'Trying to point at another business',
    ctaLabel: 'Visit', destinationUrl: '#/showrooms/not-my-org-xyz', mediaKind: 'IMAGE', mediaUrl: dealerImage.url,
  })
  check('destination pointing at another org rejected', r.status === 400 && r.json?.error === 'INVALID_DESTINATION', `status ${r.status} code=${r.json?.error}`)
  r = await req('POST', '/api/spotlight/campaigns', dealer, {
    orgId: dealerOrgId, title: 'Foreign media attempt', message: 'Trying to use someone else media ref',
    ctaLabel: 'Visit', destinationUrl: `#/showrooms/${dealerOrgId}`, mediaKind: 'IMAGE',
    mediaUrl: `/api/spotlight/media/attacker.0000000000000000.png`,
  })
  check('media reference not owned by org rejected', r.status === 400 && r.json?.error === 'MEDIA_NOT_OWNED', `status ${r.status} code=${r.json?.error}`)
  r = await req('POST', '/api/spotlight/campaigns', dealer, {
    orgId: dealerOrgId, title: 'Video without poster', message: 'Video campaigns need poster fallbacks',
    ctaLabel: 'Visit', destinationUrl: `#/showrooms/${dealerOrgId}`, mediaKind: 'VIDEO', mediaUrl: dealerVideo.url,
  })
  check('video campaign without poster rejected', r.status === 400 && r.json?.error === 'POSTER_REQUIRED', `status ${r.status} code=${r.json?.error}`)
  r = await upload(garage, { bytes: PNG_1PX, name: 'garage.png', type: 'image/png' }, 'spotlight')
  const garageImage = r.json

  const created: { dealerA?: any; dealerB?: any; garageB?: any; garageC?: any } = {}
  r = await req('POST', '/api/spotlight/campaigns', dealer, {
    orgId: dealerOrgId, title: 'Nairobi Premium SUVs Showcase', message: 'Walk into our Mombasa Road showroom and drive home in a premium SUV today.',
    ctaLabel: 'Visit showroom', destinationUrl: `#/showrooms/${dealerOrgId}`, mediaKind: 'IMAGE', mediaUrl: dealerImage.url,
  })
  created.dealerA = r.json?.campaign
  check('dealer campaign created (DRAFT)', r.status === 201 && created.dealerA?.status === 'DRAFT', `status ${r.status}, ref=${created.dealerA?.refCode}`)

  r = await req('POST', '/api/spotlight/campaigns', dealer, {
    orgId: dealerOrgId, title: 'Trade-In Weekend Extended', message: 'Bring your current car and get a verified trade-in valuation within one hour.',
    ctaLabel: 'Learn more', destinationUrl: `#/cars?org=${dealerOrgId}`, mediaKind: 'IMAGE', mediaUrl: dealerImage.url,
  })
  created.dealerB = r.json?.campaign
  check('second dealer campaign created on listings destination', r.status === 201 && created.dealerB?.destinationUrl === `#/cars?org=${dealerOrgId}`, `status ${r.status}, dest=${created.dealerB?.destinationUrl}`)

  r = await req('POST', '/api/spotlight/campaigns', garage, {
    orgId: garageOrgId, title: 'Certified Service Special', message: 'Book a full vehicle inspection with certified mechanics this month.',
    ctaLabel: 'Book service', destinationUrl: `#/garages/${garageOrgId}`, mediaKind: 'IMAGE', mediaUrl: garageImage.url,
  })
  created.garageB = r.json?.campaign
  check('garage campaign created on garage storefront', r.status === 201, `status ${r.status}, ref=${created.garageB?.refCode}`)

  // ═══ 4. Lifecycle: submit → review (advertisers CANNOT self-approve) ═══
  section('4. Approval lifecycle & self-approval block')
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerA.id}`, dealer, { action: 'approve' })
  check('advertiser approve action does not exist on advertiser surface', r.status === 400, `status ${r.status} code=${r.json?.error}`)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerA.id}`, garage, { action: 'submit' })
  check('garage cannot act on dealer campaign (cross-org isolation)', r.status === 403 || r.status === 404, `status ${r.status}`)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerA.id}`, dealer, { action: 'submit' })
  check('dealer submits campaign for review', r.status === 200 && r.json?.campaign?.status === 'PENDING_REVIEW', `status ${r.status}, status=${r.json?.campaign?.status}`)
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.dealerA.id}`, admin, { action: 'reject' })
  check('admin reject without reason refused', r.status === 400, `status ${r.status} code=${r.json?.error}`)
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.dealerA.id}`, admin, { action: 'reject', reason: 'Creative text mentions prices not present on the linked page.' })
  check('admin rejects with required reason', r.status === 200 && r.json?.campaign?.status === 'REJECTED' && !!r.json?.campaign?.statusReason, `status ${r.status}, reason=${(r.json?.campaign?.statusReason ?? '').slice(0, 40)}`)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerA.id}`, dealer, { action: 'update', message: 'Walk into our Mombasa Road showroom and meet the verified team behind every listing.' })
  check('rejected campaign returns to editable draft', r.status === 200 && r.json?.campaign?.status === 'DRAFT', `status ${r.status}, status=${r.json?.campaign?.status}`)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerA.id}`, dealer, { action: 'submit' })
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.dealerA.id}`, admin, { action: 'approve' })
  check('admin approves resubmitted campaign', r.status === 200 && r.json?.campaign?.status === 'APPROVED', `status ${r.status}, status=${r.json?.campaign?.status}`)

  r = await req('PATCH', `/api/spotlight/campaigns/${created.garageB.id}`, garage, { action: 'submit' })
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.garageB.id}`, admin, { action: 'approve' })
  check('garage campaign approved (windows granted later, after window-1 checks)', r.status === 200 && r.json?.campaign?.status === 'APPROVED', `status ${r.status}`)

  // ═══ 5. Honest payment: unpaid NEVER displays ═══
  section('5. Payment honesty')
  // Configure the FAST test duration BEFORE any campaign becomes selectable:
  // windows commit with the settings in force at creation, and a live window
  // is never reshuffled (that is the contract). Pre-setting slotMinutes=1
  // guarantees every window this run creates is 60 seconds.
  r = await req('PATCH', '/api/admin/spotlight/settings', admin, { slotMinutes: 1 })
  check('admin sets slotMinutes=1 for testing (before any grant)', r.status === 200 && r.json?.settings?.slotMinutes === 1, `status ${r.status}, slotMinutes=${r.json?.settings?.slotMinutes}`)
  r = await req('GET', '/api/spotlight/current')
  check('unpaid+ungranted approved campaign NOT displayed (server rotation)',
    r.status === 200 && r.json?.active === null,
    `status ${r.status}, active=${r.json?.active === null ? 'null' : 'PRESENT!'}`)

  r = await req('POST', `/api/spotlight/campaigns/${created.dealerA.id}/purchase`, dealer, { orgId: dealerOrgId, packageCode: 'spotlight-starter' })
  const invoiceId = r.json?.invoiceId
  check('purchase creates PENDING invoice (nothing activated)', r.status === 201 && r.json?.paymentStatus === 'PENDING' && !!invoiceId,
    `status ${r.status}, invoice=${r.json?.invoiceRef}, amount=${r.json?.amountMinor}`)
  r = await req('POST', `/api/spotlight/campaigns/${created.dealerA.id}/purchase`, dealer, { orgId: dealerOrgId, packageCode: 'spotlight-starter' })
  check('duplicate open invoice refused (409 INVOICE_EXISTS)', r.status === 409 && r.json?.error === 'INVOICE_EXISTS' && r.json?.invoiceId === invoiceId, `status ${r.status}`)
  r = await req('GET', '/api/spotlight/current')
  check('awaiting-payment campaign still NOT displayed', r.json?.active === null, `active=${r.json?.active === null ? 'null' : 'PRESENT!'}`)
  r = await req('POST', '/api/billing/mpesa/stkpush', dealer, { invoiceId, phone: '+254700000001' })
  check('payment initiation fails honestly (demo sandbox 403 or unconfigured 501 — never fake success)',
    (r.status === 501 && r.json?.error === 'MPESA_NOT_CONFIGURED') || (r.status === 403 && r.json?.error === 'DEMO_SANDBOXED'),
    `status ${r.status} code=${r.json?.error}`)
  // Full honest path: FINANCE manual reconciliation of the real invoice.
  r = await req('POST', `/api/billing/invoices/${invoiceId}/mark-paid`, finance, { note: 'Spotlight suite: bank transfer reconciliation' })
  check('FINANCE reconciliation grants rotation windows (real payment record)',
    r.status === 200, `status ${r.status} code=${r.json?.error ?? 'ok'}`)
  r = await req('GET', '/api/spotlight/campaigns', dealer)
  const paidCampaign = (r.json?.campaigns ?? []).find((c: any) => c.id === created.dealerA.id)
  check('campaign payment state is PAID with granted slots',
    paidCampaign?.paymentStatus === 'PAID' && paidCampaign?.slotsTotal === 10 && paidCampaign?.slotsRemaining === 10,
    `payment=${paidCampaign?.paymentStatus}, slotsTotal=${paidCampaign?.slotsTotal}, remaining=${paidCampaign?.slotsRemaining}`)

  // ═══ 6. Server-authoritative rotation (configurable test duration) ═══
  section('6. Rotation with slotMinutes=1 (configurable test duration)')
  r = await req('PATCH', '/api/admin/spotlight/settings', admin, { slotMinutes: 0 })
  check('settings validation: 0 minutes refused', r.status === 400, `status ${r.status}`)
  r = await req('PATCH', '/api/admin/spotlight/settings', admin, { slotMinutes: 9999 })
  check('settings validation: 9999 minutes refused', r.status === 400, `status ${r.status}`)
  r = await req('PATCH', '/api/admin/spotlight/settings', finance, { slotMinutes: 5 })
  check('FINANCE (non-ADMIN/FOUNDER) cannot change settings', r.status === 403, `status ${r.status} code=${r.json?.error}`)

  // Window 1: dealer A (PAID) displays. Garage B has no slots → ineligible.
  await waitFor('window 1: paid dealer campaign goes live', async () => {
    const cur = await req('GET', '/api/spotlight/current')
    const ok = cur.json?.active?.campaign?.refCode === created.dealerA.refCode
    return { ok, evidence: `active=${cur.json?.active?.campaign?.refCode ?? 'null'}` }
  }, 90_000)
  let cur = await req('GET', '/api/spotlight/current')
  const slot1 = cur.json?.active
  check('window is exactly 60s (configurable slotMinutes honoured)', slot1 && new Date(slot1.endsAt).getTime() - new Date(slot1.startsAt).getTime() === 60_000, fmtWindow(slot1?.startsAt, slot1?.endsAt))

  // Refresh stability + simultaneous visitors.
  const anon1: Jar = {}
  const anon2: Jar = {}
  const v1 = await req('GET', '/api/spotlight/current', anon1)
  const v2 = await req('GET', '/api/spotlight/current', anon2)
  const again = await req('GET', '/api/spotlight/current')
  check('refreshing the browser does NOT restart the slot (same slotId)',
    v1.json?.active?.slotId === slot1.slotId && again.json?.active?.slotId === slot1.slotId,
    `slotIds: ${slot1.slotId.slice(-6)}/${v1.json?.active?.slotId?.slice(-6)}/${again.json?.active?.slotId?.slice(-6)}`)
  check('multiple simultaneous visitors see the SAME campaign window',
    v2.json?.active?.slotId === slot1.slotId && v2.json?.active?.campaign?.refCode === created.dealerA.refCode,
    `visitor2=${v2.json?.active?.campaign?.refCode ?? 'null'}`)

  // Slot accounting on first exposure.
  r = await req('GET', '/api/spotlight/campaigns', dealer)
  const afterShow = (r.json?.campaigns ?? []).find((c: any) => c.id === created.dealerA.id)
  check('slot accounting: one window consumed', afterShow?.slotsUsed === 1 && afterShow?.slotsRemaining === 9, `used=${afterShow?.slotsUsed}, remaining=${afterShow?.slotsRemaining}`)

  // Tracking: impression dedupe + click counting (real counters).
  r = await req('POST', '/api/spotlight/track', undefined, { slotId: slot1.slotId, event: 'IMPRESSION' })
  check('impression counted once', r.json?.counted === true, `counted=${r.json?.counted}`)
  r = await req('POST', '/api/spotlight/track', undefined, { slotId: slot1.slotId, event: 'IMPRESSION' })
  check('duplicate impression deduped', r.json?.counted === false, `counted=${r.json?.counted}`)
  r = await req('POST', '/api/spotlight/track', undefined, { slotId: slot1.slotId, event: 'CLICK' })
  check('click counted', r.json?.counted === true, `counted=${r.json?.counted}`)
  r = await req('POST', '/api/spotlight/track', undefined, { slotId: 'nonexistent-slot', event: 'CLICK' })
  check('tracking unknown slot is safely ignored', r.status === 200 && r.json?.counted === false, `status ${r.status}, counted=${r.json?.counted}`)
  r = await req('GET', '/api/spotlight/campaigns', dealer)
  const tracked = (r.json?.campaigns ?? []).find((c: any) => c.id === created.dealerA.id)
  check('campaign metrics reflect real events only', tracked?.impressions >= 1 && tracked?.clicks >= 1, `impressions=${tracked?.impressions}, clicks=${tracked?.clicks}`)

  // Grant the garage campaign its rotation windows ONLY now: window 1 must
  // belong to the PAID dealer campaign, and the garage campaign becomes the
  // fresh challenger for window 2 (fair rotation).
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.garageB.id}`, admin, { action: 'grant-slots', slots: 2, note: 'Spotlight suite: garage rotation windows' })
  check('garage campaign granted 2 rotation windows (honest admin grant)', r.status === 200 && r.json?.campaign?.slotsRemaining === 2 && r.json?.campaign?.paymentStatus !== 'PAID', `status ${r.status}, remaining=${r.json?.campaign?.slotsRemaining}`)

  // ═══ Window 2: fair rotation to a DIFFERENT advertiser ═══
  await waitFor('window 2: rotation advances to the garage advertiser (not the same org consecutively)', async () => {
    const c = await req('GET', '/api/spotlight/current')
    const a = c.json?.active
    const ok = a && a.campaign.refCode === created.garageB.refCode && new Date(a.startsAt).getTime() >= new Date(slot1.endsAt).getTime() - 1000
    return { ok, evidence: `active=${a?.campaign?.refCode ?? 'null'}, startsAt=${a?.startsAt ?? '—'}` }
  }, 100_000)
  cur = await req('GET', '/api/spotlight/current')
  const slot2 = cur.json?.active
  check('windows chain contiguously (startsAt == previous endsAt)',
    slot2 && Math.abs(new Date(slot2.startsAt).getTime() - new Date(slot1.endsAt).getTime()) < 2000,
    `gap=${slot2 ? (new Date(slot2.startsAt).getTime() - new Date(slot1.endsAt).getTime()) : '—'}ms`)

  // Pause mid-window → campaign leaves rotation immediately.
  r = await req('PATCH', `/api/spotlight/campaigns/${created.garageB.id}`, garage, { action: 'pause', reason: 'Creative refresh in progress' })
  check('garage pauses own campaign', r.status === 200 && r.json?.campaign?.status === 'PAUSED', `status ${r.status}`)
  await waitFor('paused campaign leaves rotation (window skipped, no broken ad)', async () => {
    const c = await req('GET', '/api/spotlight/current')
    const a = c.json?.active
    const ok = !a || a.campaign.refCode !== created.garageB.refCode
    return { ok, evidence: `active=${a?.campaign?.refCode ?? 'null'}` }
  }, 30_000)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.garageB.id}`, garage, { action: 'resume' })
  check('garage resumes own campaign', r.status === 200 && r.json?.campaign?.status === 'APPROVED', `status ${r.status}`)

  // Comp-granted campaign with exactly 1 slot: displays, then ENDS (no
  // indefinite queue occupation; honest admin-grant state, not "paid").
  // It must be APPROVED before the grant — grants to drafts never display.
  r = await req('PATCH', `/api/spotlight/campaigns/${created.dealerB.id}`, dealer, { action: 'submit' })
  check('dealer B submitted for review', r.status === 200 && r.json?.campaign?.status === 'PENDING_REVIEW', `status ${r.status}`)
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.dealerB.id}`, admin, { action: 'approve' })
  check('dealer B approved', r.status === 200 && r.json?.campaign?.status === 'APPROVED', `status ${r.status}`)
  r = await req('PATCH', `/api/admin/spotlight/campaigns/${created.dealerB.id}`, admin, { action: 'grant-slots', slots: 1, note: 'Spotlight suite: launch giveaway' })
  check('admin comp grant is honest (paymentStatus stays UNPAID/PENDING, compGranted=true)',
    r.status === 200 && r.json?.campaign?.compGranted === true && r.json?.campaign?.paymentStatus !== 'PAID',
    `status ${r.status}, comp=${r.json?.campaign?.compGranted}, payment=${r.json?.campaign?.paymentStatus}, remaining=${r.json?.campaign?.slotsRemaining}`)
  await waitFor('window 3: comp-granted dealer campaign B takes its turn', async () => {
    const c = await req('GET', '/api/spotlight/current')
    const a = c.json?.active
    return { ok: a?.campaign?.refCode === created.dealerB.refCode, evidence: `active=${a?.campaign?.refCode ?? 'null'}` }
  }, 150_000)
  await waitFor('exhausted comp campaign ENDS after its single window', async () => {
    const c = await req('GET', '/api/spotlight/campaigns', dealer)
    const cc = (c.json?.campaigns ?? []).find((x: any) => x.id === created.dealerB.id)
    return { ok: cc?.status === 'ENDED', evidence: `status=${cc?.status}, remaining=${cc?.slotsRemaining}` }
  }, 100_000)
  cur = await req('GET', '/api/spotlight/current')
  check('ENDED campaign no longer occupies the queue',
    cur.json?.active === null || (cur.json?.active?.campaign?.refCode !== created.dealerB.refCode),
    `active=${cur.json?.active?.campaign?.refCode ?? 'null'}`)

  // Cancelled campaign never displays. (If the campaign already burned all
  // its granted windows it honestly reports ENDED — also acceptable.)
  r = await req('PATCH', `/api/spotlight/campaigns/${created.garageB.id}`, garage, { action: 'cancel', reason: 'Suite cleanup' })
  check('garage cancels own campaign (or honestly reports it already ENDED)',
    (r.status === 200 && r.json?.campaign?.status === 'CANCELLED') || (r.status === 409 && /ENDED/i.test(r.json?.message ?? '')),
    `status ${r.status} msg=${r.json?.message ?? r.json?.error ?? 'ok'}`)

  // ═══ 7. Admin console payload & audit trail ═══
  section('7. Admin console & audit trail')
  r = await req('GET', '/api/admin/spotlight', admin)
  const auditActions = (r.json?.recentAudit ?? []).map((a: any) => a.action)
  check('admin payload carries queue/stats/settings', r.status === 200 && Array.isArray(r.json?.queue) && !!r.json?.stats && !!r.json?.settings, `queue=${r.json?.queue?.length}, stats.impressions=${r.json?.stats?.impressions}`)
  check('auditable rotation history exists (SPOTLIGHT_SLOT_ASSIGNED)', auditActions.includes('SPOTLIGHT_SLOT_ASSIGNED'), `actions=${[...new Set(auditActions)].slice(0, 6).join(',')}`)
  check('auditable admin decisions (APPROVED/REJECTED/SLOTS_GRANTED)', ['SPOTLIGHT_APPROVED', 'SPOTLIGHT_REJECTED', 'SPOTLIGHT_SLOTS_GRANTED'].every((a) => auditActions.includes(a)), `found=${['SPOTLIGHT_APPROVED', 'SPOTLIGHT_REJECTED', 'SPOTLIGHT_SLOTS_GRANTED'].filter((a) => auditActions.includes(a)).join(',')}`)
  const recentSlots = r.json?.recentSlots ?? []
  check('rotation history rows recorded', recentSlots.length >= 3, `slots=${recentSlots.length}`)

  // ═══ 8. Cleanup + restore ═══
  section('8. Cleanup & settings restore')
  for (const c of [created.dealerA, created.dealerB]) {
    if (!c) continue
    const cc = await req('PATCH', `/api/spotlight/campaigns/${c.id}`, dealer, { action: 'cancel', reason: 'Spotlight suite cleanup' })
    if (!(cc.status === 200 || cc.status === 409)) check(`cleanup cancel ${c.refCode}`, false, `status ${cc.status}`)
  }
  r = await req('GET', '/api/spotlight/current')
  check('after cleanup: no eligible ads → normal hero (active null)',
    r.json?.active === null, `active=${r.json?.active === null ? 'null' : r.json?.active?.campaign?.refCode}`)
  r = await req('PATCH', '/api/admin/spotlight/settings', admin, {
    slotMinutes: 30,
    rotationEnabled: true,
  })
  check('scheduler settings restored (default 30 min, rotation on)', r.status === 200 && r.json?.settings?.slotMinutes === 30 && r.json?.settings?.rotationEnabled === true, `status ${r.status}, slotMinutes=${r.json?.settings?.slotMinutes}`)
  r = await req('PATCH', '/api/admin/spotlight/campaigns/nonexistent-id-xyz', admin, { action: 'pause' })
  check('admin actions on unknown campaign → 404', r.status === 404, `status ${r.status}`)

  console.log(`\n═══ RESULTS: ${pass} passed, ${fail} failed ═══`)
  if (failures.length) {
    console.log('Failures:')
    for (const f of failures) console.log(`  ✗ ${f}`)
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('Suite error:', e)
  process.exit(2)
})
