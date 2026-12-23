'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { motion, MotionConfig, useReducedMotion, type Variants } from 'framer-motion'
import { Button } from '@/frontend/components/ui/button'
import { Volume2, VolumeX } from 'lucide-react'
import { localSet } from '@/frontend/lib/safe-storage'

/**
 * Cinematic CARMAZE intro — a fully engineered ~6.8s brand sequence (no video
 * asset). Everything is composed from preloaded brand stills + CSS
 * transforms/opacity + framer-motion, so it never janks:
 *
 *   0.00s  dark cinematic frame: near-black studio, vignette, faint film grain
 *   1.10s  automotive ambience: rising gold embers, headlight sweep band,
 *          a thin horizon glow line drawing out (cmz-ember / cmz-headlight)
 *   2.30s  brand reveal: emblem scales in behind a bloom, one-shot gold shine
 *          sweeps across it (cmz-logo-shine), letter-spaced CARMAZE wordmark
 *   3.70s  premium vehicle scene: crossfade to intro-scene-1 with a slow
 *          Ken Burns push (scale 1.06 → 1.12, slight counter-translate)
 *   5.00s  subtle second crossfade to the night-road scene (intro-scene-2)
 *   5.20s  tagline "FIND. CONNECT. DRIVE." — staggered word reveal, gold dots
 *   6.50s  auto-finish → 650ms cinematic fade hands off to the homepage
 *
 * Gating: on finish the epoch-ms timestamp is stored under
 * `carmaze_intro_seen_at` (localStorage, via safe-storage). page.tsx only
 * auto-shows the intro when that key is absent AND the visitor landed on the
 * bare homepage AND the connection/motion profile allows it. Replay pathway:
 * dispatch `carmaze:replay-intro` (see command palette + footer).
 *
 * Accessibility: dialog semantics, Skip button focused on mount (Esc skips),
 * focus restored on unmount, body scroll locked, sound is user-gesture gated
 * and OFF by default, progress hairline is decorative. Reduced-motion users
 * get a calm static brand card (and the page gate usually skips it entirely).
 */

/** localStorage key holding the epoch-ms timestamp of the last full watch. */
export const INTRO_SEEN_KEY = 'carmaze_intro_seen_at'
/** Custom event: page.tsx clears the flag and remounts the intro. */
export const REPLAY_INTRO_EVENT = 'carmaze:replay-intro'

/* ── Sequence timeline (ms) ─────────────────────────────────────────── */
const T_AMBIENCE = 1100
const T_LOGO = 2300
const T_SCENE = 3700
const T_SCENE_TWO = 5000
const T_TAGLINE = 5200
const T_FINISH = 6500
const FADE_MS = 650
/** Replay for reduced-motion users: calm static card, short and quiet. */
const T_FINISH_REDUCED = 2400

const EASE_OUT: [number, number, number, number] = [0.22, 0.61, 0.36, 1]

/* Faint film grain: inline SVG turbulence (CSS-only, no extra asset). */
const GRAIN_URI =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23g)' opacity='0.42'/%3E%3C/svg%3E\")"

/* Brand-safe gradient scenes when images are withheld (data-saver / 2g). */
const SCENE_FALLBACK_1 =
  'radial-gradient(ellipse at 50% 74%, #1d2a22 0%, #10140f 55%, #0a0c0a 100%)'
const SCENE_FALLBACK_2 =
  'radial-gradient(ellipse at 50% 34%, #16211a 0%, #0b0d0a 62%, #0a0c0a 100%)'

/* Gold ambience pattern is deterministic so embers never reshuffle on re-render. */
const EMBER_COUNT = 14

