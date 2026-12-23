import { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/backend/db'
import { route, requireRole, ApiError } from '@/backend/api'
import { audit } from '@/backend/audit'
import { demoStaffMutationGuard } from '@/backend/demo'

/**
 * PATCH /api/admin/spotlight/settings — scheduling configuration.
 * ADMIN/FOUNDER only (mirrors the guard used for destructive user changes).
 * Changing slotMinutes affects NEWLY created windows only — a live window is
 * never reshuffled mid-flight, so visitors never see a slot jump.
 */
const schema = z.object({
  slotMinutes: z.number().int().min(1).max(240).optional(),
  rotationEnabled: z.boolean().optional(),
})

export const PATCH = route(async (req: NextRequest) => {
  const user = await requireRole('ADMIN', 'FOUNDER')
  await demoStaffMutationGuard(user, { platformWide: true })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.')
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'slotMinutes (1–240) and rotationEnabled are the accepted settings.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }

  const existing = await db.spotlightSettings.findUnique({ where: { id: 'singleton' } })
  const settings = existing
    ? await db.spotlightSettings.update({
        where: { id: 'singleton' },
        data: {
          ...(parsed.data.slotMinutes !== undefined ? { slotMinutes: parsed.data.slotMinutes } : {}),
          ...(parsed.data.rotationEnabled !== undefined ? { rotationEnabled: parsed.data.rotationEnabled } : {}),
        },
      })
    : await db.spotlightSettings.create({ data: { id: 'singleton', ...parsed.data } })

  await audit({
    actorId: user.id,
    actorName: user.name,
    action: 'SPOTLIGHT_SETTINGS_UPDATED',
    targetType: 'SPOTLIGHT_SETTINGS',
    targetId: 'singleton',
    metadata: { ...parsed.data, previous: existing ? { slotMinutes: existing.slotMinutes, rotationEnabled: existing.rotationEnabled } : null },
  })

  return Response.json({ settings })
})
