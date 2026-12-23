import { NextRequest } from 'next/server'
import { route, ok, requireRole } from '@/backend/api'
import { demoStaffMutationGuard } from '@/backend/demo'
import { audit } from '@/backend/audit'
import { runApplicationSweep } from '@/backend/sweeps'

/**
 * POST /api/applications/sweep — on-demand SLA sweep from the admin Control
 * Center. The SAME rules also run automatically from the scheduled-job runner
 * (src/backend/jobs.ts): this endpoint exists for immediate manual checks and
 * keeps one shared implementation (src/backend/sweeps.ts).
 */
export const POST = route(async () => {
  const staffUser = await requireRole('REVIEWER', 'ADMIN', 'FOUNDER', 'SUPPORT')
  // DEMO SANDBOX: SLA automation is a platform-wide operation.
  await demoStaffMutationGuard(staffUser, { platformWide: true })

  const stats = await runApplicationSweep()
  await audit({ action: 'APPLICATION_SWEEP', metadata: stats })
  return ok(stats)
})
