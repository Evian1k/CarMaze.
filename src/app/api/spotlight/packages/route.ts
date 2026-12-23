import { db } from '@/backend/db'
import { route, requireUser } from '@/backend/api'

/**
 * GET /api/spotlight/packages — Spotlight advertising packages for the
 * business portals. Prices live in the database (admin-configurable); the
 * API never invents or hardcodes prices.
 */
export const GET = route(async () => {
  await requireUser()
  const packages = await db.spotlightPackage.findMany({
    where: { active: true },
    orderBy: [{ sortRank: 'asc' }, { priceMinor: 'asc' }],
  })
  return Response.json({ packages })
})
