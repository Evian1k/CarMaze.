import { db } from '@/backend/db'
import { audit } from '@/backend/audit'
import { refCode } from '@/backend/ids'

/**
 * CARMAZE SPOTLIGHT — server-authoritative advertising rotation.
 *
 * Core invariants (see prisma Spotlight models):
 *  - Windows are materialised as SpotlightSlot rows. Browser timers never
 *    decide what is on screen: every visitor GET resolves the same slot.
 *  - Refreshing the browser cannot restart a slot (windows are fixed DB
 *    records); concurrent visitors cannot advance the queue (all slot
 *    creation happens in one serialized SQLite transaction, guarded by an
 *    in-process promise so a burst of GETs collapses into one decision).
 *  - Fair rotation: candidates are ordered by least-recently-shown, then
 *    priority, then age; an advertiser different from the previous slot's
 *    wins whenever alternatives exist. Slots per campaign are finite
 *    (payment grants or audited admin grants) so no advertiser can occupy
 *    the queue indefinitely.
 *  - Honest display gate: status APPROVED + slotsRemaining > 0 +
 *    (paymentStatus PAID or compGranted). Unpaid campaigns never display.
 */

export const SPOTLIGHT_ELIGIBLE_ORG_TYPES = ['DEALER', 'GARAGE', 'SUPPLIER'] as const
/** Portal roles allowed to manage an org's Spotlight campaigns. */
export const SPOTLIGHT_ORG_ROLES = ['OWNER', 'MANAGER'] as const

/** Media references accepted for Spotlight creatives (scan-gated serving route). */
export const SPOTLIGHT_MEDIA_URL_SHAPE =
  /^\/api\/spotlight\/media\/[A-Za-z0-9_-]+\.[a-f0-9]{16}\.(mp4|jpg|png|webp)$/

export const SPOTLIGHT_MAX_VIDEO_MS = 45_000
export const SPOTLIGHT_MIN_VIDEO_MS = 500

export type SpotlightSettings = { slotMinutes: number; rotationEnabled: boolean }

type SpotCampaignCore = {
  id: string
  refCode: string
  orgId: string
  title: string
  message: string
  ctaLabel: string
  destinationUrl: string
  mediaKind: string
  mediaUrl: string
  posterUrl: string | null
  status: string
  slotsRemaining: number
  paymentStatus: string
  compGranted: boolean
  priority: number
  scheduledStartsAt: Date | null
  lastShownAt: Date | null
}

/** Lazy-create the singleton settings row. */
export async function getSpotlightSettings(): Promise<SpotlightSettings> {
  const row = await db.spotlightSettings.findUnique({ where: { id: 'singleton' } })
  if (row) return { slotMinutes: row.slotMinutes, rotationEnabled: row.rotationEnabled }
  try {
    const created = await db.spotlightSettings.create({ data: { id: 'singleton' } })
    return { slotMinutes: created.slotMinutes, rotationEnabled: created.rotationEnabled }
  } catch {
    const race = await db.spotlightSettings.findUnique({ where: { id: 'singleton' } })
    return { slotMinutes: race?.slotMinutes ?? 30, rotationEnabled: race?.rotationEnabled ?? true }
  }
}

/** A campaign may occupy a window only when all of these hold. The live-slot
 *  check deliberately does NOT require slotsRemaining > 0: a campaign's final
 *  window was already accounted for when the slot was created, and it must
 *  still display during that window. */
function hasDisplayGrant(c: SpotCampaignCore): boolean {
  return c.paymentStatus === 'PAID' || c.compGranted
}

function isDisplayable(c: SpotCampaignCore): boolean {
  return c.status === 'APPROVED' && hasDisplayGrant(c)
}

/** Selection requirement (future windows): status + grant + slots left. */
function isSelectable(c: SpotCampaignCore): boolean {
  return c.status === 'APPROVED' && c.slotsRemaining > 0 && hasDisplayGrant(c)
}

export type SpotlightPublicState = {
  active: {
    slotId: string
    startsAt: string
    endsAt: string
    campaign: {
      refCode: string
      title: string
      message: string
      ctaLabel: string
      destinationUrl: string
      mediaKind: string
      mediaUrl: string
      posterUrl: string | null
      org: { id: string; name: string; logoUrl: string | null; verified: boolean; type: string }
    }
  } | null
  serverTime: string
  settings: SpotlightSettings
}

