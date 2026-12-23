'use client'

/* CARMAZE: single-page application shell.
 * The platform renders on the / route; views are switched via hash routing
 * (#/cars, #/sell, #/dealer, …) so URLs remain shareable while satisfying the
 * single-visible-route deployment. All data comes from real API routes.
 *
 * Blank-screen hardening:
 *  - pre-hydration paint is a branded BootScreen (never an empty div)
 *  - all storage access goes through safe-storage (sandboxed iframes
 *    throw SecurityError on direct access, which used to blank the app)
 *  - a top-level error boundary turns any render crash into a recovery UI
 */

import { useEffect, useState, Suspense, useSyncExternalStore } from 'react'
import dynamic from 'next/dynamic'
import { motion } from 'framer-motion'
import { useHashRoute } from '@/frontend/hooks/use-hash-route'
import { useAuth, useAuthInit } from '@/frontend/stores/auth'
import { checkViewAccess } from '@/frontend/lib/view-guard'
import { localGet, localRemove } from '@/frontend/lib/safe-storage'
import { AppShell } from '@/frontend/components/layout/app-shell'
import { Intro, INTRO_SEEN_KEY, REPLAY_INTRO_EVENT } from '@/frontend/components/layout/intro'
import { BootScreen } from '@/frontend/components/layout/boot-screen'
import { AppErrorBoundary } from '@/frontend/components/layout/error-boundary'

const loading = () => (
  <div className="flex min-h-[50vh] items-center justify-center" aria-busy="true">
    <div className="flex flex-col items-center gap-3">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      <p className="text-sm text-muted-foreground">Loading…</p>
    </div>
  </div>
)

const ssr = false

const VIEWS: Record<string, React.ComponentType> = {
  '': dynamic(() => import('@/frontend/views/home'), { ssr, loading }),
  cars: dynamic(() => import('@/frontend/views/marketplace'), { ssr, loading }),
  'vehicle-detail': dynamic(() => import('@/frontend/views/vehicle-detail'), { ssr, loading }),
  sell: dynamic(() => import('@/frontend/views/sell'), { ssr, loading }),
  'my-listings': dynamic(() => import('@/frontend/views/seller-dashboard'), { ssr, loading }),
  showrooms: dynamic(() => import('@/frontend/views/showrooms'), { ssr, loading }),
  dealer: dynamic(() => import('@/frontend/views/dealer'), { ssr, loading }),
  customizer: dynamic(() => import('@/frontend/views/customizer'), { ssr, loading }),
  garages: dynamic(() => import('@/frontend/views/garages'), { ssr, loading }),
  'garage-dashboard': dynamic(() => import('@/frontend/views/garage-dashboard'), { ssr, loading }),
  supplier: dynamic(() => import('@/frontend/views/supplier'), { ssr, loading }),
  supply: dynamic(() => import('@/frontend/views/supply'), { ssr, loading }),
  procurement: dynamic(() => import('@/frontend/views/procurement'), { ssr, loading }),
  logistics: dynamic(() => import('@/frontend/views/logistics'), { ssr, loading }),
  memberships: dynamic(() => import('@/frontend/views/memberships'), { ssr, loading }),
  roadside: dynamic(() => import('@/frontend/views/roadside'), { ssr, loading }),
  partners: dynamic(() => import('@/frontend/views/partners'), { ssr, loading }),
  platforms: dynamic(() => import('@/frontend/views/platforms'), { ssr, loading }),
  'my-garage': dynamic(() => import('@/frontend/views/my-garage'), { ssr, loading }),
  community: dynamic(() => import('@/frontend/views/community'), { ssr, loading }),
  account: dynamic(() => import('@/frontend/views/account'), { ssr, loading }),
  signin: dynamic(() => import('@/frontend/views/auth'), { ssr, loading }),
  admin: dynamic(() => import('@/frontend/views/admin'), { ssr, loading }),
  info: dynamic(() => import('@/frontend/views/static'), { ssr, loading }),
}

