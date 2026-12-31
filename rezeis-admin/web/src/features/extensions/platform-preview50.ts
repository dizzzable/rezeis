import { previewStorage60, type PreviewFacts } from './preview-storage60'
import { z } from 'zod/v4'
import { isRead50, type Platform50 } from './platform-spec50'
import type { PlatformProvider, PlatformRows, PlatformView } from './runtime40/bridge'

// Host-managed forms are not callable from the guest, even in a dry run.
export function previewIntegrations(spec:Platform50) {
  return spec.fullstack?.integrations?.filter(method=>!spec.fullstack?.forms?.some(form=>form.route===method.route)) ?? []
}
export function previewView(spec: Platform50): PlatformView {
  const api = spec.routes.filter(route => route.trigger === 'api')
  return {
    ...('fullstack' in spec && spec.fullstack ? { fullstack: true as const } : {}),
    ui: spec.ui, routes: [...api.map(route => route.name), ...previewIntegrations(spec).map(i => i.route)], readonly: api.filter(isRead50).map(route => route.name),
    shared: spec.routes.some(route => route.scope === 'shared'), webhook: spec.routes.some(route => !!route.webhook),
  }
}

const row = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,30}$/).refine(name => !['principal','constructor','prototype'].includes(name)),
  z.union([z.boolean(), z.int32(), z.null(), z.string().max(1024)]),
).refine(data => Object.keys(data).length > 0 && Object.keys(data).length <= 65)
const examples = z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),z.array(z.array(row).max(100)).min(1).max(32))
export function mockProvider(spec: Platform50, source: string, facts?:PreviewFacts): PlatformProvider | null {
  try {
    if (new TextEncoder().encode(source).length > 65_536) return null
    const raw: unknown = JSON.parse(source)
    const records = examples.parse(raw)
    const allowed = previewView(spec).readonly
    if (JSON.stringify(records) !== JSON.stringify(raw) ||
        Object.keys(records).some(name => !allowed.includes(name))) return null
    if (spec.fullstack) {
      const storage = previewStorage60(spec, records, facts)
      return async (call,signal,deliver) => {
        if (signal.aborted) return
        const remote = previewIntegrations(spec).find(i => i.route === call.route)
        if (!remote) return storage(call,signal,deliver)
        if (call.args.length !== remote.fields.length || call.readonly || call.intervalMs ||
            call.args.some(arg => typeof arg !== 'string' || arg.length>256 || /[\p{Cc}\p{Cs}]/u.test(arg))) return deliver(null)
        // No real request, secrets or form values enter the test response.
        deliver({rows:[[Object.fromEntries(remote.result.map(field=>[field,field === 'status' ? 'ok' : 'demo']))]]})
      }
    }
    return async (call, signal, deliver) => {
      if (!call.readonly || !allowed.includes(call.route)) return deliver(null)
      const count = spec.routes.find(r => r.name === call.route)?.operations.length ?? 1
      const reply: PlatformRows = {
        rows: Object.hasOwn(records,call.route) ? records[call.route] : Array.from({length:count}, () => []),
      }
      if (signal.aborted) return
      deliver(reply)
      if (call.intervalMs && !signal.aborted) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true}))
      }
    }
  } catch { return null }
}
