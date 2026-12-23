import { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/backend/db'
import { route, requireRole, ApiError, getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { audit } from '@/backend/audit'
import { notify } from '@/backend/notify'
import { STAFF_ROLES } from '@/backend/auth'
import { demoStaffMutationGuard } from '@/backend/demo'

/**
 * PATCH /api/admin/spotlight/campaigns/[id] — Super-admin campaign actions:
 *   approve      (PENDING_REVIEW → APPROVED)          reason optional
 *   reject       (PENDING_REVIEW → REJECTED)          reason REQUIRED
 *   pause        (APPROVED → PAUSED, admin decision)  reason recorded
 *   resume       (PAUSED → APPROVED)
 *   end          (APPROVED|PAUSED → ENDED)
 *   remove       (→ CANCELLED, moderator removal)     reason REQUIRED
 *   grant-slots  (comp grant: slotsRemaining += n, compGranted=true, audited;
 *                 honest labelling — never displayed as "paid")
 *   set-priority / set-schedule (rotation tuning)
 *
 * Security: STAFF_ROLES gate + SELF-APPROVAL BLOCK — a staff member who is an
 * OWNER/MANAGER of the advertising org cannot approve/reject/grant on it.
 */

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('reject'), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal('pause'), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('resume'), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('end'), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('remove'), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal('grant-slots'), slots: z.number().int().min(1).max(1000), note: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('set-priority'), priority: z.number().int().min(-100).max(100) }),
  z.object({ action: z.literal('set-schedule'), scheduledStartsAt: z.string().datetime().nullable() }),
])

type Ctx = { params: Promise<{ id: string }> }