function publicState(
  slot: {
    id: string
    startsAt: Date
    endsAt: Date
    campaign: SpotCampaignCore & { posterUrl: string | null; org: { id: string; name: string; logoUrl: string | null; verified: boolean; type: string } }
  } | null,
  settings: SpotlightSettings,
): SpotlightPublicState {
  return {
    active: slot
      ? {
          slotId: slot.id,
          startsAt: slot.startsAt.toISOString(),
          endsAt: slot.endsAt.toISOString(),
          campaign: {
            refCode: slot.campaign.refCode,
            title: slot.campaign.title,
            message: slot.campaign.message,
            ctaLabel: slot.campaign.ctaLabel,
            destinationUrl: slot.campaign.destinationUrl,
            mediaKind: slot.campaign.mediaKind,
            mediaUrl: slot.campaign.mediaUrl,
            posterUrl: slot.campaign.posterUrl,
            org: {
              id: slot.campaign.org.id,
              name: slot.campaign.org.name,
              logoUrl: slot.campaign.org.logoUrl,
              verified: slot.campaign.org.verified,
              type: slot.campaign.org.type,
            },
          },
        }
      : null,
    serverTime: new Date().toISOString(),
    settings,
  }
}

// In-process single-flight: concurrent GETs share one scheduling decision.
const g = globalThis as typeof globalThis & { __spotlightInflight?: Promise<SpotlightPublicState> }

export async function getSpotlightState(): Promise<SpotlightPublicState> {
  if (g.__spotlightInflight) return g.__spotlightInflight
  const p = runEnsure().finally(() => {
    if (g.__spotlightInflight === p) g.__spotlightInflight = undefined
  })
  g.__spotlightInflight = p
  return p
}

async function runEnsure(): Promise<SpotlightPublicState> {
  const settings = await getSpotlightSettings()
  const now = new Date()
  // Audit rows are queued during the write-locked transaction and emitted
  // AFTER commit — writing them from the pooled client mid-transaction would
  // hit the SQLite write lock and fail silently.
  const pendingAudits: Array<Parameters<typeof audit>[0]> = []

  // 0. Close out exhausted campaigns OUTSIDE the pick transaction: this is
  // idempotent bookkeeping (APPROVED, no slots left, last window completed)
  // and must never inflate the write-locked transaction below. Throttled to
  // once per 20s per process.
  const gSweep = globalThis as typeof globalThis & { __spotlightLastSweep?: number }
  if (!gSweep.__spotlightLastSweep || Date.now() - gSweep.__spotlightLastSweep > 20_000) {
    gSweep.__spotlightLastSweep = Date.now()
    try {
      const exhausted = await db.spotlightCampaign.findMany({
        where: { status: 'APPROVED', slotsRemaining: { lte: 0 }, slotsTotal: { gt: 0 } },
        select: { id: true, refCode: true },
        take: 25,
      })
      for (const c of exhausted) {
        const lastSlot = await db.spotlightSlot.findFirst({
          where: { campaignId: c.id },
          orderBy: { startsAt: 'desc' },
          select: { id: true, endsAt: true },
        })
        if (lastSlot && lastSlot.endsAt.getTime() <= Date.now()) {
          await db.spotlightCampaign.update({
            where: { id: c.id },
            data: { status: 'ENDED', statusReason: 'All rotation windows used' },
          })
          await audit({
            action: 'SPOTLIGHT_EXHAUSTED',
            targetType: 'SPOTLIGHT_CAMPAIGN',
            targetId: c.refCode,
            metadata: { source: 'scheduler' },
          }).catch(() => null)
        }
      }
    } catch {
      // bookkeeping must never break scheduling
    }
  }

  const state = await db.$transaction(
    async (tx) => {
      // 1. Live window?
    let slot = await tx.spotlightSlot.findFirst({
      where: { startsAt: { lte: now }, endsAt: { gt: now } },
      orderBy: { startsAt: 'desc' },
      include: {
        campaign: {
          include: { org: { select: { id: true, name: true, logoUrl: true, verified: true, type: true } } },
        },
      },
    })

    if (slot) {
      if (isDisplayable(slot.campaign)) return publicState(slot, settings)
      // Campaign lost eligibility mid-window (paused/cancelled/slots drained):
      // close the window as SKIPPED — never silently extend exposure.
      await tx.spotlightSlot.update({
        where: { id: slot.id },
        data: { status: 'SKIPPED', endsAt: now },
      })
      pendingAudits.push({
        action: 'SPOTLIGHT_SLOT_SKIPPED',
        targetType: 'SPOTLIGHT_SLOT',
        targetId: slot.id,
        metadata: { campaignId: slot.campaign.id, campaignStatus: slot.campaign.status },
      })
    }

    if (!settings.rotationEnabled) return publicState(null, settings)

    // 2. Chain from the latest window so schedule history stays contiguous.
    // A FUTURE window (created seconds ago, starting at the next minute
    // boundary) must never be duplicated: while it waits to go live the
    // homepage simply shows the normal hero.
    const latest = await tx.spotlightSlot.findFirst({ orderBy: { startsAt: 'desc' } })
    if (latest && latest.startsAt.getTime() > now.getTime()) {
      return publicState(null, settings)
    }
    const slotMinutesMs = settings.slotMinutes * 60_000
    let start: Date
    if (latest && latest.endsAt.getTime() > now.getTime()) {
      // Wait for the already-scheduled window to complete.
      start = latest.endsAt
    } else if (latest && now.getTime() - latest.endsAt.getTime() < slotMinutesMs * 2) {
      // A window just ended: chain contiguously so active rotation never
      // shows idle gaps between advertisers (backfill from its exact end).
      start = latest.endsAt
    } else {
      // Idle scheduler: align the next window to the minute boundary.
      start = new Date(Math.ceil(now.getTime() / 60_000) * 60_000)
    }

    // 3. Fair-rotation pick among eligible campaigns.
    const candidates = await tx.spotlightCampaign.findMany({
      where: {
        status: 'APPROVED',
        slotsRemaining: { gt: 0 },
        OR: [{ scheduledStartsAt: null }, { scheduledStartsAt: { lte: start } }],
      },
      orderBy: [{ lastShownAt: 'asc' }, { priority: 'desc' }, { createdAt: 'asc' }],
      take: 200,
    })
    const eligible = candidates.filter(isSelectable)
    // Avoid consecutive same-advertiser windows when alternatives exist.
    const pool =
      latest && eligible.length > 1
        ? eligible.filter((c) => c.orgId !== latest.orgId)
        : eligible
    const pick = pool[0] ?? null
    if (!pick) return publicState(null, settings)

    const end = new Date(start.getTime() + settings.slotMinutes * 60_000)
    const created = await tx.spotlightSlot.create({
      data: { campaignId: pick.id, orgId: pick.orgId, startsAt: start, endsAt: end },
      include: {
        campaign: {
          include: { org: { select: { id: true, name: true, logoUrl: true, verified: true, type: true } } },
        },
      },
    })
    const updated = await tx.spotlightCampaign.update({
      where: { id: pick.id },
      data: {
        slotsUsed: { increment: 1 },
        slotsRemaining: { decrement: 1 },
        lastShownAt: now,
      },
      include: {
        org: { select: { id: true, name: true, logoUrl: true, verified: true, type: true } },
      },
    })
    pendingAudits.push({
      action: 'SPOTLIGHT_SLOT_ASSIGNED',
      targetType: 'SPOTLIGHT_SLOT',
      targetId: created.id,
      metadata: {
        campaignId: pick.id,
        refCode: pick.refCode,
        orgId: pick.orgId,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        slotsRemaining: updated.slotsRemaining,
        source: 'scheduler',
      },
    })
    return publicState({ ...created, campaign: updated }, settings)
    },
    { timeout: 15_000, maxWait: 10_000 },
  )

  for (const a of pendingAudits) {
    await audit(a).catch(() => null)
  }
  return state
}

