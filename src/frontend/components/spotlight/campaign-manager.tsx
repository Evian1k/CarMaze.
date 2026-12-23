'use client'

/* CARMAZE SPOTLIGHT — advertiser-side campaign manager.
 *
 * Rendered inside DealerOS / GarageOS / SupplierOS for org OWNER/MANAGER
 * users. Talks only to the frozen Spotlight contract:
 *   GET   /api/spotlight/campaigns?orgId=   (list + eligibility + packages)
 *   GET   /api/spotlight/packages
 *   POST  /api/spotlight/campaigns          (create DRAFT)
 *   GET   /api/spotlight/campaigns/[id]     (slots + open invoice)
 *   PATCH /api/spotlight/campaigns/[id]     (update/submit/pause/resume/cancel)
 *   POST  /api/spotlight/campaigns/[id]/purchase  (choose package → invoice)
 * and pays through the EXISTING M-Pesa endpoint
 *   POST /api/billing/mpesa/stkpush { invoiceId, phone }
 * exactly like the billing PromotionsSection (same validation, same honest
 * 501 MPESA_NOT_CONFIGURED handling). Payments are never simulated: after an
 * STK push we show "check your phone" and simply re-read what the server
 * reports.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from 'framer-motion'
import { toast } from 'sonner'
import {
  BadgeCheck, CalendarClock, ChevronDown, ChevronUp, CircleAlert, Eye,
  Image as ImageIcon, Loader2, Megaphone, MousePointerClick, Pause, Pencil,
  Play, Plus, RefreshCw, Send, ShieldCheck, Store, Trash2, Upload, Wallet, Wrench,
} from 'lucide-react'
import { Button } from '@/frontend/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/frontend/components/ui/card'
import { Badge } from '@/frontend/components/ui/badge'
import { Input } from '@/frontend/components/ui/input'
import { Textarea } from '@/frontend/components/ui/textarea'
import { Label } from '@/frontend/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/frontend/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/frontend/components/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/frontend/components/ui/alert-dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/frontend/components/ui/table'
import { Progress } from '@/frontend/components/ui/progress'
import { Separator } from '@/frontend/components/ui/separator'
import { Alert, AlertDescription } from '@/frontend/components/ui/alert'
import { Skeleton } from '@/frontend/components/ui/skeleton'
import { Reveal } from '@/frontend/components/motion/reveal'
import { apiGet, apiSend, apiUpload } from '@/frontend/lib/client'
import { money, dateLabel, timeAgo } from '@/shared/format'
import { cn } from '@/frontend/lib/utils'

// ───────────────────────────── Types (Spotlight contract) ─────────────────────────────

type OrgType = 'DEALER' | 'GARAGE' | 'SUPPLIER'

type SpotlightPackage = {
  code: string
  name: string
  slots: number
  priceMinor: number
  currency: string
  description: string | null
  active: boolean
  sortRank: number
}

type SpotCampaign = {
  id: string
  refCode: string
  title: string
  message: string
  ctaLabel: string
  destinationUrl: string
  mediaKind: 'VIDEO' | 'IMAGE'
  mediaUrl: string
  posterUrl: string | null
  durationMs: number | null
  status: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'PAUSED' | 'CANCELLED' | 'ENDED'
  statusReason: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  submittedAt: string | null
  priority: number
  packageCode: string | null
  slotsTotal: number
  slotsUsed: number
  slotsRemaining: number
  paymentStatus: 'UNPAID' | 'PENDING' | 'PAID'
  compGranted: boolean
  scheduledStartsAt: string | null
  lastShownAt: string | null
  impressions: number
  clicks: number
  ctr: number | null
  createdAt: string
  updatedAt: string
}

type Eligibility = {
  eligible: boolean
  reason?: string
  message?: string
  orgId?: string
  orgName?: string
  orgType?: string
  verified?: boolean
  orgStatus?: string
}

type CampaignsPayload = {
  campaigns: SpotCampaign[]
  eligibility: Eligibility
  packages: SpotlightPackage[]
  current: { slotId: string; startsAt: string; endsAt: string; refCode: string } | null
  openInvoices?: { id: string; refCode: string; amountMinor: number; currency: string; issuedAt: string }[]
}

type CampaignSlot = { id: string; startsAt: string; endsAt: string; status: 'ACTIVE' | 'COMPLETED' | 'SKIPPED' }

type CampaignDetail = {
  campaign: SpotCampaign
  slots: CampaignSlot[]
  openInvoice: { id: string; refCode: string; amountMinor: number; currency: string; status: string } | null
}

type UploadResult = {
  url: string
  name: string
  size: number
  kind: 'VIDEO' | 'IMAGE'
  scanStatus: string
  viewable: boolean
  durationMs?: number
}

type VehicleRow = {
  id: string
  refCode: string
  make: string
  model: string
  year: number
  status: string
}

type ValidationIssue = { path: string; message: string }

type PayTarget = {
  campaignRef: string
  invoiceId: string
  invoiceRef: string
  /** Known only when we just created the invoice; the INVOICE_EXISTS 409 body
   *  carries no amount, so it stays null there — never display a guessed one. */
  amountMinor: number | null
  currency: string | null
}

const SLOT_MINUTES_DEFAULT = 30

