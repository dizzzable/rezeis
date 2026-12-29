import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { strFromU8, unzipSync } from 'fflate'
import { parsePackage33 } from '../../../../src/modules/extensions/package33'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { PackageIssue, Resources } from './package-resources'
import { reviewedAssets } from './reviewed-assets'
import { PackageDialog } from './extension-review'
import { selectAssets, studioFiles } from './studio-package'
import Builder from './extension-builder'

const limits = { fix: 262144, theme: 10485760, page: 20971520, game: 52428800, module: 52428800 }
const policy = { limits, maximum: limits, revision: 3 }
const wasm = { maxModuleBytes: 10485760, maxModules: 16, memoryMiB: 32, timeoutMs: 1500, concurrency: 1, violationLimit: 3 }
const report = { current: '1.0.0.0', target: '1.0.0.0', recovery: false, items: [] }
const stats = {
  kind: 'page', bytes: 20480, files: 4, assets: 1, unpackedBytes: 20000, metadataBytes: 900,
  entries: [{ path: 'assets/logo.png', bytes: 19000 }],
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('validates limits by type and saves byte values with the revision used to edit', async () => {
  const memory = {
    rss: 10485760, heapUsed: 1048576, arrayBuffers: 2048,
    peakUploadBytes: 20480, peakValidationRss: 11534336, peakValidationArrayBuffers: 32768,
  }
  let current = policy
  vi.spyOn(api, 'get').mockImplementation(async path => ({
    data: path.endsWith('limits') ? current : { ...report, memory, items: [{
      id: '69743c9b-e0b4-484c-96d2-deee1e00565a', extensionId: 'org.example.bundle',
      generation: 1, currentVersion: '1.0.1', versions: 2, bytes: 30720, sdk: '3.3', packageStats: stats,
      enabled: false, removed: false, usage: null,
    }] },
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    current = { ...policy, revision: 4, limits: { ...limits, page: 4096 } }
    return { data: current }
  })
  renderWithProviders(<Resources />)
  const input = await screen.findByRole('spinbutton', { name: /Page/ })
  expect(input).toHaveValue(20480)
  expect(screen.getAllByRole('spinbutton')).toHaveLength(5)
  expect(await screen.findByText('11 MiB')).toBeVisible()
  expect(screen.getByText('30 KiB')).toBeVisible()
  expect(screen.getByText(/entire API process/)).toBeVisible()
  expect(screen.getByText(/Files 4/)).toBeVisible()
  const save = screen.getByRole('button', { name: 'Save limits' })
  for (const value of ['0', '20481', '1.0001']) {
    fireEvent.change(input, { target: { value } })
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(save).toBeDisabled()
  }
  expect(post).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '4' } })
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/extensions/limits', {
    revision: 3, limits: { ...limits, page: 4096 },
  }))
  await waitFor(() => expect(input).toHaveValue(4))
})

it('validates SDK 3.4 fields independently and saves them atomically with the upload policy', async () => {
  let current = { ...policy, wasm }
  const updated = { maxModuleBytes: 1536, maxModules: 2, memoryMiB: 128, timeoutMs: 100, concurrency: 3, violationLimit: 20 }
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('limits') ? current : report }))
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    current = { ...current, revision: 4, wasm: updated }
    return { data: current }
  })
  renderWithProviders(<Resources />)
  const save = await screen.findByRole('button', { name: 'Save limits' })
  expect(save).toBeDisabled()
  for (const [name, invalid, valid] of [
    [/Size per module/, '10241', '1.5'], [/Modules per chain/, '0', '2'], [/Linear memory/, '129', '128'],
    [/Time per run/, '99', '100'], [/Concurrent runs/, '1.1', '3'], [/Violations before/, '1', '20'],
  ] as const) {
    const field = screen.getByRole('spinbutton', { name })
    fireEvent.change(field, { target: { value: invalid } })
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(save).toBeDisabled()
    fireEvent.change(field, { target: { value: valid } })
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(save).toBeEnabled()
  }
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/extensions/limits', { revision: 3, limits, wasm: updated }))
  await waitFor(() => expect(save).toBeDisabled())
})

