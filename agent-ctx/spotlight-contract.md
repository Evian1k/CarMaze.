# CARMAZE SPOTLIGHT — Frontend Integration Contract (frozen)

Backend is COMPLETE and typechecked. Do NOT modify backend files. Consume these endpoints exactly.

## Conventions (follow the codebase exactly)
- Fetch: `apiGet<T>`, `apiSend<T>(url, method, body)` from `@/lib/client`; uploads `apiUpload<T>(url, formData)` (appends `file`, `kind`, `purpose` fields)
- Toasts: `import { toast } from 'sonner'`
- Motion: framer-motion; reuse primitives from `@/components/motion/reveal` (Reveal, Stagger, WordRise, etc.) — all useReducedMotion-aware
- UI: shadcn/ui components from `@/components/ui/*` (button, card, badge, dialog, input, textarea, select, tabs, table, progress, separator, alert, label, switch, dropdown-menu, skeleton, tooltip)
- Icons: lucide-react
- Colors: emerald/gold tokens — `--primary` emerald, `--gold`/`--accent` #d9b878; dark surfaces `#141613`/`#202421`/`bg-brand-deep`. NO indigo/blue.
- Navigation: `navigate('view/param')` hash router helper from `@/lib/client`
- Auth state: `useAuth()` zustand store from `@/stores/auth`
- Money: integer minor units; format `(amountMinor/100).toLocaleString()` + currency
- Dates: `.toISOString()` over the wire; format with `Intl.DateTimeFormat('en-KE', ...)` or toLocaleString

## Endpoints

### GET /api/spotlight/current  (public, no-store)
```ts
type SpotlightState = {
  active: {
    slotId: string
    startsAt: string  // ISO
    endsAt: string    // ISO
    campaign: {
      refCode: string
      title: string
      message: string
      ctaLabel: string
      destinationUrl: string  // e.g. "#/vehicle-detail/xxx" or "#/showrooms/orgId"
      mediaKind: 'VIDEO' | 'IMAGE'
      mediaUrl: string        // /api/spotlight/media/<name> (mp4 or image)
      posterUrl: string | null
      org: { id: string; name: string; logoUrl: string | null; verified: boolean; type: 'DEALER'|'GARAGE'|'SUPPLIER' }
    }
  } | null
  serverTime: string  // ISO — use to correct client clock skew for progress
  settings: { slotMinutes: number; rotationEnabled: boolean }
}
```
`active: null` → no eligible ad → homepage shows normal hero. Poll/refetch at `endsAt` (+1.5s buffer). Refetch on `visibilitychange` if data older than 30s.

### POST /api/spotlight/track
body `{ slotId: string, event: 'IMPRESSION' | 'CLICK' }` → `{ ok, counted }`
- IMPRESSION: fire once per slotId after ~1.2s dwell. Server dedupes per visitor.
- CLICK: fire right before navigating to `destinationUrl` (await it, then `navigate()`).

### GET /api/spotlight/packages  (auth required)
→ `{ packages: [{ code, name, slots, priceMinor, currency, description, active, sortRank }] }`

### GET /api/spotlight/campaigns?orgId=<orgId>  (auth; org OWNER/MANAGER)
```ts
→ {
  campaigns: SpotCampaign[],
  eligibility: { eligible: boolean, reason?: string, message?: string, orgId?, orgName?, orgType?, verified?, orgStatus? },
  packages: Package[],
  current: { slotId, startsAt, endsAt, refCode } | null,
  openInvoices: [{ id, refCode, amountMinor, currency, issuedAt }],
}
type SpotCampaign = {
  id, refCode, title, message, ctaLabel, destinationUrl,
  mediaKind: 'VIDEO'|'IMAGE', mediaUrl, posterUrl, durationMs,
  status: 'DRAFT'|'PENDING_REVIEW'|'APPROVED'|'REJECTED'|'PAUSED'|'CANCELLED'|'ENDED',
  statusReason, reviewedByName, reviewedAt, submittedAt, priority,
  packageCode, slotsTotal, slotsUsed, slotsRemaining,
  paymentStatus: 'UNPAID'|'PENDING'|'PAID', compGranted,
  scheduledStartsAt, lastShownAt, impressions, clicks, ctr /* 0.1 precision % | null */,
  createdAt, updatedAt
}
```
When `eligibility.eligible === false` show an honest empty-state (reason/message) instead of the manager.

### POST /api/spotlight/campaigns
body `{ orgId, title (6-80), message (10-180), ctaLabel (2-24), destinationUrl, mediaKind: 'VIDEO'|'IMAGE', mediaUrl, posterUrl?, durationMs? }`
→ 201 `{ campaign }`; errors: 403 SPOTLIGHT_INELIGIBLE / NO_ORG_MEMBERSHIP, 400 MEDIA_NOT_OWNED|INVALID_DESTINATION|POSTER_REQUIRED|MEDIA_KIND_MISMATCH|VALIDATION_ERROR, 429 RATE_LIMITED
Media must first be uploaded: `apiUpload('/api/upload', fd)` with `kind: 'spotlight'` (fd: file + kind + purpose='spotlight-campaign') → returns `{ url, name, kind: 'VIDEO'|'IMAGE', scanStatus, viewable, durationMs? }`. Use returned `url` as mediaUrl/posterUrl; use returned `durationMs` for videos. If `viewable === false` (video awaiting scan) show honest "pending malware scan verification" state.

