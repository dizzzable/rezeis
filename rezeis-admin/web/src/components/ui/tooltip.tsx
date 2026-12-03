import * as React from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '@/lib/utils'
import { TOOLTIP_MOTION } from './overlay-motion'

const TooltipProvider = TooltipPrimitive.Provider

const Tooltip = TooltipPrimitive.Root

const TooltipTrigger = TooltipPrimitive.Trigger

/**
 * The tooltip's zoom-and-slide in and out stops for anyone whose system asks
 * for less motion: every class that animates it is `motion-safe:`, the same rule
 * as every overlay in `overlay-motion.ts`, so under reduce-motion it has no
 * animation to wait for in either direction and Radix shows and removes the tip
 * at once. (It used to be `motion-reduce:animate-none` twice, the closed state
 * needing its own because `data-[state=closed]:animate-out` outranked the plain
 * one on specificity; with nothing emitted outside `no-preference` there is no
 * contest to win.) The panel's own animations switch needs nothing here:
 * `data-animations="off"` already collapses every CSS animation.
 */
const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 4, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      className={cn(
        'z-50 overflow-hidden rounded-md border bg-popover px-2.5 py-1 text-xs font-medium text-popover-foreground shadow-lg',
        TOOLTIP_MOTION,
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
))
TooltipContent.displayName = TooltipPrimitive.Content.displayName

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
