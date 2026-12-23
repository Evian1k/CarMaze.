'use client'

/**
 * CARMAZE Spotlight — super-admin control tab (staff-only), rendered inside
 * the Control Center (#/admin?tab=spotlight).
 *
 * Data source: GET /api/admin/spotlight (payload shape frozen in
 * agent-ctx/spotlight-contract.md). Every mutation goes through
 * PATCH /api/admin/spotlight/settings or PATCH /api/admin/spotlight/campaigns/{id}
 * and toasts the server's own message before refetching the whole payload.
 *
 * Honesty rules encoded here:
 *  - All numbers are rendered verbatim from the API (zeros included); nothing
 *    is fabricated or extrapolated.
 *  - Payment states are never faked: UNPAID/PENDING → "Awaiting payment",
 *    PAID → "Paid", compGranted → "Admin grant".
 *  - Rotation settings apply to newly created windows; the live window is
 *    never reshuffled (note shown verbatim on the settings card).
 *  - Complimentary slots are labelled "Complimentary grant — audited", never "paid".
 *  - Demo sessions may VIEW; their mutations 403 DEMO_SANDBOXED and the
 *    server message is surfaced as an honest toast.
 *  - Videos never autoplay (admin preview with controls only), so reduced-motion
 *    users are never force-fed motion.
 */

import { useEffect, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowUpDown,
  BadgeCheck,
  ChevronDown,
  Clock,
  Eye,
  Film,
  Gift,
  History,
  Image as ImageIcon,
  Inbox,
  Megaphone,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import { apiGet, apiSend, type ClientApiError } from '@/frontend/lib/client'
import { hasAnyRole, useAuth } from '@/frontend/stores/auth'
import { money, timeAgo } from '@/shared/format'
import { Alert, AlertDescription, AlertTitle } from '@/frontend/components/ui/alert'
import { Badge } from '@/frontend/components/ui/badge'
import { Button } from '@/frontend/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/frontend/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/frontend/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/frontend/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/frontend/components/ui/dropdown-menu'
import { Input } from '@/frontend/components/ui/input'
import { Label } from '@/frontend/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/frontend/components/ui/select'
import { Separator } from '@/frontend/components/ui/separator'
import { Skeleton } from '@/frontend/components/ui/skeleton'
import { Switch } from '@/frontend/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/frontend/components/ui/table'
import { Textarea } from '@/frontend/components/ui/textarea'

// ───────────────────────────── Payload types (frozen contract) ─────────────────────────────

type SpotOrg = { id?: string; name: string; type: string; verified: boolean; logoUrl?: string | null }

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
  durationMs?: number | null
  status: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'PAUSED' | 'CANCELLED' | 'ENDED'
  statusReason?: string | null
  reviewedByName?: string | null
  reviewedAt?: string | null
  submittedAt?: string | null
  priority: number
  packageCode?: string | null
  slotsTotal: number
  slotsUsed: number
  slotsRemaining: number
  paymentStatus: 'UNPAID' | 'PENDING' | 'PAID'
  compGranted: boolean
  scheduledStartsAt?: string | null
  lastShownAt?: string | null
  impressions: number
  clicks: number
  ctr?: number | null
  createdAt?: string
  updatedAt: string
  org?: SpotOrg
}

type SpotCurrent = {
  slotId: string
  startsAt: string
  endsAt: string
  campaign: {
    refCode: string
    title: string
    message: string
    ctaLabel: string
    destinationUrl: string
    mediaKind: 'VIDEO' | 'IMAGE'
    mediaUrl: string
    posterUrl: string | null
    org: SpotOrg
  }
}

type SpotQueueItem = {
  id: string
  refCode: string
  title: string
  org: SpotOrg
  slotsRemaining: number
  paymentStatus: SpotCampaign['paymentStatus']
  compGranted: boolean
  priority: number
  lastShownAt: string | null
  isNext: boolean
}

type SpotRecentSlot = {
  id: string
  campaignRef: string
  campaignTitle: string
  orgId: string
  startsAt: string
  endsAt: string
  status: 'ACTIVE' | 'COMPLETED' | 'SKIPPED'
}

type SpotAuditEntry = {
  id: string
  action: string
  actorName: string | null
  targetType: string | null
  targetId: string | null
  metadata: string | null
  createdAt: string
}

type SpotPackage = {
  code: string
  name: string
  slots: number
  priceMinor: number
  currency: string
  description?: string | null
  active: boolean
  sortRank?: number
}

type AdminSpotlightPayload = {
  settings: { slotMinutes: number; rotationEnabled: boolean }
  current: SpotCurrent | null
  queue: SpotQueueItem[]
  pending: SpotCampaign[]
  campaigns: SpotCampaign[]
  stats: { byStatus: Record<string, number>; impressions: number; clicks: number; slotsTotal: number; slotsUsed: number; slotsLast7d: number; overallCtr: number | null }
  recentSlots: SpotRecentSlot[]
  recentAudit: SpotAuditEntry[]
  packages: SpotPackage[]
}

type MutationResponse = { message?: string; settings?: AdminSpotlightPayload['settings'] } | null

// ───────────────────────────── Constants & helpers ─────────────────────────────

