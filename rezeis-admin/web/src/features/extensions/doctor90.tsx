import { useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useLabels } from './use-extensions'

const host = (prefix: string) =>
  z.strictObject({
    version: z.string().regex(/^\d+(?:\.\d+){1,3}$/),
    capabilities: z
      .array(
        z
          .string()
          .max(80)
          .regex(/^[a-z0-9.-]+$/)
          .startsWith(prefix),
      )
      .max(128),
  })
const report = z.strictObject({ panel: host('panel.extension-'), cabinet: host('web.extension-') })

const names = z.array(z.string().regex(/^[A-Za-z0-9._-]{1,96}$/)).max(192)
const scopedReport = report.extend({ permissions: names, hidden: names, disabled: names })

export function Doctor90({ scope }: { scope?: { id: string; generation: number } }) {
  const { locale } = useLabels()
  const ru = locale === 'ru'
  const [busy, working] = useState(false)
  const [error, warn] = useState(false)
  async function download() {
    working(true)
    warn(false)
    try {
      const data = scope
        ? scopedReport.parse((await api.post('/admin/extensions/developer-snapshot', scope)).data)
        : report.parse((await api.get('/admin/extensions/developer-snapshot')).data)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      link.download = 'hosts.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    } catch {
      warn(true)
    } finally {
      working(false)
    }
  }
  return (
    <section className="space-y-2 rounded-xl border p-3 text-sm">
      <strong>{ru ? 'Проверка совместимости' : 'Compatibility check'}</strong>
      <p className="text-muted-foreground">
        {scope
          ? ru
            ? 'Включает версии, функции, разрешения, скрытые места и отключённые методы. Файл не содержит адресов, ключей и данных участников.'
            : 'Includes versions, features, permissions, hidden placements and disabled routes. No endpoints, keys or member data.'
          : ru
            ? 'В файл попадут только версии панели и кабинета и поддерживаемые функции. Разрешения конкретной установки проверяются отдельно.'
            : 'Exports only panel and cabinet versions and supported features. Check installation permissions separately.'}
      </p>
      <Button
        type="button"
        className="min-h-11"
        variant="outline"
        disabled={busy}
        onClick={() => void download()}
      >
        {ru ? 'Скачать hosts.json' : 'Download hosts.json'}
      </Button>
      <code className="block break-all">doctor &lt;project&gt; --hosts @hosts.json</code>
      {error && (
        <p role="alert">
          {ru ? 'Проверьте права и подключение кабинета.' : 'Check your permissions and cabinet connection.'}
        </p>
      )}
    </section>
  )
}
