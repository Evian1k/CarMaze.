import { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/backend/db'
import { route, requireUser, ApiError, getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { audit } from '@/backend/audit'
import { isSpotlightMediaUrl, SPOTLIGHT_MEDIA_URL_SHAPE } from '@/backend/upload-url'
import {
  requireSpotlightOrg,
  validateSpotlightDestination,
  nextSpotlightRef,
  getSpotlightState,
  SPOTLIGHT_ORG_ROLES,
} from '@/backend/spotlight'

/**
 * GET  /api/spotlight/campaigns?orgId= — the caller's own org campaigns
 *      (+ eligibility + packages + current slot summary). Advertisers can
 *      ONLY ever see their own campaigns (cross-org access impossible).
 * POST /api/spotlight/campaigns — create a DRAFT campaign.
 *
 * Advertisers can never approve their own campaigns: this surface has no
 * approve action at all — approval lives exclusively in
 * /api/admin/spotlight/campaigns/[id] behind requireRole(...STAFF_ROLES).
 */

const createSchema = z.object({
  orgId: z.string().min(1),
  title: z.string().trim().min(6).max(80),
  message: z.string().trim().min(10).max(180),
  ctaLabel: z.string().trim().min(2).max(24),
  destinationUrl: z.string().trim().min(1).max(200),
  mediaKind: z.enum(['VIDEO', 'IMAGE']),
  mediaUrl: z.string().trim().regex(SPOTLIGHT_MEDIA_URL_SHAPE, 'mediaUrl must reference Spotlight media uploaded via /api/upload'),
  posterUrl: z.string().trim().regex(SPOTLIGHT_MEDIA_URL_SHAPE, 'posterUrl must reference Spotlight media uploaded via /api/upload').optional().nullable(),
  durationMs: z.number().int().positive().max(60_000).optional().nullable(),
})

function serialise(c: {
  id: string; refCode: string; title: string; message: string; ctaLabel: string; destinationUrl: string
  mediaKind: string; mediaUrl: string; posterUrl: string | null; durationMs: number | null
  status: string; statusReason: string | null; reviewedByName: string | null; reviewedAt: Date | null
  submittedAt: Date | null; priority: number; packageCode: string | null
  slotsTotal: number; slotsUsed: number; slotsRemaining: number
  paymentStatus: string; compGranted: boolean; scheduledStartsAt: Date | null
  lastShownAt: Date | null; impressions: number; clicks: number
  createdAt: Date; updatedAt: Date
}) {
  return {
    ...c,
    ctr: c.impressions > 0 ? Math.round((c.clicks / c.impressions) * 1000) / 10 : null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    reviewedAt: c.reviewedAt?.toISOString() ?? null,
    submittedAt: c.submittedAt?.toISOString() ?? null,
    scheduledStartsAt: c.scheduledStartsAt?.toISOString() ?? null,
    lastShownAt: c.lastShownAt?.toISOString() ?? null,
  }
}

export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const url = new URL(req.url)
  const orgId = url.searchParams.get('orgId')

  const ctxOrg = await requireSpotlightOrg(user, orgId)
  if (!ctxOrg.ok) {
    // An authenticated user without an eligible business still gets an
    // explicit, honest payload (the portal shows the eligibility state).
    return Response.json({
      campaigns: [],
      eligibility: { eligible: false, reason: ctxOrg.code, message: ctxOrg.message },
      packages: await db.spotlightPackage.findMany({ where: { active: true }, orderBy: [{ sortRank: 'asc' }, { priceMinor: 'asc' }] }),
      current: null,
    })
  }
  const org = ctxOrg.org!

  const [campaigns, packages, state] = await Promise.all([
    db.spotlightCampaign.findMany({
      where: { orgId: org.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.spotlightPackage.findMany({ where: { active: true }, orderBy: [{ sortRank: 'asc' }, { priceMinor: 'asc' }] }),
    getSpotlightState(),
  ])

  const currentSlot =
    state.active && state.active.campaign.org.id === org.id
      ? { slotId: state.active.slotId, startsAt: state.active.startsAt, endsAt: state.active.endsAt, refCode: state.active.campaign.refCode }
      : null

  // Open (unpaid) invoices for honesty about "awaiting payment".
  const openInvoices = await db.invoice.findMany({
    where: { orgId: org.id, type: 'SPOTLIGHT', status: 'PENDING' },
    select: { id: true, refCode: true, amountMinor: true, currency: true, issuedAt: true },
    orderBy: { issuedAt: 'desc' },
    take: 20,
  })

  return Response.json({
    campaigns: campaigns.map(serialise),
    eligibility: {
      eligible: true,
      orgId: org.id,
      orgName: org.name,
      orgType: org.type,
      verified: org.verified,
      orgStatus: org.status,
    },
    packages,
    current: currentSlot,
    openInvoices: openInvoices.map((i) => ({ ...i, issuedAt: i.issuedAt.toISOString() })),
    roles: SPOTLIGHT_ORG_ROLES,
  })
})

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()

  const rl = rateLimit(`spotlight-create:${user.id}:${getIp(req)}`, 10, 60 * 60 * 1000)
  if (!rl.allowed) {
    throw new ApiError(429, 'RATE_LIMITED', `Too many campaign submissions. Try again in ${rl.retryAfterSec}s.`)
  }

  const body = await parseCreate(req)
  const ctxOrg = await requireSpotlightOrg(user, body.orgId)
  if (!ctxOrg.ok) throw new ApiError(403, ctxOrg.code, ctxOrg.message ?? 'Not eligible for Spotlight advertising.')
  const org = ctxOrg.org!

  // Media ownership + servability: the referenced files must exist, belong to
  // a current OWNER/MANAGER of this org, and be PUBLIC Spotlight uploads.
  await assertOwnedSpotlightMedia(org.id, body.mediaUrl)
  if (body.posterUrl) await assertOwnedSpotlightMedia(org.id, body.posterUrl)
  if (body.mediaKind === 'VIDEO' && !body.posterUrl) {
    throw new ApiError(400, 'POSTER_REQUIRED', 'Video campaigns require a poster image (used as the reduced-motion and loading fallback).')
  }
  if (body.mediaKind === 'IMAGE' && body.mediaUrl.endsWith('.mp4')) {
    throw new ApiError(400, 'MEDIA_KIND_MISMATCH', 'IMAGE campaigns must reference an image file.')
  }

  const dest = await validateSpotlightDestination(body.destinationUrl, org)
  if (!dest.ok) throw new ApiError(400, 'INVALID_DESTINATION', dest.message)

  const campaign = await db.spotlightCampaign.create({
    data: {
      refCode: nextSpotlightRef(),
      orgId: org.id,
      title: body.title,
      message: body.message,
      ctaLabel: body.ctaLabel,
      destinationUrl: dest.url,
      mediaKind: body.mediaKind,
      mediaUrl: body.mediaUrl,
      posterUrl: body.posterUrl ?? null,
      durationMs: body.durationMs ?? null,
      status: 'DRAFT',
    },
  })

  await audit({
    actorId: user.id,
    actorName: user.name,
    action: 'SPOTLIGHT_CAMPAIGN_CREATED',
    targetType: 'SPOTLIGHT_CAMPAIGN',
    targetId: campaign.refCode,
    metadata: { orgId: org.id, mediaKind: body.mediaKind, destinationUrl: dest.url },
  })

  return Response.json({ campaign: serialise(campaign) }, { status: 201 })
})

// ── helpers ──────────────────────────────────────────────────────────────────

async function parseCreate(req: NextRequest) {
  let json: unknown
  try {
    json = await req.json()
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.')
  }
  const parsed = createSchema.safeParse(json)
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid campaign payload.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }
  return parsed.data
}

/** The creative must be a real PUBLIC Spotlight upload owned by a current
 *  OWNER/MANAGER member of the org (portal colleagues may share media). */
async function assertOwnedSpotlightMedia(orgId: string, url: string) {
  const fileName = url.split('/').pop() ?? ''
  const rec = await db.uploadRecord.findUnique({ where: { fileName } })
  if (!rec || rec.accessKind !== 'PUBLIC' || !url.startsWith('/api/spotlight/media/')) {
    throw new ApiError(400, 'MEDIA_NOT_OWNED', 'Media must be a Spotlight upload (kind=spotlight).')
  }
  const member = await db.orgMember.findFirst({
    where: { orgId, userId: rec.ownerUserId, role: { in: [...SPOTLIGHT_ORG_ROLES] } },
    select: { id: true },
  })
  if (!member) {
    throw new ApiError(400, 'MEDIA_NOT_OWNED', 'Media must belong to your organisation.')
  }
  if (rec.scanStatus === 'INFECTED') {
    throw new ApiError(415, 'UNSAFE_FILE_REFUSED', 'This media failed the malware scan and cannot be used.')
  }
}