// ───────────────────────────── Honest badge maps ─────────────────────────────

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  DRAFT: { label: 'Draft', className: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  PENDING_REVIEW: { label: 'Under review', className: 'bg-gold/25 text-gold-ink dark:text-gold-foreground' },
  APPROVED: { label: 'Approved', className: 'bg-primary text-primary-foreground' },
  REJECTED: { label: 'Rejected', className: 'bg-destructive/15 text-destructive' },
  PAUSED: { label: 'Paused', className: 'border-dashed text-muted-foreground' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground' },
  ENDED: { label: 'Ended', className: 'bg-muted text-muted-foreground' },
}

/** Payment labels are HONEST by rule: UNPAID/PENDING is never shown as paid,
 *  complimentary slots are always labelled "Admin grant", never "paid". */
function paymentBadges(c: SpotCampaign): { label: string; className: string }[] {
  const out: { label: string; className: string }[] = []
  if (c.compGranted) out.push({ label: 'Admin grant', className: 'border-dashed text-muted-foreground' })
  if (c.paymentStatus === 'PAID') out.push({ label: 'Paid', className: 'bg-primary/15 text-primary' })
  if (c.paymentStatus === 'UNPAID' || c.paymentStatus === 'PENDING') {
    out.push({ label: 'Awaiting payment', className: 'bg-gold/25 text-gold-ink dark:text-gold-foreground' })
  }
  return out
}

const SLOT_STATUS_BADGE: Record<string, { label: string; className: string }> = {
  ACTIVE: { label: 'Active', className: 'bg-primary text-primary-foreground' },
  COMPLETED: { label: 'Completed', className: 'bg-muted text-muted-foreground' },
  SKIPPED: { label: 'Skipped', className: 'bg-muted text-muted-foreground' },
}

function fmtWindow(iso: string): string {
  return new Date(iso).toLocaleString('en-KE', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

/** Human title for a destination URL from the contract vocabulary. */
function destinationLabel(url: string): string {
  if (url.startsWith('#/vehicle-detail/')) return 'Vehicle detail page'
  if (url.startsWith('#/showrooms/')) return 'Showroom storefront'
  if (url.startsWith('#/garages/')) return 'Garage storefront'
  if (url.startsWith('#/supply?org=')) return 'Supply catalogue'
  if (url.startsWith('#/cars?org=')) return 'Dealership listings'
  return url
}

function isClientApiError(e: unknown): e is { status: number; code?: string; message: string; data?: Record<string, unknown> } {
  return Boolean(e && typeof e === 'object' && 'message' in (e as Record<string, unknown>) && 'status' in (e as Record<string, unknown>))
}

function validationIssues(e: unknown): ValidationIssue[] {
  if (!isClientApiError(e)) return []
  const raw = e.data?.issues
  if (!Array.isArray(raw)) return []
  return raw
    .filter((i): i is { path?: unknown; message?: unknown } => Boolean(i) && typeof i === 'object')
    .map((i) => ({ path: String(i.path ?? ''), message: String(i.message ?? '') }))
    .filter((i) => i.message)
}

// ───────────────────────────── Live preview (local, no fetch) ─────────────────────────────

/** 16:9 mini frame rendering exactly like the homepage hero ad: media layer +
 *  scrim + "Sponsored" pill + title + message + CTA. Reduced-motion users get
 *  the poster image instead of playing video (same rule as the real hero). */
function SpotlightPreview({
  mediaKind, mediaUrl, posterUrl, title, message, ctaLabel,
}: {
  mediaKind: 'VIDEO' | 'IMAGE'
  mediaUrl: string
  posterUrl: string | null
  title: string
  message: string
  ctaLabel: string
}) {
  const reduce = useReducedMotion()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const playVideo = mediaKind === 'VIDEO' && Boolean(mediaUrl) && !reduce

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    if (playVideo) {
      video.play().catch(() => undefined)
    } else {
      video.pause()
    }
  }, [playVideo, mediaUrl])

  const shownImage = mediaKind === 'IMAGE' ? mediaUrl : (posterUrl ?? null)

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl border bg-brand-deep" aria-label="Campaign preview as it will appear on the homepage">
      {/* Media layer (absolute, no layout shift — mirrors the real hero) */}
      {playVideo ? (
        <video
          ref={videoRef}
          src={mediaUrl}
          poster={posterUrl ?? undefined}
          className="absolute inset-0 h-full w-full object-cover"
          muted
          loop
          playsInline
          preload="metadata"
          aria-label="Campaign video preview"
        />
      ) : shownImage ? (
        <img src={shownImage} alt="Campaign artwork preview" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-white/70">
          <ImageIcon className="h-8 w-8" aria-hidden="true" />
        </div>
      )}

      {/* Scrim + copy */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-black/10" />
      <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 p-3 sm:p-4">
        <span className="inline-flex w-fit items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/90">
          <Megaphone className="h-3 w-3" aria-hidden="true" /> Sponsored
        </span>
        <p className="max-w-[36ch] truncate text-sm font-semibold text-white sm:text-base">{title || 'Your campaign title'}</p>
        <p className="max-w-[52ch] truncate text-xs text-white/85">{message || 'Short advertising message shown under the title.'}</p>
        <span className="mt-0.5 inline-flex w-fit items-center rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground">
          {ctaLabel || 'CTA label'}
        </span>
      </div>
    </div>
  )
}

// ───────────────────────────── Scheduled windows expander ─────────────────────────────

function SlotsExpander({ campaignId, refCode }: { campaignId: string; refCode: string }) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<CampaignDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const d = await apiGet<CampaignDetail>(`/api/spotlight/campaigns/${campaignId}`)
      setDetail(d)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the schedule.')
    } finally {
      setLoading(false)
    }
  }

  function toggle() {
    const next = !open
    setOpen(next)
    if (next && !detail && !loading) void load()
  }

  return (
    <div className="mt-3">
      <Button
        variant="ghost"
        size="sm"
        className="h-8 gap-1.5 text-xs text-muted-foreground"
        aria-expanded={open}
        aria-controls={`slots-${campaignId}`}
        onClick={toggle}
      >
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        Scheduled windows
      </Button>

      {open && (
        <div id={`slots-${campaignId}`} className="mt-2 rounded-lg border bg-muted/30 p-3">
          {loading && (
            <div className="space-y-2" aria-busy="true">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
          {error && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-destructive">{error}</p>
              <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" /> Retry</Button>
            </div>
          )}
          {!loading && !error && detail && (
            <div className="space-y-3">
              {detail.openInvoice && (
                <Alert className="border-gold/50">
                  <Wallet className="h-4 w-4" />
                  <AlertDescription className="text-xs">
                    Open invoice <span className="font-mono font-semibold">{detail.openInvoice.refCode}</span> for{' '}
                    <span className="font-semibold">{money(detail.openInvoice.amountMinor, detail.openInvoice.currency)}</span> — pay it via
                    &ldquo;Buy more windows&rdquo; (or &ldquo;Buy windows&rdquo; flow) to activate the remaining rotation windows.
                  </AlertDescription>
                </Alert>
              )}
              {detail.slots.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No rotation windows scheduled yet. Windows are granted server-side once payment is confirmed (or an admin grant is made);
                  each window is a {SLOT_MINUTES_DEFAULT}-minute homepage hero rotation slot.
                </p>
              ) : (
                <div className="overflow-x-auto scrollbar-thin">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="h-8 text-xs">Window starts</TableHead>
                        <TableHead className="h-8 text-xs">Window ends</TableHead>
                        <TableHead className="h-8 text-xs">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detail.slots.map((s) => {
                        const b = SLOT_STATUS_BADGE[s.status] ?? { label: s.status, className: 'bg-muted text-muted-foreground' }
                        return (
                          <TableRow key={s.id}>
                            <TableCell className="py-1.5 text-xs">{fmtWindow(s.startsAt)}</TableCell>
                            <TableCell className="py-1.5 text-xs text-muted-foreground">{fmtWindow(s.endsAt)}</TableCell>
                            <TableCell className="py-1.5">
                              <Badge variant="secondary" className={cn('border-transparent text-[11px]', b.className)}>{b.label}</Badge>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                Latest first · campaign <span className="font-mono">{refCode}</span> · windows are scheduled server-side, so every visitor
                sees the same campaign during the same window.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ───────────────────────────── Campaign form dialog ─────────────────────────────

type FormState = {
  title: string
  message: string
  ctaLabel: string
  destinationUrl: string
  mediaKind: 'VIDEO' | 'IMAGE'
  mediaUrl: string
  posterUrl: string
  durationMs: number | null
  mediaViewable: boolean
  mediaScanStatus: string | null
  mediaName: string | null
  posterName: string | null
}

const EMPTY_FORM: FormState = {
  title: '',
  message: '',
  ctaLabel: 'Learn more',
  destinationUrl: '',
  mediaKind: 'IMAGE',
  mediaUrl: '',
  posterUrl: '',
  durationMs: null,
  mediaViewable: true,
  mediaScanStatus: null,
  mediaName: null,
  posterName: null,
}

function formFromCampaign(c: SpotCampaign): FormState {
  return {
    title: c.title,
    message: c.message,
    ctaLabel: c.ctaLabel,
    destinationUrl: c.destinationUrl,
    mediaKind: c.mediaKind,
    mediaUrl: c.mediaUrl,
    posterUrl: c.posterUrl ?? '',
    durationMs: c.durationMs ?? null,
    mediaViewable: true,
    mediaScanStatus: null,
    mediaName: null,
    posterName: null,
  }
}

function CampaignFormDialog({
  open,
  orgId,
  orgType,
  editing,
  onClose,
  onSaved,
}: {
  open: boolean
  orgId: string
  orgType: OrgType
  editing: SpotCampaign | null
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [fieldHints, setFieldHints] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [uploadingMedia, setUploadingMedia] = useState(false)
  const [uploadingPoster, setUploadingPoster] = useState(false)
  const [vehicles, setVehicles] = useState<VehicleRow[] | null>(null)
  const [vehiclesLoading, setVehiclesLoading] = useState(false)
  const mediaInputRef = useRef<HTMLInputElement | null>(null)
  const posterInputRef = useRef<HTMLInputElement | null>(null)

  const set = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }))
  }, [])

  // Reset the form each time the dialog opens for a different target.
  useEffect(() => {
    if (!open) return
    setForm(editing ? formFromCampaign(editing) : EMPTY_FORM)
    setFieldHints({})
    setVehicles(null)
  }, [open, editing])

  // Destination presets per org type (contract vocabulary, validated server-side).
  const presets = useMemo(() => {
    if (!orgId) return []
    const out: { url: string; label: string; icon: typeof Store }[] = []
    if (orgType === 'DEALER') {
      out.push({ url: `#/showrooms/${orgId}`, label: 'Showroom storefront', icon: Store })
      out.push({ url: `#/cars?org=${orgId}`, label: 'All my listings', icon: Megaphone })
    }
    if (orgType === 'GARAGE') {
      out.push({ url: `#/garages/${orgId}`, label: 'Garage storefront', icon: Wrench })
    }
    if (orgType === 'SUPPLIER') {
      out.push({ url: `#/supply?org=${orgId}`, label: 'Parts catalogue', icon: Store })
    }
    return out
  }, [orgId, orgType])

  // Published vehicles for the "own vehicle" destination (DEALER only).
  // Same feed the DealerOS inventory tab uses: GET /api/vehicles?mine=1&orgId=
  // → { vehicles: [{ id, refCode, make, model, year, status, … }] } (verified
  // against src/app/api/vehicles/route.ts — mine=1 returns any status, so we
  // filter to PUBLISHED client-side).
  useEffect(() => {
    if (!open || orgType !== 'DEALER' || !orgId || vehicles) return
    let cancelled = false
    setVehiclesLoading(true)
    apiGet<{ vehicles: VehicleRow[] }>(`/api/vehicles?mine=1&orgId=${encodeURIComponent(orgId)}`)
      .then((d) => {
        if (!cancelled) {
          setVehicles((d.vehicles ?? []).filter((v) => v.status === 'PUBLISHED').slice(0, 48))
          setVehiclesLoading(false)
        }
      })
      .catch(() => {
        // Honest: if the vehicle feed is unavailable, only the presets remain.
        if (!cancelled) {
          setVehicles([])
          setVehiclesLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [open, orgType, orgId, vehicles])

  async function uploadFile(file: File, target: 'media' | 'poster') {
    if (target === 'media') setUploadingMedia(true)
    else setUploadingPoster(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('kind', 'spotlight')
      fd.append('purpose', 'spotlight-campaign')
      const res = await apiUpload<UploadResult>('/api/upload', fd)
      if (target === 'media') {
        setForm((f) => ({
          ...f,
          mediaKind: res.kind,
          mediaUrl: res.url,
          durationMs: typeof res.durationMs === 'number' ? res.durationMs : (res.kind === 'IMAGE' ? null : f.durationMs),
          mediaViewable: res.viewable,
          mediaScanStatus: res.scanStatus,
          mediaName: res.name,
          // a fresh image clears any stale poster state
          posterUrl: res.kind === 'IMAGE' ? '' : f.posterUrl,
          posterName: res.kind === 'IMAGE' ? null : f.posterName,
        }))
        toast.success(`${res.kind === 'VIDEO' ? 'Video' : 'Image'} uploaded (${res.name}).`)
      } else {
        setForm((f) => ({ ...f, posterUrl: res.url, posterName: res.name }))
        toast.success(`Poster image uploaded (${res.name}).`)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed. Please try a different file.')
    } finally {
      if (target === 'media') setUploadingMedia(false)
      else setUploadingPoster(false)
    }
  }

  const videoNeedsPoster = form.mediaKind === 'VIDEO' && !form.posterUrl
  const canSubmit =
    Boolean(orgId) &&
    form.title.trim().length >= 6 && form.title.trim().length <= 80 &&
    form.message.trim().length >= 10 && form.message.trim().length <= 180 &&
    form.ctaLabel.trim().length >= 2 && form.ctaLabel.trim().length <= 24 &&
    Boolean(form.destinationUrl) && Boolean(form.mediaUrl) && !videoNeedsPoster

  async function submit() {
    if (!orgId || !canSubmit) return
    setBusy(true)
    setFieldHints({})
    const payload = {
      orgId,
      title: form.title.trim(),
      message: form.message.trim(),
      ctaLabel: form.ctaLabel.trim(),
      destinationUrl: form.destinationUrl.trim(),
      mediaKind: form.mediaKind,
      mediaUrl: form.mediaUrl.trim(),
      posterUrl: form.posterUrl.trim() || null,
      durationMs: form.durationMs ?? null,
    }
    try {
      if (editing) {
        await apiSend<{ campaign: SpotCampaign }>(`/api/spotlight/campaigns/${editing.id}`, 'PATCH', { action: 'update', ...payload })
        toast.success(`Campaign ${editing.refCode} updated.`)
      } else {
        const res = await apiSend<{ campaign: SpotCampaign }>('/api/spotlight/campaigns', 'POST', payload)
        toast.success(`Draft campaign ${res.campaign.refCode} created. Submit it for approval when you are happy with it.`)
      }
      onSaved()
      onClose()
    } catch (e) {
      const issues = validationIssues(e)
      if (issues.length > 0) {
        const map: Record<string, string> = {}
        for (const i of issues) map[i.path] = i.message
        setFieldHints(map)
        toast.error('Please fix the highlighted fields.')
      } else {
        // 400/403/409/429 carry human messages — toast them honestly.
        toast.error(e instanceof Error ? e.message : 'Could not save the campaign.')
      }
    } finally {
      setBusy(false)
    }
  }

  const hintFor = (path: string) => fieldHints[path]
  const counter = (n: number, min: number, max: number) => (
    <span className={cn('text-[11px]', n < min || n > max ? 'text-destructive' : 'text-muted-foreground')}>
      {n}/{max} · min {min}
    </span>
  )

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl scrollbar-thin">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit campaign ${editing.refCode}` : 'New Spotlight campaign'}</DialogTitle>
          <DialogDescription>
            {editing
              ? 'Saving edits to a rejected campaign returns it to draft; submit it again for review afterwards.'
              : 'Creates a DRAFT campaign. Nothing goes live until a CARMAZE admin approves it and its rotation windows are paid for.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {/* ── Copy ── */}
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="sp-title">Title</Label>
              {counter(form.title.trim().length, 6, 80)}
            </div>
            <Input
              id="sp-title"
              value={form.title}
              onChange={(e) => set('title', e.target.value)}
              maxLength={80}
              placeholder="e.g. Certified Toyotas, ready to drive"
              aria-invalid={Boolean(hintFor('title'))}
            />
            {hintFor('title') && <p className="text-xs text-destructive">{hintFor('title')}</p>}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="sp-message">Message</Label>
              {counter(form.message.trim().length, 10, 180)}
            </div>
            <Textarea
              id="sp-message"
              rows={2}
              value={form.message}
              onChange={(e) => set('message', e.target.value)}
              maxLength={180}
              placeholder="Short advertising message shown under the title on the homepage hero."
              aria-invalid={Boolean(hintFor('message'))}
            />
            {hintFor('message') && <p className="text-xs text-destructive">{hintFor('message')}</p>}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="sp-cta">Button label</Label>
              {counter(form.ctaLabel.trim().length, 2, 24)}
            </div>
            <Input
              id="sp-cta"
              value={form.ctaLabel}
              onChange={(e) => set('ctaLabel', e.target.value)}
              maxLength={24}
              placeholder="e.g. Browse stock"
              aria-invalid={Boolean(hintFor('ctaLabel'))}
            />
            {hintFor('ctaLabel') && <p className="text-xs text-destructive">{hintFor('ctaLabel')}</p>}
          </div>

          <Separator />

          {/* ── Destination ── */}
          <div className="grid gap-2">
            <Label>Where the ad sends visitors</Label>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Destination presets">
              {presets.map((p) => {
                const selected = form.destinationUrl === p.url
                const Icon = p.icon
                return (
                  <button
                    key={p.url}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => set('destinationUrl', p.url)}
                    className={cn(
                      'inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors',
                      selected ? 'border-primary ring-1 ring-primary/40' : 'hover:bg-muted/60'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {p.label}
                  </button>
                )
              })}
            </div>

            {orgType === 'DEALER' && (
              <div className="grid gap-1.5">
                <Label htmlFor="sp-vehicle" className="text-xs text-muted-foreground">…or advertise one published vehicle</Label>
                <Select
                  value={form.destinationUrl.startsWith('#/vehicle-detail/') ? form.destinationUrl : ''}
                  onValueChange={(v) => set('destinationUrl', v)}
                  disabled={vehiclesLoading}
                >
                  <SelectTrigger id="sp-vehicle" className="h-11 w-full" aria-label="Choose a published vehicle">
                    <SelectValue placeholder={vehiclesLoading ? 'Loading your published vehicles…' : 'Choose a published vehicle'} />
                  </SelectTrigger>
                  <SelectContent className="max-h-60 scrollbar-thin">
                    {(vehicles ?? []).map((v) => (
                      <SelectItem key={v.id} value={`#/vehicle-detail/${v.id}`}>
                        {v.make} {v.model} {v.year} · <span className="font-mono">{v.refCode}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!vehiclesLoading && vehicles && vehicles.length === 0 && (
                  <p className="text-xs text-muted-foreground">No published listings yet — publish a listing first, or use a preset above.</p>
                )}
              </div>
            )}

            <div className="rounded-md border bg-muted/40 px-3 py-2">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Chosen destination</p>
              <p className="mt-0.5 text-sm font-medium">
                {form.destinationUrl ? destinationLabel(form.destinationUrl) : 'No destination chosen yet'}
              </p>
              {form.destinationUrl && <p className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">{form.destinationUrl}</p>}
              {hintFor('destinationUrl') && <p className="mt-1 text-xs text-destructive">{hintFor('destinationUrl')}</p>}
            </div>
          </div>

          <Separator />

          {/* ── Media ── */}
          <div className="grid gap-3">
            <Label>Creative (hero media)</Label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={mediaInputRef}
                type="file"
                className="sr-only"
                accept="video/mp4,image/png,image/jpeg,image/webp"
                aria-label="Choose campaign media file (MP4 video or image)"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void uploadFile(file, 'media')
                  e.target.value = ''
                }}
              />
              <Button type="button" variant="outline" className="h-11" disabled={uploadingMedia} onClick={() => mediaInputRef.current?.click()}>
                {uploadingMedia ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {form.mediaUrl ? 'Replace media' : 'Upload media'}
              </Button>
              <span className="text-xs text-muted-foreground">MP4 video ≤45s / ≤48MB, or image ≤8MB (jpg, png, webp)</span>
            </div>

            {form.mediaUrl && form.mediaKind === 'VIDEO' && (
              <>
                {form.mediaViewable === false && (
                  <Alert className="border-gold/50">
                    <CircleAlert className="h-4 w-4" />
                    <AlertDescription className="text-xs">
                      Video uploaded — pending malware-scan verification before it can serve. The campaign can be saved now, but it will not
                      appear on the homepage until the scan clears.
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={posterInputRef}
                    type="file"
                    className="sr-only"
                    accept="image/png,image/jpeg,image/webp"
                    aria-label="Choose poster image for the video"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) void uploadFile(file, 'poster')
                      e.target.value = ''
                    }}
                  />
                  <Button type="button" variant="outline" className="h-11" disabled={uploadingPoster} onClick={() => posterInputRef.current?.click()}>
                    {uploadingPoster ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageIcon className="h-4 w-4" />}
                    {form.posterUrl ? 'Replace poster' : 'Upload poster image'}
                  </Button>
                  <span className="text-xs text-muted-foreground">Required for video: shown while loading and to reduced-motion visitors.</span>
                </div>
                {videoNeedsPoster && <p className="text-xs text-destructive">Video campaigns require a poster image.</p>}
              </>
            )}
            {form.mediaUrl && (
              <p className="text-xs text-muted-foreground">
                {form.mediaKind === 'VIDEO' ? 'Video' : 'Image'} attached
                {form.durationMs ? ` · ${Math.round(form.durationMs / 1000)}s` : ''}
                {form.mediaScanStatus ? ` · scan status: ${form.mediaScanStatus}` : ''}
              </p>
            )}
            {hintFor('mediaUrl') && <p className="text-xs text-destructive">{hintFor('mediaUrl')}</p>}
            {hintFor('posterUrl') && <p className="text-xs text-destructive">{hintFor('posterUrl')}</p>}
          </div>

          {/* ── Live preview ── */}
          <div className="grid gap-2">
            <Label>Live preview — how the homepage hero ad will render</Label>
            <SpotlightPreview
              mediaKind={form.mediaKind}
              mediaUrl={form.mediaUrl}
              posterUrl={form.posterUrl || null}
              title={form.title.trim()}
              message={form.message.trim()}
              ctaLabel={form.ctaLabel.trim()}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button className="h-11" onClick={() => void submit()} disabled={!canSubmit || busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {editing ? 'Save changes' : 'Create draft campaign'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ───────────────────────────── Buy windows + M-Pesa dialog ─────────────────────────────

function BuyWindowsDialog({
  campaign,
  orgId,
  packages,
  onClose,
  onPaidMaybe,
}: {
  campaign: SpotCampaign | null
  orgId: string | null
  packages: SpotlightPackage[]
  onClose: () => void
  onPaidMaybe: () => void
}) {
  const [packageCode, setPackageCode] = useState<string>('')
  const [buying, setBuying] = useState(false)
  const [payTarget, setPayTarget] = useState<PayTarget | null>(null)
  const [phone, setPhone] = useState('')
  const [payBusy, setPayBusy] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)
  /** Set once an STK push has actually been initiated — honest "check your
   *  phone" state; we never claim the payment succeeded. */
  const [pushedPhone, setPushedPhone] = useState<string | null>(null)

  // Reset each time a (different) campaign opens the dialog.
  useEffect(() => {
    setPackageCode('')
    setPayTarget(null)
    setPayError(null)
    setPhone('')
    setPushedPhone(null)
  }, [campaign])

  const open = Boolean(campaign || payTarget || pushedPhone)

  async function buy() {
    if (!campaign || !orgId || !packageCode) return
    setBuying(true)
    setPayError(null)
    try {
      const res = await apiSend<{
        invoiceId: string; invoiceRef: string; amountMinor: number; currency: string; paymentStatus: string; message: string
      }>(`/api/spotlight/campaigns/${campaign.id}/purchase`, 'POST', { orgId, packageCode })
      toast.success(`Invoice ${res.invoiceRef} created for ${money(res.amountMinor, res.currency)}: pay via M-Pesa to activate your windows.`)
      setPhone('')
      setPayTarget({
        campaignRef: campaign.refCode,
        invoiceId: res.invoiceId,
        invoiceRef: res.invoiceRef,
        amountMinor: res.amountMinor,
        currency: res.currency,
      })
      onPaidMaybe()
    } catch (e) {
      // 409 INVOICE_EXISTS: an unpaid invoice is already attached to this
      // campaign — offer to pay that exact invoice through the same STK panel.
      if (isClientApiError(e) && e.code === 'INVOICE_EXISTS' && e.data) {
        const invoiceId = typeof e.data.invoiceId === 'string' ? e.data.invoiceId : null
        const invoiceRef = typeof e.data.invoiceRef === 'string' ? e.data.invoiceRef : null
        if (invoiceId && invoiceRef) {
          toast.info(e.message)
          setPhone('')
          setPayTarget({
            campaignRef: campaign.refCode,
            invoiceId,
            invoiceRef,
            amountMinor: null,
            currency: null,
          })
        } else {
          toast.error(e.message)
        }
      } else {
        toast.error(e instanceof Error ? e.message : 'Could not create the invoice.')
      }
    } finally {
      setBuying(false)
    }
  }

  async function payMpesa() {
    if (!payTarget) return
    const cleaned = phone.replace(/\s+/g, '')
    if (!/^(?:\+?254|0)(?:7|1)\d{8}$/.test(cleaned)) {
      setPayError('Enter a valid Safaricom number, e.g. 0712 345 678 or +254712345678.')
      return
    }
    setPayBusy(true)
    setPayError(null)
    try {
      const res = await apiSend<{ message?: string }>('/api/billing/mpesa/stkpush', 'POST', { invoiceId: payTarget.invoiceId, phone: cleaned })
      // HONESTY: an STK push is NOT a payment. The invoice only becomes PAID
      // when Safaricom's Daraja callback confirms it. Show the honest state
      // and refresh the list shortly after to display what the server reports.
      toast.success(res.message ?? `STK push sent to ${cleaned}: enter your M-Pesa PIN to complete payment for ${payTarget.invoiceRef}.`)
      setPushedPhone(cleaned)
      setPayTarget(null)
      setPhone('')
      onPaidMaybe()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not start the M-Pesa payment.'
      setPayError(message)
      toast.error(message)
      // 501 MPESA_NOT_CONFIGURED is honest and non-fatal: the campaign stays
      // "Awaiting payment" and can be paid later from this page.
      if (isClientApiError(e) && e.code === 'MPESA_NOT_CONFIGURED') {
        setPayTarget(null)
        setPhone('')
        onPaidMaybe()
      }
    } finally {
      setPayBusy(false)
    }
  }

  function close() {
    if (payTarget) {
      setPayTarget(null)
      return
    }
    setPushedPhone(null)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md scrollbar-thin">
        {/* Panel 1: package choice */}
        {campaign && !payTarget && !pushedPhone && (
          <>
            <DialogHeader>
              <DialogTitle>Buy windows for {campaign.refCode}</DialogTitle>
              <DialogDescription>
                Choose an advertising package: an invoice is issued, and the rotation windows are granted only when it is actually paid.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2" role="radiogroup" aria-label="Spotlight package">
              {packages.map((p) => {
                const selected = packageCode === p.code
                return (
                  <button
                    key={p.code}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setPackageCode(p.code)}
                    className={cn(
                      'flex min-h-[52px] flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-colors',
                      selected ? 'border-primary ring-1 ring-primary/40' : 'hover:bg-muted/60'
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{p.name}</span>
                      <span className="text-sm font-semibold text-primary">{money(p.priceMinor, p.currency)}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {p.slots} rotation window{p.slots === 1 ? '' : 's'} (≈{p.slots * SLOT_MINUTES_DEFAULT} min of homepage hero time)
                    </span>
                    {p.description && <span className="text-xs text-muted-foreground">{p.description}</span>}
                  </button>
                )
              })}
              {packages.length === 0 && (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                  No advertising packages are currently offered. Please check back soon.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" className="h-11" onClick={onClose}>Cancel</Button>
              <Button className="h-11" onClick={() => void buy()} disabled={!packageCode || buying}>
                {buying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wallet className="h-4 w-4" />} Continue to invoice
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Panel 2: M-Pesa STK push (same pattern as PromotionsSection) */}
        {payTarget && (
          <>
            <DialogHeader>
              <DialogTitle>
                Pay {payTarget.amountMinor !== null && payTarget.currency ? money(payTarget.amountMinor, payTarget.currency) : 'invoice'}{' '}
                via M-Pesa
              </DialogTitle>
              <DialogDescription>
                Campaign {payTarget.campaignRef}: invoice <span className="font-mono">{payTarget.invoiceRef}</span>. An STK push will be sent
                to your phone.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="spotlight-mpesa-phone">M-Pesa phone number</Label>
                <Input
                  id="spotlight-mpesa-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0712 345 678"
                />
              </div>
              {payError && (
                <Alert variant="destructive">
                  <CircleAlert className="h-4 w-4" />
                  <AlertDescription className="text-xs">
                    {payError}
                    {payError.toLowerCase().includes('not configured') && (
                      <span className="mt-1 block">
                        M-Pesa payments are not configured yet. The campaign stays Awaiting payment; pay later from this page.
                      </span>
                    )}
                  </AlertDescription>
                </Alert>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" className="h-11" onClick={() => setPayTarget(null)}>Pay later</Button>
              <Button className="h-11" onClick={() => void payMpesa()} disabled={payBusy}>
                {payBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wallet className="h-4 w-4" />} Send STK push
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Panel 3: honest post-push state — no simulated payment success */}
        {pushedPhone && !payTarget && (
          <>
            <DialogHeader>
              <DialogTitle>Check your phone to complete payment</DialogTitle>
              <DialogDescription>
                An M-Pesa STK push was sent to <span className="font-medium">{pushedPhone}</span>. Enter your M-Pesa PIN there to pay.
                Nothing is marked as paid until Safaricom confirms the transaction; this page refreshes shortly to show the real payment
                status reported by the server.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button className="h-11" onClick={close}>Done</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ───────────────────────────── Main manager ─────────────────────────────

export function SpotlightCampaignManager({ orgId, orgType }: { orgId: string | null; orgType: OrgType }) {
  const [data, setData] = useState<CampaignsPayload | null>(null)
  const [packagesFallback, setPackagesFallback] = useState<SpotlightPackage[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  // Mutating lock + which dialogs are open
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<SpotCampaign | null>(null)
  const [buyTarget, setBuyTarget] = useState<SpotCampaign | null>(null)
  const [cancelTarget, setCancelTarget] = useState<SpotCampaign | null>(null)
  const [cancelBusy, setCancelBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    apiGet<CampaignsPayload>('/api/spotlight/campaigns' + (orgId ? `?orgId=${orgId}` : ''))
      .then((d) => { if (!cancelled) { setData(d); setLoadError(null) } })
      .catch((e) => { if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Could not load Spotlight campaigns.') })
    // Packages are also embedded in the campaigns payload; this second read
    // (per contract) keeps the strip available even while a reload is pending.
    apiGet<{ packages: SpotlightPackage[] }>('/api/spotlight/packages')
      .then((d) => { if (!cancelled) setPackagesFallback(d.packages ?? null) })
      .catch(() => { if (!cancelled) setPackagesFallback(null) })
    return () => { cancelled = true }
  }, [orgId, tick])

  const eligibility = data?.eligibility ?? null
  const campaigns = useMemo(
    () => [...(data?.campaigns ?? [])].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [data]
  )
  const packages = data?.packages?.length ? data.packages : (packagesFallback ?? [])

  /** Refresh now + twice more shortly after (M-Pesa payments resolve async
   *  via the Daraja callback — we display whatever the server then reports). */
  const refreshWithPoll = useCallback(() => {
    reload()
    window.setTimeout(() => { reload() }, 8000)
    window.setTimeout(() => { reload() }, 16000)
  }, [reload])

  async function campaignAction(c: SpotCampaign, action: 'submit' | 'pause' | 'resume') {
    setBusyAction(`${c.id}:${action}`)
    try {
      await apiSend<{ campaign: SpotCampaign }>(`/api/spotlight/campaigns/${c.id}`, 'PATCH', { action })
      if (action === 'submit') toast.success(`Campaign ${c.refCode} submitted for approval — a CARMAZE admin will review it.`)
      if (action === 'pause') toast.success(`Campaign ${c.refCode} paused: it has left the homepage rotation.`)
      if (action === 'resume') toast.success(`Campaign ${c.refCode} resumed: it re-enters rotation if windows remain.`)
      reload()
    } catch (e) {
      // 409 INVALID_STATE carries a human message — toast it as-is.
      toast.error(e instanceof Error ? e.message : 'Action failed.')
    } finally {
      setBusyAction(null)
    }
  }

  async function cancelCampaign() {
    const c = cancelTarget
    if (!c) return
    setCancelBusy(true)
    try {
      await apiSend<{ campaign: SpotCampaign }>(`/api/spotlight/campaigns/${c.id}`, 'PATCH', { action: 'cancel', reason: 'Cancelled by advertiser' })
      toast.success(`Campaign ${c.refCode} cancelled. Any unused paid windows are forfeited.`)
      setCancelTarget(null)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not cancel the campaign.')
    } finally {
      setCancelBusy(false)
    }
  }

  // ── Loading state ──
  if (!data && !loadError) {
    return (
      <section aria-label="Spotlight campaigns" aria-busy="true" className="space-y-4">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-4 w-full max-w-2xl" />
        <div className="grid gap-3 sm:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-56 w-full rounded-xl" />
      </section>
    )
  }

  // ── Hard load error ──
  if (loadError) {
    return (
      <section aria-label="Spotlight campaigns">
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <CircleAlert className="h-5 w-5 text-destructive" />
            <p className="text-sm font-semibold">Could not load Spotlight</p>
            <p className="text-xs text-muted-foreground">{loadError}</p>
            <Button variant="outline" size="sm" className="mt-2 h-11" onClick={reload}><RefreshCw className="h-4 w-4" /> Try again</Button>
          </CardContent>
        </Card>
      </section>
    )
  }

  // ── Honest ineligibility empty-state (no manager UI at all) ──
  if (eligibility && eligibility.eligible === false) {
    return (
      <section aria-label="Spotlight campaigns">
        <Card className="border-dashed">
          <CardHeader className="pb-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-gold/20 text-gold-ink dark:text-gold-foreground">
              <Megaphone className="h-6 w-6" />
            </div>
            <CardTitle className="text-base">Spotlight advertising is not available for your account yet</CardTitle>
            <CardDescription className="mx-auto max-w-xl">
              {eligibility.message ? eligibility.message : 'Spotlight advertising is available to verified automotive businesses.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-center">
            <p className="mx-auto max-w-xl text-xs text-muted-foreground">
              CARMAZE SPOTLIGHT is premium homepage hero advertising for verified dealers/showrooms, garages and suppliers. Campaigns are
              reviewed and approved by CARMAZE admins before they can serve, and each approved campaign gets scheduled rotation windows
              (default {SLOT_MINUTES_DEFAULT} minutes) scheduled server-side — every visitor sees the same campaign during the same window.
            </p>
            <Badge variant="outline" className="mx-auto border-gold/50 text-[11px] text-gold-ink dark:text-gold-foreground">
              <ShieldCheck className="h-3 w-3" /> Verification is handled by the CARMAZE review team
            </Badge>
            <div>
              <Button variant="outline" size="sm" className="h-11" onClick={reload}><RefreshCw className="h-4 w-4" /> Re-check eligibility</Button>
            </div>
          </CardContent>
        </Card>
      </section>
    )
  }

  // ── No orgId resolved (defensive; portals pass their active org) ──
  if (!orgId) {
    return (
      <section aria-label="Spotlight campaigns">
        <Card className="border-dashed">
          <CardContent className="px-6 py-10 text-center">
            <p className="text-sm text-muted-foreground">Select a business to manage its Spotlight campaigns.</p>
          </CardContent>
        </Card>
      </section>
    )
  }

  return (
    <section aria-label="Spotlight campaigns" className="space-y-4">
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold tracking-tight">
            <span className="text-gold-ink dark:text-gold-foreground">CARMAZE</span> SPOTLIGHT
            {data?.current && (
              <Badge variant="secondary" className="border-transparent bg-primary/10 text-primary">
                <BadgeCheck className="h-3.5 w-3.5" /> On air now · {data.current.refCode}
              </Badge>
            )}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Premium homepage hero advertising. Each approved campaign gets scheduled rotation windows (default {SLOT_MINUTES_DEFAULT} minutes).
            Windows are scheduled server-side — every visitor sees the same campaign for the same window.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" className="h-10 w-10" aria-label="Refresh Spotlight data" onClick={reload}>
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button className="min-h-11" onClick={() => { setEditing(null); setFormOpen(true) }}>
            <Plus className="h-4 w-4" /> New campaign
          </Button>
        </div>
      </div>

      {/* Packages strip */}
      {packages.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {packages.map((p) => (
            <Card key={p.code} className="py-4">
              <CardContent className="space-y-1 px-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{p.name}</p>
                  <Badge variant="secondary" className="border-transparent bg-gold/20 text-gold-ink dark:text-gold-foreground">
                    <CalendarClock className="h-3 w-3" /> {p.slots} window{p.slots === 1 ? '' : 's'}
                  </Badge>
                </div>
                <p className="text-lg font-bold text-primary">{money(p.priceMinor, p.currency)}</p>
                {p.description && <p className="text-xs text-muted-foreground">{p.description}</p>}
                <p className="text-[11px] text-muted-foreground">≈ {p.slots * SLOT_MINUTES_DEFAULT} minutes of homepage hero time</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Open (unpaid) invoices banner — honest state, nothing is hidden */}
      {(data?.openInvoices?.length ?? 0) > 0 && (
        <Alert className="border-gold/50">
          <Wallet className="h-4 w-4" />
          <AlertDescription className="text-xs">
            {data!.openInvoices!.length} unpaid Spotlight invoice{data!.openInvoices!.length === 1 ? '' : 's'} on this business (
            {data!.openInvoices!.map((i) => i.refCode).join(', ')}). Open the campaign&apos;s &ldquo;Buy windows&rdquo; panel to pay —
            rotation windows are granted only after payment is confirmed.
          </AlertDescription>
        </Alert>
      )}

      <Separator />

      {/* Campaign list (newest first) */}
      {campaigns.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary"><Megaphone className="h-6 w-6" /></div>
            <p className="text-sm font-semibold">No Spotlight campaigns yet</p>
            <p className="max-w-md text-xs text-muted-foreground">
              Create a campaign with your creative and destination, buy rotation windows, then submit it for admin approval. It goes live on
              the homepage only after approval and payment.
            </p>
            <Button className="mt-2 h-11" onClick={() => { setEditing(null); setFormOpen(true) }}>
              <Plus className="h-4 w-4" /> Create your first campaign
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {campaigns.map((c, idx) => {
            const sb = STATUS_BADGE[c.status] ?? { label: c.status, className: 'bg-muted text-muted-foreground' }
            const pb = paymentBadges(c)
            const underReview = c.status === 'PENDING_REVIEW'
            const canEdit = c.status === 'DRAFT' || c.status === 'REJECTED'
            const canBuy = c.status === 'APPROVED' || c.status === 'PAUSED'
            const canCancel = c.status === 'PENDING_REVIEW' || c.status === 'APPROVED' || c.status === 'PAUSED'
            const slotsPct = c.slotsTotal > 0 ? Math.round((c.slotsUsed / c.slotsTotal) * 100) : 0
            const thumb = c.mediaKind === 'IMAGE' ? c.mediaUrl : (c.posterUrl ?? null)
            return (
              <Reveal key={c.id} delay={Math.min(idx * 0.03, 0.15)}>
                <Card>
                  <CardContent className="space-y-3 p-4">
                    <div className="flex flex-wrap items-start gap-3">
                      {/* Media thumb (real creative only; video shows its poster) */}
                      <div className="relative h-16 w-28 shrink-0 overflow-hidden rounded-md border bg-muted">
                        {thumb ? (
                          <img src={thumb} alt={`${c.title} creative`} className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            {c.mediaKind === 'VIDEO' ? <Play className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
                          </div>
                        )}
                        {c.mediaKind === 'VIDEO' && (
                          <span className="absolute bottom-1 right-1 inline-flex items-center gap-0.5 rounded bg-black/60 px-1 py-0.5 text-[9px] font-semibold text-white">
                            <Play className="h-2.5 w-2.5" /> VIDEO
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-semibold">{c.title}</p>
                          <span className="font-mono text-[11px] text-muted-foreground">{c.refCode}</span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{c.message}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary" className={cn('border-transparent text-[11px]', sb.className)}>{sb.label}</Badge>
                          {pb.map((b) => (
                            <Badge key={b.label} variant="secondary" className={cn('border-transparent text-[11px]', b.className)}>{b.label}</Badge>
                          ))}
                        </div>
                      </div>

                      {/* Actions per status */}
                      <div className="flex flex-wrap items-center gap-2">
                        {canEdit && (
                          <Button
                            size="sm" variant="outline" className="h-9"
                            onClick={() => { setEditing(c); setFormOpen(true) }}
                          >
                            <Pencil className="h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        {canEdit && (
                          <Button
                            size="sm" className="h-9"
                            disabled={busyAction === `${c.id}:submit`}
                            onClick={() => void campaignAction(c, 'submit')}
                          >
                            {busyAction === `${c.id}:submit` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                            Submit for approval
                          </Button>
                        )}
                        {c.status === 'APPROVED' && (
                          <Button
                            size="sm" variant="outline" className="h-9"
                            disabled={busyAction === `${c.id}:pause`}
                            onClick={() => void campaignAction(c, 'pause')}
                          >
                            {busyAction === `${c.id}:pause` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pause className="h-3.5 w-3.5" />}
                            Pause
                          </Button>
                        )}
                        {c.status === 'PAUSED' && (
                          <Button
                            size="sm" variant="outline" className="h-9"
                            disabled={busyAction === `${c.id}:resume`}
                            onClick={() => void campaignAction(c, 'resume')}
                          >
                            {busyAction === `${c.id}:resume` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                            Resume
                          </Button>
                        )}
                        {canBuy && (
                          <Button size="sm" variant="outline" className="h-9 border-gold/60 text-gold-ink dark:text-gold-foreground" onClick={() => setBuyTarget(c)}>
                            <Wallet className="h-3.5 w-3.5" /> Buy more windows
                          </Button>
                        )}
                        {canCancel && (
                          <Button size="sm" variant="ghost" className="h-9 text-destructive hover:text-destructive" onClick={() => setCancelTarget(c)}>
                            <Trash2 className="h-3.5 w-3.5" /> Cancel
                          </Button>
                        )}
                      </div>
                    </div>

                    {c.statusReason && (
                      <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                        <span className="font-semibold">Review note{c.reviewedByName ? ` (${c.reviewedByName})` : ''}: </span>
                        {c.statusReason}
                      </p>
                    )}
                    {underReview && (
                      <p className="text-xs text-muted-foreground">
                        Under review{c.submittedAt ? ` · submitted ${timeAgo(c.submittedAt)}` : ''} — no actions are available until a
                        CARMAZE admin approves or rejects this campaign.
                      </p>
                    )}

                    {/* Slots + performance — real numbers only */}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium">Rotation windows</span>
                          <span className="text-muted-foreground">
                            {c.slotsUsed}/{c.slotsTotal} used · {c.slotsRemaining} remaining
                          </span>
                        </div>
                        <Progress value={slotsPct} aria-label={`${slotsPct}% of windows used`} className="h-1.5" />
                        {c.packageCode && <p className="text-[11px] text-muted-foreground">Package: <span className="font-mono">{c.packageCode}</span></p>}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground sm:justify-end">
                        <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5" /> {c.impressions.toLocaleString()} impressions</span>
                        <span className="inline-flex items-center gap-1"><MousePointerClick className="h-3.5 w-3.5" /> {c.clicks.toLocaleString()} clicks</span>
                        <span>CTR: {c.ctr !== null ? `${c.ctr}%` : '—'}</span>
                        {c.lastShownAt && <span>last shown {timeAgo(c.lastShownAt)}</span>}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>Destination: {destinationLabel(c.destinationUrl)} <span className="font-mono">({c.destinationUrl})</span></span>
                      <span>Created {dateLabel(c.createdAt)}</span>
                    </div>

                    <SlotsExpander campaignId={c.id} refCode={c.refCode} />
                  </CardContent>
                </Card>
              </Reveal>
            )
          })}
        </div>
      )}

      {/* Create / edit dialog */}
      {formOpen && (
        <CampaignFormDialog
          key={editing?.id ?? 'new'}
          open={formOpen}
          orgId={orgId}
          orgType={orgType}
          editing={editing}
          onClose={() => { setFormOpen(false); setEditing(null) }}
          onSaved={reload}
        />
      )}

      {/* Buy windows + M-Pesa STK panel (same flow as PromotionsSection) */}
      <BuyWindowsDialog
        campaign={buyTarget}
        orgId={orgId}
        packages={packages}
        onClose={() => { setBuyTarget(null); reload() }}
        onPaidMaybe={refreshWithPoll}
      />

      {/* Cancel confirmation — honest warning about forfeited windows */}
      <AlertDialog open={Boolean(cancelTarget)} onOpenChange={(o) => { if (!o) setCancelTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel campaign {cancelTarget?.refCode}?</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelTarget
                ? `The campaign "${cancelTarget.title}" will be cancelled and removed from rotation immediately. Its remaining rotation windows (${cancelTarget.slotsRemaining}) are forfeited — paid windows are not refunded automatically. This cannot be undone.`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11">Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="h-11 bg-destructive text-white hover:bg-destructive/90"
              disabled={cancelBusy}
              onClick={(e) => { e.preventDefault(); void cancelCampaign() }}
            >
              {cancelBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Cancel campaign
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
