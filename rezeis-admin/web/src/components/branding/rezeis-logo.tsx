/**
 * Brand mark for the Rezeis admin panel.
 *
 * The mark is the open R, drawn inline so it takes `currentColor`: white on the
 * dark panel, ink on the light one, with no second asset to keep in step.
 * `web/public/rezeis-logo.svg` is the same shape on a dark tile, for the places
 * that cannot inherit a colour: the PWA icon and push notifications. The
 * favicon, `web/public/rezeis-favicon.svg`, carries the small version.
 *
 * An operator's own logo (`src`) is still rendered as a plain `<img>`.
 *
 * `aria-hidden` is the default since the panel's name is almost always
 * rendered next to it. Pass `alt` when the logo stands alone.
 */
import { cn } from '@/lib/utils'

interface RezeisLogoProps {
  readonly className?: string
  readonly alt?: string
  readonly src?: string | null
  /** Use the wider optical gap when the mark is displayed below 32 px. */
  readonly micro?: boolean
}

/** The mark in a 100×100 box, the same box as the viewBox below. */
const MASTER =
  'M12 8 L88 8 C88 44 51 70 12 70 L12 50 C31 50 53 42 64 28 L12 28 Z M50 66.5 Q60 62.5 68.5 55.5 C80.5 65 88 80 88 94 L68 94 C68 83 61.5 73.5 50 66.5 Z'
const MICRO =
  'M12.5 6.25 L87.5 6.25 C87.5 42 51 68.75 12.5 68.75 L12.5 50 C33 50 55 40 65 25 L12.5 25 Z M51 69.5 Q60.5 65.5 69 59 C80.5 67 87.5 80.5 87.5 93.75 L68.75 93.75 C68.75 84.5 62 75.5 51 69.5 Z'

export function RezeisLogo({ className, alt = '', src, micro = false }: RezeisLogoProps) {
  if (src) {
    return (
      <img
        src={src}
        alt={alt}
        aria-hidden={alt === '' ? true : undefined}
        draggable={false}
        className={cn('select-none', className)}
      />
    )
  }

  return (
    <svg
      viewBox="0 0 100 100"
      role={alt === '' ? undefined : 'img'}
      aria-label={alt === '' ? undefined : alt}
      aria-hidden={alt === '' ? true : undefined}
      className={cn('select-none fill-current', className)}
    >
      <path d={micro ? MICRO : MASTER} />
    </svg>
  )
}
