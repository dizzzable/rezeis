import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Download, Gamepad2, ImagePlus, Layers3, Play, Plus, Redo2, Settings2, Trash2, Trophy, Undo2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useLabels } from '../use-extensions'
import { studio37, type Scene37, type Studio37 } from '../studio37'
import { downloadStudio, limit, makeScene, moveAt, nextId, parseStudio, removeScene, replaceScene, size, sourceLimit, starter } from './model'
import { GamePackage } from './build-package'
import { Choice } from './fields'
import { SceneRules, Objects } from './objects'
import { Practice } from './practice'
import { Sprites } from './sprites'
import { Tournament } from './tournament'

const commands = [
  'node src/cli.mjs create my-game studio-arcade',
  'node src/cli.mjs studio my-game studio.json',
  'node src/cli.mjs validate my-game',
  'node src/cli.mjs build my-game',
]

function issue(config: Studio37, ru: boolean) {
  if (size(JSON.stringify(config)) > limit) return ru ? 'Сократите конфигурацию до 256 КиБ.' : 'Reduce the configuration to 256 KiB.'
  if (config.tournament?.startsOn && config.tournament.startsOn < '1970-01-01')
    return ru ? 'Выберите дату не раньше 1 января 1970 года.' : 'Select a date on or after January 1, 1970.'
  if (config.sprites.some(s => s.frames.some(frame => !frame.some(row => /[^.]/.test(row)))))
    return ru ? 'Заполните пустые кадры спрайтов.' : 'Paint at least one pixel in every frame.'
  for (const [index, scene] of config.scenes.entries()) {
    const prefix = (ru ? 'Сцена ' : 'Scene ') + (index + 1) + ' · '
    const ids = scene.objects.map(o => o.id)
    if (![...ids, scene.id].every(id => /^[a-z][a-z0-9_-]{0,31}$/.test(id)) ||
        config.scenes.filter(s => s.id === scene.id).length !== 1 || ids.length !== new Set(ids).size)
      return prefix + (ru ? 'ID должен быть уникальным. Начните со строчной латинской буквы. Допустимы цифры, дефис и подчёркивание.' :
        'Use a unique ID starting with a lowercase Latin letter. Digits, dashes and underscores are allowed.')
    if (!scene.title.ru.trim() || !scene.title.en.trim()) return prefix + (ru ? 'Нужны оба названия.' : 'Enter both titles.')
    if (!scene.objects.some(o => o.kind === 'target' && o.points > 0)) return prefix + (ru ? 'Добавьте цель с положительным числом очков.' : 'Add a target worth at least one point.')
    if (scene.shots * Math.max(scene.intervalMs, scene.gesture === 'hold' ? scene.holdMs : 0) > scene.seconds*1000)
      return prefix + (ru ? 'Увеличьте длительность или уменьшите число действий.' : 'Allow more time or reduce the number of actions.')
    const unavailable = scene.objects.find(o => o.fromMs >= scene.seconds*1000 || o.fromMs >= o.toMs)
    if (unavailable) return prefix + unavailable.id + ' · ' + (ru ? 'Проверьте время появления и исчезновения.' : 'Check appearance and disappearance times.')
  }
  return ru ? 'Проверьте названия сцен и параметры объектов.' : 'Check scene titles and object settings.'
}

type Draft = { config: Studio37; scene: number; item: number }
type History = { past: Draft[]; current: Draft; future: Draft[] }
type Tab = 'scene' | 'rules' | 'sprites' | 'tournament' | 'test' | 'build'

