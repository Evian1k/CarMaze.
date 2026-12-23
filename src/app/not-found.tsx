import Link from 'next/link'
import { Compass } from 'lucide-react'
import { Button } from '@/frontend/components/ui/button'

/**
 * CARMAZE server-level 404.
 *
 * The application shell lives on `/` (views are hash-routed), so this page is
 * only reached when a visitor requests an unknown server path directly.
 * It keeps the CARMAZE brand and design language instead of the framework
 * default, and routes the visitor back into the product.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-5 bg-background px-4 text-center">
      <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary/10">
        <Compass className="h-10 w-10 text-primary" aria-hidden />
      </span>
      <div>
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-muted-foreground">
          CARMAZE
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Page not found</h1>
      </div>
      <p className="max-w-md text-sm text-muted-foreground">
        The address you opened doesn&apos;t match any CARMAZE page. The platform lives
        at&nbsp;
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/</code>
        &nbsp;and its views navigate from there.
      </p>
      <Button asChild className="cmz-sheen">
        <Link href="/">Go to CARMAZE homepage</Link>
      </Button>
    </main>
  )
}
