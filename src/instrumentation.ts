/**
 * Next.js instrumentation hook — runs once per server process on boot
 * (dev and production). Used to start the scheduled-job runner.
 */
export async function register(): Promise<void> {
  // The scheduled-job runner uses Node built-ins (fs, path) and Prisma, so it
  // can only be registered on the Node.js runtime — never on Edge.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // Never run during the production build phase.
  if (process.env.NEXT_PHASE === 'phase-production-build') return
  const { startScheduledJobs } = await import('@/backend/jobs')
  startScheduledJobs()
}
