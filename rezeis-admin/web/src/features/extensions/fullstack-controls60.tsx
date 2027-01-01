import { useState } from 'react'
import { z } from 'zod'
import { ShieldCheck, Server } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Amount } from './game-fields'
import { selectCheckout60, type Platform50 } from './platform-spec50'
import { useOperationsWords } from './use-extensions'
import { SectionLayout60 } from './section-layout60'
import type { Options } from './fullstack-policy60'

export function Permissions60({ installationId, app, places, options, enabled, set }: {
  installationId?: string;
  app: Platform50; places?: readonly string[]; options: Options; enabled: boolean; set: (options: Options) => void
}) {
  const t = useOperationsWords()
  const [amount, setAmount] = useState(10000)
  const [plan, setPlan] = useState('demo-plan')
  const [renew, setRenew] = useState(false)
  const [usd, setUsd] = useState(false)
  const full = app.fullstack!
  const hooks = full.hooks ?? []
  const patch = (change: Partial<Options>) => set({ ...options, ...change })
  const currency = usd ? 'USD' : 'RUB'
  const result = selectCheckout60(hooks.filter(h => options.hooks.includes(h.id)), {
    on: renew ? 'renewal' : 'purchase', amountMinor: amount, planId: plan, currency,
  })
  const levels = {
    standard: t('standard60','Стандартный','Standard'),
    extended: t('extended60','Расширенный','Extended'),
    server: t('server60','Серверный','Server'),
    trusted: t('trusted60','Доверенный','Trusted'),
  }
  return <section className="space-y-3 rounded-xl border bg-card p-4">
    <h4 className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-4" />
      {t('trust60','Уровень доступа','Access level')} · {levels[full.trust]}</h4>
    {full.replace && <p className="rounded-lg bg-muted p-3">{t('replace60',
      'Участник сможет открыть приложение вместо обычного раздела и в любой момент вернуть стандартный вид.',
      'Members can open this app in place of a section and restore the original view at any time.')}</p>}
    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
      {[
        [t('tableCount60','Таблицы','Tables'), options.tables],
        [t('fieldCount60','Поля на таблицу','Fields per table'), options.columns],
        [t('routeCount60','Методы','Routes'), options.routes],
      ].map(([label, count]) => <div key={label} className="flex gap-2">
        <dt>{label}</dt><dd className="font-medium tabular-nums text-foreground">{count}</dd>
      </div>)}
    </dl>
    <div className="grid gap-3 sm:grid-cols-2">
      <Amount label={t('rows60','Лимит записей','Row limit')} min={1} max={app.storage.maxRows} value={options.maxRows} set={maxRows => patch({ maxRows })} />
      <Amount label={t('bytes60','Лимит данных в байтах','Data limit in bytes')} min={1024} max={app.storage.maxBytes} value={options.maxBytes} set={maxBytes => patch({ maxBytes })} />
    </div>
    {options.maxBytes > 8 * 1024 * 1024 && <p>{t('largeArchive70','Для больших объёмов используйте зашифрованную копию .rzx70. Для восстановления нужен исходный ключ панели.',
      'Use encrypted .rzx70 archives for large datasets. Restoring requires the original panel key.')}</p>}
    {options.layout && <SectionLayout60 installationId={installationId} layout={options.layout} allowReplace={!!full.replace}
      otherLaunch={!!places?.some(p => p === 'profile' || p === 'bonuses')} update={layout => patch({ layout })} />}
    {!!hooks.length && <div className="space-y-3 border-t pt-3">
      <h5 className="font-medium">{t('prices60','Скидки для участников','Member discounts')}</h5>
      <p className="text-muted-foreground">{t('stack60','Применяется одна наибольшая скидка к разовой оплате без других скидок. Диапазон указан в копейках или центах.',
        'The largest discount applies to a one-time payment at full price. Ranges use minor units.')}</p>
      {hooks.map(h => <label key={h.id} className="flex items-start gap-3 rounded-lg border p-3">
        <input type="checkbox" checked={options.hooks.includes(h.id)} onChange={event => patch({ hooks: event.target.checked ?
          [...options.hooks, h.id] : options.hooks.filter(id => id !== h.id) })} />
        <span className="min-w-0 break-all"><strong>{h.discountBps / 100}% · {h.on === 'purchase' ? t('buy60','Покупка','Purchase') : t('renew60','Продление','Renewal')}</strong>
          <span className="block text-xs text-muted-foreground">{h.id} · {h.minAmount ?? 0} – {h.maxAmount ?? '∞'} {h.currency} · {h.planIds?.join(', ') || t('allPlans60','Все тарифы','All plans')}</span>
        </span></label>)}
      <details className="space-y-2 rounded-lg bg-muted p-3">
        <summary className="cursor-pointer">{t('simulate60','Проверить цену без оплаты','Simulate price without payment')}</summary>
        <label>{t('plan60','ID тарифа','Plan ID')}<Input value={plan} maxLength={96} onChange={e => setPlan(e.target.value)} /></label>
        <Amount label={t('minor60','Сумма в копейках или центах','Amount in minor units')} min={1} max={1000000000} value={amount} set={setAmount} />
        <label className="flex gap-2"><input type="checkbox" checked={renew} onChange={e => setRenew(e.target.checked)} />{t('renew60','Продление','Renewal')}</label>
        <label className="flex gap-2"><input type="checkbox" checked={usd} onChange={e => setUsd(e.target.checked)} />USD</label>
        <output className="block font-medium">{result?.id ?? t('no60','Без скидки','No discount')} · {Number.isSafeInteger(amount) && amount > 0 ? ((amount - (result?.discountMinor ?? 0)) / 100).toFixed(2) : '—'} {currency}</output>
      </details>
    </div>}
    {full.service && <div className="space-y-2 border-t pt-3">
      <h5 className="font-medium">{full.service.id} · {full.service.version}</h5>
      {!enabled && <>
        <p>{t('agent60','По желанию подключите собственный агент. При сохранении пустых полей управление отключится. Требуются отдельный ключ и заранее одобренный образ.',
          'Optional operator agent. Saving empty fields disconnects management. A dedicated key and a preapproved image are required.')}</p>
        <label>HTTPS<Input autoComplete="off" type="url" maxLength={512} value={options.url} placeholder="https://agent.example.org/v1/control" onChange={e => patch({ url: e.target.value })} /></label>
        <label>{t('agentKey60','Ключ управления','Management key')}<Input type="password" autoComplete="new-password" maxLength={128} value={options.secret} onChange={e => patch({ secret: e.target.value })} /></label>
      </>}
    </div>}
    {!enabled && <label className="flex items-start gap-2 border-t pt-3">
      <input type="checkbox" checked={options.accepted} onChange={e => patch({ accepted: e.target.checked })} />
      {t('accept60','Разрешаю запрошенный уровень, выбранные правила и лимиты для этой версии','Approve this access level, selected rules and limits for this version')}
    </label>}
  </section>
}