const ORG_TYPE_LABELS: Record<string, string> = { DEALER: 'Dealer', GARAGE: 'Garage', SUPPLIER: 'Supplier' }

const CAMPAIGN_STATUS_FILTERS = ['ALL', 'DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'PAUSED', 'CANCELLED', 'ENDED'] as const

type Tone = 'green' | 'gold' | 'red' | 'neutral'

function toneFor(status: string): Tone {
  const green = ['PUBLISHED', 'APPROVED', 'ACTIVE', 'PAID', 'RESOLVED', 'SUCCESS']
  const gold = ['PENDING_REVIEW', 'PENDING', 'PENDING_PAYMENT', 'OPEN', 'SUBMITTED', 'UNDER_REVIEW', 'QUEUED', 'RESERVED']
  const red = ['REJECTED', 'SUSPENDED', 'FAILED', 'REVOKED', 'ERROR']
  if (green.includes(status)) return 'green'
  if (gold.includes(status)) return 'gold'
  if (red.includes(status)) return 'red'
  return 'neutral'
}

const TONE_CLASSES: Record<Tone, string> = {
  green: 'border-primary/30 bg-primary/10 text-primary',
  gold: 'border-[#c9a94e]/50 bg-[#d9b878]/15 text-gold-ink dark:text-[#d9b878]',
  red: 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400',
  neutral: 'border-border bg-muted text-muted-foreground',
}

function humanStatus(status: string): string {
  return status.replaceAll('_', ' ').toLowerCase()
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={`font-medium ${TONE_CLASSES[toneFor(status)]}`}>
      {humanStatus(status)}
    </Badge>
  )
}

/** Honest payment state: the API's paymentStatus + compGranted, verbatim. */
function PaymentBadges({ status, compGranted }: { status: SpotCampaign['paymentStatus']; compGranted: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {status === 'PAID' ? (
        <Badge variant="outline" className={TONE_CLASSES.green}>Paid</Badge>
      ) : (
        <Badge variant="outline" className={TONE_CLASSES.gold}>Awaiting payment</Badge>
      )}
      {compGranted ? <Badge variant="outline" className={TONE_CLASSES.neutral}>Admin grant</Badge> : null}
    </span>
  )
}

function OrgLine({ org }: { org?: SpotOrg }) {
  if (!org) return <span className="text-xs text-muted-foreground">Organisation details not returned</span>
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{org.name}</span>
      <span>· {ORG_TYPE_LABELS[org.type] ?? org.type}</span>
      {org.verified ? <BadgeCheck className="h-3.5 w-3.5 text-primary" aria-label="Verified organisation" /> : null}
    </span>
  )
}

/** CTR comes with 0.1 precision as a percentage, or null — render verbatim. */
function ctrLabel(ctr: number | null | undefined): string {
  return ctr === null || ctr === undefined ? '—' : `${ctr}%`
}

