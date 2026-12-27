/**
 * CardEffectPicker — WEB Reiwa configurator block for the animated card
 * background. Lets the operator pick a ReactBits effect to render behind the
 * subscription card, tune its parameters, set the layer opacity, and preview
 * it live inside a mini card frame.
 *
 * Controlled via three props mirrored from the branding form:
 *   - effect: CardEffectId | 'NONE'
 *   - props: per-effect parameters (merged over defaults)
 *   - opacity: 0.05–1
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useMotionPreference } from '@/lib/motion/use-motion-preference'
import { Check, Heart, RotateCcw, ChevronLeft, ChevronRight, Eye, EyeOff, Pause, Play, GalleryHorizontalEnd } from 'lucide-react'

import {
  CARD_EFFECT_REGISTRY,
  getCardEffectDef,
  getCardEffectDefaults,
} from './card-effect-registry'
import {
  buildCardEffectThumbnailArtwork,
  resolveCardEffectPreviewColors,
} from './card-effect-preview-utils'
import { toColorInputValue, withColorInputValue } from './card-effect-color-input'
import {
  resolveControlLabel,
  resolveOptionLabel,
  type LabelLookup,
} from './card-effect-control-labels'
import { CardEffectPreviewLayer } from './card-effect-preview-runtime'
import './card-effect-preview-runtime.css'
import type { ControlDef } from '@/features/appearance/background-controls'

import { usesStudioMark } from '@/components/reactbits/studio-theme'

const collections = [
  ['all', 'Все', 'All'],
  ['starred', 'Избранное', 'Favorites'],
  ['classic', 'Классика', 'Classic'],
  ['materials', 'Материалы', 'Materials'],
  ['nature', 'Природа', 'Nature'],
  ['space', 'Космос', 'Space'],
  ['tech', 'Технологии', 'Tech'],
  ['brand', 'Бренд', 'Brand'],
] as const
const categories: Record<string, string> = {
  studioLiquidGlass: 'materials',
  studioFlutedGlass: 'materials',
  studioLiquidMetal: 'materials',
  studioHolographic: 'materials',
  studioDiamond: 'materials',
  studioPearl: 'materials',
  studioCarbon: 'materials',
  studioBrushedGold: 'materials',
  studioWater: 'nature',
  studioOcean: 'nature',
  studioRainGlass: 'nature',
  studioClouds: 'nature',
  studioLava: 'nature',
  studioInkFlow: 'nature',
  studioSandDunes: 'nature',
  studioGodRays: 'nature',
  studioNebula: 'space',
  studioSupernova: 'space',
  studioWormhole: 'space',
  studioSolarFlare: 'space',
  studioPlanetHorizon: 'space',
  studioQuantumField: 'space',
  studioSmokeRing: 'space',
  studioMeteorShower: 'space',
  studioNeuroNoise: 'tech',
  studioCircuitBoard: 'tech',
  studioVoronoi: 'tech',
  studioTopography: 'tech',
  studioDataStream: 'tech',
  studioHexShield: 'tech',
  studioDotOrbit: 'tech',
  studioColorPanels: 'tech',
  studioGemSmoke: 'brand',
  studioMetalLogo: 'brand',
  studioNeonLogo: 'brand',
  studioParticleLogo: 'brand',
  studioLogoPattern: 'brand',
  studioEmbossedLogo: 'brand',
  studioHeatmap: 'brand',
  studioPulsingBorder: 'brand',
}

const favoritesKey = 'reiwa.shader.favorites.v1'
function readFavorites(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && getCardEffectDef(id)) : []
  } catch { return [] }
}

interface CardEffectPickerProps {
  effect: string
  props: Record<string, unknown>
  opacity: number
  onEffectChange: (effect: string) => void
  onPropsChange: (props: Record<string, unknown>) => void
  onOpacityChange: (opacity: number) => void
  /** Render the actual selected renderer in its tile, rather than only artwork. */
  livePreview?: boolean
  renderSample?: (id: string, values: Record<string, unknown>, opacity: number) => ReactNode
}

