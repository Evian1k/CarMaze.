import { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/backend/db'
import { route, requireUser, ApiError, getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { audit } from '@/backend/audit'
import { notify } from '@/backend/notify'
import { SPOTLIGHT_MEDIA_URL_SHAPE } from '@/backend/upload-url'
import {
  requireSpotlightOrg,
  validateSpotlightDestination,
  SPOTLIGHT_ORG_ROLES,
} from '@/backend/spotlight'

/**
 * GET   /api/spotlight/campaigns/[id] — own-org campaign detail + slot history
 *       (scheduled advertising time). Staff may read any campaign.
 * PATCH /api/spotlight/campaigns/[id] — advertiser actions:
 *   update  (DRAFT|REJECTED: edit creative; re-validated end to end)
 *   submit  (DRAFT|REJECTED → PENDING_REVIEW; staff notified)
 *   pause   (APPROVED → PAUSED; leaves rotation immediately)
 *   resume  (PAUSED → APPROVED; re-enters rotation if slots remain)
 *   cancel  (any live state → CANCELLED; remaining slots forfeited)
 *
 * There is NO approve action on this surface — advertisers cannot approve
 * their own campaigns. Approval lives in /api/admin/spotlight/campaigns/[id].
 */

const updateSchema = z.object({
  title: z.string().trim().min(6).max(80).optional(),
  message: z.string().trim().min(10).max(180).optional(),
  ctaLabel: z.string().trim().min(2).max(24).optional(),
  destinationUrl: z.string().trim().min(1).max(200).optional(),
  mediaKind: z.enum(['VIDEO', 'IMAGE']).optional(),
  mediaUrl: z.string().trim().regex(SPOTLIGHT_MEDIA_URL_SHAPE, 'mediaUrl must reference Spotlight media uploaded via /api/upload').optional(),
  posterUrl: z.string().trim().regex(SPOTLIGHT_MEDIA_URL_SHAPE, 'posterUrl must reference Spotlight media uploaded via /api/upload').optional().nullable(),
  durationMs: z.number().int().positive().max(60_000).optional().nullable(),
})

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('update') }).merge(updateSchema.partial()),
  z.object({ action: z.literal('submit') }),
  z.object({ action: z.literal('pause'), reason: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal('resume') }),
  z.object({ action: z.literal('cancel'), reason: z.string().trim().max(200).optional() }),
])

type Ctx = { params: Promise<{ id: string }> }

async function loadOwnCampaign(req: NextRequest, id: string) {
  const user = await requireUser()
  const campaign = await db.spotlightCampaign.findUnique({ where: { id }, include: { org: { select: { id: true, name: true, type: true, verified: true, status: true, logoUrl: true } } } })
  if (!campaign) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found.')

  const isStaff = ['SUPPORT', 'REVIEWER', 'MODERATOR', 'FINANCE', 'ADMIN', 'FOUNDER'].some((r) => user.roles.includes(r))
  if (isStaff) return { user, campaign, staff: true as const }

  const ctxOrg = await requireSpotlightOrg(user, campaign.orgId)
  if (!ctxOrg.ok) throw new ApiError(403, ctxOrg.code, ctxOrg.message ?? 'You do not manage this organisation.')
  return { user, campaign, staff: false as const, org: ctxOrg.org! }
}

export const GET = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params
  const { campaign } = await loadOwnCampaign(req, id)
  const slots = await db.spotlightSlot.findMany({
    where: { campaignId: campaign.id },
    orderBy: { startsAt: 'desc' },
    take: 50,
  })
  const openInvoice = await db.invoice.findFirst({
    where: { orgId: campaign.orgId, type: 'SPOTLIGHT', status: 'PENDING' },
    orderBy: { issuedAt: 'desc' },
    select: { id: true, refCode: true, amountMinor: true, currency: true, status: true },
  })
  return Response.json({
    campaign: {
      ...campaign,
      impressions: campaign.impressions,
      clicks: campaign.clicks,
      ctr: campaign.impressions > 0 ? Math.round((campaign.clicks / campaign.impressions) * 1000) / 10 : null,
    },
    slots: slots.map((s) => ({ id: s.id, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString(), status: s.status })),
    openInvoice,
  })
})