function dt(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function countdownLabel(ms: number): string {
  if (ms <= 0) return 'elapsed'
  const totalSec = Math.floor(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}

/** Ticking clock for the live-window countdown. WindowCountdown only mounts
 * while a window is live, so a fresh Date.now() at mount is always correct. */
function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

function WindowCountdown({ startsAt, endsAt }: { startsAt: string; endsAt: string }) {
  const now = useNow()
  const startMs = new Date(startsAt).getTime()
  const endMs = new Date(endsAt).getTime()
  let line = 'Window elapsed'
  if (now < startMs) line = `Starts in ${countdownLabel(startMs - now)}`
  else if (now < endMs) line = `Ends in ${countdownLabel(endMs - now)}`
  return <p className="mt-1 text-sm font-medium tabular-nums text-primary">{line}</p>
}

/**
 * Campaign media preview. VIDEO → <video controls preload="metadata"> (never
 * autoplay); IMAGE → <img>. If the media endpoint refuses to serve the file
 * (HTTP 423 SCAN_PENDING while a video awaits malware-scan verification) the
 * error is surfaced as an honest alert instead of a broken player.
 */
function MediaPreview({ kind, url, poster, title, className }: { kind: 'VIDEO' | 'IMAGE'; url: string | null; poster: string | null; title: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const base = `${className ?? ''} rounded-md border bg-muted`
  if (!url) {
    return <div className={`${base} flex min-h-[10rem] items-center justify-center p-4 text-center text-xs text-muted-foreground`}>No media URL provided</div>
  }
  if (failed) {
    return (
      <Alert className={className}>
        <AlertTriangle className="h-4 w-4" aria-hidden />
        <AlertTitle>{kind === 'VIDEO' ? 'Pending malware-scan verification' : 'Media unavailable'}</AlertTitle>
        <AlertDescription>
          {kind === 'VIDEO'
            ? 'This video cannot be served yet — it is awaiting malware-scan verification (the media endpoint returns SCAN_PENDING / HTTP 423 until the scan completes).'
            : 'The image could not be loaded from the media endpoint.'}
        </AlertDescription>
      </Alert>
    )
  }
  if (kind === 'VIDEO') {
    return (
      <video
        controls
        preload="metadata"
        poster={poster ?? undefined}
        src={url}
        onError={() => setFailed(true)}
        className={`${base} bg-black object-contain`}
        aria-label={`Spotlight campaign video: ${title}`}
      />
    )
  }
  return (
    <img
      src={url}
      alt={`Spotlight campaign image: ${title}`}
      onError={() => setFailed(true)}
      className={`${base} object-cover`}
    />
  )
}

function StatCard({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: string; tone?: Tone }) {
  return (
    <Card className="gap-2 p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold tabular-nums ${tone === 'gold' ? 'text-gold-ink dark:text-[#d9b878]' : tone === 'green' ? 'text-primary' : ''}`}>{value}</p>
      {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
    </Card>
  )
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-10 text-center">
      <Inbox className="h-6 w-6 text-muted-foreground" aria-hidden />
      <p className="max-w-sm px-4 text-sm text-muted-foreground">{message}</p>
    </div>
  )
}

function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTriangle className="h-4 w-4" aria-hidden />
      <AlertTitle>Could not load Spotlight data</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{message}</span>
        {onRetry ? (
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Retry
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  )
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <p>
      <span className="text-muted-foreground">{label}: </span>
      <span className="font-medium">{value}</span>
    </p>
  )
}

// ───────────────────────────── Dialog plumbing ─────────────────────────────

type ReviewKind = 'approve' | 'reject' | 'pause' | 'end' | 'remove'

type DialogState =
  | { kind: ReviewKind; campaign: SpotCampaign }
  | { kind: 'grant'; campaign: SpotCampaign }
  | { kind: 'priority'; campaign: SpotCampaign }
  | { kind: 'preview'; campaign: SpotCampaign }
  | null

const DIALOG_TITLES: Record<Exclude<DialogState, null>['kind'], string> = {
  approve: 'Approve campaign',
  reject: 'Reject campaign',
  pause: 'Pause campaign',
  end: 'End campaign',
  remove: 'Remove campaign',
  grant: 'Grant complimentary slots',
  priority: 'Set priority',
  preview: 'Campaign preview',
}

const DIALOG_DESCRIPTIONS: Record<Exclude<DialogState, null>['kind'], string> = {
  approve: 'Approving makes the campaign eligible for the rotation queue. If it is still UNPAID/PENDING it keeps showing "Awaiting payment" until the invoice is genuinely PAID or a grant is recorded.',
  reject: 'Rejection records your required reason and returns the campaign to the advertiser, who can edit and resubmit it.',
  pause: 'Pausing removes the campaign from the rotation queue until it is resumed.',
  end: 'The campaign stops receiving rotation windows and is marked ENDED.',
  remove: 'The campaign is removed from Spotlight. A reason is required and the action is audit-logged.',
  grant: 'Complimentary grant — audited. Adds free slots to the campaign allowance; never described as paid.',
  priority: 'Sets the ordering priority the rotation engine uses. Range −100 to 100; the server validates.',
  preview: 'Full campaign record as returned by the API.',
}

const CONFIRM_LABELS: Record<Exclude<DialogState, null>['kind'], string> = {
  approve: 'Approve',
  reject: 'Reject',
  pause: 'Pause',
  end: 'End',
  remove: 'Remove',
  grant: 'Grant slots',
  priority: 'Save priority',
  preview: 'Close',
}

function PreviewDetails({ c }: { c: SpotCampaign }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{c.title}</DialogTitle>
        <DialogDescription>
          <span className="font-mono">{c.refCode}</span> · {humanStatus(c.status)} · {c.mediaKind === 'VIDEO' ? 'video' : 'image'}
        </DialogDescription>
      </DialogHeader>
      <MediaPreview kind={c.mediaKind} url={c.mediaUrl} poster={c.posterUrl} title={c.title} className="aspect-video w-full" />
      <div className="space-y-2 text-sm">
        <p>{c.message}</p>
        <p className="text-xs text-muted-foreground">
          CTA: <span className="font-medium text-foreground">{c.ctaLabel}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          Destination:{' '}
          <a href={c.destinationUrl} className="break-all font-mono text-primary underline" target="_blank" rel="noreferrer">
            {c.destinationUrl}
          </a>
        </p>
        <Separator />
        <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
          <Detail
            label="Organisation"
            value={c.org ? `${c.org.name} (${ORG_TYPE_LABELS[c.org.type] ?? c.org.type})${c.org.verified ? ' · verified' : ''}` : 'Not returned'}
          />
          <Detail label="Payment" value={<PaymentBadges status={c.paymentStatus} compGranted={c.compGranted} />} />
          <Detail label="Package" value={c.packageCode ?? '—'} />
          <Detail label="Priority" value={String(c.priority)} />
          <Detail label="Slots" value={`${c.slotsUsed}/${c.slotsTotal} · ${c.slotsRemaining} remaining`} />
          <Detail label="Impressions / clicks" value={`${c.impressions} / ${c.clicks}`} />
          <Detail label="CTR" value={ctrLabel(c.ctr)} />
          <Detail label="Media" value={`${c.mediaKind}${c.durationMs ? ` · ${Math.round(c.durationMs / 1000)}s` : ''}`} />
          <Detail label="Submitted" value={dt(c.submittedAt)} />
          <Detail label="Scheduled start" value={dt(c.scheduledStartsAt)} />
          <Detail label="Last shown" value={c.lastShownAt ? timeAgo(c.lastShownAt) : 'never'} />
          <Detail label="Updated" value={dt(c.updatedAt)} />
          {c.reviewedByName ? <Detail label="Reviewed by" value={`${c.reviewedByName}${c.reviewedAt ? ` · ${dt(c.reviewedAt)}` : ''}`} /> : null}
          {c.statusReason ? <Detail label="Status note" value={c.statusReason} /> : null}
        </div>
      </div>
    </>
  )
}

// ───────────────────────────── Root component ─────────────────────────────

export function AdminSpotlight() {
  const user = useAuth((s) => s.user)
  // PATCH /api/admin/spotlight/settings is ADMIN|FOUNDER only (server-enforced);
  // other staff roles get a disabled, clearly-labelled read-only card.
  const canManageSettings = hasAnyRole(user, 'ADMIN', 'FOUNDER')

  const [data, setData] = useState<AdminSpotlightPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [refreshing, setRefreshing] = useState(false)

  // Settings form (re-synced from the server on every load).
  const [slotMinutes, setSlotMinutes] = useState('')
  const [rotationEnabled, setRotationEnabled] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)

  // All-campaigns status filter (client-side; the API returns everything).
  const [statusFilter, setStatusFilter] = useState<string>('ALL')

  // Mutations + action dialogs.
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [reason, setReason] = useState('')
  const [grantSlots, setGrantSlots] = useState('')
  const [grantNote, setGrantNote] = useState('')
  const [priorityValue, setPriorityValue] = useState('')

  useEffect(() => {
    let alive = true
    apiGet<AdminSpotlightPayload>('/api/admin/spotlight')
      .then((d) => {
        if (!alive) return
        setData(d)
        setSlotMinutes(String(d.settings.slotMinutes))
        setRotationEnabled(d.settings.rotationEnabled)
        setRefreshing(false)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setRefreshing(false)
        setError(e instanceof Error ? e.message : 'Failed to load Spotlight data')
      })
    return () => {
      alive = false
    }
  }, [reload])

  function refresh() {
    setRefreshing(true)
    setError(null)
    setReload((r) => r + 1)
  }

  function openDialog(next: NonNullable<DialogState>) {
    setDialog(next)
    setReason('')
    setGrantSlots('')
    setGrantNote('')
    setPriorityValue(String(next.campaign.priority))
  }

  /** Honest error surfacing: server message first, with known codes explained. */
  function mutationErrorToast(e: unknown) {
    const err = e as ClientApiError
    const message = err?.message || 'Request failed'
    if (err?.code === 'SELF_APPROVAL_BLOCKED') {
      toast.error(`Another admin must review — you manage this organisation. ${message}`)
    } else if (err?.code === 'DEMO_SANDBOXED') {
      toast.error(`Demo sandbox — this mutation is blocked in demo sessions. ${message}`)
    } else {
      toast.error(message)
    }
  }

  async function runCampaignAction(c: { id: string; refCode: string }, body: Record<string, unknown>, fallback: string) {
    setBusy(true)
    try {
      const r = await apiSend<MutationResponse>(`/api/admin/spotlight/campaigns/${c.id}`, 'PATCH', body)
      toast.success(r?.message ?? fallback)
      setDialog(null)
      refresh()
    } catch (e) {
      const err = e as ClientApiError
      if (err?.code === 'INVALID_STATE') {
        // Someone (or the rotation engine) moved the campaign on already —
        // surface the server's message and re-sync the whole payload.
        toast.error(err.message || 'That action is no longer valid for this campaign.')
        refresh()
      } else {
        mutationErrorToast(e)
      }
    } finally {
      setBusy(false)
    }
  }

  async function saveSettings() {
    if (!data) return
    const minutesNum = Number(slotMinutes)
    if (!Number.isInteger(minutesNum) || minutesNum < 1 || minutesNum > 240) {
      toast.error('Slot length must be a whole number between 1 and 240 minutes.')
      return
    }
    const body: { slotMinutes?: number; rotationEnabled?: boolean } = {}
    if (minutesNum !== data.settings.slotMinutes) body.slotMinutes = minutesNum
    if (rotationEnabled !== data.settings.rotationEnabled) body.rotationEnabled = rotationEnabled
    if (Object.keys(body).length === 0) {
      toast.info('No changes to save.')
      return
    }
    setSavingSettings(true)
    try {
      const r = await apiSend<MutationResponse>('/api/admin/spotlight/settings', 'PATCH', body)
      toast.success(r?.message ?? 'Spotlight settings saved. Applies to newly created windows; the live window is never reshuffled.')
      refresh()
    } catch (e) {
      mutationErrorToast(e)
    } finally {
      setSavingSettings(false)
    }
  }

  const slotMinutesNum = Number(slotMinutes)
  const slotMinutesValid = Number.isInteger(slotMinutesNum) && slotMinutesNum >= 1 && slotMinutesNum <= 240

  const trimmedReason = reason.trim()
  const grantSlotsNum = Number(grantSlots)
  const grantValid = Number.isInteger(grantSlotsNum) && grantSlotsNum >= 1 && grantSlotsNum <= 1000
  const priorityNum = Number(priorityValue)
  const priorityValid = Number.isInteger(priorityNum) && priorityNum >= -100 && priorityNum <= 100
  const reasonRequired = dialog?.kind === 'reject' || dialog?.kind === 'remove'
  const canConfirm =
    !!dialog &&
    (dialog.kind === 'preview'
      ? false
      : reasonRequired
        ? trimmedReason.length > 0
        : dialog.kind === 'grant'
          ? grantValid
          : dialog.kind === 'priority'
            ? priorityValid
            : true)

  async function confirmDialog() {
    if (!dialog || !canConfirm || dialog.kind === 'preview') return
    const c = dialog.campaign
    if (dialog.kind === 'approve') {
      await runCampaignAction(c, { action: 'approve', ...(trimmedReason ? { reason: trimmedReason } : {}) }, `Campaign ${c.refCode} approved.`)
    } else if (dialog.kind === 'reject') {
      await runCampaignAction(c, { action: 'reject', reason: trimmedReason }, `Campaign ${c.refCode} rejected.`)
    } else if (dialog.kind === 'pause') {
      await runCampaignAction(c, { action: 'pause', ...(trimmedReason ? { reason: trimmedReason } : {}) }, `Campaign ${c.refCode} paused.`)
    } else if (dialog.kind === 'end') {
      await runCampaignAction(c, { action: 'end', ...(trimmedReason ? { reason: trimmedReason } : {}) }, `Campaign ${c.refCode} ended.`)
    } else if (dialog.kind === 'remove') {
      await runCampaignAction(c, { action: 'remove', reason: trimmedReason }, `Campaign ${c.refCode} removed from Spotlight.`)
    } else if (dialog.kind === 'grant') {
      await runCampaignAction(
        c,
        { action: 'grant-slots', slots: grantSlotsNum, ...(grantNote.trim() ? { note: grantNote.trim() } : {}) },
        `Granted ${grantSlotsNum} complimentary slot(s) to ${c.refCode}.`
      )
    } else if (dialog.kind === 'priority') {
      await runCampaignAction(c, { action: 'set-priority', priority: priorityNum }, `Priority for ${c.refCode} set to ${priorityNum}.`)
    }
  }

  const campaigns = data?.campaigns ?? []
  const filteredCampaigns = statusFilter === 'ALL' ? campaigns : campaigns.filter((c) => c.status === statusFilter)

  return (
    <div className="space-y-4">
      {/* Header + refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Sparkles className="h-5 w-5 text-primary" aria-hidden />
            Spotlight control
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Homepage hero-ad rotation: review queue, live window, campaigns, windows and audit — live API values only.</p>
        </div>
        <Button size="sm" variant="outline" onClick={refresh} disabled={refreshing}>
          <RefreshCw className={`mr-1.5 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {error && <ErrorNote message={error} onRetry={refresh} />}

      {!data && !error && (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-24 rounded-xl" />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-56 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      )}

      {data && (
        <>
          {/* ── Settings ── */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Rotation settings</CardTitle>
              <CardDescription>Window length and automatic rotation for the Spotlight engine.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!canManageSettings && (
                <Alert>
                  <ShieldAlert className="h-4 w-4" aria-hidden />
                  <AlertTitle>Admin/Founder only</AlertTitle>
                  <AlertDescription>
                    Saving Spotlight settings requires the ADMIN or FOUNDER role. The controls are disabled for your account; the API enforces the same rule.
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap items-end gap-6">
                <div className="space-y-1.5">
                  <Label htmlFor="spotlight-slot-minutes">Slot length (minutes)</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="spotlight-slot-minutes"
                      type="number"
                      min={1}
                      max={240}
                      step={1}
                      value={slotMinutes}
                      onChange={(e) => setSlotMinutes(e.target.value)}
                      disabled={!canManageSettings || savingSettings}
                      className="w-28"
                    />
                    <p className="text-xs text-muted-foreground">1–240 minutes per rotation window</p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="spotlight-rotation">Automatic rotation</Label>
                  <div className="flex h-9 items-center gap-2">
                    <Switch
                      id="spotlight-rotation"
                      checked={rotationEnabled}
                      onCheckedChange={setRotationEnabled}
                      disabled={!canManageSettings || savingSettings}
                      aria-label="Automatic rotation"
                    />
                    <span className="text-xs text-muted-foreground">{rotationEnabled ? 'On' : 'Off'}</span>
                  </div>
                </div>
                <Button onClick={saveSettings} disabled={!canManageSettings || savingSettings || !slotMinutesValid}>
                  <Save className="mr-1.5 h-4 w-4" aria-hidden />
                  {savingSettings ? 'Saving…' : 'Save settings'}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">Applies to newly created windows; the live window is never reshuffled.</p>
            </CardContent>
          </Card>

          {/* ── Stats ── */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label="Impressions" value={data.stats.impressions.toLocaleString()} />
            <StatCard label="Clicks" value={data.stats.clicks.toLocaleString()} />
            <StatCard label="Overall CTR" value={ctrLabel(data.stats.overallCtr)} tone="gold" sub="clicks ÷ impressions, as returned" />
            <StatCard label="Slots used / total" value={`${data.stats.slotsUsed} / ${data.stats.slotsTotal}`} />
            <StatCard label="Windows (last 7d)" value={data.stats.slotsLast7d.toLocaleString()} sub="rotation windows created" />
            <Card className="col-span-2 gap-2 p-4 md:col-span-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Campaigns by status</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Object.entries(data.stats.byStatus).length === 0 ? (
                  <p className="text-xs text-muted-foreground">No campaigns yet.</p>
                ) : (
                  Object.entries(data.stats.byStatus).map(([status, count]) => (
                    <Badge key={status} variant="outline" className={TONE_CLASSES[toneFor(status)]}>
                      {humanStatus(status)} · {count}
                    </Badge>
                  ))
                )}
              </div>
            </Card>
          </div>

          {/* ── Review queue ── */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Megaphone className="h-4 w-4 text-primary" aria-hidden />
                Review queue
              </CardTitle>
              <CardDescription>Campaigns in PENDING_REVIEW awaiting a staff decision. Approve accepts an optional reason; reject requires one.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {data.pending.length === 0 ? (
                <EmptyState message="Review queue is clear — no campaigns awaiting moderation." />
              ) : (
                data.pending.map((c) => (
                  <div key={c.id} className="rounded-xl border p-3">
                    <div className="flex flex-col gap-3 sm:flex-row">
                      <div className="shrink-0 sm:w-64">
                        <MediaPreview kind={c.mediaKind} url={c.mediaUrl} poster={c.posterUrl} title={c.title} className="h-40 w-full" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium leading-tight">{c.title}</p>
                          <StatusBadge status={c.status} />
                          <Badge variant="outline" className={TONE_CLASSES.neutral}>
                            {c.mediaKind === 'VIDEO' ? <Film className="mr-1 h-3 w-3" aria-hidden /> : <ImageIcon className="mr-1 h-3 w-3" aria-hidden />}
                            {c.mediaKind === 'VIDEO' ? 'Video' : 'Image'}
                          </Badge>
                        </div>
                        <OrgLine org={c.org} />
                        <p className="text-xs text-muted-foreground">Submitted: {dt(c.submittedAt)}</p>
                        <PaymentBadges status={c.paymentStatus} compGranted={c.compGranted} />
                        <p className="text-sm text-muted-foreground">{c.message}</p>
                        <p className="text-xs text-muted-foreground">
                          CTA: <span className="font-medium text-foreground">{c.ctaLabel}</span>
                        </p>
                        <p className="break-all font-mono text-[11px] text-muted-foreground">Destination: {c.destinationUrl}</p>
                        {c.statusReason ? <p className="text-xs text-muted-foreground">Status note: {c.statusReason}</p> : null}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
                        disabled={busy}
                        onClick={() => openDialog({ kind: 'approve', campaign: c })}
                      >
                        Approve…
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-red-500/30 bg-red-500/10 text-red-600 hover:bg-red-500/15 dark:text-red-400"
                        disabled={busy}
                        onClick={() => openDialog({ kind: 'reject', campaign: c })}
                      >
                        Reject…
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => openDialog({ kind: 'preview', campaign: c })}>
                        <Eye className="mr-1.5 h-4 w-4" aria-hidden /> Preview
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {/* ── Rotation state ── */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Clock className="h-4 w-4 text-primary" aria-hidden />
                Rotation state
              </CardTitle>
              <CardDescription>The live homepage window and the rotation queue exactly as the API returns them (ordered as returned; “Next” marks the upcoming campaign).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {data.current ? (
                <div className="rounded-xl border border-primary/30 bg-primary/5 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{data.current.campaign.title}</p>
                      <OrgLine org={data.current.campaign.org} />
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-xs text-muted-foreground">{data.current.campaign.refCode}</p>
                      <p className="break-all font-mono text-[11px] text-muted-foreground">slot {data.current.slotId}</p>
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {dt(data.current.startsAt)} → {dt(data.current.endsAt)}
                  </p>
                  <WindowCountdown startsAt={data.current.startsAt} endsAt={data.current.endsAt} />
                </div>
              ) : (
                <EmptyState message="No live window right now — the homepage shows the normal hero." />
              )}

              <Separator />

              {data.queue.length === 0 ? (
                <EmptyState message="No eligible campaigns — homepage shows the normal hero." />
              ) : (
                <ul className="space-y-2">
                  {data.queue.map((q) => (
                    <li key={q.id} className={`rounded-lg border p-3 ${q.isNext ? 'border-[#c9a94e]/50 bg-[#d9b878]/10' : ''}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {q.title}
                            {q.isNext ? (
                              <Badge variant="outline" className={`ml-2 ${TONE_CLASSES.gold}`}>
                                Next
                              </Badge>
                            ) : null}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {q.org.name} · {ORG_TYPE_LABELS[q.org.type] ?? q.org.type}
                            {q.org.verified ? ' · verified' : ''}
                          </p>
                        </div>
                        <div className="text-right text-xs tabular-nums text-muted-foreground">
                          <p>
                            <span className="font-medium text-foreground">{q.slotsRemaining}</span> slots remaining
                          </p>
                          <p>priority {q.priority}</p>
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <PaymentBadges status={q.paymentStatus} compGranted={q.compGranted} />
                        <span className="font-mono text-[11px] text-muted-foreground">{q.refCode}</span>
                        <span className="text-[11px] text-muted-foreground">last shown {q.lastShownAt ? timeAgo(q.lastShownAt) : 'never'}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* ── All campaigns ── */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">All campaigns</CardTitle>
              <CardDescription>
                Full Spotlight campaign list. Row actions call PATCH /api/admin/spotlight/campaigns/{'{id}'}; the server is the source of truth and its 403/409 messages are surfaced as-is.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-[200px]" aria-label="Filter campaigns by status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CAMPAIGN_STATUS_FILTERS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s === 'ALL' ? 'All statuses' : humanStatus(s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">{`${filteredCampaigns.length} of ${campaigns.length} campaign(s)`}</p>
              </div>

              {campaigns.length === 0 ? (
                <EmptyState message="No Spotlight campaigns yet — advertisers create them from their organisation dashboard." />
              ) : filteredCampaigns.length === 0 ? (
                <EmptyState message="No campaigns with this status." />
              ) : (
                <div className="overflow-hidden rounded-xl border">
                  <div className="max-h-[60vh] overflow-auto">
                    <Table>
                      <TableHeader className="sticky top-0 bg-card">
                        <TableRow>
                          <TableHead>Ref / title</TableHead>
                          <TableHead>Organisation</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Payment</TableHead>
                          <TableHead>Slots</TableHead>
                          <TableHead className="text-right">Priority</TableHead>
                          <TableHead className="text-right">Impr. / clicks / CTR</TableHead>
                          <TableHead>Updated</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredCampaigns.map((c) => (
                          <TableRow key={c.id}>
                            <TableCell>
                              <p className="font-mono text-xs font-medium">{c.refCode}</p>
                              <p className="max-w-[220px] truncate text-sm">{c.title}</p>
                            </TableCell>
                            <TableCell>
                              <OrgLine org={c.org} />
                            </TableCell>
                            <TableCell>
                              <StatusBadge status={c.status} />
                            </TableCell>
                            <TableCell>
                              <PaymentBadges status={c.paymentStatus} compGranted={c.compGranted} />
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-xs tabular-nums">
                              {c.slotsUsed}/{c.slotsTotal}
                              <p className="text-[11px] text-muted-foreground">{c.slotsRemaining} remaining</p>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{c.priority}</TableCell>
                            <TableCell className="text-right text-xs tabular-nums">
                              {c.impressions} / {c.clicks}
                              <p className="text-[11px] text-muted-foreground">{ctrLabel(c.ctr)} CTR</p>
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{timeAgo(c.updatedAt)}</TableCell>
                            <TableCell className="text-right">
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button size="icon" variant="ghost" aria-label={`Actions for campaign ${c.refCode}`} disabled={busy}>
                                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-52">
                                  <DropdownMenuItem onSelect={() => openDialog({ kind: 'preview', campaign: c })}>
                                    <Eye className="mr-2 h-4 w-4" aria-hidden /> Preview
                                  </DropdownMenuItem>
                                  {c.status === 'APPROVED' ? (
                                    <DropdownMenuItem onSelect={() => openDialog({ kind: 'pause', campaign: c })}>
                                      <Pause className="mr-2 h-4 w-4" aria-hidden /> Pause…
                                    </DropdownMenuItem>
                                  ) : null}
                                  {c.status === 'PAUSED' ? (
                                    <DropdownMenuItem onSelect={() => runCampaignAction(c, { action: 'resume' }, `Campaign ${c.refCode} resumed.`)}>
                                      <Play className="mr-2 h-4 w-4" aria-hidden /> Resume
                                    </DropdownMenuItem>
                                  ) : null}
                                  {c.status === 'APPROVED' || c.status === 'PAUSED' ? (
                                    <DropdownMenuItem onSelect={() => openDialog({ kind: 'end', campaign: c })}>
                                      <Square className="mr-2 h-4 w-4" aria-hidden /> End…
                                    </DropdownMenuItem>
                                  ) : null}
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onSelect={() => openDialog({ kind: 'grant', campaign: c })}>
                                    <Gift className="mr-2 h-4 w-4" aria-hidden /> Grant slots…
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => openDialog({ kind: 'priority', campaign: c })}>
                                    <ArrowUpDown className="mr-2 h-4 w-4" aria-hidden /> Set priority…
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
                                    onSelect={() => openDialog({ kind: 'remove', campaign: c })}
                                  >
                                    <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Remove…
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── Recent windows ── */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent windows</CardTitle>
              <CardDescription>Scheduled and historical rotation windows, newest first as returned. This endpoint carries the org id only.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.recentSlots.length === 0 ? (
                <EmptyState message="No windows recorded yet." />
              ) : (
                <div className="overflow-hidden rounded-xl border">
                  <div className="max-h-[50vh] overflow-y-auto">
                    <Table>
                      <TableHeader className="sticky top-0 bg-card">
                        <TableRow>
                          <TableHead>Campaign</TableHead>
                          <TableHead>Org id</TableHead>
                          <TableHead>Starts</TableHead>
                          <TableHead>Ends</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.recentSlots.map((s) => (
                          <TableRow key={s.id}>
                            <TableCell>
                              <p className="font-mono text-xs font-medium">{s.campaignRef}</p>
                              <p className="max-w-[240px] truncate text-xs text-muted-foreground">{s.campaignTitle}</p>
                            </TableCell>
                            <TableCell className="font-mono text-[11px] text-muted-foreground">{s.orgId}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs">{dt(s.startsAt)}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs">{dt(s.endsAt)}</TableCell>
                            <TableCell>
                              <StatusBadge status={s.status} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── Audit trail ── */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-primary" aria-hidden />
                Spotlight audit trail
              </CardTitle>
              <CardDescription>
                Recent Spotlight-scoped entries (actions starting with SPOTLIGHT); the full platform audit lives in the Audit tab. Expand an entry for its metadata.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.recentAudit.length === 0 ? (
                <EmptyState message="No Spotlight audit entries yet." />
              ) : (
                <div className="space-y-1.5">
                  {data.recentAudit.map((e) => (
                    <Collapsible key={e.id} className="rounded-lg border">
                      <CollapsibleTrigger asChild>
                        <button type="button" className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          <Badge variant="outline" className="border-primary/30 bg-primary/10 font-mono text-[11px] text-primary">
                            {e.action}
                          </Badge>
                          <span className="text-xs">{e.actorName ?? 'system'}</span>
                          {e.targetId ? (
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {e.targetType ?? 'target'} · {e.targetId}
                            </span>
                          ) : e.targetType ? (
                            <span className="font-mono text-[11px] text-muted-foreground">{e.targetType}</span>
                          ) : null}
                          <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">{timeAgo(e.createdAt)}</span>
                        </button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <pre className="overflow-x-auto border-t px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">{e.metadata ?? 'No metadata recorded'}</pre>
                      </CollapsibleContent>
                    </Collapsible>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── Packages (view-only) ── */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Packages (view-only)</CardTitle>
              <CardDescription>All advertised slot packages, including inactive ones. Prices are DB-configurable; edit via data seed/admin (no invented prices in code).</CardDescription>
            </CardHeader>
            <CardContent>
              {data.packages.length === 0 ? (
                <EmptyState message="No packages configured." />
              ) : (
                <div className="overflow-hidden rounded-xl border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead className="text-right">Slots</TableHead>
                        <TableHead className="text-right">Price</TableHead>
                        <TableHead>Active</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.packages.map((p) => (
                        <TableRow key={p.code}>
                          <TableCell className="font-mono text-xs font-medium">{p.code}</TableCell>
                          <TableCell className="text-sm">
                            {p.name}
                            {p.description ? <p className="text-[11px] text-muted-foreground">{p.description}</p> : null}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{p.slots}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(p.priceMinor, p.currency)}</TableCell>
                          <TableCell>
                            {p.active ? (
                              <Badge variant="outline" className={TONE_CLASSES.green}>
                                Active
                              </Badge>
                            ) : (
                              <Badge variant="outline" className={TONE_CLASSES.neutral}>
                                Inactive
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* ── Action / preview dialog ── */}
      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open) setDialog(null) }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          {dialog?.kind === 'preview' ? (
            <PreviewDetails c={dialog.campaign} />
          ) : dialog ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {DIALOG_TITLES[dialog.kind]} · {dialog.campaign.refCode}
                </DialogTitle>
                <DialogDescription>{DIALOG_DESCRIPTIONS[dialog.kind]}</DialogDescription>
              </DialogHeader>

              {dialog.kind === 'approve' || dialog.kind === 'reject' || dialog.kind === 'pause' || dialog.kind === 'end' || dialog.kind === 'remove' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="spotlight-action-reason">Reason {reasonRequired ? '(required)' : '(optional)'}</Label>
                  <Textarea
                    id="spotlight-action-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    aria-required={reasonRequired}
                    placeholder={reasonRequired ? 'Explain the decision — shown to the advertiser and audit-logged' : 'Optional note recorded in the audit trail'}
                  />
                </div>
              ) : null}

              {dialog.kind === 'grant' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="spotlight-grant-slots">Complimentary grant — audited</Label>
                    <Input
                      id="spotlight-grant-slots"
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={grantSlots}
                      onChange={(e) => setGrantSlots(e.target.value)}
                      className="w-40"
                    />
                    <p className="text-xs text-muted-foreground">1–1000 slots, added free to the campaign allowance and recorded in the audit trail — never described as paid.</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="spotlight-grant-note">Note (optional)</Label>
                    <Textarea id="spotlight-grant-note" value={grantNote} onChange={(e) => setGrantNote(e.target.value)} rows={2} />
                  </div>
                </div>
              ) : null}

              {dialog.kind === 'priority' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="spotlight-priority">Priority (−100 to 100)</Label>
                  <Input
                    id="spotlight-priority"
                    type="number"
                    min={-100}
                    max={100}
                    step={1}
                    value={priorityValue}
                    onChange={(e) => setPriorityValue(e.target.value)}
                    className="w-40"
                  />
                  <p className="text-xs text-muted-foreground">Current API value: {dialog.campaign.priority}. The queue above shows ordering exactly as the API returns it.</p>
                </div>
              ) : null}

              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(null)} disabled={busy}>
                  Cancel
                </Button>
                <Button onClick={confirmDialog} disabled={busy || !canConfirm} className={dialog.kind === 'reject' || dialog.kind === 'remove' ? 'bg-red-600 text-white hover:bg-red-700' : ''}>
                  {busy ? 'Working…' : CONFIRM_LABELS[dialog.kind]}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
