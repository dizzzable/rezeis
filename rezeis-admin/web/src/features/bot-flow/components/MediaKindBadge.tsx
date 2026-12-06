import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

import type { ScreenMediaKind } from '../media-kind'

/** Russian fallbacks: the dictionaries load asynchronously. */
const DEFAULT_LABEL: Record<ScreenMediaKind, string> = {
  photo: 'Фото',
  video: 'Видео',
  animation: 'GIF',
  document: 'Документ: бот покажет текст',
}

/**
 * The label of a screen's media kind — how the bot will send it — so a video
 * or GIF screen reads as one on the canvas, in the inspector and in the list.
 */
function useMediaKindLabel(): (kind: ScreenMediaKind) => string {
  const { t } = useTranslation()
  return (kind) => t(`botFlow.fields.mediaKind.${kind}`, { defaultValue: DEFAULT_LABEL[kind] })
}

interface MediaKindBadgeProps {
  readonly kind: ScreenMediaKind
  readonly className?: string
}

/** A small pill over a media preview saying what the bot sends. */
export function MediaKindBadge({ kind, className }: MediaKindBadgeProps) {
  const label = useMediaKindLabel()
  return (
    <span
      className={cn(
        'pointer-events-none rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white',
        className,
      )}
      data-media-kind={kind}
    >
      {label(kind)}
    </span>
  )
}