/* ── Synthesised low engine rumble: no audio asset required ─────────── */
function useEngineRumble() {
  const ctxRef = useRef<AudioContext | null>(null)
  const nodesRef = useRef<{ osc: OscillatorNode; sub: OscillatorNode; gain: GainNode } | null>(null)
  const [on, setOn] = useState(false)

  const stop = useCallback(() => {
    const { osc, sub, gain } = nodesRef.current ?? {}
    if (gain && ctxRef.current) {
      const t = ctxRef.current.currentTime
      gain.gain.cancelScheduledValues(t)
      gain.gain.setValueAtTime(gain.gain.value, t)
      gain.gain.linearRampToValueAtTime(0, t + 0.5)
      window.setTimeout(() => {
        try { osc?.stop(); sub?.stop() } catch { /* already stopped */ }
      }, 600)
    }
    nodesRef.current = null
    setOn(false)
  }, [])

  const start = useCallback(() => {
    if (nodesRef.current) return
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      const ctx = ctxRef.current ?? new Ctx()
      ctxRef.current = ctx
      void ctx.resume()

      const gain = ctx.createGain()
      gain.gain.value = 0
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = 180
      filter.Q.value = 0.8

      // Layered detuned saws ≈ idling V8; sub sine adds the chest feel
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = 52
      const sub = ctx.createOscillator()
      sub.type = 'sine'
      sub.frequency.value = 27

      // slow wobble on the main osc for a mechanical, non-static tone
      const lfo = ctx.createOscillator()
      lfo.frequency.value = 8.5
      const lfoGain = ctx.createGain()
      lfoGain.gain.value = 3.5
      lfo.connect(lfoGain)
      lfoGain.connect(osc.frequency)
      lfo.start()

      osc.connect(filter)
      sub.connect(filter)
      filter.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      sub.start()

      const t = ctx.currentTime
      gain.gain.linearRampToValueAtTime(0.055, t + 1.2) // subtle
      nodesRef.current = { osc, sub, gain }
      setOn(true)
    } catch {
      /* audio unavailable: silent intro is fine */
    }
  }, [])

  useEffect(() => () => {
    try {
      nodesRef.current?.osc.stop()
      nodesRef.current?.sub.stop()
      void ctxRef.current?.close()
    } catch { /* noop */ }
  }, [])

  return { on, start, stop }
}

/* ── Letter/word reveal variants (transform + opacity only) ─────────── */
const wordmarkStagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.35 } },
}
const wordmarkRise: Variants = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_OUT } },
}
const taglineStagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.16, delayChildren: 0.1 } },
}
const taglineRise: Variants = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_OUT } },
}

