import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getIp } from '@/backend/api'
import { rateLimit } from '@/backend/rate-limit'
import { shouldCountImpression } from '@/backend/spotlight'

/**
 * POST /api/spotlight/track — responsible metric collection for Spotlight.
 *
 * body: { slotId, event: 'IMPRESSION' | 'CLICK' }
 *
 * Honest counting rules:
 *  - the slot must currently be ACTIVE (endsAt in the future) — no counting
 *    for closed/skipped windows
 *  - IMPRESSION is deduped per visitor (IP+UA hash) per slot: a visitor
 *    counts once per window no matter how many times the hero re-renders
 *  - CLICK is counted per event but rate-limited hard (30/min/IP) so
 *    scripted inflation is bounded; numbers are never fabricated
 */
export async function POST(req: NextRequest) {
  const ip = getIp(req)
  const ua = (req.headers.get('user-agent') ?? '').slice(0, 180)

  const rl = rateLimit(`spotlight-track:${ip}`, 240, 60_000)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'RATE_LIMITED', message: 'Too many requests.' }, { status: 429 })
  }

  let body: { slotId?: unknown; event?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'VALIDATION_ERROR', message: 'Invalid JSON body.' }, { status: 400 })
  }

  const slotId = typeof body.slotId === 'string' ? body.slotId : ''
  const event = body.event
  if (!slotId || (event !== 'IMPRESSION' && event !== 'CLICK')) {
    return NextResponse.json(
      { error: 'VALIDATION_ERROR', message: 'slotId and event (IMPRESSION|CLICK) are required.' },
      { status: 400 }
    )
  }

  const slot = await db.spotlightSlot.findUnique({ where: { id: slotId }, include: { campaign: { select: { id: true } } } })
  if (!slot || slot.status !== 'ACTIVE' || slot.endsAt.getTime() <= Date.now()) {
    // Closed/skipped/expired windows never accumulate metrics.
    return NextResponse.json({ ok: true, counted: false })
  }

  if (event === 'IMPRESSION') {
    const visitorKey = `${ip}|${ua}`
    if (!shouldCountImpression(slotId, visitorKey)) {
      return NextResponse.json({ ok: true, counted: false })
    }
    await db.spotlightCampaign.update({ where: { id: slot.campaign.id }, data: { impressions: { increment: 1 } } })
    return NextResponse.json({ ok: true, counted: true })
  }

  // CLICK: tighter per-IP budget on top of the shared limiter.
  const clickRl = rateLimit(`spotlight-click:${ip}`, 30, 60_000)
  if (!clickRl.allowed) {
    return NextResponse.json({ error: 'RATE_LIMITED', message: 'Too many requests.' }, { status: 429 })
  }
  await db.spotlightCampaign.update({ where: { id: slot.campaign.id }, data: { clicks: { increment: 1 } } })
  return NextResponse.json({ ok: true, counted: true })
}
