'use client'

/* CARMAZE SPOTLIGHT — homepage hero advertising layer (task 10-a).
 *
 * Self-fetches GET /api/spotlight/current (frozen contract) and renders an
 * absolutely-positioned advertising experience inside the hero when a slot is
 * active. When nothing is eligible it renders nothing at all — the normal
 * CARMAZE hero remains, with zero layout shift and zero CLS.
 *
 * The component renders TWO sibling layers (fragment) and is meant to be the
 * LAST child of the hero <section>:
 *
 *   1. media root  — `absolute inset-0` (z-auto): ad video/image + charcoal/
 *      emerald scrims. Paints above the hero bg image/scrim/headlight layers
 *      (later in DOM, same z-auto) and BELOW the hero content, which the home
 *      view marks `relative z-10`. pointer-events-none throughout.
 *
 *   2. control root — `absolute inset-0 z-20 pointer-events-none`: sponsor
 *      identity + campaign copy + gold CTA (bottom gutter of the hero), the
 *      video pause/play control (top-right) and the 2px gold progress
 *      hairline. Interactive elements re-enable pointer-events individually,
 *      so the search form / headline / stats underneath stay fully clickable
 *      and keyboard accessible. The copy blocks are sized to fit inside the
 *      hero's own bottom padding gutters (64px mobile / 96px sm / 128px lg),
 *      guaranteeing they never overlap the search form or stats.
 *
 * Rotation: refetch at slot end (+1.5s buffer) using the serverTime clock-skew
 * correction, plus a visibilitychange refetch when data is stale (>30s).
 * Impressions: one POST per slotId after a 1.2s dwell (ref-guarded).
 * Clicks: POST then navigate() to the destination (leading '#' stripped).
 * Reduced motion: no autoplay video, no Ken Burns — poster image + fades only.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowRight, BadgeCheck, Pause, Play } from 'lucide-react'
import { apiGet, apiSend, navigate } from '@/frontend/lib/client'
import { Button } from '@/frontend/components/ui/button'

// ── Contract types (mirror the frozen integration contract exactly) ────────

type SpotlightOrg = {
  id: string
  name: string
  logoUrl: string | null
  verified: boolean
  type: 'DEALER' | 'GARAGE' | 'SUPPLIER'
}

type SpotlightCampaign = {
  refCode: string
  title: string
  message: string
  ctaLabel: string
  destinationUrl: string
  mediaKind: 'VIDEO' | 'IMAGE'
  mediaUrl: string
  posterUrl: string | null
  org: SpotlightOrg
}

type SpotlightActive = {
  slotId: string
  startsAt: string
  endsAt: string
  campaign: SpotlightCampaign
}

type SpotlightState = {
  active: SpotlightActive | null
  serverTime: string
  settings: { slotMinutes: number; rotationEnabled: boolean }
}

const MEDIA_FALLBACK = '/images/spotlight-fallback.png'
const EASE = [0.22, 0.61, 0.36, 1] as const
const IMPRESSION_DWELL_MS = 1_200
const ROTATION_BUFFER_MS = 1_500
const STALE_MS = 30_000

/** Network Information API (Chrome/Android); absent on Safari/Firefox. */
type ConnectionLike = { saveData?: boolean; effectiveType?: string }

function connectionInfo(): { conn: ConnectionLike | null; navSaveData: boolean } {
  if (typeof navigator === 'undefined') return { conn: null, navSaveData: false }
  const nav = navigator as Navigator & { connection?: ConnectionLike; saveData?: boolean }
  return { conn: nav.connection ?? null, navSaveData: Boolean(nav.saveData) }
}

/** Sponsor identification: honest, clearly labelled, verified badge only when
 * the org really is verified (real API value — never fabricated). */