const NOT_FOUND = dynamic(() => import('@/frontend/views/not-found'), { ssr, loading })
const ACCESS_DENIED = dynamic(() => import('@/frontend/views/access-denied'), { ssr, loading })

const emptySubscribe = () => () => {}

/* Intro gating helpers. Every read is guarded: a throwing engine degrades to
 * the safe default, and nobody ever gets trapped behind the intro.
 *  - watched before (localStorage `carmaze_intro_seen_at`, epoch ms)
 *  - arrived anywhere except the bare homepage (deep link)
 *  - prefers reduced motion → straight to the homepage, never blocked
 *  - data-saver / 2g connection → straight to the homepage, never blocked
 */
function introWatchedBefore(): boolean {
  try {
    return Boolean(localGet(INTRO_SEEN_KEY))
  } catch {
    return false
  }
}

function arrivedAtHome(): boolean {
  try {
    const hash = window.location.hash
    return !hash || hash === '#' || hash === '#/'
  } catch {
    return true
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function slowConnection(): boolean {
  try {
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }).connection
    return Boolean(conn?.saveData) || /^(slow-)?2g$/.test(conn?.effectiveType ?? '')
  } catch {
    return false
  }
}

export default function Page() {
  useAuthInit()
  const { user, loading: authLoading } = useAuth()
  const route = useHashRoute()
  // Mounted gate via useSyncExternalStore: false during SSR/hydration, true after.
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false)
  // Intro policy: shown once per browser (localStorage timestamp), only on a
  // bare homepage arrival, and never for reduced-motion / data-saver users.
  // Computed client-side once per mount; every read is guarded (blocked
  // storage must never crash the app).
  const introAutoGate = useSyncExternalStore(
    emptySubscribe,
    () => introWatchedBefore() || !arrivedAtHome() || prefersReducedMotion() || slowConnection(),
    // server snapshot: intro handled post-hydration only
    () => true
  )
  const [introDismissed, setIntroDismissed] = useState(false)
  // Replay pathway: command palette / footer dispatch `carmaze:replay-intro`.
  // The stored flag is cleared and the intro remounts (keyed), regardless of
  // the auto gate — an explicit user action. Reduced-motion users get a calm
  // static brand card inside the intro itself.
  const [introReplay, setIntroReplay] = useState(0)
  useEffect(() => {
    const onReplay = () => {
      try {
        localRemove(INTRO_SEEN_KEY)
      } catch { /* blocked storage: replay still proceeds via state */ }
      setIntroDismissed(false)
      setIntroReplay((n) => n + 1)
    }
    window.addEventListener(REPLAY_INTRO_EVENT, onReplay)
    return () => window.removeEventListener(REPLAY_INTRO_EVENT, onReplay)
  }, [])

  if (!mounted) {
    return <BootScreen />
  }

  // Central role-aware view protection. The real boundary is backend
  // authorisation; this renders an access-denied screen instead of a page a
  // role must never see (and without triggering its data fetches).
  const guard = checkViewAccess(route.view, user, authLoading)
  if (guard.access === 'denied') {
    const DeniedView = ACCESS_DENIED
    return (
      <AppErrorBoundary>
        <AppShell route={route}>
          <DeniedView reason={guard.reason} view={route.view || 'unknown'} />
        </AppShell>
      </AppErrorBoundary>
    )
  }

  const View = VIEWS[route.view] ?? NOT_FOUND
  const key = route.view || 'home'

  return (
    <AppErrorBoundary>
      {(!introAutoGate || introReplay > 0) && !introDismissed && (
        <Intro key={`intro-${introReplay}`} onDone={() => setIntroDismissed(true)} />
      )}
      <AppShell route={route}>
        <Suspense fallback={loading()}>
          {/* key on view identity → subtle cinematic rise on every navigation */}
          <motion.div
            key={key}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.38, ease: [0.22, 0.61, 0.36, 1] }}
          >
            <View />
          </motion.div>
        </Suspense>
      </AppShell>
      {/* key={key} hints view identity for debugging tools */}
      <span className="hidden" data-view-key={key} />
    </AppErrorBoundary>
  )
}
