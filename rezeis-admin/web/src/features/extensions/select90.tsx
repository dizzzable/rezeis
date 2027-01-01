import type { ComponentPropsWithoutRef } from 'react'
import { ChevronDown } from 'lucide-react'

// WebKit paints a native light background over the panel's dark field. Keep
// the OS picker and keyboard handling, but draw the closed field in our theme.
export function Select90({ className, ...props }: ComponentPropsWithoutRef<'select'>) {
  return (
    <span className="relative block min-w-0 max-w-full flex-1">
      <select
        {...props}
        className={`${className ?? ''} block min-h-11 w-full min-w-0 appearance-none truncate rounded-lg border bg-background px-3 py-2 pe-10 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 [&>option]:bg-background [&>option]:text-foreground`}
      />
      <ChevronDown aria-hidden className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </span>
  )
}