### GET /api/spotlight/campaigns/[id]  (auth; own org or staff)
→ `{ campaign: SpotCampaign & { org }, slots: [{ id, startsAt, endsAt, status: 'ACTIVE'|'COMPLETED'|'SKIPPED' }], openInvoice | null }`
slots = scheduled advertising time + history (desc).

### PATCH /api/spotlight/campaigns/[id]
body one of:
- `{ action: 'update', title?, message?, ctaLabel?, destinationUrl?, mediaKind?, mediaUrl?, posterUrl?, durationMs? }` (DRAFT/REJECTED only)
- `{ action: 'submit' }` (DRAFT/REJECTED → PENDING_REVIEW)
- `{ action: 'pause', reason? }` (APPROVED → PAUSED)
- `{ action: 'resume' }` (PAUSED → APPROVED)
- `{ action: 'cancel', reason? }` (→ CANCELLED)
Errors: 409 INVALID_STATE with human message — toast it.

### POST /api/spotlight/campaigns/[id]/purchase
body `{ orgId, packageCode }` → 201 `{ invoiceId, invoiceRef, amountMinor, currency, paymentStatus: 'PENDING', message }` | 409 `{ error: 'INVOICE_EXISTS', invoiceId, invoiceRef, message }`
After purchase, pay via EXISTING endpoint `apiSend('/api/billing/mpesa/stkpush', 'POST', { invoiceId, phone })` (already exists — do not recreate; if M-Pesa unconfigured it returns 501 MPESA_NOT_CONFIGURED — show honest message, campaign displays "Awaiting payment").

### GET /api/admin/spotlight  (staff only)
→ `{ settings, current, queue, pending[], campaigns[], stats, recentSlots[], recentAudit[], packages[] }`
- queue item: `{ id, refCode, title, org{name,verified,type}, slotsRemaining, paymentStatus, compGranted, priority, lastShownAt, isNext }`
- pending item: campaign fields + org + submittedAt
- stats: `{ byStatus, impressions, clicks, slotsTotal, slotsUsed, slotsLast7d, overallCtr }`
- recentSlots: `{ id, campaignRef, campaignTitle, orgId, startsAt, endsAt, status }`
- recentAudit: `{ id, action, actorName, targetType, targetId, metadata, createdAt }`
- packages (ALL incl inactive): `{ code, name, slots, priceMinor, currency, description, active, sortRank }`

### PATCH /api/admin/spotlight/settings  (ADMIN|FOUNDER only)
body `{ slotMinutes?: 1..240, rotationEnabled?: boolean }` → `{ settings }`

### PATCH /api/admin/spotlight/campaigns/[id]  (staff)
- `{ action: 'approve', reason? }` / `{ action: 'reject', reason /* REQUIRED */ }` (PENDING_REVIEW)
- `{ action: 'pause', reason? }` / `{ action: 'resume' }` / `{ action: 'end', reason? }` / `{ action: 'remove', reason /* REQUIRED */ }`
- `{ action: 'grant-slots', slots: 1..1000, note? }` (complimentary — honest label "Admin grant", never "paid")
- `{ action: 'set-priority', priority: -100..100 }` / `{ action: 'set-schedule', scheduledStartsAt: ISO|null }`
Error 403 SELF_APPROVAL_BLOCKED possible (staff who manages that org).

## Media serving
- `/api/spotlight/media/<name>` — public; video supports HTTP Range; 423 SCAN_PENDING while video awaits scan/approval; images always OK (magic-byte enforced). Videos: MP4 only, ≤45s (server-parsed), ≤48MB. Images jpg/png/webp ≤8MB.

## Destination URL vocabulary (for the advertiser destination picker)
- Own vehicle: `#/vehicle-detail/<vehicleId>` (fetch own published vehicles via `apiGet('/api/vehicles?mine=1&status=PUBLISHED')` if needed — check existing portal inventory calls first and reuse them)
- Dealer storefront: `#/showrooms/<orgId>`
- Garage storefront: `#/garages/<orgId>`
- Supplier catalogue: `#/supply?org=<orgId>`
- Dealer listings: `#/cars?org=<orgId>`
Server validates ownership; show the human error on 400 INVALID_DESTINATION.

## HARD RULES (all agents)
- Do NOT touch: prisma/, src/lib/spotlight.ts, src/lib/video-meta.ts, src/app/api/** (backend frozen)
- Do NOT fabricate data: no fake impressions/clicks/payments/verified badges. Render real API values only; zeros are fine.
- Honest payment states: UNPAID/PENDING → "Awaiting payment" badge; PAID → "Paid"; compGranted → "Admin grant".
- Reduced motion: respect `useReducedMotion()`; no autoplay video for those users (use poster image).
- No layout shift: ad layers are absolutely positioned inside fixed-height hero containers.
- Accessibility: aria-labels on controls, keyboard reachable, "Sponsored" clearly labelled, alt text.
- After your edits run: `bun run lint` and `bunx tsc --noEmit` — fix your own errors only. Do NOT run dev server or seed.