export default function GameStudio({ active = true }: { active?: boolean }) {
  const { locale } = useLabels()
  const ru = locale === 'ru'
  const [history, setHistory] = useState<History>(() => ({ past: [], current: { config: starter(), scene: 0, item: 0 }, future: [] }))
  const [tab, setTab] = useState<Tab>('scene')
  const [busy, setBusy] = useState(false)
  const [importError, setImportError] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const { current, past, future } = history
  const { config, scene: index } = current
  const { scenes } = config
  const scene = scenes[index]
  const valid = studio37.safeParse(config).success
  const lastRankedScene = config.tournament?.sceneIds?.length === 1 && config.tournament.sceneIds[0] === scene.id
  const buttons = [
    ['scene', Layers3, ru ? 'Объекты' : 'Objects'],
    ['rules', Settings2, ru ? 'Правила' : 'Rules'],
    ['sprites', ImagePlus, ru ? 'Спрайты' : 'Sprites'],
    ['tournament', Trophy, ru ? 'Турнир' : 'Tournament'],
    ['test', Play, ru ? 'Проверка' : 'Playtest'],
    ['build', Download, ru ? 'Сборка' : 'Build'],
  ] as const
  function save(config: Studio37, scene = index, item = current.item) {
    setHistory({ past: [...past.slice(-23), current], current: { config, scene, item }, future: [] })
  }
  function saveScene(next: Scene37, item = current.item) {
    save(replaceScene(config, index, next), index, item)
  }
  async function importFile(source: File) {
    setBusy(true)
    try {
      if (source.size > sourceLimit) throw Error()
      const next = parseStudio(await source.text())
      if (!next) throw Error()
      save(next, 0, 0)
      setTab('scene')
      setImportError(false)
    } catch { setImportError(true) }
    finally { setBusy(false) }
  }
  function addScene(copy = false) {
    const next = copy ? { ...scene, id: nextId(scenes, 'scene') } : makeScene(scenes)
    save({ ...config, scenes: [...scenes, next] }, scenes.length, 0)
    setTab('scene')
  }
  return <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Gamepad2 className="size-6" aria-hidden />
        </span>
        <div>
          <h2 className="font-semibold">Game Studio · SDK 3.7</h2>
          <p className="text-xs text-muted-foreground">{ru ? 'Черновик хранится до закрытия страницы. Скачайте его перед выходом.' :
            'This draft lasts only while this page is open. Download it before leaving.'}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="icon" aria-label={ru ? 'Отменить' : 'Undo'} disabled={!past.length}
          onClick={() => setHistory({ past: past.slice(0,-1), current: past.at(-1)!, future: [current, ...future] })}><Undo2 /></Button>
        <Button type="button" variant="outline" size="icon" aria-label={ru ? 'Повторить' : 'Redo'} disabled={!future.length}
          onClick={() => setHistory({ past: [...past, current], current: future[0], future: future.slice(1) })}><Redo2 /></Button>
        <input ref={file} type="file" accept=".json,application/json" hidden aria-label="studio.json" onChange={e => {
          const selected = e.target.files?.[0]
          e.target.value = ''
          if (selected && !busy) void importFile(selected)
        }} />
        <Button type="button" variant="outline" onClick={() => file.current?.click()}><Upload />{ru ? 'Импорт' : 'Import'}</Button>
        <Button type="button" disabled={!valid} onClick={() => downloadStudio(config)}><Download />studio.json</Button>
      </div>
    </div>
    {importError && <p role="alert" className="text-destructive">{ru ? 'Нужен корректный файл studio.json до 1 МиБ. Черновик сохранён.' :
      'Choose a valid studio.json file up to 1 MiB. The draft is unchanged.'}</p>}
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1 basis-44">
        <Choice label={(ru ? 'Сцены' : 'Scenes') + ' · ' + scenes.length + ' / 8'} value={String(index)}
          options={scenes.map((item, i) => [String(i), (i+1) + '. ' + item.title[locale] + ' · ' + item.id])}
          change={scene => setHistory({ ...history, current: { config, scene: Number(scene), item: 0 } })} />
      </div>
      <Button type="button" variant="outline" disabled={scenes.length >= 8} onClick={() => addScene()}><Plus />{ru ? 'Сцена' : 'Scene'}</Button>
      <div className="flex flex-wrap gap-1">
        <Button type="button" variant="outline" size="icon" disabled={scenes.length >= 8}
          aria-label={ru ? 'Дублировать сцену' : 'Duplicate scene'} onClick={() => addScene(true)}><Copy /></Button>
        {([-1,1] as const).map(direction => {
          const Icon = direction < 0 ? ArrowUp : ArrowDown
          return <Button key={direction} type="button" size="icon" variant="outline"
            aria-label={direction < 0 ? ru ? 'Сцену выше' : 'Move scene up' : ru ? 'Сцену ниже' : 'Move scene down'}
            disabled={!scenes[index+direction]}
            onClick={() => save({ ...config, scenes: moveAt(scenes,index,direction) }, index+direction)}><Icon /></Button>
        })}
        <Button type="button" size="icon" variant="outline" disabled={scenes.length === 1} aria-label={ru ? 'Удалить сцену' : 'Delete scene'}
          onClick={() => save(removeScene(config, index),Math.max(0,index-1),0)}><Trash2 /></Button>
      </div>
    </div>
    {lastRankedScene && scenes.length > 1 && <p className="text-xs text-muted-foreground">
      {ru ? 'Если удалить последнюю сцену турнира, турнир выключится.' : 'Deleting the last ranked scene also disables the tournament.'}
    </p>}
    <div className="flex flex-wrap items-center gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Game Studio">
      {buttons.map(([key,Icon,label]) => <button key={key} type="button" aria-pressed={tab === key}
        className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
        onClick={() => setTab(key)}><Icon className="size-4" aria-hidden />{label}</button>)}
    </div>
    {!valid && <p role="alert" className="rounded-lg border border-destructive/50 p-3 text-destructive">{issue(config,ru)}</p>}
    {tab === 'scene' && <Objects key={index} scene={scene} sprites={config.sprites} selection={current.item} save={saveScene}
      select={item => setHistory({ ...history, current: { ...current, item } })} />}
    {tab === 'rules' && <SceneRules key={index} reserved={scenes.filter((_,i) => index !== i).map(s => s.id)} scene={scene} save={saveScene} />}
    {tab === 'sprites' && <Sprites config={config} save={save} busy={busy} setBusy={setBusy} />}
    {tab === 'tournament' && <Tournament scenes={scenes} value={config.tournament} change={tournament => save({ ...config, tournament })} />}
    {tab === 'test' && valid && active && <>
      <p className="text-sm text-muted-foreground">{ru ? 'Проверка жестов и физики без выдачи наград. Логику WASM проверьте после установки в симуляторе плагина.' :
        'Test gestures and physics without awarding prizes. Check WASM in the plugin simulator after installation.'}</p>
      <Practice key={scene.id + ':' + past.length} scene={scene} sprites={config.sprites} />
    </>}
    <div hidden={tab !== 'build'}><GamePackage config={config} valid={valid} /></div>
    {tab === 'build' && <section className="space-y-3 rounded-xl border bg-card p-4">
      <h3 className="font-semibold">{ru ? 'Своя логика WASM' : 'Custom WASM logic'}</h3>
      <div className={cn('inline-flex items-center gap-2 text-sm', valid ? 'text-foreground' : 'text-destructive')}>
        {valid && <Check className="size-4" aria-hidden />}
        {Math.ceil(size(JSON.stringify(config))/1024)} / {limit/1024} {ru ? 'КиБ' : 'KiB'}
      </div>
      <p>{ru ? 'Скачайте studio.json в папку Extension Kit. Для нового проекта используйте команды ниже. Для существующего пропустите создание и укажите свою папку.' :
        'Download studio.json into Extension Kit. Use these commands for a new project. For an existing project, skip creation and replace the folder name.'}</p>
      <pre className="overflow-auto rounded-lg bg-muted p-3 text-xs" dir="ltr"><code>{commands.join('\n')}</code></pre>
      <p className="text-muted-foreground">{ru ? 'Сцены передают WASM номер по порядку. При перестановке проверьте обработку номеров. Затем загрузите .rzx, сверьте права, выберите лимиты и подтвердите включение.' :
        'WASM receives each scene by position. Review its logic when changing the order. Upload the .rzx, review permissions and limits, then confirm activation.'}</p>
    </section>}
  </fieldset>
}
