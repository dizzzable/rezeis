import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionPreference } from '@/lib/motion/use-motion-preference';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Columns2,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Shuffle,
  Star,
  Trash2,
} from 'lucide-react';
import { usePlans } from '@/features/plans/plans-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  creationEffects,
  removalEffects,
  defaultStudio,
  defaultTrack,
  MAX_RULES,
  type EffectId,
  type Display,
  type Origin,
  type MotionTrack,
  type MotionKind,
  type MotionRule,
  type MotionStudio,
  defaultInterfaceMotion,
  type InterfaceMotion,
} from '@/lib/motion-studio';
import { MotionLayer } from '@/lib/motion/motion-layer';
import { accentColor, motionSelection, palette, type Selection } from '@/lib/motion/selection';
import { BrandingPreview } from './branding-preview';
import type { BrandingFormDraft } from './branding-form-schema';

const labels: Record<EffectId, [string, string]> = {
  none: ['Без анимации', 'No animation'],
  classic: ['Классика', 'Classic'],
  matrix: ['Матрица', 'Matrix'],
  particles: ['Частицы', 'Particles'],
  glass: ['Стекло', 'Glass'],
  neon: ['Неон', 'Neon'],
  blueprint: ['Чертёж', 'Blueprint'],
  liquid: ['Жидкость', 'Liquid'],
  hologram: ['Голограмма', 'Hologram'],
  pixel: ['Пиксели', 'Pixel'],
  energy: ['Энергия', 'Energy'],
  origami: ['Оригами', 'Origami'],
  portal: ['Портал', 'Portal'],
  scanner: ['Сканер', 'Scanner'],
  quantum: ['Квант', 'Quantum'],
  minimal: ['Минимализм', 'Minimal'],
  iris: ['Диафрагма', 'Iris'],
  blinds: ['Жалюзи', 'Blinds'],
  constellation: ['Созвездие', 'Constellation'],
  ripple: ['Рябь', 'Ripple'],
  zip: ['Молния', 'Zipper'],
  dust: ['Пыль', 'Dust'],
  blackHole: ['Чёрная дыра', 'Black hole'],
  shatter: ['Осколки', 'Shatter'],
  burn: ['Сгорание', 'Burn'],
  glitch: ['Помехи', 'Glitch'],
  paper: ['Бумага', 'Paper'],
  shredder: ['Шредер', 'Shredder'],
  vapor: ['Пар', 'Vapor'],
  pixelCollapse: ['Распад пикселей', 'Pixel collapse'],
  fold: ['Сгиб', 'Fold'],
  vortex: ['Вихрь', 'Vortex'],
  freeze: ['Заморозка', 'Freeze'],
  eclipse: ['Затмение', 'Eclipse'],
  split: ['Разрез', 'Split'],
  domino: ['Домино', 'Domino'],
  crt: ['Кинескоп', 'CRT'],
  wind: ['Ветер', 'Wind'],
};

type Words = (key: string, ru: string, en: string) => string;
// Native menu surfaces can ignore background-color while keeping the
// operator's foreground (WebKit). Keep the native picker and style its face.
function StudioSelect({ compact, ...props }: ComponentProps<'select'> & { compact?: boolean }) {
  return (
    <span className={cn('relative block min-w-0', !compact && 'w-full')}>
      <select
        {...props}
        className={cn(
          'appearance-none border bg-background pl-2 pr-7 text-sm text-foreground',
          compact ? 'h-9 rounded-md' : 'min-h-10 w-full min-w-0 rounded-lg',
        )}
      />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-foreground"
      />
    </span>
  );
}

