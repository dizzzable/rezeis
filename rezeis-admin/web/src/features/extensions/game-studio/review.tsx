import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Business35 } from '../business35'
import { grantLabels } from '../business-data'
import { useLabels } from '../use-extensions'
import { downloadStudio } from './model'

export function StudioReview({ game, allowDownload = false }: { game: Business35; allowDownload?: boolean }) {
  const { text, locale } = useLabels()
  const ru = locale === 'ru'
  const studio = game.studio
  if (!studio) return null
  const { scenes, sprites, tournament } = studio
  const gesture = ru ? { tap: 'Касание', hold: 'Удержание', swipe: 'Свайп', launch: 'Бросок' }
    : { tap: 'Tap', hold: 'Hold', swipe: 'Swipe', launch: 'Launch' }
  return <section className="space-y-3 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">Game Studio · SDK 3.7</h4>
      {allowDownload && <Button type="button" size="sm" variant="outline" onClick={() => downloadStudio(studio)}>
        <Download />studio.json
      </Button>}
    </div>
    <p>{ru ? 'Сцен' : 'Scenes'} · {scenes.length} · {ru ? 'Спрайтов' : 'Sprites'} · {sprites.length}</p>
    <ol className="space-y-2">{scenes.map(scene => <li key={scene.id}>
      <strong><bdi>{scene.title[locale]}</bdi></strong> · {gesture[scene.gesture]}
      <p className="text-xs text-muted-foreground">{scene.seconds} {ru ? 'с' : 's'} · {scene.shots} {ru ? 'действий' : 'actions'}
        {' · '}{ru ? 'Цель' : 'Goal'} {scene.goal}</p>
    </li>)}</ol>
    {tournament && <div className="space-y-1 border-t pt-2">
      <h4 className="font-medium">{ru ? 'Сезон, дней' : 'Season days'} · {tournament.days} · {tournament.scoring === 'sum'
        ? ru ? 'Сумма серий' : 'Total of rounds' : ru ? 'Лучшая серия' : 'Best round'}</h4>
      <p>{tournament.startsOn
        ? (ru ? 'Начало · ' : 'Start · ') + tournament.startsOn + ' 00:00 UTC'
        : ru ? 'Сезоны по сетке UTC с 01.01.1970' : 'Season boundaries aligned to 1970-01-01 UTC'}</p>
      <p>{ru ? 'Сцены для рейтинга' : 'Ranked scenes'} · {scenes
        .filter(s => !tournament.sceneIds || tournament.sceneIds.includes(s.id)).map(s => s.title[locale]).join(', ')}</p>
      {tournament.prizes.map((index, i) => {
        const reward = game.rewards[index - 1]
        return <p key={i}>#{i+1} · <bdi>{reward.label[locale]}</bdi> · {text(grantLabels[reward.kind])} · {reward.amount.toLocaleString(locale)}</p>
      })}
    </div>}
    <p className="text-xs text-muted-foreground">{ru ?
      'Лимит ходов общий для всех сцен. Попытка списывается при старте. Автоматический ввод возможен, ограничьте бюджет и аудиторию.' :
      'All scenes share one daily limit. Starting a round costs one attempt. Set budgets and eligibility limits as automated input is possible.'}</p>
  </section>
}
