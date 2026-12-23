import { db } from '@/backend/db'
import { route, ok } from '@/backend/api'
import { mpesaConfigured, mpesaB2cConfigured } from '@/backend/mpesa'
import { emailProviderConfigured } from '@/backend/providers/email'
import { smsProviderConfigured, smsProviderName } from '@/backend/providers/sms'
import { detectScanner } from '@/backend/malware-scan'

/** Health check: real DB connectivity + honest integration status. */
export const GET = route(async () => {
  let dbConnected = true
  try {
    await db.$queryRaw`SELECT 1`
  } catch {
    dbConnected = false
  }
  const scanner = await detectScanner()
  return ok({
    status: dbConnected ? 'ok' : 'degraded',
    service: 'carmaze',
    time: new Date().toISOString(),
    checks: {
      database: dbConnected ? 'connected' : 'error',
      mpesa: mpesaConfigured() ? 'configured' : 'not_configured',
      mpesa_b2c: mpesaB2cConfigured() ? 'configured' : 'not_configured',
      email: emailProviderConfigured() ? 'configured' : 'not_configured',
      sms: smsProviderConfigured() ? `configured (${smsProviderName()})` : 'not_configured',
      malware_scanner: scanner ? `configured (${scanner.cmd})` : 'not_configured',
      ai: 'managed_sdk',
    },
  }, { status: dbConnected ? 200 : 503 })
})
