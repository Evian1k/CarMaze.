/**
 * Self-healing demo-database guard for the DEV sandbox.
 *
 * This sandbox repeatedly resets `db/custom.db` when the workspace restarts
 * (observed 2026-11-20 x3): the server boots fine, the schema is intact, but
 * every table is empty — the homepage renders with 0 listings, 0 showrooms,
 * 0 garages and demo sign-in returns DEMO_DISABLED, which looks exactly like
 * "the website is broken".
 *
 * Wired into the `dev` package script BEFORE `next dev` starts, this guard
 * restores the documented pilot demo world (prisma/seed.ts) when — and only
 * when — the database has no users at all.
 *
 * Safety rails:
 *   - NEVER touches a populated database (user count > 0 → exit 0, no writes)
 *   - NEVER runs in production mode (belt: own guard; braces: prisma/seed.ts
 *     has its own fail-closed production guard)
 *   - if the seed itself fails, exit non-zero so the dev start is loud,
 *     never silently half-broken
 */
import { PrismaClient } from '@prisma/client'

if (process.env.NODE_ENV === 'production') {
  // Production initialisation is `db:deploy` + `founder:create`, never this.
  console.log('[ensure-demo-data] production mode: nothing to do.')
  process.exit(0)
}

const db = new PrismaClient()

try {
  const users = await db.user.count()
  if (users > 0) {
    console.log(`[ensure-demo-data] database populated (${users} users) — no action.`)
    process.exit(0)
  }

  console.log('[ensure-demo-data] database is EMPTY (sandbox reset) — restoring demo world…')
  const proc = Bun.spawnSync(['bun', 'prisma/seed.ts'], {
    cwd: process.cwd(),
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (proc.exitCode !== 0) {
    console.error('[ensure-demo-data] seed FAILED — see output above.')
    process.exit(1)
  }
  console.log('[ensure-demo-data] demo world restored.')
} finally {
  await db.$disconnect()
}
