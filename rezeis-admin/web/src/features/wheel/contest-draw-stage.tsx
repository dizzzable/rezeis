import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Crown,
  Disc3,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Play,
  Radio,
  Ticket,
  Tickets,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { drawContest, getDrawStage, type Contest, type StageData } from './contests-api'
import { colors, makeRound, odds, type Round } from './contest-round'
import './contest-draw-stage.css'

type Phase = 'ready' | 'spinning' | 'won'
const serial = (n: number) => '№ ' + String(n).padStart(4, '0')
const initials = (s: string) => Array.from(s.replace(/\*+/g, '')).slice(0, 2).join('').toUpperCase()
const style = (s: Record<string, string>) => s as CSSProperties
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const empty: StageData = { drawn: false, total: 0, rows: [] }

function Wheel({ round, place, won, others }: { round: Round; place: number; won: boolean; others: string }) {
  const slices = round.sectors.map((r, i) => {
    const previous = round.sectors.slice(0, i).reduce((sum, item) => sum + item.tickets, 0)
    return { r, start: (previous * 360) / round.total, end: ((previous + r.tickets) * 360) / round.total }
  })
  const stops = slices.map(({ r, start, end }) => r.color + ' ' + start + 'deg ' + end + 'deg').join(',')
  return (
    <div className="cd-wheel" aria-hidden>
      <div className="cd-disk" style={{ background: 'conic-gradient(' + stops + ')' }}>
        {slices.map(({ r, start, end }) => {
          const mid = ((start + end) * Math.PI) / 360
          return (
            <div key={r.first}>
              <div className="cd-line" style={{ transform: 'rotate(' + start + 'deg)' }} />
              {(end - start >= 23 || (end - start >= 17 && odds(r.tickets, round.total).length < 5)) && (
                <div
                  className="cd-label"
                  style={{ left: 50 + 36 * Math.sin(mid) + '%', top: 50 - 36 * Math.cos(mid) + '%' }}
                >
                  <span style={end - start < 31 ? { fontSize: '3.4cqw' } : undefined}>
                    {end - start >= 31 && <small>{r.first === 0 ? others : initials(r.label)}</small>}
                    {odds(r.tickets, round.total)}
                  </span>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="cd-hub">
        {won && round.winner ? (
          <>
            <Crown />
            {initials(round.winner.label)}
          </>
        ) : (
          <>
            <Trophy />#{place}
          </>
        )}
      </div>
      <i className="cd-pointer" />
    </div>
  )
}

function Drum({ round, won, oddsLabel }: { round: Round; won: boolean; oddsLabel: string }) {
  return (
    <div className="cd-track" aria-hidden>
      <div className="cd-strip">
        {round.reel.map(({ number, row }, i) => (
          <div key={i} className="cd-slip" style={style({ '--paper': row.color, left: (i - 3 - round.distance) * 100 + '%' })}>
            <div className="cd-serial">
              {won && i === round.distance + 3 ? <Crown /> : <Ticket />}
              {row.place && row.winningTicket === null ? '—' : serial(number)}
            </div>
            <div className="cd-avatar">{initials(row.label)}</div>
            <strong>{row.label}</strong>
            <span>
              {oddsLabel} {odds(row.tickets, round.total)}
            </span>
            <div className="cd-stub">
              <div />
            </div>
          </div>
        ))}
      </div>
      <i className="cd-pointer" />
      <i className="cd-pointer cd-bottom" />
    </div>
  )
}

export default function DrawStage({
  contest,
  onClose,
  refresh,
}: {
  contest: Contest
  onClose: () => void
  refresh: () => unknown
}) {
  const { t, i18n } = useTranslation()
  const tr = (key: string, defaultValue: string) => t('contestsPage.stage.' + key, { defaultValue })
  const local = (item: { title: Contest['title'] }) =>
    (i18n.language.startsWith('ru') ? item.title.ru : item.title.en) || item.title.ru || item.title.en || '—'
  const audio = useRef<AudioContext | null>(null)
  const [big, setBig] = useState(false)
  const [broadcast, setBroadcast] = useState(false)
  const [sound, setSound] = useState(false)
  const [seconds, setSeconds] = useState(() => (reduced() ? 0 : 7))
  const [mode, setMode] = useState(contest.drawStyle ?? 'WHEEL')
  const [place, setPlace] = useState(1)
  const [phase, setPhase] = useState<Phase>('ready')
  const [visible, setVisible] = useState(50)
  const [saved, setSaved] = useState<StageData | null>(null)
  const query = useQuery({
    queryKey: ['contest-stage', contest.id],
    queryFn: () => getDrawStage(contest.id),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const data = saved ?? query.data ?? empty
  const spinning = phase === 'spinning',
    won = phase === 'won'
  const fallback = tr('person', 'Участник'),
    others = tr('others', 'Остальные')
  const round = useMemo(() => makeRound(data, place, fallback, others), [data, place, fallback, others])
  const winner = won ? round.winner : undefined
  const more = won && data.rows.some((r) => r.place === place + 1)
  const prize = contest.prizes.find((p) => p.place <= place && (p.placeTo ?? p.place) >= place)
  const title = prize ? local(prize) : tr('prize', 'Приз')

  const play = (snapshot: StageData, next: number) => {
    setSaved(snapshot)
    setPlace(next)
    setVisible(50)
    setPhase(!snapshot.rows.length || seconds === 0 || reduced() ? 'won' : 'spinning')
  }
  const launch = useMutation({
    mutationFn: async () => {
      const answer = await drawContest(contest.id)
      if (!answer.drawn && answer.reason !== 'ALREADY_DRAWN') throw new Error(answer.reason)
      const result = await getDrawStage(contest.id)
      if (!result.drawn) throw new Error('Pending')
      return result
    },
    onSuccess: (snapshot) => play(snapshot, 1),
    onSettled: () => {
      void refresh()
    },
    retry: false,
  })
  const busy = launch.isPending || spinning
  useEffect(() => {
    if (!spinning) return
    const timer = window.setTimeout(() => setPhase('won'), seconds * 1000)
    return () => window.clearTimeout(timer)
  }, [spinning, seconds])
  useEffect(() => {
    if (!sound || (!won && !spinning) || !round.total) return
    const ctx = audio.current
    if (!ctx) return
    const tone = (frequency: number, at: number, duration: number) => {
      const osc = ctx.createOscillator(),
        gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = frequency
      gain.gain.setValueAtTime(0.055, at)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration)
      osc.connect(gain).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + duration)
    }
    if (won) {
      ;[523, 659, 784].forEach((f, i) => tone(f, ctx.currentTime + i * 0.1, 0.38))
      return
    }
    const start = performance.now()
    let handle = 0
    const tick = () => {
      const elapsed = (performance.now() - start) / (seconds * 1000)
      if (elapsed >= 1) return
      tone(880, ctx.currentTime, 0.045)
      handle = window.setTimeout(tick, 85 + elapsed ** 4 * 420)
    }
    tick()
    return () => clearTimeout(handle)
  }, [sound, spinning, won, seconds, round.total])
  useEffect(
    () => () => {
      void audio.current?.close().catch(() => undefined)
    },
    [],
  )
  const toggleSound = () => {
    if (!sound) {
      if (!window.AudioContext) return
      audio.current ??= new AudioContext()
      void audio.current.resume().catch(() => setSound(false))
    }
    setSound(!sound)
  }
  const start = () => {
    if (busy || query.isFetching) return
    if (data.drawn) play(data, more ? place + 1 : 1)
    else launch.mutate()
  }
  const failed = query.isError || launch.isError
  const controls = (
    <>
      <button
        aria-pressed={broadcast}
        title={tr('broadcast', 'Трансляция')}
        aria-label={tr('broadcast', 'Трансляция')}
        onClick={() => {
          setBroadcast(!broadcast)
          if (!broadcast) setBig(true)
        }}
      >
        <Radio />
      </button>
      <button aria-pressed={sound} aria-label={tr('sound', 'Звук')} title={tr('sound', 'Звук')} onClick={toggleSound}>
        {sound ? <Volume2 /> : <VolumeX />}
      </button>
      <button aria-pressed={big} aria-label={tr('fullscreen', 'Во весь экран')} onClick={() => setBig(!big)}>
        {big ? <Minimize2 /> : <Maximize2 />}
      </button>
    </>
  )
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !launch.isPending) onClose()
      }}
    >
      <DialogContent aria-describedby={undefined} className={'contest-stage ' + (big ? 'cd-big' : '')}>
        <header className="cd-bar">
          <DialogTitle className="cd-title">{local(contest)}</DialogTitle>
          <div className="cd-toggle">
            {(['WHEEL', 'DRUM'] as const).map((m) => (
              <button key={m} disabled={busy} aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === 'WHEEL' ? (
                  <>
                    <Disc3 />
                    {tr('wheel', 'Рулетка')}
                  </>
                ) : (
                  <>
                    <Tickets />
                    {tr('drum', 'Барабан')}
                  </>
                )}
              </button>
            ))}
          </div>
          <div className="cd-tools">{controls}</div>
        </header>
        {failed ? (
          <div className="cd-message" role="alert">
            {tr('failed', 'Не удалось загрузить жеребьёвку. Проверьте итоги перед повторной попыткой.')}
            <button
              onClick={() => {
                launch.reset()
                void query.refetch()
              }}
            >
              {tr('retry', 'Обновить')}
            </button>
          </div>
        ) : query.isPending || query.isFetching ? (
          <p role="status" className="cd-message">
            {tr('loading', 'Загружаем билеты…')}
          </p>
        ) : (
          <div className={'cd-body ' + (broadcast ? 'cd-on-air' : '')}>
            <main
              className={'cd-main cd-' + phase}
              style={style({
                '--duration': seconds + 's',
                '--stop': 1440 - round.degrees + 'deg',
                '--steps': String(round.distance),
              })}
            >
              <div className="cd-heading" aria-live="polite">
                <div>
                  {winner ? tr('winner', 'Победитель') + ' · ' : ''}
                  {tr('place', 'Место')} {place} / {contest.places || contest.prizes.length}
                </div>
                <h2>{winner ? winner.label : title}</h2>
                <p>
                  {winner
                    ? [
                        winner.winningTicket !== null ? serial(winner.winningTicket) : null,
                        odds(winner.tickets, round.total),
                        title,
                      ]
                        .filter(Boolean)
                        .join('  ·  ')
                    : tr('people', 'Участники') +
                      ' ' +
                      round.rows.length +
                      '  ·  ' +
                      tr('total', 'Всего билетов') +
                      ' ' +
                      round.total}
                </p>
              </div>
              {round.total === 0 ? (
                <p className="cd-message">{tr('empty', 'Нет участников с билетами')}</p>
              ) : (
                <div key={place + '-' + mode} className="cd-figure">
                  {mode === 'WHEEL' ? (
                    <Wheel round={round} place={place} won={won} others={others} />
                  ) : (
                    <Drum round={round} won={won} oddsLabel={tr('odds', 'Шанс')} />
                  )}
                  {winner && (
                    <div className="cd-confetti" aria-hidden>
                      {Array.from({ length: 36 }, (_, i) => (
                        <i
                          key={i}
                          style={{
                            left: ((i * 37) % 100) + '%',
                            background: colors[i % colors.length],
                            animationDelay: (i % 9) * 0.055 + 's',
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="cd-actions">
                {(!data.drawn || round.total > 0) && (
                  <button className="cd-start" disabled={busy} onClick={start}>
                    {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : more ? <ArrowRight /> : <Play />}
                    {busy
                      ? data.drawn
                        ? tr('revealing', 'Показываем…')
                        : tr('spinning', 'Разыгрываем…')
                      : more
                        ? tr('next', 'Следующее место')
                        : won
                          ? tr('again', 'Повторить показ')
                          : data.drawn
                            ? tr('play', 'Смотреть повтор')
                            : !round.total
                              ? tr('closeEmpty', 'Завершить без победителей')
                              : tr('begin', 'Начать розыгрыш')}
                  </button>
                )}
                {spinning ? (
                  <button onClick={() => setPhase('won')}>{tr('skip', 'Показать сразу')}</button>
                ) : (
                  !broadcast && (
                    <div className="cd-timing">
                      <select
                        disabled={busy}
                        aria-label={tr('speed', 'Вращение')}
                        value={seconds}
                        onChange={(e) => setSeconds(Number(e.target.value))}
                      >
                        {[0, 5, 7, 10, 15, 20, 30].map((n) => (
                          <option key={n} value={n}>
                            {n ? n + ' ' + tr('seconds', 'с') : tr('instant', 'Без анимации')}
                          </option>
                        ))}
                      </select>
                      <span>
                        {data.drawn
                          ? tr('saved', 'Итоги сохранены. Повторный показ не меняет результат.')
                          : tr('settles', 'Запуск фиксирует все места и выдаёт призы по настройкам конкурса.')}
                      </span>
                    </div>
                  )
                )}
              </div>
            </main>
            {!broadcast && (
              <aside>
                <h3>
                  {tr('people', 'Участники')} <span>{round.rows.length}</span>
                </h3>
                <div className="cd-row cd-column">
                  <span>{fallback}</span>
                  <span>{tr('tickets', 'Билеты')}</span>
                  <span>{tr('odds', 'Шанс')}</span>
                </div>
                <div className="cd-people">
                  {(winner && round.rows.indexOf(winner) >= 8
                    ? [winner, ...round.rows.filter((r) => r !== winner).slice(0, visible - 1)]
                    : round.rows.slice(0, visible)
                  ).map((r) => (
                    <div key={r.first} className={'cd-row ' + (winner === r ? 'cd-hit' : '')}>
                      <span title={r.label}>
                        <b style={{ background: r.color }}>{initials(r.label)}</b>
                        {r.label}
                        {winner === r && <Trophy />}
                      </span>
                      <span>{r.tickets}</span>
                      <span style={{ color: r.color }}>{odds(r.tickets, round.total)}</span>
                    </div>
                  ))}
                  {visible < round.rows.length && (
                    <button onClick={() => setVisible((n) => n + 50)}>{tr('more', 'Показать ещё')}</button>
                  )}
                </div>
                <div className="cd-prizes">
                  <h3>{tr('prizes', 'Призовые места')}</h3>
                  {contest.prizes.map((p) => (
                    <div key={p.place}>
                      <Trophy />
                      <span>
                        {p.place}
                        {p.placeTo && p.placeTo > p.place ? '–' + p.placeTo : ''}
                      </span>
                      <strong>{local(p)}</strong>
                    </div>
                  ))}
                </div>
              </aside>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