const response = z.object({ leaseExpiresAt: z.iso.datetime().nullable().optional(), state: z.enum(['running','stopped','absent','failed']), version: z.string().nullable(),
  previous: z.string().nullable(), backup: z.boolean(),
  logs: z.array(z.object({ at: z.string(), action: z.string(), result: z.string() })) })
export function Server60({ url, generation, locked }: { url: string; generation: number; locked: boolean }) {
  const t = useOperationsWords()
  const labels = {
    status: t('status60','Проверить','Check status'), logs: t('logs60','Журнал','Log'), start: t('start60','Запустить','Start'),
    stop: t('stopService60','Остановить','Stop'), rollback: t('rollback60','Откатить','Roll back'),
    backup: t('backup60','Создать копию','Back up'), restore: t('restore60','Восстановить','Restore'),
  }
  const states = { running: t('running60','Работает','Running'), stopped: t('stopped60','Остановлен','Stopped'),
    absent: t('absent60','Не запущен','Absent'), failed: t('failed60','Ошибка','Failed') }
  const [state, setState] = useState<z.infer<typeof response>>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function send(action: keyof typeof labels) {
    if (busy || locked) return
    if (action !== 'status' && action !== 'logs' && !window.confirm(labels[action] + '? ' +
      (action === 'restore' ? t('overwrite60','Данные сервера приложения будут заменены из копии.','This overwrites the app database with its backup.') :
        t('confirmAgent60','Команда будет отправлена агенту оператора.','This sends a command to your operator agent.')))) return
    setBusy(true)
    setFailed(false)
    try {
      const result = await api.post(url + '/control', { id: crypto.randomUUID(), generation, action, confirm: true }, { timeout: 95000 })
      setState(response.parse(result.data))
    } catch { setState(undefined); setFailed(true) }
    finally { setBusy(false) }
  }
  return <section className="space-y-3 rounded-xl border p-4">
    <h4 className="flex items-center gap-2 font-medium"><Server className="size-4" />{t('control60','Сервер приложения','Application server')}</h4>
    <p>{t('lease60','Остановите сервер до отключения плагина. После отключения агент доступен только оператору вне панели.',
      'Stop the server before disabling the plugin. Once disabled, the operator can only manage the agent outside the panel.')}</p>
    {failed && <p role="alert">{t('uncertain60','Команда не подтверждена. Сначала проверьте состояние.','Command not confirmed. Check status before trying again.')}</p>}
    {state?.leaseExpiresAt && <p>{t('leaseExpiry60','Срок работы до','Lease ends')} {new Date(state.leaseExpiresAt).toLocaleString()}</p>}
    {state && <p role="status">{states[state.state]} · {state.version ?? '—'} {state.previous && '← ' + state.previous}</p>}
    <div className="flex flex-wrap gap-2">{(Object.keys(labels) as (keyof typeof labels)[]).map(action =>
      <Button type="button" key={action} size="sm" variant="outline" onClick={() => void send(action)}
        disabled={locked || busy || (!state && !['status','logs'].includes(action)) || (action === 'restore' && !state?.backup) ||
          (action === 'rollback' && !state?.previous)}>{labels[action]}</Button>)}</div>
    {state?.logs.map((line,i) => <p key={i} className="text-xs tabular-nums">{new Date(line.at).toLocaleString()} · {labels[line.action as keyof typeof labels]} · {line.result === 'ok' ? 'OK' : states.failed}</p>)}
  </section>
}
