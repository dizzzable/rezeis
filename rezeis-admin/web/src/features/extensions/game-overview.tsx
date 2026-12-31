import type { Business35 } from './business35'
import { eventLabels, grantLabels } from './business-data'
import { RuntimeReview } from './runtime-review'
import { StudioReview } from './game-studio/review'
import { useLabels } from './use-extensions'

type Copy = { ru: string; en: string }

export function GameOverview({ game, title, message, sdkVersion }: { sdkVersion?: string; game: Business35; title: Copy; message: Copy }) {
  const { text, translated, locale } = useLabels()
  return <section className="space-y-3 text-sm [overflow-wrap:anywhere]">
    {(['ru', 'en'] as const).map(lang => (
      <details key={lang} open={lang === locale} className="space-y-3 rounded-lg border p-3" lang={lang}>
        <summary className="cursor-pointer font-medium">{text(lang)} · <bdi>{title[lang]}</bdi></summary>
        <p><bdi>{message[lang]}</bdi></p>
        {!game.app && <h4 className="font-semibold">{translated('bizMoves', lang)}</h4>}
        <ul className="space-y-2">
          {game.moves.map((move, i) => <li key={i} className="flex flex-wrap justify-between gap-2">
            <bdi>{move.label[lang]}</bdi>
            <span className="text-muted-foreground">{move.cost > 0
              ? translated('bizFee', lang) + ' · ' + move.cost.toLocaleString(lang)
              : translated('bizFree', lang)}</span>
          </li>)}
        </ul>
        {!!game.rewards.length && <>
          <h4 className="font-semibold">{translated('bizRewards', lang)}</h4>
          <ul className="space-y-2">
            {game.rewards.map((reward, i) => <li key={i}>
              <bdi>{reward.label[lang]}</bdi>
              <p className="text-muted-foreground">{translated(grantLabels[reward.kind], lang)} · {reward.amount.toLocaleString(lang)}</p>
            </li>)}
          </ul>
        </>}
      </details>
    ))}
    {game.runtime && <RuntimeReview sdkVersion={sdkVersion} sdk70={game.sdk70} simple={game.app} app={game.runtime} platform={game.platform} rewards={game.rewards} inspect />}
    {game.studio && <StudioReview game={game} allowDownload />}
    {!!game.events.length && <div>
      <h4 className="mb-1 font-semibold">{text('bizEvents')}</h4>
      <p>{game.events.map(event => text(eventLabels[event])).join(' · ')}</p>
    </div>}
    {!game.app && <><p>{text('bizVersion')} · {game.schema}</p>
    <p className="text-xs text-muted-foreground">{text('bizVersionHint')}</p></>}
  </section>
}