it('preserves a conflicting WASM edit until the operator explicitly discards it', async () => {
  let current = { ...policy, wasm }
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('limits') ? current : report }))
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    current = { ...policy, revision: 4, wasm: { ...wasm, memoryMiB: 64 } }
    throw { isAxiosError: true, response: { status: 409 } }
  })
  renderWithProviders(<Resources />)
  const memory = await screen.findByRole('spinbutton', { name: /Linear memory/ })
  fireEvent.change(memory, { target: { value: '128' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }))
  expect(await screen.findByText(/Limits have changed/)).toBeVisible()
  expect(memory).toHaveValue(128)
  expect(memory).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))
  expect(memory).toHaveValue(64)
  expect(post).toHaveBeenCalledOnce()
})

it('shows per-extension WASM metrics, translates failure reasons and links back without enabling', async () => {
  const id = '69743c9b-e0b4-484c-96d2-deee1e00565a'
  const item = {
    id, extensionId: 'org.example.chain', generation: 7, currentVersion: '1.1.1',
    enabled: false, removed: false, usage: null, sdk: '3.4',
    wasm: { calls: 10, errors: 4, cpuMs: 8.5, peakPages: 16, violations: 3,
      autoDisabled: true, lastReason: 'timeout', lastAt: '2026-12-29T21:40:00Z' },
  }
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('limits')
    ? { ...policy, wasm } : { ...report, items: [item] } }))
  const post = vi.spyOn(api, 'post')
  const open = vi.fn()
  renderWithProviders(<Resources open={open} />)
  expect(await screen.findByText('Automatically disabled')).toBeVisible()
  expect(screen.getByText('1 MiB')).toBeVisible()
  expect(screen.getByText('8.5')).toBeVisible()
  expect(screen.getByText(/exceeded its time limit/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Open extension' }))
  expect(open).toHaveBeenCalledWith(id)
  expect(post).not.toHaveBeenCalled()
})

it('explains a rejected chain without echoing arbitrary server output', () => {
  const issue = { path: 'ui.json/compute/modules', message: 'LIMIT' }
  const error = { isAxiosError: true, response: { status: 422, data: { code: 'EXTENSION_INVALID', issues: [issue] } } }
  renderWithProviders(<PackageIssue error={error} />)
  expect(screen.getByRole('alert')).toHaveTextContent('The WASM chain exceeds a limit')
  expect(screen.getByRole('alert')).not.toHaveTextContent('LIMIT')
})

it('shows the chain in manifest order before installation, regardless of archive order', async () => {
  const label = { ru: 'Описание', en: 'Description' }
  const modules = ['modules/weeks.wasm', 'modules/bonus.wasm']
  const orderedFiles = [...modules].reverse().map(path => ({ path, bytes: 42 }))
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {
    packageStats: { ...stats, kind: 'module', entries: orderedFiles, modules: orderedFiles, memoryPages: 4 },
    sha256: 'a'.repeat(64), unsupported: [], review: 'ticket',
    manifest: { apiVersion: '3.4', id: 'org.example.bundle', name: label, version: '1.0.0', publisher: 'example',
      permissions: ['ui.admin.dashboard', 'run.module.compute'] },
    ui: { component: 'compute', slots: ['admin.dashboard'], compute: {
      action: label, modules, inputs: [{ label, min: 1, max: 10, initial: 5 }], outputs: [{ label }], parameters: [],
    } },
    effectiveSettings: { message: label, tone: 'info' }, installationId: null, operation: 'install', currentVersion: null,
  } })
  renderWithProviders(<PackageDialog file={new File(['test'], 'chain.rzx')} onCancel={vi.fn()} onSaved={vi.fn()} onError={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Review extension' }))
  expect(await screen.findByText(/WASM execution order/)).toBeVisible()
  expect(screen.getByText(/Declared maximum linear memory/)).toHaveTextContent('256 KiB')
  expect(Array.from(document.querySelectorAll('ol li'), item => item.textContent)).toEqual(modules)
  expect(post).toHaveBeenCalledOnce()
})