export const PATCH = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params
  const { user, campaign, staff } = await loadOwnCampaign(req, id)

  const rl = rateLimit(`spotlight-campaign-action:${user.id}:${getIp(req)}`, 60, 60_000)
  if (!rl.allowed) throw new ApiError(429, 'RATE_LIMITED', `Too many actions. Try again in ${rl.retryAfterSec}s.`)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.')
  }
  const parsed = actionSchema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid action payload.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }
  const action = parsed.data
  if (staff) throw new ApiError(403, 'FORBIDDEN', 'Staff must use the admin Spotlight console to manage campaigns.')

  switch (action.action) {
    case 'update': {
      if (!['DRAFT', 'REJECTED'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', `Campaigns in status ${campaign.status} cannot be edited. Pause, cancel, or create a new campaign.`)
      }
      const title = action.title ?? campaign.title
      const message = action.message ?? campaign.message
      const ctaLabel = action.ctaLabel ?? campaign.ctaLabel
      const mediaKind = action.mediaKind ?? campaign.mediaKind
      const mediaUrl = action.mediaUrl ?? campaign.mediaUrl
      const posterUrl = action.posterUrl !== undefined ? action.posterUrl : campaign.posterUrl
      if (mediaKind === 'VIDEO' && !posterUrl) {
        throw new ApiError(400, 'POSTER_REQUIRED', 'Video campaigns require a poster image.')
      }
      if (mediaKind === 'IMAGE' && mediaUrl.endsWith('.mp4')) {
        throw new ApiError(400, 'MEDIA_KIND_MISMATCH', 'IMAGE campaigns must reference an image file.')
      }
      const destRaw = action.destinationUrl ?? campaign.destinationUrl
      const dest = await validateSpotlightDestination(destRaw, { id: campaign.orgId, type: campaign.org.type })
      if (!dest.ok) throw new ApiError(400, 'INVALID_DESTINATION', dest.message)
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: {
          title, message, ctaLabel, mediaKind, mediaUrl, posterUrl,
          destinationUrl: dest.url,
          // a REJECTED campaign that edits content returns to reviewable draft
          ...(campaign.status === 'REJECTED' ? { status: 'DRAFT', statusReason: null } : {}),
        },
      })
      await audit({
        actorId: user.id, actorName: user.name,
        action: 'SPOTLIGHT_CAMPAIGN_UPDATED',
        targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode,
        metadata: { orgId: campaign.orgId, fromStatus: campaign.status },
      })
      return Response.json({ campaign: updated })
    }

    case 'submit': {
      if (!['DRAFT', 'REJECTED'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', `Campaign is already ${campaign.status}.`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'PENDING_REVIEW', submittedAt: new Date() },
      })
      await audit({
        actorId: user.id, actorName: user.name,
        action: 'SPOTLIGHT_CAMPAIGN_SUBMITTED',
        targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode,
        metadata: { orgId: campaign.orgId, orgName: campaign.org.name },
      })
      const staffUsers = await db.user.findMany({
        where: { roles: { contains: 'ADMIN' }, status: 'ACTIVE' },
        select: { id: true },
        take: 20,
      })
      await notifyManySafe(staffUsers.map((u) => u.id), {
        type: 'SPOTLIGHT_REVIEW',
        title: 'Spotlight campaign awaiting review',
        body: `${campaign.org.name} submitted "${campaign.title}" (${campaign.refCode}) for approval.`,
        link: '/admin?tab=spotlight',
      })
      return Response.json({ campaign: updated })
    }

    case 'pause': {
      if (campaign.status !== 'APPROVED') {
        throw new ApiError(409, 'INVALID_STATE', 'Only approved campaigns can be paused.')
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'PAUSED', statusReason: action.reason ?? 'Paused by advertiser' },
      })
      await audit({
        actorId: user.id, actorName: user.name,
        action: 'SPOTLIGHT_CAMPAIGN_PAUSED',
        targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode,
        metadata: { orgId: campaign.orgId, by: 'ADVERTISER', reason: action.reason ?? null },
      })
      return Response.json({ campaign: updated })
    }

    case 'resume': {
      if (campaign.status !== 'PAUSED') {
        throw new ApiError(409, 'INVALID_STATE', 'Only paused campaigns can be resumed.')
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'APPROVED', statusReason: null },
      })
      await audit({
        actorId: user.id, actorName: user.name,
        action: 'SPOTLIGHT_CAMPAIGN_RESUMED',
        targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode,
        metadata: { orgId: campaign.orgId, by: 'ADVERTISER' },
      })
      return Response.json({ campaign: updated })
    }

    case 'cancel': {
      if (['ENDED', 'CANCELLED'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', `Campaign is already ${campaign.status}.`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'CANCELLED', statusReason: action.reason ?? 'Cancelled by advertiser' },
      })
      await audit({
        actorId: user.id, actorName: user.name,
        action: 'SPOTLIGHT_CAMPAIGN_CANCELLED',
        targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode,
        metadata: { orgId: campaign.orgId, by: 'ADVERTISER', reason: action.reason ?? null },
      })
      return Response.json({ campaign: updated })
    }
  }
})

async function notifyManySafe(userIds: string[], input: { type: string; title: string; body: string; link: string }) {
  for (const userId of userIds) {
    await notify({ userId, ...input }).catch(() => null)
  }
}