/**
 * Materialise the schedule without a visitor having to ask (60s job so the
 * queue advances and exhausted campaigns flip ENDED even with no traffic).
 */
export async function runSpotlightSlotSweep(): Promise<{ assigned: boolean }> {
  const state = await getSpotlightState()
  return { assigned: state.active !== null }
}

// ── Advertiser eligibility ───────────────────────────────────────────────────

export type SpotlightOrgContext = {
  ok: boolean
  code:
    | 'OK'
    | 'NO_ORG_MEMBERSHIP'
    | 'ROLE_REQUIRED'
    | 'SPOTLIGHT_INELIGIBLE'
  message?: string
  org?: { id: string; name: string; type: string; verified: boolean; status: string; logoUrl: string | null }
}

/**
 * A user may manage Spotlight campaigns only as OWNER/MANAGER of a verified,
 * ACTIVE org of an eligible business type. Verified showrooms are DEALER orgs
 * ("Showroom" is UI vocabulary). Other categories require explicit platform
 * expansion — extend SPOTLIGHT_ELIGIBLE_ORG_TYPES deliberately.
 */
export async function requireSpotlightOrg(
  user: { id: string; roles?: string[] },
  orgId?: string | null,
): Promise<SpotlightOrgContext> {
  const memberships = await db.orgMember.findMany({
    where: { userId: user.id, role: { in: [...SPOTLIGHT_ORG_ROLES] }, org: { status: 'ACTIVE', type: { in: [...SPOTLIGHT_ELIGIBLE_ORG_TYPES] } } },
    include: { org: { select: { id: true, name: true, type: true, verified: true, status: true, logoUrl: true } } },
  })
  const usable = memberships.filter((m) => m.org.verified)
  if (usable.length === 0) {
    const anyMembership = await db.orgMember.findFirst({ where: { userId: user.id } })
    if (!anyMembership) return { ok: false, code: 'NO_ORG_MEMBERSHIP', message: 'Spotlight advertising is available to verified businesses.' }
    return {
      ok: false,
      code: 'SPOTLIGHT_INELIGIBLE',
      message: 'Only verified, active automotive businesses (dealer/showroom, garage, supplier) can advertise on Spotlight.',
    }
  }
  if (orgId) {
    const match = usable.find((m) => m.orgId === orgId)
    if (!match) return { ok: false, code: 'NO_ORG_MEMBERSHIP', message: 'You do not manage this organisation.' }
    return { ok: true, code: 'OK', org: match.org }
  }
  return { ok: true, code: 'OK', org: usable[0].org }
}

