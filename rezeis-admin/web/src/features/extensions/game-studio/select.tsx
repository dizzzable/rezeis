import type { ComponentPropsWithoutRef } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

// Native WebKit chrome may paint a light control under the panel’s light-on-dark text.
// Retain the native menu and keyboard semantics while rendering the closed control locally.
export function ExtensionSelect({ className, children, ...props }: ComponentPropsWithoutRef<'select'>) {
  return <span className="relative block min-w-0 max-w-full">
    <select {...props} className={cn(
      'h-10 w-full min-w-0 appearance-none truncate rounded-md border border-input bg-background pl-3 pr-9 text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-sm',
      className,
    )}>
      {children}
    </select>
    <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
  </span>
}
