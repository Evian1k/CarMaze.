import { destroySession, getSessionUser } from '@/backend/auth'
import { route, ok } from '@/backend/api'
import { audit } from '@/backend/audit'

export const POST = route(async () => {
  const user = await getSessionUser()
  await destroySession()
  if (user) await audit({ actorId: user.id, actorName: user.name, action: 'LOGOUT', targetType: 'USER', targetId: user.id })
  return ok({ success: true })
})