function EffectColor({ value, update }: { value: string; update: (next: string) => void }) {
  const [native] = useState(() => {
    if (typeof document === 'undefined') return false;
    const input = document.createElement('input');
    input.type = 'color';
    return input.type === 'color';
  });
  const [draft, setDraft] = useState<string | null>(null);
  if (native) {
    return (
      <input
        id="motion-color"
        type="color"
        value={value}
        className="h-8 w-10 cursor-pointer rounded"
        onChange={(e) => update(e.target.value)}
      />
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <span className="size-5 rounded border" aria-hidden="true" style={{ backgroundColor: value }} />
      <input
        id="motion-color"
        type="text"
        spellCheck={false}
        autoComplete="off"
        className="h-8 w-24 rounded border bg-background px-2 font-mono text-sm text-foreground"
        maxLength={7}
        value={draft ?? value}
        aria-invalid={draft !== null && !/^#?[0-9a-f]{6}$/i.test(draft)}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          if (/^#?[0-9a-f]{6}$/i.test(next)) update(next.startsWith('#') ? next : '#' + next);
        }}
        onBlur={() => setDraft(null)}
      />
    </span>
  );
}
function Setting({
  label,
  value,
  update,
}: {
  label: string;
  value: boolean;
  update: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm font-medium">
      {label}
      <Switch aria-label={label} checked={value} onCheckedChange={update} />
    </label>
  );
}
function Slider({
  text,
  value,
  max,
  min = 0,
  step = 1,
  formatted,
  update,
}: {
  text: string;
  value: number;
  max: number;
  min?: number;
  step?: number;
  formatted?: string;
  update: (value: number) => void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="flex items-center justify-between gap-2">
        {text}
        <span className="shrink-0 font-mono text-xs">{formatted ?? value}</span>
      </span>
      <input
        type="range"
        aria-label={text}
        min={min}
        max={max}
        step={step}
        value={value}
        className="h-6 w-full min-w-0 cursor-pointer accent-primary"
        onChange={(e) => update(Number(e.target.value))}
      />
    </label>
  );
}
// Static samples use a synthetic surface. No extra live WebGL contexts.
function Sample({ effect, kind, primary }: { effect: EffectId; kind: MotionKind; primary: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let stale = false;
    if (effect === 'none' || typeof CanvasRenderingContext2D === 'undefined') return;
    const node = ref.current;
    const draw = async () => {
      const { paint } = await import('@/lib/motion/engine');
      if (stale || !node) return;
      const face = document.createElement('canvas');
      face.width = 880;
      face.height = 484;
      const c = face.getContext('2d');
      if (!c) return;
      const palette = c.createLinearGradient(0, 0, 880, 484);
      palette.addColorStop(0, '#1C3555');
      palette.addColorStop(1, primary);
      c.fillStyle = palette;
      c.beginPath();
      if (c.roundRect) c.roundRect(0, 0, 880, 484, 50);
      else c.rect(0, 0, 880, 484);
      c.fill();
      c.fillStyle = 'rgba(255,255,255,0.78)';
      for (const [x, y, w, h] of [
        [48, 64, 270, 30],
        [48, 240, 740, 17],
        [48, 376, 160, 29],
        [588, 376, 210, 29],
      ])
        c.fillRect(x, y, w, h);
      const sample = defaultStudio();
      sample[kind] = { ...defaultTrack(), effects: [effect], color: primary, particles: 64 };
      paint(
        node,
        motionSelection(sample, { kind, origin: 'any', mobile: false, seed: 'preview' }),
        kind === 'create' ? 0.63 : 0.43,
        face,
        true,
      );
    };
    const handle = window.setTimeout(
      () =>
        void draw().catch(() => {
          /* optional thumbnail */
        }),
      60,
    );
    return () => {
      stale = true;
      window.clearTimeout(handle);
    };
  }, [effect, kind, primary]);
  return effect === 'none' ? null : (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="h-7 w-11 shrink-0 rounded-md bg-muted"
      width={88}
      height={56}
    />
  );
}