function SponsorIdentity({ org }: { org: SpotlightOrg }) {
  return (
    <>
      <span className="inline-flex shrink-0 items-center rounded-full bg-accent px-2 py-[3px] text-[10px] font-bold uppercase tracking-widest text-accent-foreground">
        Sponsored
      </span>
      {org.logoUrl ? (
        <img
          src={org.logoUrl}
          alt={`${org.name} logo`}
          className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-white/25"
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-deep text-[10px] font-bold text-brand-deep-foreground ring-1 ring-white/25"
        >
          {org.name.charAt(0).toUpperCase() || '?'}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-white/80">{org.name}</span>
      {org.verified ? (
        <BadgeCheck role="img" aria-label={`${org.name} is a verified partner`} className="h-3.5 w-3.5 shrink-0 text-accent" />
      ) : null}
    </>
  )
}

export function HeroSpotlight() {
  const reduce = useReducedMotion()

  // null = not fetched yet (and fetch errors with nothing prior) → render nothing.
  const [state, setState] = useState<SpotlightState | null>(null)
  const [failedSlot, setFailedSlot] = useState<string | null>(null)
  const [pausedSlot, setPausedSlot] = useState<string | null>(null)
  const [clicking, setClicking] = useState(false)

  const active = state?.active ?? null
  const slotId = active?.slotId ?? null
  const campaign = active?.campaign ?? null

  const fetchRef = useRef(0) // Date.now() of last successful fetch
  const skewRef = useRef(0) // serverTime - clientNowAtFetch
  const rotationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fetchLatestRef = useRef<() => void>(() => {}) // timers re-resolve the latest closure
  const sentImpressions = useRef<Set<string>>(new Set()) // once per slotId
  const firstShowRef = useRef(true) // first appearance gets a calm, delayed fade
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const clearRotationTimer = useCallback(() => {
    if (rotationTimer.current) {
      clearTimeout(rotationTimer.current)
      rotationTimer.current = null
    }
  }, [])

  // ── Fetch + rotation scheduling ──────────────────────────────────────────
  const fetchSpotlight = useCallback(async () => {
    const clientNowAtFetch = Date.now()
    try {
      const d = await apiGet<SpotlightState>('/api/spotlight/current')
      fetchRef.current = Date.now()
      // Clock-skew correction: all window math runs on server time.
      skewRef.current = Date.parse(d.serverTime) - clientNowAtFetch
      setState(d)
      clearRotationTimer()
      if (d.active) {
        // Refetch just after this window ends so the next slot (or a clean
        // hand-back to the normal hero) resolves promptly.
        const delay = Math.max(1_000, Date.parse(d.active.endsAt) - Date.parse(d.serverTime) + ROTATION_BUFFER_MS)
        rotationTimer.current = setTimeout(() => fetchLatestRef.current(), delay)
      } else if (d.settings.rotationEnabled) {
        // Nothing eligible right now: check back periodically so a newly
        // scheduled slot surfaces without waiting for a visibility change.
        rotationTimer.current = setTimeout(() => fetchLatestRef.current(), 60_000)
      }
    } catch {
      // Never a broken ad: keep the previous campaign while its window is
      // still live; otherwise fall back to the normal hero (render nothing).
      setState((prev) => {
        if (!prev?.active) return prev
        const expired = Date.now() + skewRef.current > Date.parse(prev.active.endsAt) + 2_000
        return expired ? { ...prev, active: null } : prev
      })
      clearRotationTimer()
      rotationTimer.current = setTimeout(() => fetchLatestRef.current(), STALE_MS)
    }
  }, [clearRotationTimer])

  useEffect(() => {
    fetchLatestRef.current = () => void fetchSpotlight()
  }, [fetchSpotlight])

  useEffect(() => {
    void fetchSpotlight()
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - fetchRef.current > STALE_MS) {
        void fetchSpotlight()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      clearRotationTimer()
    }
  }, [fetchSpotlight, clearRotationTimer])

  // ── Impression: once per slotId after ~1.2s dwell ────────────────────────
  useEffect(() => {
    if (!slotId) return
    const t = setTimeout(() => {
      if (sentImpressions.current.has(slotId)) return
      sentImpressions.current.add(slotId)
      void apiSend<{ ok: boolean; counted: boolean }>('/api/spotlight/track', 'POST', {
        slotId,
        event: 'IMPRESSION',
      }).catch(() => {})
    }, IMPRESSION_DWELL_MS)
    return () => clearTimeout(t)
  }, [slotId])

  // After the very first show, later crossfades may enter without the long delay.
  useEffect(() => {
    if (slotId) firstShowRef.current = false
  }, [slotId])

  // ── Video handling ────────────────────────────────────────────────────────
  // Reduced-motion users and users on saveData/2g get the poster image instead
  // of an autoplaying video — honest, calm, and bandwidth-aware.
  const allowVideo = useMemo(() => {
    if (!campaign || campaign.mediaKind !== 'VIDEO') return false
    const { conn, navSaveData } = connectionInfo()
    if (navSaveData || conn?.saveData) return false
    const et = conn?.effectiveType
    if (et === '2g' || et === 'slow-2g') return false
    return true
  }, [campaign])
  const useVideo = Boolean(allowVideo && !reduce)
  const mediaFailed = slotId !== null && failedSlot === slotId
  const showVideo = useVideo && !mediaFailed

  // Callback ref: an exiting crossfade child unmounting must not clear the
  // ref that already points at the incoming campaign's video element.
  const setVideoEl = useCallback((el: HTMLVideoElement | null) => {
    if (el) {
      videoRef.current = el
      return
    }
    if (videoRef.current && !videoRef.current.isConnected) videoRef.current = null
  }, [])

  const toggleVideo = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }, [])

  // ── Click: track, then navigate (metrics never block the destination) ────
  const handleClick = useCallback(async () => {
    if (!active || clicking) return
    setClicking(true)
    try {
      await apiSend<{ ok: boolean; counted: boolean }>('/api/spotlight/track', 'POST', {
        slotId: active.slotId,
        event: 'CLICK',
      })
    } catch {
      // counting is best-effort; the advertiser destination always works
    }
    const dest = active.campaign.destinationUrl.replace(/^#/, '')
    if (dest) navigate(dest)
    setClicking(false)
  }, [active, clicking])

  // ── Progress hairline (server-clock corrected, frozen per slot) ──────────
  const progress = useMemo(() => {
    if (!active) return null
    const startMs = Date.parse(active.startsAt)
    const endMs = Date.parse(active.endsAt)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { initial: 0, duration: 0.3 }
    }
    const total = endMs - startMs
    const nowMs = Date.now() + skewRef.current
    const elapsed = Math.min(total, Math.max(0, nowMs - startMs))
    return { initial: elapsed / total, duration: Math.max(0.3, (total - elapsed) / 1000) }
    // Recomputed only when the slot window changes; Date.now() is intentionally
    // frozen per slot so re-renders never retarget the linear animation.
  }, [slotId])

  // First appearance fades in calmly after the hero's own entrance settles
  // (also guarantees the delayed hero form never transiently overlaps it);
  // campaign-to-campaign crossfades enter quickly.
  const introDelay = firstShowRef.current ? (reduce ? 0.3 : 0.95) : 0.15

  // Ken Burns only for still imagery (campaign images and skipped-video
  // posters); never for reduced-motion users.
  const kenBurns = Boolean(!reduce && !showVideo && !mediaFailed && campaign)

  // While fetching (or after a failed first fetch) render NOTHING: no
  // skeleton, no layout shift, no CLS — the normal hero simply remains.
  if (!state) return null

  return (
    <>
      {/* ── Layer 1: ad media + scrims (above hero bg, below hero content) ── */}
      <div className="pointer-events-none absolute inset-0">
        <AnimatePresence>
          {active && campaign ? (
            <motion.div
              key={active.slotId}
              className="absolute inset-0 overflow-hidden"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 22 }}
              animate={
                reduce
                  ? { opacity: 1, transition: { duration: 0.5 } }
                  : { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } }
              }
              exit={
                reduce
                  ? { opacity: 0, transition: { duration: 0.4 } }
                  : { opacity: 0, y: -12, transition: { duration: 0.45, ease: 'easeIn' } }
              }
            >
              {showVideo ? (
                <video
                  ref={setVideoEl}
                  className="absolute inset-0 h-full w-full object-cover"
                  src={campaign.mediaUrl}
                  poster={campaign.posterUrl ?? MEDIA_FALLBACK}
                  muted
                  autoPlay
                  loop
                  playsInline
                  preload="metadata"
                  aria-hidden="true"
                  onPlay={() => setPausedSlot(null)}
                  onPause={() => (slotId ? setPausedSlot(slotId) : null)}
                  onError={() => (slotId ? setFailedSlot(slotId) : null)}
                />
              ) : (
                <motion.div
                  className="absolute inset-0 will-change-transform"
                  animate={kenBurns ? { scale: [1, 1.07] } : undefined}
                  transition={kenBurns ? { duration: 24, repeat: Infinity, repeatType: 'mirror', ease: 'easeInOut' } : undefined}
                >
                  <img
                    src={
                      mediaFailed
                        ? MEDIA_FALLBACK
                        : campaign.mediaKind === 'VIDEO'
                          ? (campaign.posterUrl ?? MEDIA_FALLBACK)
                          : campaign.mediaUrl
                    }
                    alt={
                      mediaFailed
                        ? 'Sponsored content is temporarily unavailable'
                        : `Sponsored advertisement from ${campaign.org.name}`
                    }
                    className="absolute inset-0 h-full w-full object-cover"
                    decoding="async"
                    onError={() => (slotId ? setFailedSlot(slotId) : null)}
                  />
                </motion.div>
              )}
              {/* Scrims: charcoal/emerald, heavier on the left and bottom so
                  the hero copy, search form and sponsor block stay legible. */}
              <div className="absolute inset-0 bg-gradient-to-t from-[#0d110e]/95 via-[#141613]/30 to-[#141613]/45" aria-hidden="true" />
              <div className="absolute inset-0 bg-gradient-to-r from-[#0d110e]/90 via-[#315e4b]/25 to-transparent" aria-hidden="true" />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>

      {/* ── Layer 2: sponsor copy + controls (above hero content z-10) ── */}
      <div className="pointer-events-none absolute inset-0 z-20">
        <AnimatePresence>
          {active && campaign ? (
            <motion.div
              key={active.slotId}
              className="absolute inset-0"
              initial={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.35 } }}
            >
              {/* Mobile: compact full-width bottom strip (56px, inside the
                  hero's 64px bottom gutter — never touches the search form). */}
              <motion.aside
                aria-label={`Sponsored content by ${campaign.org.name}`}
                className="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-white/10 bg-[#141613]/75 backdrop-blur-md sm:hidden"
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 14 }}
                animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                transition={{ duration: 0.55, ease: EASE, delay: introDelay }}
              >
                <div className="flex items-center gap-2 px-4 pb-1.5 pt-2">
                  <SponsorIdentity org={campaign.org} />
                  <Button
                    type="button"
                    size="sm"
                    disabled={clicking}
                    onClick={handleClick}
                    className="h-7 shrink-0 gap-1 rounded-full bg-accent px-3 text-xs font-semibold text-accent-foreground shadow-none hover:bg-accent/90"
                  >
                    {campaign.ctaLabel}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Button>
                </div>
                <p className="truncate px-4 pb-1 text-xs leading-4 text-white/85">{campaign.title}</p>
              </motion.aside>

              {/* sm+: glass card in the lower-left, aligned to the hero
                  content column; fits the hero's bottom padding gutter. */}
              <div className="pointer-events-auto absolute inset-x-0 bottom-0 hidden sm:block">
                <div className="mx-auto w-full max-w-7xl px-6">
                  <motion.aside
                    aria-label={`Sponsored content by ${campaign.org.name}`}
                    className="mb-2.5 w-full max-w-md rounded-xl border border-white/10 bg-[#141613]/60 p-2.5 shadow-lg backdrop-blur-md lg:mb-3 lg:max-w-lg"
                    initial={reduce ? { opacity: 0 } : { opacity: 0, y: 14 }}
                    animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                    transition={{ duration: 0.55, ease: EASE, delay: introDelay }}
                  >
                    <div className="flex items-center gap-2">
                      <SponsorIdentity org={campaign.org} />
                    </div>
                    <div className="mt-1.5 flex items-center gap-3">
                      <p className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-tight text-white">
                        {campaign.title}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        disabled={clicking}
                        onClick={handleClick}
                        className="h-8 shrink-0 gap-1.5 rounded-full bg-accent px-3.5 text-xs font-semibold text-accent-foreground shadow-none hover:bg-accent/90"
                      >
                        {campaign.ctaLabel}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                    <p className="mt-1.5 hidden line-clamp-1 text-[13px] leading-5 text-white/70 lg:block">
                      {campaign.message}
                    </p>
                  </motion.aside>
                </div>
              </div>

              {/* Motion-sensitivity control for the sponsored video (only
                  exists while a real video is live; sits in the top gutter). */}
              {showVideo ? (
                <button
                  type="button"
                  onClick={toggleVideo}
                  aria-label={pausedSlot === slotId ? 'Play sponsored video' : 'Pause sponsored video'}
                  className="pointer-events-auto absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/85 backdrop-blur-md transition-colors hover:bg-black/65 hover:text-white"
                >
                  {pausedSlot === slotId ? <Play className="h-4 w-4" aria-hidden="true" /> : <Pause className="h-4 w-4" aria-hidden="true" />}
                </button>
              ) : null}

              {/* Progress hairline: 2px gold, window progress on server time. */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden" aria-hidden="true">
                <motion.div
                  className="h-full w-full origin-left bg-accent"
                  initial={{ scaleX: progress ? progress.initial : 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: progress ? progress.duration : 0.3, ease: 'linear' }}
                />
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </>
  )
}

export default HeroSpotlight