export function Intro({ onDone }: { onDone: () => void }) {
  const reduced = useReducedMotion()
  const [leaving, setLeaving] = useState(false)
  const [stage, setStage] = useState(0) // 0 dark → 1 ambience → 2 logo → 3 scene → 4 tagline
  const [sceneTwo, setSceneTwo] = useState(false)
  const [scenesReady, setScenesReady] = useState(false)
  const { on: soundOn, start: soundStart, stop: soundStop } = useEngineRumble()
  const finished = useRef(false)
  const stageTimers = useRef<number[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const skipRef = useRef<HTMLButtonElement>(null)

  const clearStageTimers = useCallback(() => {
    stageTimers.current.forEach((id) => window.clearTimeout(id))
    stageTimers.current = []
  }, [])

  const finish = useCallback(() => {
    if (finished.current) return
    finished.current = true
    clearStageTimers()
    try {
      soundStop()
    } catch { /* audio teardown must never block dismissal */ }
    try {
      localSet(INTRO_SEEN_KEY, String(Date.now()))
    } catch { /* blocked storage: intro will simply replay next visit */ }
    setLeaving(true)
    window.setTimeout(onDone, FADE_MS)
  }, [onDone, soundStop, clearStageTimers])

  // Ref-stable finish so the auto-advance timers are scheduled exactly once,
  // regardless of re-renders (stage changes, sound toggle, …).
  const finishRef = useRef(finish)
  useEffect(() => {
    finishRef.current = finish
  }, [finish])

  // ── Sequence clock: the auto-finish ALWAYS fires, so no one gets trapped ──
  useEffect(() => {
    const ids = reduced
      ? [
          window.setTimeout(() => setStage(4), 50),
          window.setTimeout(() => finishRef.current(), T_FINISH_REDUCED),
        ]
      : [
          window.setTimeout(() => setStage(1), T_AMBIENCE),
          window.setTimeout(() => setStage(2), T_LOGO),
          window.setTimeout(() => setStage(3), T_SCENE),
          window.setTimeout(() => setSceneTwo(true), T_SCENE_TWO),
          window.setTimeout(() => setStage(4), T_TAGLINE),
          window.setTimeout(() => finishRef.current(), T_FINISH),
        ]
    stageTimers.current = ids
    return () => ids.forEach((id) => window.clearTimeout(id))
  }, [reduced])

  // ── Preload the two scene images BEFORE the scene stage begins ──
  useEffect(() => {
    if (reduced) return
    let cancelled = false
    // Data-saver / 2g visitors: never queue the stills, use gradient scenes.
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }).connection
    if (conn?.saveData || /^(slow-)?2g$/.test(conn?.effectiveType ?? '')) return
    const srcs = ['/images/intro-scene-1.png', '/images/intro-scene-2.png']
    let loaded = 0
    const bump = () => {
      if (!cancelled && ++loaded === srcs.length) setScenesReady(true)
    }
    const raf = requestAnimationFrame(() => {
      // One frame later, so the first paint of the app shell is never delayed.
      srcs.forEach((src) => {
        const img = new Image()
        img.onload = bump
        img.onerror = bump
        img.src = src
      })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
    }
  }, [reduced])

  // ── Focus + scroll management: focus Skip on mount, restore on unmount ──
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    skipRef.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      try { previouslyFocused?.focus?.() } catch { /* element may be gone */ }
    }
  }, [])

  // ── Escape skips; Tab is trapped inside the dialog ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        finishRef.current()
        return
      }
      if (e.key === 'Tab') {
        const root = rootRef.current
        if (!root) return
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])')
        ).filter((el) => !el.hasAttribute('disabled'))
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const current = document.activeElement
        const inside = current instanceof Node && root.contains(current)
        if (!inside || (!e.shiftKey && current === last)) {
          e.preventDefault()
          first.focus()
        } else if (e.shiftKey && current === first) {
          e.preventDefault()
          last.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        ref={rootRef}
        className="fixed inset-0 z-[100] overflow-hidden bg-[#0A0C0A]"
        initial={{ opacity: 1 }}
        animate={leaving ? { opacity: 0, scale: 1.03 } : { opacity: 1, scale: 1 }}
        transition={{ duration: FADE_MS / 1000, ease: EASE_OUT }}
        role="dialog"
        aria-modal="true"
        aria-label="CARMAZE introduction"
      >
      {/* ── Scene stage 3+: preloaded brand stills, Ken Burns push ── */}
      {!reduced && (
        <div className="absolute inset-0" aria-hidden="true">
          <motion.div
            className="absolute inset-0"
            initial={{ opacity: 0 }}
            animate={{ opacity: stage >= 3 ? 1 : 0 }}
            transition={{ duration: 1.15, ease: 'easeInOut' }}
          >
            <motion.div
              className="h-full w-full will-change-transform"
              initial={{ scale: 1.06, x: '0.6%', y: '1%' }}
              animate={stage >= 3 ? { scale: 1.12, x: '-0.6%', y: '-1%' } : { scale: 1.06, x: '0.6%', y: '1%' }}
              transition={{ duration: 3.2, ease: [0.25, 0.6, 0.35, 1] }}
              style={scenesReady ? undefined : { background: SCENE_FALLBACK_1 }}
            >
              {scenesReady && (
                <img
                  src="/images/intro-scene-1.png"
                  alt=""
                  draggable={false}
                  className="h-full w-full select-none object-cover"
                />
              )}
            </motion.div>
          </motion.div>
          {/* subtle second crossfade to the night road near the end */}
          <motion.div
            className="absolute inset-0"
            initial={{ opacity: 0 }}
            animate={{ opacity: sceneTwo ? 1 : 0 }}
            transition={{ duration: 1.3, ease: 'easeInOut' }}
          >
            <motion.div
              className="h-full w-full will-change-transform"
              initial={{ scale: 1.03 }}
              animate={sceneTwo ? { scale: 1.08 } : { scale: 1.03 }}
              transition={{ duration: 2.2, ease: [0.25, 0.6, 0.35, 1] }}
              style={scenesReady ? undefined : { background: SCENE_FALLBACK_2 }}
            >
              {scenesReady && (
                <img
                  src="/images/intro-scene-2.png"
                  alt=""
                  draggable={false}
                  className="h-full w-full select-none object-cover"
                />
              )}
            </motion.div>
          </motion.div>
        </div>
      )}

      {/* ── Automotive ambience: embers + headlight sweep + horizon glow ── */}
      <motion.div
        className="absolute inset-0"
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: stage >= 1 && !reduced ? 1 : 0 }}
        transition={{ duration: 0.9, ease: 'easeOut' }}
      >
        {/* faint emerald warmth behind the horizon */}
        <div
          className="absolute inset-0"
          style={{ background: 'radial-gradient(ellipse at 50% 62%, rgba(49, 94, 75, 0.22) 0%, transparent 55%)' }}
        />
        {/* thin horizon glow line drawing out */}
        <div className="absolute inset-x-0 top-[62%]">
          <motion.span
            className="absolute -top-3 left-1/2 h-10 w-[70vw] -translate-x-1/2 rounded-full bg-[#D9B878]/12 blur-2xl"
            initial={{ scaleX: 0.3, opacity: 0 }}
            animate={stage >= 1 ? { scaleX: 1, opacity: 1 } : { scaleX: 0.3, opacity: 0 }}
            transition={{ duration: 1.6, ease: EASE_OUT }}
          />
          <motion.span
            className="block h-px w-full bg-gradient-to-r from-transparent via-[#D9B878]/75 to-transparent"
            initial={{ scaleX: 0 }}
            animate={stage >= 1 ? { scaleX: 1 } : { scaleX: 0 }}
            transition={{ duration: 1.4, ease: EASE_OUT }}
            style={{ transformOrigin: '50% 50%' }}
          />
        </div>
        {/* soft headlight-sweep light band */}
        <div className="absolute inset-0 overflow-hidden">
          <div className="cmz-headlight absolute -top-1/4 left-0 h-[150%] w-40 bg-gradient-to-r from-transparent via-[#D9B878]/12 to-transparent blur-md" />
        </div>
        {/* rising gold embers (engine warmth) */}
        {Array.from({ length: EMBER_COUNT }).map((_, i) => (
          <span
            key={i}
            className="cmz-ember absolute h-1 w-1 rounded-full bg-[#D9B878]/70 blur-[1px]"
            style={{
              left: `${(i * 37 + 8) % 100}%`,
              bottom: '-2vh',
              animationDelay: `${(i * 0.65) % 5}s`,
              animationDuration: `${4.4 + (i % 4) * 0.7}s`,
            }}
          />
        ))}
      </motion.div>

      {/* ── Cinematic vignette + film grain (whole duration) ── */}
      <div
        className="absolute inset-0"
        aria-hidden="true"
        style={{ background: 'radial-gradient(ellipse at 50% 46%, transparent 42%, rgba(0, 0, 0, 0.6) 100%)' }}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/70" aria-hidden="true" />
      <div
        className="absolute inset-0 opacity-[0.055] mix-blend-overlay"
        aria-hidden="true"
        style={{ backgroundImage: GRAIN_URI }}
      />

      {/* ── Brand reveal: emblem + letter-spaced wordmark ── */}
      <motion.div
        className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: (stage >= 2 && stage < 3) || reduced ? 1 : 0 }}
        transition={{ duration: stage >= 3 ? 0.7 : 0.9, ease: EASE_OUT }}
      >
        <motion.div
          className="relative"
          initial={reduced ? false : { opacity: 0, scale: 0.86, y: 12 }}
          animate={stage >= 2 ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.86, y: 12 }}
          transition={{ delay: 0.1, duration: 0.9, ease: EASE_OUT }}
        >
          {/* warm bloom + pulsing halo behind the emblem */}
          <motion.span
            className="absolute -inset-10 rounded-full bg-[#D9B878]/20 blur-3xl"
            initial={{ opacity: 0 }}
            animate={stage >= 2 ? { opacity: [0, 1, 0.45] } : { opacity: 0 }}
            transition={{ delay: 0.35, duration: 1.4, ease: 'easeOut' }}
          />
          <span className="cmz-glow-pulse absolute -inset-3 rounded-full" />
          {/* one-shot gold shine, clipped to the circular emblem */}
          <span className="absolute inset-0 overflow-hidden rounded-full">
            {stage >= 2 && !reduced && (
              <span
                className="cmz-logo-shine absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/30 to-transparent"
                style={{ animationDelay: '0.3s', animationDuration: '1.1s' }}
              />
            )}
          </span>
          {/* The official asset: wordmark and tagline live inside it. */}
          <img
            src="/brand/carmaze-logo-512.png"
            alt="CARMAZE: Find. Connect. Drive."
            width={512}
            height={512}
            className="relative h-36 w-36 select-none object-contain drop-shadow-[0_18px_50px_rgba(0,0,0,0.7)] sm:h-52 sm:w-52"
            draggable={false}
          />
        </motion.div>

        {/* elegant letter-spaced wordmark in the official typeface */}
        <motion.div
          className="mt-7 flex items-center justify-center"
          variants={wordmarkStagger}
          initial={reduced ? false : 'hidden'}
          animate={stage >= 2 ? 'show' : 'hidden'}
        >
          {'CARMAZE'.split('').map((ch, i) => (
            <motion.span
              key={i}
              variants={wordmarkRise}
              className="inline-block px-[0.2em] text-lg font-medium tracking-[0.1em] text-[#F3F1EA] sm:text-2xl"
            >
              {ch}
            </motion.span>
          ))}
        </motion.div>
        <motion.span
          className="mt-4 h-px w-16 bg-gradient-to-r from-transparent via-[#D9B878]/70 to-transparent"
          initial={{ scaleX: 0, opacity: 0 }}
          animate={stage >= 2 ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
          transition={{ delay: 0.75, duration: 0.6, ease: EASE_OUT }}
        />
      </motion.div>

      {/* ── Legibility scrim under the tagline ── */}
      <motion.div
        className="absolute inset-x-0 bottom-0 h-[42vh] bg-gradient-to-t from-black/75 via-black/30 to-transparent"
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: stage >= 4 ? 1 : 0 }}
        transition={{ duration: 0.8, ease: 'easeOut' }}
      />

      {/* ── Tagline: staggered word reveal, gold dots ── */}
      <div className="absolute inset-0 flex items-end justify-center pb-[14vh] sm:pb-[16vh]" aria-hidden="true">
        <motion.div
          className="flex flex-col items-center gap-4"
          initial={reduced ? false : 'hidden'}
          animate={stage >= 4 ? 'show' : 'hidden'}
        >
          <motion.span
            variants={taglineRise}
            className="h-px w-10 bg-gradient-to-r from-transparent via-[#D9B878] to-transparent"
          />
          <motion.div variants={taglineStagger} className="flex items-baseline justify-center gap-x-[0.9em] text-sm font-semibold uppercase tracking-[0.14em] text-[#F3F1EA] sm:text-lg">
            {['FIND', 'CONNECT', 'DRIVE'].map((word) => (
              <motion.span key={word} variants={taglineRise} className="inline-block">
                {word}
                <span className="text-[#D9B878]">.</span>
              </motion.span>
            ))}
          </motion.div>
        </motion.div>
      </div>

      {/* ── Controls ── */}
      <div className="absolute right-4 top-4 z-10 sm:right-6 sm:top-6">
        <Button
          ref={skipRef}
          onClick={finish}
          variant="outline"
          className="h-11 border-white/25 bg-black/40 text-white hover:bg-black/60 hover:text-white"
          aria-label="Skip introduction"
        >
          Skip Intro
        </Button>
      </div>

      <div className="absolute bottom-6 right-4 z-10 sm:right-6">
        <button
          onClick={() => (soundOn ? soundStop() : soundStart())}
          className="flex h-11 items-center gap-2 rounded-full border border-white/20 bg-black/45 px-4 text-xs font-medium text-white/80 backdrop-blur-sm transition-colors hover:bg-black/65 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={soundOn ? 'Mute engine sound' : 'Enable engine sound'}
          aria-pressed={soundOn}
        >
          {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          {soundOn ? 'Sound on' : 'Sound'}
          {soundOn && (
            <span className="cmz-eq flex h-3 items-end gap-[2px]" aria-hidden="true">
              <span className="h-full w-[2px] origin-bottom bg-[#D9B878]" />
              <span className="h-full w-[2px] origin-bottom bg-[#D9B878]" />
              <span className="h-full w-[2px] origin-bottom bg-[#D9B878]" />
              <span className="h-full w-[2px] origin-bottom bg-[#D9B878]" />
            </span>
          )}
        </button>
      </div>

      {/* progress hairline (decorative; duration matches the auto-finish) */}
      <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/10" aria-hidden="true">
        <div
          className="cmz-progress h-full bg-gradient-to-r from-[#D9B878]/60 via-[#D9B878] to-[#D9B878]/60"
          style={{ animationDuration: reduced ? `${T_FINISH_REDUCED / 1000}s` : `${T_FINISH / 1000}s` }}
        />
      </div>
      </motion.div>
    </MotionConfig>
  )
}
