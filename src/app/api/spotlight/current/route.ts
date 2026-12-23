import { NextResponse } from 'next/server'
import { getSpotlightState } from '@/backend/spotlight'

/**
 * GET /api/spotlight/current — the server-authoritative active Spotlight
 * window. Every visitor resolving this endpoint receives the SAME campaign
 * for the SAME window because windows are SpotlightSlot database rows
 * (see src/backend/spotlight.ts). `no-store` keeps it authoritative.
 *
 * When no eligible advertisement exists the response is
 * `{ active: null, … }` and the homepage renders its normal CARMAZE hero —
 * never a broken advertising area.
 */
export async function GET() {
  const state = await getSpotlightState()
  return NextResponse.json(state, {
    headers: { 'Cache-Control': 'no-store' },
  })
}
