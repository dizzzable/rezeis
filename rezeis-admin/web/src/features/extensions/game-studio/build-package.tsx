import { useState } from 'react'
import { PackageOpen } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useLabels } from '../use-extensions'
import type { Studio37 } from '../studio37'
import { archive37, metadata37, type PackageOptions } from './archive37'
import { NumberField } from './fields'

export function GamePackage({ config, valid }: { config: Studio37; valid: boolean }) {
  const ru = useLabels().locale === 'ru'
  const [values,set] = useState<PackageOptions>({
    id:'', publisher:'', version:'1.0.0', name:{ru:'',en:''}, points:0, codes:{},
  })
  const [error,setError] = useState(false)
  const ids = [...new Set(config.tournament?.prizes)]
  const complete = valid && metadata37.safeParse(values).success && ids.every(id => values.codes[id])
  function download() {
    try {
      const file = archive37(config,values)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([new Uint8Array(file.bytes)], { type:'application/octet-stream' }))
      link.download = file.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 5000)
      setError(false)
    } catch { setError(true) }
  }
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <h3 className="flex items-center gap-2 font-semibold"><PackageOpen className="size-5" aria-hidden />
      {ru ? 'Готовая игра без командной строки' : 'Build a game in the browser'}</h3>
    <p className="text-muted-foreground">{ru
      ? 'Игра ведёт рейтинг, считает серии и лучший результат. Каждая победа может принести баллы. Для турнира задайте дни продления по личному промокоду.'
      : 'The game tracks scores, rounds and personal bests. Set optional points per win and extension days per tournament code.'}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {(['ru','en'] as const).map(lang => <label key={lang} className="grid gap-1">
        {(ru ? 'Название' : 'Name') + ' · ' + lang.toUpperCase()}
        <Input maxLength={64} value={values.name[lang]} onChange={e => set({...values,name:{...values.name,[lang]:e.target.value}})} />
      </label>)}
      <label className="grid gap-1">{ru ? 'ID игры' : 'Game ID'}
        <Input maxLength={96} placeholder="org.example.arcade" value={values.id} onChange={e=>set({...values,id:e.target.value})} /></label>
      <label className="grid gap-1">{ru ? 'Издатель' : 'Publisher'}
        <Input maxLength={48} placeholder="example" value={values.publisher} onChange={e=>set({...values,publisher:e.target.value})} /></label>
      <label className="grid gap-1">{ru ? 'Версия' : 'Version'}
        <Input maxLength={20} value={values.version} onChange={e=>set({...values,version:e.target.value})} /></label>
      <NumberField label={ru ? 'Баллы за победу · 0 отключает' : 'Points per win · 0 disables'} value={values.points}
        max={1000000} change={points=>set({...values,points})} />
      {ids.map(id => <NumberField key={id} min={1} max={365} value={values.codes[id] ?? 0}
        label={(ru ? 'Дней по коду №' : 'Days for code #') + id}
        change={days=>set({...values,codes:{...values.codes,[id]:days}})} />)}
    </div>
    <p className="text-xs text-muted-foreground">{ru
      ? 'ID из 3–6 частей через точку. Издатель и каждая часть ID начинаются со строчной латинской буквы. Допустимы цифры и дефис. При обновлении увеличьте версию и сохраните ID и издателя.'
      : 'Use 3–6 dot-separated ID segments. Start the publisher and each segment with a lowercase Latin letter. Digits and hyphens are allowed. Keep ID and publisher and increase the version when updating.'}</p>
    <p className="text-xs">{ru ? 'Пакет без подписи. Загрузите его в «Расширения», задайте лимиты и отдельно подтвердите права.' :
      'Unsigned package. Upload it in Extensions, set budgets and approve permissions separately.'}</p>
    {error && <p role="alert">{ru ? 'Проверьте параметры пакета.' : 'Check package settings.'}</p>}
    <Button type="button" disabled={!complete} onClick={download}>{ru ? 'Скачать .rzx' : 'Download .rzx'}</Button>
  </section>
}
