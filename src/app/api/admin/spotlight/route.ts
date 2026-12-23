import { NextRequest } from 'next/server'
import { db } from '@/backend/db'
import { route, requireRole } from '@/backend/api'
import { getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { getSpotlightState, getSpotlightSettings } from '@/backend/spotlight'
import { STAFF_ROLES } from '@/backend/auth'

/**
 * GET /api/admin/spotlight — Super-admin Spotlight control center payload:
 * live rotation state, the upcoming rotation queue (computed with the exact
 * ordering the scheduler uses), pending review queue, full campaign list,
 * aggregate analytics, packages (incl. inactive) and the Spotlight audit trail.
 */
export const GET = route(async (req: NextRequest) => {
  await requireRole(...STAFF_ROLES)

  const rl = rateLimit(`admin-spotlight:${getIp(req)}`, 120, 60_000)
  if (!rl.allowed) {
    return Response.json({ error: 'RATE_LIMITED', message: `Too many requests. Try again in ${rl.retryAfterSec}s.` }, { status: 429 })
  }

  const [state, settings] = await Promise.all([getSpotlightState(), getSpotlightSettings()])

  // The rotation queue preview uses the SAME eligibility + ordering rules as
  // the scheduler so what admins see is what will actually run.
  const candidates = await db.spotlightCampaign.findMany({
    where: { status: 'APPROVED', slotsRemaining: { gt: 0 } },
    orderBy: [{ lastShownAt: 'asc' }, { priority: 'desc' }, { createdAt: 'asc' }],
    take: 12,
    include: { org: { select: { id: true, name: true, verified: true, type: true, logoUrl: true } } },
  })
  const prevOrgId = state.active?.campaign.org.id ?? null
  const queue = candidates
    .map((c) => ({
      id: c.id,
      refCode: c.refCode,
      title: c.title,
      org: { id: c.org.id, name: c.org.name, verified: c.org.verified, type: c.org.type },
      slotsRemaining: c.slotsRemaining,
      paymentStatus: c.paymentStatus,
      compGranted: c.compGranted,
      priority: c.priority,
      lastShownAt: c.lastShownAt?.toISOString() ?? null,
      isNext: !prevOrgId
        ? true
        : candidates.some((x) => x.orgId !== prevOrgId)
          ? c.orgId !== prevOrgId && c === candidates.find((x) => x.orgId !== prevOrgId)
          : c === candidates[0],
    }))
    .slice(0, 8)

  const pending = await db.spotlightCampaign.findMany({
    where: { status: 'PENDING_REVIEW' },
    orderBy: { submittedAt: 'asc' },
    take: 50,
    include: { org: { select: { id: true, name: true, verified: true, type: true, status: true, logoUrl: true } } },
  })

  const statusFilter = new URL(req.url).searchParams.get('status')
  const campaigns = await db.spotlightCampaign.findMany({
    where: statusFilter ? { status: statusFilter } : undefined,
    orderBy: { updatedAt: 'desc' },
    take: 100,
    include: { org: { select: { id: true, name: true, verified: true, type: true, status: true, logoUrl: true } } },
  })

  const [byStatus, totals, slotCount, recentSlots, recentAudit, packages] = await Promise.all([
    db.spotlightCampaign.groupBy({ by: ['status'], _count: { _all: true } }),
    db.spotlightCampaign.aggregate({ _sum: { impressions: true, clicks: true, slotsTotal: true, slotsUsed: true } }),
    db.spotlightSlot.count({ where: { startsAt: { gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) } } }),
    db.spotlightSlot.findMany({
      orderBy: { startsAt: 'desc' },
      take: 25,
      include: { campaign: { select: { refCode: true, title: true } } },
    }),
    db.auditLog.findMany({ where: { action: { startsWith: 'SPOTLIGHT' } }, orderBy: { createdAt: 'desc' }, take: 100 }),
    db.spotlightPackage.findMany({ orderBy: [{ sortRank: 'asc' }, { priceMinor: 'asc' }] }),
  ])

  return Response.json({
    settings,
    current: state.active,
    queue,
    pending: pending.map((c) => ({
      id: c.id,
      refCode: c.refCode,
      title: c.title,
      message: c.message,
      ctaLabel: c.ctaLabel,
      destinationUrl: c.destinationUrl,
      mediaKind: c.mediaKind,
      mediaUrl: c.mediaUrl,
      posterUrl: c.posterUrl,
      durationMs: c.durationMs,
      submittedAt: c.submittedAt?.toISOString() ?? null,
      paymentStatus: c.paymentStatus,
      compGranted: c.compGranted,
      slotsTotal: c.slotsTotal,
      slotsRemaining: c.slotsRemaining,
      org: c.org,
    })),
    campaigns: campaigns.map((c) => ({
      id: c.id,
      refCode: c.refCode,
      title: c.title,
      status: c.status,
      statusReason: c.statusReason,
      mediaKind: c.mediaKind,
      mediaUrl: c.mediaUrl,
      posterUrl: c.posterUrl,
      paymentStatus: c.paymentStatus,
      compGranted: c.compGranted,
      priority: c.priority,
      slotsTotal: c.slotsTotal,
      slotsUsed: c.slotsUsed,
      slotsRemaining: c.slotsRemaining,
      impressions: c.impressions,
      clicks: c.clicks,
      ctr: c.impressions > 0 ? Math.round((c.clicks / c.impressions) * 1000) / 10 : null,
      scheduledStartsAt: c.scheduledStartsAt?.toISOString() ?? null,
      lastShownAt: c.lastShownAt?.toISOString() ?? null,
      reviewedByName: c.reviewedByName,
      reviewedAt: c.reviewedAt?.toISOString() ?? null,
      updatedAt: c.updatedAt.toISOString(),
      org: c.org,
    })),
    stats: {
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      impressions: totals._sum.impressions ?? 0,
      clicks: totals._sum.clicks ?? 0,
      slotsTotal: totals._sum.slotsTotal ?? 0,
      slotsUsed: totals._sum.slotsUsed ?? 0,
      slotsLast7d: slotCount,
      overallCtr:
        (totals._sum.impressions ?? 0) > 0
          ? Math.round(((totals._sum.clicks ?? 0) / (totals._sum.impressions ?? 1)) * 1000) / 10
          : null,
    },
    recentSlots: recentSlots.map((s) => ({
      id: s.id,
      campaignRef: s.campaign.refCode,
      campaignTitle: s.campaign.title,
      orgId: s.orgId,
      startsAt: s.startsAt.toISOString(),
      endsAt: s.endsAt.toISOString(),
      status: s.status,
    })),
    recentAudit: recentAudit.map((a) => ({
      id: a.id,
      action: a.action,
      actorName: a.actorName,
      targetType: a.targetType,
      targetId: a.targetId,
      metadata: a.metadata,
      createdAt: a.createdAt.toISOString(),
    })),
    packages,
  })
})