const timed = (ms: number) => (ms / 1000).toFixed(2);
function Playback({
  selection,
  second,
  kind,
  values,
  words,
  card,
  names,
}: {
  selection: Selection;
  second?: Selection;
  kind: MotionKind;
  values: BrandingFormDraft;
  words: Words;
  card: ReactNode;
  names: string[];
}) {
  const reduce = useMotionPreference() || selection.reduced;
  const [position, setPosition] = useState(0.52);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(1);
  const progress = useRef(0.52);
  const duration = Math.max(selection.durationMs, second?.durationMs ?? 0, 400);
  const last = useRef(0);
  function seek(n: number) {
    progress.current = n;
    setPosition(n);
  }
  function play() {
    if (progress.current >= 1) seek(0);
    setPlaying((v) => !v);
  }
  useEffect(() => {
    if (!playing) return;
    let raf = 0,
      previous = 0,
      hold = 0;
    function tick(now: number) {
      const dt = previous ? Math.min(80, now - previous) : 0;
      previous = now;
      const next = Math.min(1, progress.current + (dt * speed) / duration);
      progress.current = next;
      if (next === 1) {
        setPosition(1);
        if (!loop) {
          setPlaying(false);
          return;
        }
        hold += dt;
        if (hold >= 700) {
          hold = 0;
          seek(0);
        }
      } else if (now - last.current > 50) {
        last.current = now;
        setPosition(next);
      }
      raf = requestAnimationFrame(tick);
    }
    const resume = () => {
      cancelAnimationFrame(raf);
      previous = 0;
      if (!document.hidden) raf = requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange', resume);
    resume();
    return () => {
      document.removeEventListener('visibilitychange', resume);
      cancelAnimationFrame(raf);
    };
  }, [duration, speed, playing, loop]);
  const frames = second ? [selection, second] : [selection];
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-card p-3 text-card-foreground sm:p-4">
      <div className="space-y-2" data-motion-preview="">
        {frames.map((current, i) => {
          const simple = !!reduce || current.effect === 'none';
          const fraction = kind === 'create' ? position : 1 - position;
          return (
            <div key={i} className="min-w-0">
              <p className="mb-1.5 truncate text-sm font-semibold">
                {second ? (i ? 'B · ' : 'A · ') : ''}
                {names[i]}
              </p>
              <div className="relative isolate overflow-hidden rounded-xl border bg-muted/40 px-[9%] py-8">
                <div className="relative mx-auto max-w-[416px]">
                  <div style={{ opacity: simple ? (current.effect === 'none' ? 1 : fraction) : undefined }}>
                    {card}
                  </div>
                  {!simple && (
                    <MotionLayer
                      selection={current}
                      kind={kind}
                      primary={values.primary}
                      frame={() => ({ progress: progress.current, settled: !playing })}
                      active
                      preview
                      refreshKey={playing ? 'running' : String(position)}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div>
        <input
          type="range"
          className="block h-6 w-full cursor-pointer accent-primary"
          min={0}
          max={1000}
          value={Math.round(position * 1000)}
          aria-label={words('position', 'Положение в анимации', 'Animation position')}
          onChange={(e) => {
            setPlaying(false);
            seek(+e.target.value / 1000);
          }}
        />
        <div className="flex items-center justify-between font-mono text-xs text-muted-foreground">
          <span>{timed(position * duration)}</span>
          <span>
            {timed(duration)} {words('seconds', 'с', 's')}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={words('restart', 'Сначала', 'Restart')}
          onClick={() => {
            seek(0);
            setPlaying(true);
          }}
        >
          <RotateCcw />
        </Button>
        <Button type="button" onClick={play}>
          {playing ? <Pause /> : <Play />}
          {playing ? words('pause', 'Пауза', 'Pause') : words('play', 'Смотреть', 'Play')}
        </Button>
        <Button
          type="button"
          size="icon"
          variant={loop ? 'default' : 'outline'}
          aria-pressed={loop}
          aria-label={words('repeat', 'Повторять', 'Loop')}
          onClick={() => setLoop(!loop)}
        >
          <Repeat />
        </Button>
        <StudioSelect
          compact
          aria-label={words('speed', 'Скорость просмотра', 'Preview speed')}
          value={speed}
          onChange={(e) => setSpeed(+e.target.value)}
        >
          {[0.25, 0.5, 1, 1.5, 2].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </StudioSelect>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {reduce
          ? words(
              'reducePreview',
              'Включено уменьшенное движение. Вместо эффектов меняется прозрачность.',
              'Reduced motion is active. The preview uses opacity only.',
            )
          : words(
              'previewInfo',
              'Пример на текущей теме. В кабинете результат зависит от подтверждения сервера.',
              'Preview using the current theme. The cabinet waits for server confirmation.',
            )}
      </p>
    </div>
  );
}

const favoritesKey = 'rezeis.motionStudio.favorites.v1';
export default function Studio({
  values,
  update,
  updateInterface,
}: {
  values: BrandingFormDraft;
  update: (v: MotionStudio) => void;
  updateInterface?: (value: InterfaceMotion) => void;
}) {
  const { t, i18n } = useTranslation();
  const ru = i18n.language.startsWith('ru');
  const words: Words = (key, a, b) => t('brandingPage.motionStudio.' + key, { defaultValue: ru ? a : b });
  const title = (id: EffectId) => words('effect.' + id, ...labels[id]);
  const [kind, setKind] = useState<MotionKind>('create');
  const [editIndex, edit] = useState(-1);
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
    } catch {
      return [];
    }
  });
  const [starred, filterStars] = useState(false);
  const [search, find] = useState('');
  const [pick, show] = useState<EffectId | null>(null);
  const [compare, versus] = useState<EffectId | null>(null);
  const [sample, chooseSample] = useState(0);
  const studio = values.motionStudio ?? defaultStudio();
  const ui = values.interfaceMotion ?? defaultInterfaceMotion();
  const parts = [
    ['buttons', 'Кнопки', 'Buttons'], ['routes', 'Переходы между разделами', 'Page transitions'],
    ['dialogs', 'Окна и панели', 'Dialogs and sheets'], ['navigation', 'Навигация', 'Navigation'],
    ['numbers', 'Баланс и статистика', 'Balance and statistics'], ['confirmation', 'Подтверждение оплаты', 'Payment confirmation'],
  ] as const;
  const rule = studio.rules[editIndex];
  const tab = rule?.kind ?? kind;
  const track = rule?.track ?? studio[kind];
  // The tabs share one ordered list. Never swap with an invisible rule in the other tab.
  const visible = studio.rules.flatMap((row, i) => (row.kind === tab ? [i] : []));
  const rank = (index: number) => visible.indexOf(index) + 1;
  const shadowed =
    !!rule &&
    studio.rules
      .slice(0, editIndex)
      .some(
        (before) =>
          before.kind === tab &&
          (!before.planId || before.planId === rule.planId) &&
          (before.device === 'any' || before.device === rule.device) &&
          (before.origin === 'any' || before.origin === rule.origin),
      );
  const catalog: readonly EffectId[] = tab === 'create' ? creationEffects : removalEffects;
  const { data: plans } = usePlans();
  const sync = (changes: Partial<MotionStudio>) => update({ ...studio, ...changes });
  function changeRule(patch: Partial<MotionRule>) {
    sync({ rules: studio.rules.map((r, i) => (i === editIndex ? { ...r, ...patch } : r)) });
  }
  function change(patch: Partial<MotionTrack>) {
    const next = { ...track, ...patch };
    if (rule) changeRule({ track: next });
    else sync({ [kind]: next });
  }
  function switchTo(next: MotionKind, index = -1) {
    edit(index);
    setKind(next);
    show(null);
    versus(null);
    find('');
    filterStars(false);
  }
  function addRule() {
    const row: MotionRule = {
      kind: tab,
      device: 'any',
      origin: tab === 'create' ? 'trial' : 'purchase',
      planId: '',
      track: { ...track, effects: [...track.effects] },
    };
    sync({ rules: [...studio.rules, row] });
    switchTo(tab, studio.rules.length);
  }
  function moveRule(index: number, direction: number) {
    const rules = [...studio.rules];
    const destination = visible[visible.indexOf(index) + direction];
    if (destination === undefined) return;
    [rules[index], rules[destination]] = [rules[destination], rules[index]];
    sync({ rules });
    if (editIndex === index) edit(destination);
    else if (editIndex === destination) edit(index);
  }
  const shown = pick && track.effects.includes(pick) ? pick : track.effects[0];
  const caps = useMemo(() => ({ kind: tab, origin: 'any' as const, mobile: false, seed: 'studio' }), [tab]);
  const visual = useMemo(() => {
    const preview = (effect: EffectId) =>
      motionSelection({ ...studio, rules: [], [tab]: { ...track, effects: [effect] } }, caps);
    return [preview(shown), compare ? preview(compare) : undefined] as const;
  }, [studio, track, shown, compare, tab, caps]);
  const [current, second] = visual;
  const toggle = (id: EffectId) => {
    if (id === 'none') {
      change({ effects: ['none'] });
      show(id);
      return;
    }
    const chosen = track.effects.filter((item) => item !== 'none');
    const effects = chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id];
    if (effects.length === 0) return;
    show(effects.includes(id) ? id : effects[0]);
    change({ effects });
  };
  const originNames: Record<Origin, string> = {
    any: words('anyOrigin', 'Все подписки', 'All subscriptions'),
    trial: words('trial', 'Пробная', 'Trial'),
    purchase:
      tab === 'remove'
        ? words('regular', 'Платная', 'Paid')
        : words('purchase', 'Первая покупка', 'First purchase'),
    additional: words('extra', 'Дополнительная покупка', 'Additional purchase'),
  };
  const deviceNames: Record<Display, string> = {
    any: words('allDevices', 'Все устройства', 'All devices'),
    mobile: words('mobile', 'Телефоны и планшеты', 'Phones and tablets'),
    desktop: words('desktop', 'Компьютеры', 'Desktop'),
  };
  const create = words('create', 'Создание', 'Creation'),
    remove = words('remove', 'Удаление', 'Deletion');
  const available: EffectId[] = ['none', ...catalog];
  const results = available.filter(
    (id) =>
      (!starred || favorites.includes(tab + id)) &&
      (title(id) + ' ' + labels[id].join(' ')).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const color = accentColor(track.color, values.primary);
  const slot = values.cardEffectsByIndex?.length ?? 0;
  const previewCard = useMemo(
    () => <BrandingPreview values={values} focus="motion-only" motionSlot={Math.min(slot, sample)} />,
    [values, sample, slot],
  );
  return (
    <div className="min-w-0 space-y-4" data-motion-studio="">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Reiwa Motion Studio</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {words(
              'info',
              'Выберите, как появляется и исчезает карточка. При обычном входе готовая подписка видна сразу.',
              'Choose how a card appears and disappears. Existing subscriptions open immediately.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['create', 'remove'] as const).map((k) => (
            <Button
              type="button"
              key={k}
              variant={k === tab ? 'default' : 'outline'}
              aria-pressed={k === tab}
              onClick={() => switchTo(k)}
            >
              {k === 'create' ? create : remove} · 20
            </Button>
          ))}
        </div>
      </div>
      <section className="rounded-xl border bg-card p-4 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{words('rules', 'Правила', 'Rules')}</h3>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={addRule}
            disabled={studio.rules.length >= MAX_RULES}
          >
            <Plus />
            {words('add', 'Добавить правило', 'Add rule')}
          </Button>
        </div>
        <p className="my-2 text-xs leading-relaxed text-muted-foreground">
          {words(
            'order',
            'Действует первое подходящее правило. Если совпадений нет, применяются общие настройки.',
            'The first matching rule wins. Otherwise the default settings apply.',
          )}
        </p>
        <div className="grid gap-1">
          {studio.rules.map(
            (row, i) =>
              row.kind === tab && (
                <div
                  key={i}
                  className={cn(
                    'flex flex-wrap items-center gap-1 rounded-lg px-2',
                    i === editIndex ? 'bg-muted' : '',
                  )}
                >
                  <button
                    type="button"
                    className="min-h-10 min-w-32 flex-1 text-left text-sm [overflow-wrap:anywhere]"
                    aria-pressed={i === editIndex}
                    onClick={() => switchTo(tab, i)}
                  >
                    {rank(i)}. {originNames[row.origin]} · {deviceNames[row.device]}{' '}
                    {row.planId
                      ? ' · ' + (plans?.find((p) => String(p.id) === row.planId)?.name ?? row.planId)
                      : ''}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {row.track.effects.map(title).join(' / ')}
                    </span>
                  </button>
                  {[-1, 1].map((n) => (
                    <Button
                      key={n}
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={visible[visible.indexOf(i) + n] === undefined}
                      aria-label={
                        (n < 0 ? words('up', 'Выше', 'Up') : words('down', 'Ниже', 'Down')) + ' ' + rank(i)
                      }
                      onClick={() => moveRule(i, n)}
                    >
                      {n < 0 ? <ArrowUp /> : <ArrowDown />}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={words('deleteRule', 'Удалить правило', 'Delete rule') + ' ' + rank(i)}
                    onClick={() => {
                      sync({ rules: studio.rules.filter((_, k) => k !== i) });
                      switchTo(tab);
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ),
          )}
        </div>
        {shadowed && (
          <p role="status" className="mt-3 rounded-lg border p-3 text-sm">
            {words(
              'shadowed',
              'Условия уже покрывает правило выше. Поднимите это правило или уточните условия предыдущего.',
              'An earlier rule covers these conditions. Move this rule up or narrow the earlier rule.',
            )}
          </p>
        )}
        {rule && (
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <label className="grid min-w-0 gap-1 text-xs">
                {words('event', 'Тип подписки', 'Subscription type')}
                <StudioSelect
                  value={rule.origin}
                  onChange={(e) => changeRule({ origin: e.target.value as Origin })}
                >
                  {(Object.keys(originNames) as Origin[])
                    .filter((key) => tab === 'create' || key !== 'additional')
                    .map((key) => (
                      <option key={key} value={key}>
                        {originNames[key]}
                      </option>
                    ))}
                </StudioSelect>
              </label>
              <label className="grid min-w-0 gap-1 text-xs">
                {words('plan', 'Тариф', 'Plan')}
                <StudioSelect value={rule.planId} onChange={(e) => changeRule({ planId: e.target.value })}>
                  <option value="">{words('anyPlan', 'Все тарифы', 'All plans')}</option>
                  {rule.planId && !plans?.some((p) => String(p.id) === rule.planId) && (
                    <option value={rule.planId}>{rule.planId}</option>
                  )}
                  {plans?.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                    </option>
                  ))}
                </StudioSelect>
              </label>
              <label className="grid min-w-0 gap-1 text-xs">
                {words('device', 'Экран', 'Screen')}
                <StudioSelect
                  value={rule.device}
                  onChange={(e) => changeRule({ device: e.target.value as Display })}
                >
                  {(Object.keys(deviceNames) as Display[]).map((key) => (
                    <option key={key} value={key}>
                      {deviceNames[key]}
                    </option>
                  ))}
                </StudioSelect>
              </label>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => switchTo(tab)}>
              {words('base', 'Общие настройки', 'Default settings')}
            </Button>
          </div>
        )}
      </section>
      <h3 className="text-sm font-semibold">
        {rule
          ? words('editing', 'Настройка правила', 'Editing rule') + ' ' + rank(editIndex)
          : words('base', 'Общие настройки', 'Default settings')}{' '}
        · {tab === 'create' ? create : remove}
      </h3>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] xl:grid-cols-[minmax(210px,0.82fr)_minmax(300px,1.45fr)_minmax(240px,1fr)]">
        <div className="order-2 min-w-0 space-y-3 rounded-xl border bg-card p-4 text-card-foreground xl:order-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{words('catalog', 'Библиотека', 'Library')}</h3>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={words('onlyStars', 'Только избранные', 'Favorites only')}
              aria-pressed={starred}
              onClick={() => filterStars(!starred)}
            >
              <Star fill={starred ? 'currentColor' : 'none'} />
            </Button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              value={search}
              onChange={(e) => find(e.target.value)}
              aria-label={words('search', 'Найти эффект', 'Find effect')}
              placeholder={words('search', 'Найти эффект', 'Find effect')}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {words(
              'pickPool',
              'Нажмите на название, чтобы выбрать один эффект. Кнопкой + добавьте варианты для случайного выбора.',
              'Choose a name to use one effect. Use + to add effects for random selection.',
            )}
          </p>
          <div className="max-h-[410px] space-y-1 overflow-y-auto overscroll-contain">
            {results.map((id) => {
              const chosen = track.effects.includes(id);
              const isFav = favorites.includes(tab + id);
              return (
                <div
                  className={cn(
                    'flex min-h-11 items-center gap-1 rounded-lg pl-2',
                    chosen && 'bg-muted',
                    id === shown && 'ring-1 ring-primary/60 ring-inset',
                  )}
                  key={id}
                >
                  <button
                    type="button"
                    className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium [overflow-wrap:anywhere]"
                    data-effect-name={id}
                    aria-pressed={chosen}
                    onClick={() => {
                      show(id);
                      change({ effects: [id] });
                    }}
                  >
                    <Sample effect={id} kind={tab} primary={color} />
                    <span>{title(id)}</span>
                  </button>
                  {id !== 'none' && (
                    <Button
                      type="button"
                      className="size-8 shrink-0"
                      variant="ghost"
                      size="icon"
                      aria-pressed={chosen}
                      aria-label={words('pool', 'Случайный набор', 'Random pool') + ' · ' + title(id)}
                      onClick={() => toggle(id)}
                    >
                      {chosen ? <Check /> : <Plus />}
                    </Button>
                  )}
                  <Button
                    type="button"
                    className="size-8 shrink-0"
                    variant="ghost"
                    size="icon"
                    aria-pressed={isFav}
                    aria-label={words('star', 'Избранное', 'Favorite') + ' · ' + title(id)}
                    onClick={() => {
                      const next = isFav ? favorites.filter((x) => x !== tab + id) : [...favorites, tab + id];
                      setFavorites(next);
                      try {
                        localStorage.setItem(favoritesKey, JSON.stringify(next));
                      } catch {
                        /* browser storage is optional */
                      }
                    }}
                  >
                    <Star fill={isFav ? 'currentColor' : 'none'} />
                  </Button>
                </div>
              );
            })}
            {results.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {words('empty', 'Нет совпадений', 'No matches')}
              </p>
            )}
          </div>
        </div>
        <div className="order-1 min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start xl:order-2">
          <div className="flex flex-wrap gap-2">
            {track.effects.length > 1 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const other = track.effects.filter((i) => i !== shown);
                  show(other[Math.floor(Math.random() * other.length)]);
                }}
              >
                <Shuffle />
                {words('next', 'Другой из набора', 'Another from pool')} · {track.effects.length}
              </Button>
            )}
            <Button
              type="button"
              variant={compare ? 'default' : 'outline'}
              aria-pressed={!!compare}
              onClick={() => versus(compare ? null : (catalog.find((id) => id !== shown) ?? null))}
            >
              <Columns2 />
              {words('compare', 'Сравнить', 'Compare')}
            </Button>
          </div>
          {compare && (
            <div className="flex gap-2">
              <StudioSelect
                aria-label={words('compareWith', 'Сравнить с', 'Compare with')}
                value={compare}
                onChange={(e) => versus(e.target.value as EffectId)}
              >
                {catalog.map((id) => (
                  <option key={id} value={id}>
                    {title(id)}
                  </option>
                ))}
              </StudioSelect>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  change({ effects: [compare] });
                  show(compare);
                  versus(null);
                }}
              >
                {words('useB', 'Выбрать B', 'Use B')}
              </Button>
            </div>
          )}
          {slot > 0 && (
            <StudioSelect
              aria-label={words('slot', 'Карточка для просмотра', 'Preview card')}
              value={sample}
              onChange={(e) => chooseSample(Number(e.target.value))}
            >
              {Array.from({ length: slot + 1 }, (_, i) => (
                <option key={i} value={i}>
                  {i === slot
                    ? words('commonCard', 'Основное оформление', 'Default style')
                    : words('card', 'Карточка', 'Card') + ' ' + (i + 1)}
                </option>
              ))}
            </StudioSelect>
          )}
          <Playback
            key={tab + shown + String(compare) + String(sample)}
            kind={tab}
            selection={current}
            second={second}
            values={values}
            words={words}
            card={previewCard}
            names={[title(shown), compare ? title(compare) : '']}
          />
        </div>
        <div className="order-3 min-w-0 space-y-4 lg:col-start-2 xl:col-start-3">
          <section className="space-y-4 rounded-xl border bg-card p-4 text-card-foreground">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{words('params', 'Параметры', 'Parameters')}</h3>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={words('reset', 'Сбросить параметры', 'Reset parameters')}
                onClick={() => change({ ...defaultTrack(), effects: track.effects })}
              >
                <RotateCcw />
              </Button>
            </div>
            {shown === 'none' ? (
              <p className="text-sm">
                {words(
                  'noMotion',
                  'Карточка меняется после ответа сервера.',
                  'The card changes after server confirmation.',
                )}
              </p>
            ) : (
              <>
                <Slider
                  text={words('duration', 'Длительность', 'Duration')}
                  step={50}
                  min={400}
                  max={6000}
                  value={current.durationMs}
                  formatted={timed(current.durationMs) + ' ' + words('seconds', 'с', 's')}
                  update={(durationMs) => change({ durationMs })}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!track.durationMs}
                  onClick={() => change({ durationMs: 0 })}
                >
                  {words('natural', 'Исходная длительность', 'Original duration')}
                </Button>
                {shown !== 'classic' && (
                  <Slider
                    text={words('intensity', 'Интенсивность', 'Intensity')}
                    value={track.intensity}
                    max={100}
                    formatted={track.intensity + '%'}
                    update={(intensity) => change({ intensity })}
                  />
                )}
                {shown !== 'classic' && shown !== 'minimal' && (
                  <>
                    <Slider
                      text={words('glow', 'Свечение', 'Glow')}
                      value={track.glow}
                      max={100}
                      formatted={track.glow + '%'}
                      update={(glow) => change({ glow })}
                    />
                    {[2, 6, 7, 8, 9, 11, 12, 15, 16, 17, 19, 23, 24, 25, 27, 32, 39].includes(
                      current.index,
                    ) && (
                      <Slider
                        text={words('particles', 'Частицы', 'Particles')}
                        value={track.particles}
                        min={40}
                        max={720}
                        step={10}
                        update={(particles) => change({ particles })}
                      />
                    )}
                  </>
                )}
                {shown !== 'minimal' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-sm" htmlFor="motion-color">
                        {words('color', 'Цвет эффекта', 'Effect color')}
                      </label>
                      <EffectColor value={color} update={(next) => change({ color: next })} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {palette.map((c) => (
                        <button
                          type="button"
                          key={c}
                          aria-pressed={track.color.toLowerCase() === c.toLowerCase()}
                          aria-label={c}
                          style={{ backgroundColor: c }}
                          className="size-6 rounded-full border aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-offset-2"
                          onClick={() => change({ color: c })}
                        />
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={track.color === 'theme' ? 'default' : 'outline'}
                      onClick={() => change({ color: 'theme' })}
                    >
                      {words('theme', 'Из темы', 'Use theme color')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
          <section className="space-y-4 rounded-xl border bg-card p-4 text-card-foreground">
            <h3 className="text-sm font-semibold">{words('all', 'Для всех анимаций', 'All animations')}</h3>
            <label className="grid gap-2 text-sm">
              {words('quality', 'Качество', 'Quality')}
              <StudioSelect
                value={studio.quality}
                onChange={(e) => sync({ quality: e.target.value as MotionStudio['quality'] })}
              >
                <option value="auto">{words('auto', 'Автоматически', 'Automatic')}</option>
                <option value="eco">{words('eco', 'Экономное', 'Economy')}</option>
                <option value="high">{words('high', 'Высокое', 'High')}</option>
              </StudioSelect>
            </label>
            <Setting
              label={words('reduced', 'Меньше движения', 'Reduce motion')}
              value={studio.reduced}
              update={(reduced) => sync({ reduced })}
            />
            <Setting
              label={words('haptics', 'Виброотклик', 'Haptic feedback')}
              value={studio.haptics}
              update={(haptics) => sync({ haptics })}
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              {words(
                'system',
                'Настройки уменьшенного движения на устройстве имеют приоритет. Виброотклик доступен не на всех устройствах.',
                'Device motion preferences take priority. Haptics require device support.',
              )}
            </p>
          </section>
          {updateInterface && (
            <section className="space-y-3 rounded-xl border bg-card p-4 text-card-foreground">
              <h3 className="text-sm font-semibold">{words('interface','Интерфейс кабинета','Cabinet interface')}</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">{words('uiHint','Эти настройки действуют независимо от анимации карточек. Системное уменьшение движения имеет приоритет.', 'These settings are separate from card effects. Device motion preferences take priority.')}</p>
              {parts.map(([key,ruLabel,enLabel]) => (
                <label key={key} className="grid gap-1.5 text-sm">
                  {words('ui.'+key, ruLabel, enLabel)}
                  <StudioSelect value={ui[key]} onChange={event => updateInterface({...ui,[key]:event.target.value})}>
                    <option value="theme">{words('uiDefault','Как в теме','Theme default')}</option>
                    <option value="soft">{words('soft','Плавно','Gentle')}</option>
                    <option value="expressive">{words('expressive','Выразительно','Expressive')}</option>
                    <option value="off">{words('disable','Без анимации','No animation')}</option>
                  </StudioSelect>
                </label>
              ))}
              <Button type="button" size="sm" variant="outline" onClick={()=>updateInterface(defaultInterfaceMotion())}><RotateCcw />{words('uiReset','Вернуть настройки темы','Restore theme defaults')}</Button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