it('does not rebase a stale draft over new limits or fabricate missing measurements', async () => {
  let current = policy
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('limits') ? current : report }))
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    current = { ...policy, revision: 4, limits: { ...limits, fix: 4096 } }
    throw { isAxiosError: true, response: { status: 409 } }
  })
  renderWithProviders(<Resources />)
  const input = await screen.findByRole('spinbutton', { name: /Temporary fix/ })
  expect(screen.getByText(/did not report memory/)).toBeVisible()
  fireEvent.change(input, { target: { value: '8' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }))
  expect(await screen.findByText(/Limits have changed/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save limits' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))
  expect(input).toHaveValue(4)
  expect(post).toHaveBeenCalledTimes(1)
})

it('reviews larger archives from the server manifest and refuses oversized files before upload', async () => {
  const label = { ru: 'Описание', en: 'Description' }
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {
    packageStats: stats, sha256: 'a'.repeat(64), unsupported: [], review: 'ticket',
    manifest: { apiVersion: '3.3', id: 'org.example.bundle', name: label, version: '1.0.0', publisher: 'example', permissions: [] },
    ui: { component: 'notice', slots: ['admin.dashboard'] }, effectiveSettings: { message: label, tone: 'info' },
    installationId: null, operation: 'install', currentVersion: null,
  } })
  const props = { onCancel: vi.fn(), onSaved: vi.fn(), onError: vi.fn() }
  const large = new File(['large'], 'not-valid.rzx')
  Object.defineProperty(large, 'size', { value: 52428801 })
  const { unmount } = renderWithProviders(<PackageDialog {...props} file={large} />)
  expect(screen.getByRole('alert')).toHaveTextContent('50 MiB')
  expect(post).not.toHaveBeenCalled()
  unmount()
  renderWithProviders(<PackageDialog {...props} file={new File([new Uint8Array(20480)], 'sample.rzx')} />)
  fireEvent.click(screen.getByRole('button', { name: 'Review extension' }))
  fireEvent.click(await screen.findByText(/Files 4/))
  expect(screen.getByText('assets/logo.png')).toBeVisible()
  expect(screen.getByText(/SDK 3.3/)).toBeVisible()
  expect(post).toHaveBeenCalledTimes(1)
})

it('produces separate Studio pages and only the referenced local assets, retaining motion and theme', async () => {
  const inspect = vi.fn<(file: File) => void>()
  renderWithProviders(<Builder inspect={inspect} />)
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'runStudio' } })
  fireEvent.change(screen.getByLabelText('SDK version'), { target: { value: '3.3' } })
  fireEvent.change(screen.getByLabelText('Package type'), { target: { value: 'game' } })
  for (const input of screen.getAllByRole('textbox')) {
    if (!(input as HTMLInputElement).value) fireEvent.change(input, { target: { value: 'Test' } })
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  fireEvent.change(screen.getByLabelText('Images and fonts'), { target: { files: [
    new File([new Uint8Array(png)], 'logo.png'), new File(['unused'], 'other.webp'),
  ] } })
  fireEvent.change(screen.getByLabelText('Background image'), { target: { value: 'assets/logo.png' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review and install' }))
  await waitFor(() => expect(inspect).toHaveBeenCalledOnce())
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = reject
    reader.readAsArrayBuffer(inspect.mock.calls[0][0])
  })
  const archive = unzipSync(new Uint8Array(bytes))
  const parsed = parsePackage33(Buffer.from(bytes))
  expect(parsed?.kind).toBe('game')
  expect(parsed?.assets[0].bytes.equals(png)).toBe(true)
  expect(parsed?.ui).toMatchObject({ studio: { cabinet: { pages: [{ title: { en: 'My goal' } }] } } })
  const file = inspect.mock.calls[0][0]
  const indexed = { ...stats, kind: 'game' as const, files: 5, bytes: file.size, entries: parsed?.entries }
  const logo = reviewedAssets(file, indexed)?.get('assets/logo.png')
  expect(logo?.type).toBe('image/png')
  expect(logo?.size).toBe(png.length)
  expect(reviewedAssets(file, { ...indexed, bytes: file.size - 1 })).toBeUndefined()
  expect(reviewedAssets(file, { ...indexed, files: 4 })).toBeUndefined()
  expect(Object.keys(archive)).toEqual([
    'manifest.json', 'ui.json', 'assets/logo.png', 'pages/admin-1.json', 'pages/cabinet-1.json',
  ])
  expect(JSON.parse(strFromU8(archive['manifest.json']))).toMatchObject({ apiVersion: '3.3', kind: 'game' })
  const { studio } = JSON.parse(strFromU8(archive['ui.json']))
  expect(studio.cabinet.pages).toEqual([{ $ref: 'pages/cabinet-1.json' }])
  expect(studio.cabinet.theme).toMatchObject({ backgroundAsset: 'assets/logo.png', radius: 16 })
  expect(studio.cabinet.motion.duration).toBe(300)
  expect(studio.admin.theme.backgroundAsset).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: /assets\/logo.png/ }))
  expect(screen.getByRole('button', { name: 'Review and install' })).toBeDisabled()
  expect(screen.getByText(/Add missing files/)).toBeVisible()
})

