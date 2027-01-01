import { bind90, isRead50, metric90Value, validOperations50, type Platform50 } from './platform-spec50'
import type { PlatformProvider, PlatformRows } from './runtime40/bridge'

type Row = PlatformRows['rows'][number][number]
type Tables = Map<string, Map<string, Row>>
const encoder = new TextEncoder()
const size = (object: unknown) => encoder.encode(JSON.stringify(object)).byteLength

// PostgreSQL orders text by UTF-8 bytes (COLLATE "C"), not by the browser locale.
function compare(x: Row[string], y: Row[string]) {
  if (x === y) return 0
  if (x == null || y == null) return x == null ? 1 : -1
  if (typeof x === 'string' && typeof y === 'string') {
    const a=encoder.encode(x), b=encoder.encode(y)
    for (let i=0; i<Math.min(a.length,b.length); i++) if (a[i]!==b[i]) return a[i]-b[i]
    return a.length-b.length
  }
  return x < y ? -1 : 1
}

// Deliberately independent of the admin client and storage. One disposable
// dataset per preview, including for a guest that names a shared table.
export type PreviewFacts = { principal:string; ageDays:number; points:number; daysLeft:number; planId:string }
export function previewStorage60(app: Platform50, records: Record<string, PlatformRows['rows']>, facts?:PreviewFacts): PlatformProvider {
  let state: Tables = new Map()
  let revision = 0
  const day = Math.floor(Date.now() / 86_400_000)
  return async (call, signal, deliver) => {
    const route = app.routes.find(r => r.name === call.route && r.trigger === 'api')
    if (!app.fullstack || !route || isRead50(route) !== call.readonly ||
      (!call.readonly && (call.intervalMs || route.scope !== 'personal'))) return deliver(null)
    function evaluate() {
      if (!route || signal.aborted) return
      try {
        const ops = bind90(route, call.args, { principal: 'demo', ...facts, day, score: 0, sequence: 0, move: 0 })
        if (!validOperations50(app.storage, ops)) return deliver(null)
        if (call.readonly && Object.hasOwn(records, route.name)) return deliver({ rows: records[route.name] })
        const draft: Tables = new Map(Array.from(state, ([name, rows]) => [name, new Map(rows)]))
        const rows: PlatformRows['rows'] = []
        const prefix = route.scope + '/'
        let next=revision
        let changed=false
        for (const op of ops) {
          if (op.op==='revision' || op.op==='expect') {
            if (op.op==='expect' && !next) return deliver(null)
            next ||= 1
            const token='00000000-0000-4000-8000-'+String(next).padStart(12,'0')
            if(op.op==='expect' && op.revision!==token) return deliver(null)
            rows.push([{revision:token}])
            continue
          }
          const key = prefix + op.table
          const table = draft.get(key) ?? new Map<string, Row>()
          const fields = app.storage.tables.find(t => t.name === op.table)!.columns
          draft.set(key, table)
          if(op.op==='page' || op.op==='aggregate') {
            const filtered=[...table.values()].filter(row=>Object.entries(op.where ?? {}).every(([k,v])=>row[k]===v))
            if(op.op==='aggregate'){
              const values=filtered.map(row=>op.column ? row[op.column] as number|null : null)
              rows.push([{value:metric90Value(op.fn,values)}])
            } else {
              rows.push(filtered.filter(row=>String(row.id)>op.after)
                .sort((a,b)=>String(a.id)<String(b.id)?-1:1).slice(0,op.limit))
            }
            continue
          }
          if (op.op === 'list') {
            const by = op.orderBy ?? 'id'
            const dir = op.desc ? -1 : 1
            rows.push(Array.from(table.values()).filter(row =>
              Object.entries(op.where ?? {}).every(([k,v]) => row[k] === v)).sort((a,b) => {
              return compare(a[by], b[by]) * dir || compare(a.id, b.id)
            }).slice(0, op.limit ?? 20))
            continue
          }
          if(op.op !== 'get' && !changed){changed=true; if (next) next++}
          const old = table.get(op.id)
          if (op.op === 'get') rows.push(old ? [old] : [])
          else if (op.op === 'delete') rows.push(table.delete(op.id) ? [{ id: op.id }] : [])
          else if (op.op === 'patch' && !old) rows.push([])
          else {
            const row = { id: op.id, ...Object.fromEntries(fields.map(f => [f.name, null])), ...old, ...op.values }
            table.set(op.id, row)
            rows.push([row])
          }
        }
        let count = 0, bytes = 0
        for (const [key, table] of draft) {
          const fields = app.storage.tables.find(t => key.endsWith('/' + t.name))!.columns
          for (const row of table.values()) {
            count++
            bytes += size(row)
            for (const f of fields) if (f.references && row[f.name] != null &&
              !draft.get(key.slice(0, key.indexOf('/') + 1) + f.references)?.has(String(row[f.name]))) return deliver(null)
          }
        }
        if (count > Math.min(256, app.storage.maxRows) || bytes > Math.min(262144, app.storage.maxBytes) ||
          size({rows}) > 65536) return deliver(null)
        if (!call.readonly) state=draft
        revision=next
        deliver({ rows })
      } catch { deliver(null) }
    }
    evaluate()
    if (!signal.aborted && call.intervalMs) await new Promise<void>(resolve => {
      const timer = setInterval(evaluate, call.intervalMs)
      signal.addEventListener('abort', () => { clearInterval(timer); resolve() }, { once: true })
    })
  }
}