/** One picker for global artwork, per-plan assignments, slots and the storefront. */
export function CardEffectPicker({
  effect,
  props,
  opacity,
  onEffectChange,
  onPropsChange,
  onOpacityChange,
  livePreview = false,
  renderSample,
}: CardEffectPickerProps) {
  const { t, i18n } = useTranslation()
  const words = (key: string, ru: string, en: string) => t('brandingPage.shaderStudio.' + key, {
    defaultValue: i18n.language.startsWith('ru') ? ru : en,
  })
  const [slide, setSlide] = useState<number | null>(null)
  const [cycling, setCycling] = useState(false)
  const [artOnly, setArtOnly] = useState(false)
  const reduced = useMotionPreference()
  const [query, search] = useState('')
  const [group, setGroup] = useState('all')
  const [favorites, setFavorites] = useState(readFavorites)
  function toggle() {
    const ids = favorites
    const next = ids.includes(effect) ? ids.filter(id => id !== effect) : [...ids, effect]
    setFavorites(next)
    try { localStorage.setItem(favoritesKey, JSON.stringify(next)) } catch { /* session only */ }
  }
  // Updating an active slider must not re-translate or rebuild a hundred
  // inactive palettes. Lazy dictionary updates still change t.
  const tiles = useMemo(() => CARD_EFFECT_REGISTRY.map(e => {
    const title = t('brandingPage.cardEffects.' + e.id, { defaultValue: e.name })
    const artwork = buildCardEffectThumbnailArtwork(
      resolveCardEffectPreviewColors(e.id, getCardEffectDefaults(e.id)),
    )
    return { id: e.id, title, artwork, search: (title + ' ' + e.name + ' ' + e.id).toLowerCase() }
  }), [t])
  const filter = query.trim().toLowerCase()
  const visible = tiles.filter(e => {
    const collection = categories[e.id] ?? 'classic'
    if (group === 'starred' ? !favorites.includes(e.id) : group !== 'all' && collection !== group) return false
    return e.search.includes(filter)
  })
  const candidate = slide !== null && livePreview ? visible[slide] : undefined
  const candidateProps = useMemo(() => candidate && candidate.id !== effect
    ? getCardEffectDefaults(candidate.id) : props, [candidate, effect, props])
  useEffect(() => {
    if (!cycling || !candidate || reduced || visible.length < 2) return
    const timer = window.setInterval(() => {
      if (!document.hidden) setSlide(current => current === null ? null : (current + 1) % visible.length)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [cycling, candidate, reduced, visible.length])
  const def = effect !== 'NONE' ? getCardEffectDef(effect) : undefined
  const mergedProps = useMemo(
    () => (def ? { ...getCardEffectDefaults(effect), ...props } : {}),
    [def, effect, props],
  )

  const handleSelect = (id: string) => {
    if (id === effect) return
    onEffectChange(id)
    // Load fresh defaults for the newly picked effect.
    onPropsChange(id === 'NONE' ? {} : getCardEffectDefaults(id))
  }

  const handleProp = (prop: string, value: unknown) => {
    onPropsChange({ ...mergedProps, [prop]: value })
  }

  return (
    <>
      <div className="space-y-2" data-shader-library="">
        <div className="flex items-center gap-3">
          <Input type="search" value={query} onChange={(e) => search(e.target.value)}
            aria-label={words('search', 'Поиск фона', 'Find a background')}
            placeholder={words('placeholder', 'Поиск по названию или ID', 'Search by name or ID')} />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{visible.length} / {CARD_EFFECT_REGISTRY.length}</span>
          {renderSample && livePreview && visible.length > 0 && (
            <Dialog open={!!candidate} onOpenChange={open => {
              setSlide(open ? Math.max(0, visible.findIndex(e => e.id === effect)) : null)
              setCycling(false)
              setArtOnly(false)
            }}>
              <DialogTrigger asChild>
                <Button type="button" size="sm" variant="outline" aria-label={words('present', 'Просмотр коллекции', 'Preview collection')} data-shader-tour="">
                  <GalleryHorizontalEnd /><span className="hidden sm:inline">{words('tour', 'Просмотр', 'Preview')}</span>
                </Button>
              </DialogTrigger>
              {candidate && slide !== null && (
                <DialogContent className="max-w-[min(94vw,30rem)] rounded-xl p-5" data-shader-slide={candidate.id}>
                  <DialogTitle className="pr-8">{candidate.title}</DialogTitle>
                  <DialogDescription>{words('sample', 'Просмотр не меняет настройки. Нажмите «Выбрать», чтобы добавить фон в черновик.', 'Previewing leaves your settings unchanged. Choose a background to add it to the draft.')}</DialogDescription>
                  {artOnly
                    ? <div className="relative aspect-video overflow-hidden rounded-xl bg-muted">
                      <CardEffectPreviewLayer effect={candidate.id} props={candidateProps} opacity={1} />
                    </div>
                    : renderSample(candidate.id, candidateProps, opacity)}
                  <div className="flex items-center justify-between gap-1">
                    <Button type="button" size="icon" variant="outline" aria-label={words('prev', 'Предыдущий фон', 'Previous background')}
                      onClick={() => setSlide((slide + visible.length - 1) % visible.length)}><ChevronLeft /></Button>
                    <span className="text-xs tabular-nums">{slide + 1} / {visible.length}</span>
                    <Button type="button" size="icon" variant="outline" aria-label={words('next', 'Следующий фон', 'Next background')}
                      onClick={() => setSlide((slide + 1) % visible.length)}><ChevronRight /></Button>
                    <Button type="button" size="icon" variant="outline" aria-pressed={artOnly} aria-label={words('art', 'Только фон', 'Artwork only')}
                      onClick={() => setArtOnly(!artOnly)}>{artOnly ? <EyeOff /> : <Eye />}</Button>
                    {!reduced && visible.length > 1 && <Button type="button" size="sm" variant="outline" data-shader-play="" onClick={() => setCycling(!cycling)}>
                      {cycling ? <Pause /> : <Play />}{cycling ? words('stop', 'Пауза', 'Pause') : words('play', 'Автопоказ', 'Slideshow')}
                    </Button>}
                  </div>
                  <Button type="button" data-shader-apply="" onClick={() => { handleSelect(candidate.id); setSlide(null); setCycling(false) }}>
                    {words('apply', 'Выбрать', 'Choose')}
                  </Button>
                </DialogContent>
              )}
            </Dialog>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {collections.map(([key, ru, en]) => (
            <button type="button" key={key} aria-pressed={key === group}
              className="rounded-md border px-2 py-1.5 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/10"
              onClick={() => { setGroup(key) }}>
              {words(key, ru, en)}
            </button>
          ))}
        </div>
        {visible.length === 0 && <p className="text-sm text-muted-foreground">
          {group === 'starred' ? words('empty', 'Выберите фон и нажмите на сердце рядом с названием.', 'Choose a background and press the heart next to its name.') : words('absent', 'Попробуйте другое название или категорию.', 'Try another name or category.')}
        </p>}
      </div>
      {/* Keep the scroll height off the grid. WebKit otherwise shrinks the
          implicit rows below their aspect-ratio tiles, overlapping hit areas. */}
      <div className="max-h-80 overflow-y-auto overscroll-contain p-1">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(126px,100%),1fr))] gap-2">
        <button
          type="button"
          onClick={() => handleSelect('NONE')}
          aria-label={t('brandingPage.cardEffects.NONE')}
          className={`relative flex aspect-video items-center justify-center rounded-lg border bg-muted/30 text-[10px] font-medium text-muted-foreground transition-all hover:scale-[1.03] ${
            effect === 'NONE' ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/40'
          }`}
        >
          {t('brandingPage.cardEffects.NONE')}
          {effect === 'NONE' && (
            <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-2.5" />
            </span>
          )}
        </button>
        {visible.map((e) => {
          const isActive = effect === e.id
          const thumbnailArtwork = isActive
            ? buildCardEffectThumbnailArtwork(resolveCardEffectPreviewColors(e.id, mergedProps))
            : e.artwork
          return (
            <button
              key={e.id}
              data-shader-choice={e.id}
              aria-pressed={isActive}
              type="button"
              onClick={() => handleSelect(e.id)}
              aria-label={e.title}
              title={e.title}
              className={`relative aspect-video overflow-hidden rounded-lg border bg-zinc-950 transition-all hover:scale-[1.03] ${
                isActive ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/40'
              }`}
            >
              {/* Every tile has a stable palette fallback. The actively edited
                  card can additionally show its *actual* renderer, so the
                  operator does not have to infer an animation from a generic
                  gradient. All unselected tiles remain GPU-free. */}
              <div
                aria-hidden="true"
                data-card-effect-thumbnail
                data-card-effect-thumbnail-active={isActive ? 'true' : 'false'}
                className={`pointer-events-none absolute inset-0 ${
                  isActive ? 'card-effect-preview__picker-artwork' : ''
                }`}
                style={{ backgroundImage: thumbnailArtwork }}
              />
              {(!isActive || !livePreview || candidate) && (
                <img src={'/shader-studio/' + e.id + '.jpg'} alt="" loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 size-full object-cover" />
              )}
              {isActive && livePreview && !candidate && (
                <div
                  data-card-effect-thumbnail-renderer
                  className="pointer-events-none absolute inset-0"
                >
                  <CardEffectPreviewLayer
                    effect={e.id}
                    props={mergedProps}
                    opacity={opacity}
                  />
                </div>
              )}
              <span className="absolute inset-x-0 bottom-0 bg-black/55 px-1 py-0.5 text-center text-[11px] font-medium text-white">
                {e.title}
              </span>
              {isActive && (
                <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-2.5" />
                </span>
              )}
            </button>
          )
        })}
      </div>
      </div>

      {def && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <strong className="mr-auto text-sm">{t('brandingPage.cardEffects.' + effect, { defaultValue: def.name })}</strong>
            <button type="button" className="rounded-md border p-2 text-primary" aria-pressed={favorites.includes(effect)}
              aria-label={words('fav', 'Добавить в избранное или убрать', 'Toggle favorite')} onClick={toggle}>
              <Heart className="size-4" fill={favorites.includes(effect) ? 'currentColor' : 'none'} />
            </button>
            <button type="button" className="flex items-center gap-1 rounded-md border p-2 text-xs"
              onClick={() => { onPropsChange(getCardEffectDefaults(effect)); onOpacityChange(1) }}>
              <RotateCcw className="size-3" />{words('reset', 'Сбросить параметры', 'Reset settings')}
            </button>
          </div>
          {usesStudioMark(effect) && <p className="text-xs text-muted-foreground">
            {words('mark', 'Используется логотип карточки или проекта. Лучше всего подходит прозрачный PNG. Если файл недоступен, появится знак Reiwa.', 'Uses the card or project logo. A transparent PNG works best. If unavailable, the Reiwa mark is used.')}
          </p>}
          <p className="text-[11px] text-muted-foreground">
            {t('brandingPage.sections.cardEffect.previewHint')}
          </p>

          {/* Opacity */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t('brandingPage.sections.cardEffect.opacity')}</Label>
              <span className="font-mono text-xs text-muted-foreground">{(opacity * 100).toFixed(0)}%</span>
            </div>
            <Slider
              value={[opacity]}
              min={0.05}
              max={1}
              step={0.05}
              onValueChange={(v: number[]) => onOpacityChange(v[0] ?? 1)}
              aria-label={t('brandingPage.sections.cardEffect.opacity')}
            />
          </div>

          {/* Dynamic per-effect controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {def.controls.filter(control => !(categories[effect] && mergedProps.themeColors === true && control.prop === 'colors')).map((control) => (
              <DynamicControl
                key={control.prop}
                effect={effect}
                control={control}
                value={mergedProps[control.prop]}
                onChange={(v) => handleProp(control.prop, v)}
              />
            ))}
          </div>
        </>
      )}
    </>
  )
}

// ── Control renderers (slider / color / colorArray / rgbColor / toggle) ───────

function DynamicControl({
  effect,
  control,
  value,
  onChange,
}: {
  effect: string
  control: ControlDef
  value: unknown
  onChange: (v: unknown) => void
}) {
  const { t } = useTranslation()
  const lookup: LabelLookup = (key, fallback) => t(key, { defaultValue: fallback })
  const label = resolveControlLabel(lookup, effect, control)
  switch (control.type) {
    case 'slider':
      return <SliderControl control={control} label={label} value={value as number} onChange={onChange} />
    case 'color':
      return <ColorControl control={control} label={label} value={value as string} onChange={onChange} />
    case 'colorArray':
      return <ColorArrayControl control={control} label={label} value={value as string[]} onChange={onChange} />
    case 'rgbColor':
      return <RgbColorControl control={control} label={label} value={value as number[]} onChange={onChange} />
    case 'toggle':
      return <ToggleControl control={control} label={label} value={value as boolean} onChange={onChange} />
    case 'select':
      return (
        <SelectControl
          control={control}
          label={label}
          optionLabel={(option) => resolveOptionLabel(lookup, control.prop, option)}
          value={value as string}
          onChange={onChange}
        />
      )
    case 'text':
      return <TextControl control={control} label={label} value={value as string} onChange={onChange} />
    default:
      return null
  }
}

interface ControlRenderProps {
  control: ControlDef
  /** Already translated — see `resolveControlLabel`. */
  label: string
  onChange: (v: unknown) => void
}

function TextControl({ control, label, value, onChange }: ControlRenderProps & { value: string }) {
  const v = typeof value === 'string' ? value : (control.default as string)
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <Input
        value={v}
        // Bounded because this string is walked every frame — a pasted essay
        // would turn a background into a stutter. The ceiling is generous for
        // anything anyone would legitimately put on a card.
        maxLength={control.maxLength ?? 64}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 text-xs"
        aria-label={label}
      />
    </div>
  )
}

function SelectControl({
  control,
  label,
  optionLabel,
  value,
  onChange,
}: ControlRenderProps & { optionLabel: (option: string) => string; value: string }) {
  const options = control.options ?? []
  const v = typeof value === 'string' && options.includes(value) ? value : (control.default as string)
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <Select value={v} onValueChange={(next) => onChange(next)}>
        <SelectTrigger className="h-7 text-xs" aria-label={label}>
          {/* The trigger renders the option's translated text rather than
              `<SelectValue />`, which would echo the raw stored value. */}
          <SelectValue>{optionLabel(v)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt} value={opt} className="text-xs">{optionLabel(opt)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function SliderControl({ control, label, value, onChange }: ControlRenderProps & { value: number }) {
  const v = typeof value === 'number' ? value : (control.default as number)
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <span className="font-mono text-[10px] text-muted-foreground">{v}</span>
      </div>
      <Slider
        value={[v]}
        min={control.min ?? 0}
        max={control.max ?? 1}
        step={control.step ?? 0.1}
        onValueChange={(arr: number[]) => onChange(arr[0] ?? v)}
        aria-label={label}
      />
    </div>
  )
}

function ColorControl({ control, label, value, onChange }: ControlRenderProps & { value: string }) {
  const v = typeof value === 'string' ? value : (control.default as string)
  return (
    <div className="flex items-center justify-between">
      <Label className="text-xs">{label}</Label>
      <input
        type="color"
        // Was `/^#[0-9a-fA-F]{6}$/.test(v) ? v : '#ffffff'`, which showed white
        // for anything carrying alpha and then wrote a six-digit hex over it.
        value={toColorInputValue(v)}
        onChange={(e) => onChange(withColorInputValue(v, e.target.value))}
        className="h-7 w-10 cursor-pointer rounded border"
        aria-label={label}
      />
    </div>
  )
}

function ColorArrayControl({ control, label, value, onChange }: ControlRenderProps & { value: string[] }) {
  const colors = Array.isArray(value) ? value : (control.default as string[])
  const count = control.count ?? colors.length
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <div className="flex gap-2">
        {Array.from({ length: count }).map((_, i) => (
          <input
            key={i}
            type="color"
            // `pixelCard.colors` ships an alpha ramp (1 / 0.8 / 0.6). The old
            // hex-only guard rendered all three swatches as `#ffffff` and the
            // first click flattened the ramp to opaque white for good.
            value={toColorInputValue(colors[i])}
            onChange={(e) => {
              const next = [...colors]
              next[i] = withColorInputValue(colors[i], e.target.value)
              onChange(next)
            }}
            className="h-7 w-9 cursor-pointer rounded border"
            aria-label={`${label} ${i + 1}`}
          />
        ))}
      </div>
    </div>
  )
}

function RgbColorControl({ control, label, value, onChange }: ControlRenderProps & { value: number[] }) {
  const rgb = Array.isArray(value) && value.length === 3 ? value : (control.default as number[])
  const toHex = (c: number[]) =>
    '#' + c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')
  const fromHex = (hex: string): number[] => {
    const h = hex.replace('#', '')
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255]
  }
  return (
    <div className="flex items-center justify-between">
      <Label className="text-xs">{label}</Label>
      <input
        type="color"
        value={toHex(rgb)}
        onChange={(e) => onChange(fromHex(e.target.value))}
        className="h-7 w-10 cursor-pointer rounded border"
        aria-label={label}
      />
    </div>
  )
}

function ToggleControl({ control, label, value, onChange }: ControlRenderProps & { value: boolean }) {
  const v = typeof value === 'boolean' ? value : (control.default as boolean)
  return (
    <div className="flex items-center justify-between">
      <Label className="text-xs">{label}</Label>
      <Switch checked={v} onCheckedChange={(c) => onChange(c)} aria-label={label} />
    </div>
  )
}
