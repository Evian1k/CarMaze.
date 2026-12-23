import { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/backend/db'
import { route, requireUser, ApiError, getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { audit } from '@/backend/audit'
import { refCode } from '@/backend/ids'
import { requireSpotlightOrg } from '@/backend/spotlight'

/**
 * POST /api/spotlight/campaigns/[id]/purchase — attach an advertising package
 * to a campaign and create the PENDING invoice. NOTHING is activated here:
 * slots are granted only by activatePaidInvoiceTx when the invoice actually
 * flips PAID (M-Pesa Daraja callback or FINANCE manual reconciliation).
 * Where M-Pesa is not configured, the STK-push endpoint responds 501 and the
 * campaign stays honestly "awaiting payment" — no fake payment success.
 *
 * body: { orgId, packageCode }
 */

const bodySchema = z.object({
  orgId: z.string().min(1),
  packageCode: z.string().min(1),
})

type Ctx = { params: Promise<{ id: string }> }

export const POST = route(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params
  const user = await requireUser()

  const rl = rateLimit(`spotlight-purchase:${user.id}:${getIp(req)}`, 10, 60 * 60 * 1000)
  if (!rl.allowed) throw new ApiError(429, 'RATE_LIMITED', `Too many purchase attempts. Try again in ${rl.retryAfterSec}s.`)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.')
  }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'orgId and packageCode are required.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }
  const { orgId, packageCode } = parsed.data

  const ctxOrg = await requireSpotlightOrg(user, orgId)
  if (!ctxOrg.ok) throw new ApiError(403, ctxOrg.code, ctxOrg.message ?? 'You do not manage this organisation.')
  const org = ctxOrg.org!

  const campaign = await db.spotlightCampaign.findFirst({ where: { id, orgId: org.id } })
  if (!campaign) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found for your organisation.')
  if (['ENDED', 'CANCELLED'].includes(campaign.status)) {
    throw new ApiError(409, 'INVALID_STATE', `A ${campaign.status.toLowerCase()} campaign cannot be purchased for.`)
  }

  const pkg = await db.spotlightPackage.findUnique({ where: { code: packageCode } })
  if (!pkg || !pkg.active) throw new ApiError(404, 'NOT_FOUND', 'Advertising package not found.')

  // Idempotency: one open SPOTLIGHT invoice per campaign at a time.
  const openInvoice = await db.invoice.findFirst({
    where: { orgId: org.id, type: 'SPOTLIGHT', status: 'PENDING', description: { contains: campaign.refCode } },
  })
  if (openInvoice) {
    return Response.json(
      {
        error: 'INVOICE_EXISTS',
        message: `An unpaid invoice (${openInvoice.refCode}) already exists for this campaign. Pay or cancel it first.`,
        invoiceId: openInvoice.id,
        invoiceRef: openInvoice.refCode,
      },
      { status: 409 }
    )
  }

  const invoiceRef = refCode('INV', 6)
  const invoice = await db.invoice.create({
    data: {
      refCode: invoiceRef,
      orgId: org.id,
      userId: user.id,
      type: 'SPOTLIGHT',
      amountMinor: pkg.priceMinor,
      currency: pkg.currency,
      status: 'PENDING',
      description: `[spotlight:${pkg.code}] ${pkg.name} — ${pkg.slots} rotation windows for campaign ${campaign.refCode}`,
    },
  })

  await db.spotlightCampaign.update({
    where: { id: campaign.id },
    data: {
      packageCode: pkg.code,
      invoiceId: invoice.id,
      // honest roll-up: PAID only reflects real paid grants; a new open
      // invoice surfaces as PENDING unless a grant was already paid
      paymentStatus: campaign.slotsTotal > 0 ? campaign.paymentStatus : 'PENDING',
    },
  })

  await audit({
    actorId: user.id,
    actorName: user.name,
    action: 'SPOTLIGHT_PACKAGE_SELECTED',
    targetType: 'SPOTLIGHT_CAMPAIGN',
    targetId: campaign.refCode,
    metadata: { orgId: org.id, packageCode: pkg.code, invoiceId: invoice.refCode, amountMinor: pkg.priceMinor },
  })

  return Response.json(
    {
      invoiceId: invoice.id,
      invoiceRef: invoice.refCode,
      amountMinor: invoice.amountMinor,
      currency: invoice.currency,
      paymentStatus: 'PENDING',
      message: 'Invoice created. Complete payment via M-Pesa to activate your rotation windows.',
    },
    { status: 201 }
  )
})