// ── Destination validation ───────────────────────────────────────────────────
// Advertising destinations must belong to the advertiser. Recognised shapes:
//   vehicle-detail/<own PUBLISHED vehicle id>
//   showrooms/<own orgId>           (dealer/showroom storefront)
//   garages/<own orgId>             (garage storefront)
//   supply?org=<own orgId>          (supplier catalogue)
//   cars?org=<own orgId>            (own filtered listings)
const DEST_PATTERNS = [
  /^#\/vehicle-detail\/([A-Za-z0-9_-]+)$/,
  /^#\/showrooms\/([A-Za-z0-9_-]+)$/,
  /^#\/garages\/([A-Za-z0-9_-]+)$/,
  /^#\/supply\?org=([A-Za-z0-9_-]+)$/,
  /^#\/cars\?org=([A-Za-z0-9_-]+)$/,
]

export async function validateSpotlightDestination(
  raw: string,
  org: { id: string; type: string },
): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const input = raw.trim()
  const normalized = input.startsWith('#/') ? input : `#/${input.replace(/^\/+/, '')}`
  for (const re of DEST_PATTERNS) {
    const m = re.exec(normalized)
    if (!m) continue
    const ref = m[1]
    if (normalized.startsWith('#/vehicle-detail/')) {
      const vehicle = await db.vehicle.findFirst({ where: { id: ref, orgId: org.id, status: 'PUBLISHED' }, select: { id: true } })
      if (!vehicle) return { ok: false, message: 'Destination vehicle must be one of your own published listings.' }
      return { ok: true, url: normalized }
    }
    // Storefront self-links: the surface must match the org type.
    if (ref === org.id) {
      if (normalized.startsWith('#/showrooms')) {
        if (org.type !== 'DEALER') return { ok: false, message: 'Storefront destination requires a dealer/showroom organisation.' }
        return { ok: true, url: normalized }
      }
      if (normalized.startsWith('#/garages')) {
        if (org.type !== 'GARAGE') return { ok: false, message: 'Garage destination requires a garage organisation.' }
        return { ok: true, url: normalized }
      }
      if (normalized.startsWith('#/supply')) {
        if (org.type !== 'SUPPLIER') return { ok: false, message: 'Supply destination requires a supplier organisation.' }
        return { ok: true, url: normalized }
      }
      if (normalized.startsWith('#/cars?org=')) {
        if (org.type !== 'DEALER') return { ok: false, message: 'Listings destination requires a dealer organisation with published vehicles.' }
        const hasPublished = await db.vehicle.findFirst({ where: { orgId: org.id, status: 'PUBLISHED' }, select: { id: true } })
        if (!hasPublished) return { ok: false, message: 'Listings destination requires at least one published vehicle.' }
        return { ok: true, url: normalized }
      }
    }
  }
  return {
    ok: false,
    message: 'Destination must be your own storefront, your own published vehicle, or your own catalogue page.',
  }
}

// ── Impression dedupe (responsible metric collection) ────────────────────────
// In-memory per-slot visitor set: one impression per visitor per window.
// Single-instance deployment caveat mirrors src/backend/rate-limit.ts.
const gSeen = globalThis as typeof globalThis & { __spotlightImpressions?: Map<string, Set<string>> }
function seenMap(): Map<string, Set<string>> {
  if (!gSeen.__spotlightImpressions) gSeen.__spotlightImpressions = new Map()
  const map = gSeen.__spotlightImpressions
  if (map.size > 500) {
    // prune: drop closed windows cheaply by size bound
    const first = map.keys().next().value
    if (first) map.delete(first)
  }
  return map
}

export function shouldCountImpression(slotId: string, visitorKey: string): boolean {
  const map = seenMap()
  let set = map.get(slotId)
  if (!set) {
    set = new Set()
    map.set(slotId, set)
  }
  if (set.has(visitorKey)) return false
  set.add(visitorKey)
  return true
}

export function nextSpotlightRef(): string {
  return refCode('SP', 6)
}
