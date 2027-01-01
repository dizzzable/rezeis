import { Button } from '@/components/ui/button'
import { TabsContent } from '@/components/ui/tabs'
import { GameEconomy } from './game-economy'
import { Tournament90 } from './tournament90'
import { GameJournal } from './game-journal'
import { GamePlayground } from './game-playground'
import type { Economy } from './use-business'
import type { Business35 } from './business35'
import { errorLabel, useLabels } from './use-extensions'

export function GamePanels({ game, economy, id, enabled, dirty, busy, onError, reload, sdkVersion }: {
  sdkVersion?: string; game: Business35; economy: Economy; id: string; enabled: boolean; dirty: boolean; busy: boolean
  onError: (error: unknown) => void; reload: () => void
}) {
  const { text } = useLabels()
  const { read, write, data, policy, stale } = economy
  const tournament=game.studio?.tournament??game.runtime?.tournament
  const locked = busy || write.isPending || dirty
  if (read.isError) return <p role="alert" className="rounded-lg border p-3 text-sm">
    {text('loadError')} <Button type="button" variant="outline" onClick={() => void read.refetch()}>{text('retry')}</Button>
  </p>
  if (stale) return <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
    <p>{text('bizMismatch')}</p>
    <Button type="button" variant="outline" onClick={() => { economy.change(); reload(); void read.refetch() }}>
      {text('discardAndReload')}
    </Button>
  </div>
  if (!data || !policy) return <p role="status">{text('checking')}</p>
  return <>
    {write.error && <p role="alert" className="text-sm text-destructive">{text(errorLabel(write.error))}</p>}
    {data.paused && <p role="alert" className="rounded-lg border p-3 text-sm">{text('bizPaused')}</p>}
    {dirty && <p role="status" className="text-sm">{text(game.app ? 'appDirty' : 'bizSettingsDirty')}</p>}
    <TabsContent value="economy">
      <GameEconomy sdkVersion={sdkVersion} economy={economy} game={game} policy={policy} data={data} locked={locked} enabled={enabled} />
    </TabsContent>
    {!game.app && <><TabsContent value="play">
      <GamePlayground key={data.generation} id={id} data={data} policy={policy} game={game}
        locked={locked} onError={onError} />
    </TabsContent>
    <TabsContent value="journal">
      {enabled&&tournament?.prizes.every(index=>game.rewards[index-1]?.kind==='promocode.issue')&&
        <Tournament90 id={id} generation={data.generation} locked={locked||economy.edited} refresh={()=>void read.refetch()} />}
      <GameJournal key={data.generation} id={id} data={data} economy={economy} enabled={enabled}
        locked={locked} birthday={game.events.includes('birthday')} onError={onError} />
    </TabsContent></>}
  </>
}