export const PATCH = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params
  const user = await requireRole(...STAFF_ROLES)

  const rl = rateLimit(`admin-spotlight-action:${user.id}:${getIp(req)}`, 60, 60_000)
  if (!rl.allowed) throw new ApiError(429, 'RATE_LIMITED', `Too many actions. Try again in ${rl.retryAfterSec}s.`)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.')
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid admin action.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }
  const action = parsed.data

  const campaign = await db.spotlightCampaign.findUnique({
    where: { id },
    include: { org: { select: { id: true, name: true, type: true } } },
  })
  if (!campaign) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found.')

  // Demo staff can only sandbox-play with demo-ecosystem campaigns.
  await demoStaffMutationGuard(user, { subjectOrgId: campaign.orgId })

  // Advertisers can never approve their own campaigns — even from a staff
  // account: block any actor who manages the advertising org.
  if (['approve', 'reject', 'grant-slots'].includes(action.action)) {
    const conflict = await db.orgMember.findFirst({
      where: { orgId: campaign.orgId, userId: user.id, role: { in: ['OWNER', 'MANAGER'] } },
      select: { id: true },
    })
    if (conflict) {
      throw new ApiError(403, 'SELF_APPROVAL_BLOCKED', 'You manage this advertising organisation; another admin must review its campaigns.')
    }
  }

  const now = new Date()
  const reviewed = { reviewedById: user.id, reviewedByName: user.name, reviewedAt: now }
  const notifyOrg = async (title: string, bodyText: string, link: string) => {
    const members = await db.orgMember.findMany({ where: { orgId: campaign.orgId, role: { in: ['OWNER', 'MANAGER'] } }, select: { userId: true } })
    for (const m of members) {
      await notify({ userId: m.userId, type: 'SPOTLIGHT_STATUS', title, body: bodyText, link }).catch(() => null)
    }
  }

  switch (action.action) {
    case 'approve': {
      if (campaign.status !== 'PENDING_REVIEW') {
        throw new ApiError(409, 'INVALID_STATE', `Only campaigns in review can be approved (current: ${campaign.status}).`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'APPROVED', statusReason: action.reason ?? null, ...reviewed },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_APPROVED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, reason: action.reason ?? null } })
      await notifyOrg('Spotlight campaign approved', `"${campaign.title}" (${campaign.refCode}) is approved and will enter the homepage rotation once payment grants are active.`, '/dealer?tab=spotlight')
      return Response.json({ campaign: updated })
    }

    case 'reject': {
      if (campaign.status !== 'PENDING_REVIEW') {
        throw new ApiError(409, 'INVALID_STATE', `Only campaigns in review can be rejected (current: ${campaign.status}).`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'REJECTED', statusReason: action.reason, ...reviewed },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_REJECTED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, reason: action.reason } })
      await notifyOrg('Spotlight campaign rejected', `"${campaign.title}" (${campaign.refCode}) was rejected: ${action.reason}`, '/dealer?tab=spotlight')
      return Response.json({ campaign: updated })
    }

    case 'pause': {
      if (campaign.status !== 'APPROVED') throw new ApiError(409, 'INVALID_STATE', 'Only approved campaigns can be paused.')
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'PAUSED', statusReason: action.reason ?? `Paused by ${user.name}`, ...reviewed },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_CAMPAIGN_PAUSED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, by: 'ADMIN', reason: action.reason ?? null } })
      return Response.json({ campaign: updated })
    }

    case 'resume': {
      if (campaign.status !== 'PAUSED') throw new ApiError(409, 'INVALID_STATE', 'Only paused campaigns can be resumed.')
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'APPROVED', statusReason: null },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_CAMPAIGN_RESUMED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, by: 'ADMIN' } })
      return Response.json({ campaign: updated })
    }

    case 'end': {
      if (!['APPROVED', 'PAUSED', 'PENDING_REVIEW'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', `Campaign is ${campaign.status} and cannot be ended.`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'ENDED', statusReason: action.reason ?? `Ended by ${user.name}` },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_ENDED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, reason: action.reason ?? null } })
      return Response.json({ campaign: updated })
    }

    case 'remove': {
      if (['CANCELLED', 'ENDED'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', `Campaign is already ${campaign.status}.`)
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: { status: 'CANCELLED', statusReason: action.reason },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_REMOVED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, reason: action.reason } })
      await notifyOrg('Spotlight campaign removed', `"${campaign.title}" (${campaign.refCode}) was removed by moderation: ${action.reason}`, '/dealer?tab=spotlight')
      return Response.json({ campaign: updated })
    }

    case 'grant-slots': {
      if (['CANCELLED'].includes(campaign.status)) {
        throw new ApiError(409, 'INVALID_STATE', 'Cancelled campaigns cannot receive slot grants.')
      }
      const updated = await db.spotlightCampaign.update({
        where: { id: campaign.id },
        data: {
          slotsTotal: { increment: action.slots },
          slotsRemaining: { increment: action.slots },
          compGranted: true,
          // a comp grant never flips paymentStatus to PAID — honesty is preserved:
          // display eligibility comes from compGranted, which is audited here.
          ...(campaign.status === 'ENDED' ? { status: 'APPROVED' } : {}),
        },
      })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_SLOTS_GRANTED', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { orgId: campaign.orgId, slots: action.slots, note: action.note ?? null, complimentary: true } })
      return Response.json({ campaign: updated })
    }

    case 'set-priority': {
      const updated = await db.spotlightCampaign.update({ where: { id: campaign.id }, data: { priority: action.priority } })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_PRIORITY_SET', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { priority: action.priority } })
      return Response.json({ campaign: updated })
    }

    case 'set-schedule': {
      const when = action.scheduledStartsAt ? new Date(action.scheduledStartsAt) : null
      const updated = await db.spotlightCampaign.update({ where: { id: campaign.id }, data: { scheduledStartsAt: when } })
      await audit({ actorId: user.id, actorName: user.name, action: 'SPOTLIGHT_SCHEDULE_SET', targetType: 'SPOTLIGHT_CAMPAIGN', targetId: campaign.refCode, metadata: { scheduledStartsAt: when?.toISOString() ?? null } })
      return Response.json({ campaign: updated })
    }
  }
})