it('rejects disallowed names, case collisions and size violations and collects all asset references', () => {
  const files = (...names: string[]) => names.map(name => new File(['x'], name))
  expect(selectAssets(new Map(), files('escape.svg'))).toBe('assetNameError')
  expect(selectAssets(new Map(), files('CON.png'))).toBe('assetNameError')
  expect(selectAssets(new Map(), files('a.woff2','b.woff2','c.woff2','d.woff2','e.woff2'))).toBe('assetSizeError')
  expect(selectAssets(new Map(), files('foo.png', 'Foo.png'))).toBe('assetDuplicate')
  expect(selectAssets(new Map(), [new File([], 'empty.jpg')])).toBe('assetSizeError')
  const bundle = studioFiles({ cabinet: {
    initial: [], theme: { fontAsset: 'assets/type.woff2' }, pages: [{
      title: { ru: 'Тест', en: 'Test' },
      items: [
        { type: 'text', iconAsset: 'assets/icon.jpg', label: { ru: 'Тест', en: 'Test' } },
        { type: 'image', asset: 'assets/logo.png', label: { ru: 'Тест', en: 'Test' } },
      ],
    }],
  } }, new Map())
  expect(bundle.missing).toEqual(['assets/type.woff2', 'assets/icon.jpg', 'assets/logo.png'])
})

it('explains the configured upload limit and shows safe paths without echoing arbitrary response text', () => {
  const server = (data: unknown, status = 422) => ({ isAxiosError: true, response: { data, status } })
  const { rerender } = renderWithProviders(<PackageIssue error={server({
    code: 'EXTENSION_PACKAGE_LIMIT', kind: 'theme', limit: 4194304,
  }, 413)} />)
  expect(screen.getByRole('alert')).toHaveTextContent('Theme · Maximum 4 MiB')
  rerender(<PackageIssue error={server({
    code: 'EXTENSION_INVALID', issues: [{ message: 'REFERENCE', path: 'pages/first.json' }],
  })} />)
  expect(screen.getByRole('alert')).toHaveTextContent('pages/first.json')
  rerender(<PackageIssue error={server({
    code: 'EXTENSION_INVALID', issues: [{ message: 'PATH', path: 'https://private.example/?key=value' }],
  })} />)
  expect(screen.getByRole('alert')).not.toHaveTextContent('private.example')
})

it('follows navigation without counting inaccessible actions or looping through cycles', () => {
  const label = { ru: 'Раздел', en: 'Section' }
  const check = (page: number) => studioFiles({ admin: { initial: [0], pages: [
    { title: label, items: [{ type: 'button', label, page }] },
    { title: label, items: [{ type: 'range', label, target: 0, min: 0, max: 1 }] },
  ] } }, new Map()).interactive
  expect(check(0)).toBe(false)
  expect(check(1)).toBe(true)
})
