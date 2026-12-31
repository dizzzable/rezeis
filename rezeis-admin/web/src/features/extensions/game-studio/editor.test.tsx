import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { businessGrants35, type Business35 } from '../business35'
import { extensionsApi } from '../extensions-api'
import ExtensionsPage from '../extensions-page'
import { makeScene, parseStudio, removeScene, removeSprite, replaceScene, sourceLimit, starter } from './model'
import { framePaths, paintCell, quantize, readSprite } from './pixels'
import GameStudio from './editor'
import { Practice } from './practice'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  usePermissionStore.getState().reset()
})

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))

describe('Game Studio editor', () => {
  it('only imports the bounded data format and deletes sprite references across scenes', () => {
    const value = starter()
    expect(parseStudio(JSON.stringify(value))).toEqual(value)
    expect(parseStudio(JSON.stringify({ ...value, script: 'ignored' }))).toBeNull()
    expect(parseStudio(JSON.stringify({ ...value, sprites: [] }))).toBeNull()
    expect(parseStudio(' '.repeat(sourceLimit) + JSON.stringify(value))).toBeNull()
    const next = removeSprite(value, 'star')
    expect(next.scenes[0].objects.some(item => item.sprite)).toBe(false)
    expect(parseStudio(JSON.stringify(next))).toEqual(next)
    expect(value.sprites).toHaveLength(1)
  })
  it('keeps enrollment scoped after renames, additions and deleting the last ranked scene', () => {
    const draft = starter()
    const original = draft.scenes[0]
    draft.scenes.push(makeScene(draft.scenes))
    draft.tournament!.sceneIds = [original.id]
    const renamed = replaceScene(draft, 0, { ...original, id: 'ranked' })
    expect(renamed.tournament?.sceneIds).toEqual(['ranked'])
    expect(removeScene(renamed, 0).tournament).toBeUndefined()
    expect(removeScene(renamed, 1).tournament?.sceneIds).toEqual(['ranked'])
    expect(parseStudio(JSON.stringify({ ...renamed, tournament: { ...renamed.tournament, startsOn: '2026-02-29' } }))).toBeNull()
  })
  it('sets the season origin and changes eligible scenes explicitly', () => {
    renderWithProviders(<GameStudio />)
    click('Duplicate scene')
    click('Tournament')
    const date = screen.getByLabelText('Tournament start date, UTC')
    fireEvent.change(date, { target: { value: '2099-01-01' } })
    expect(screen.getByText(/First season/)).toHaveTextContent('2099-01-08')
    fireEvent.click(screen.getByRole('checkbox', { name: /scene1/ }))
    expect(screen.getByRole('checkbox', { name: /scene2/ })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /including future/ })).not.toBeChecked()
    click('Delete scene')
    expect(screen.getByRole('checkbox', { name: 'Seasonal tournament' })).not.toBeChecked()
  })
  it('converts only local pixels and rejects non-PNG and oversized image input before decoding', async () => {
    expect(quantize(new Uint8ClampedArray([255,0,0,0,0,0,0,255,255,255,255,255]), 3, 1)).toEqual(['.fe'])
    expect(paintCell(['..','..'],1,0,'b')).toEqual(['.b','..'])
    expect(framePaths(['..aa.'])).toEqual([['a','M2 0h2v1H2Z']])
    await expect(readSprite(new File(['<svg/>'], 'fake.png'))).rejects.toThrow()
    await expect(readSprite(new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.png'))).rejects.toThrow()
  })
  it('keeps build settings between tabs and requires explicit prizes before packaging', () => {
    renderWithProviders(<GameStudio />)
    click('Build')
    const field = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
    field('Game ID', 'org.author.arcade')
    field('Publisher', 'author')
    field('Name · RU', 'Сцены')
    field('Name · EN', 'Scenes')
    expect(button('Download .rzx')).toBeDisabled()
    click('Tournament')
    click('Build')
    expect(screen.getByLabelText('Publisher')).toHaveValue('author')
    for (const id of [2,3,4]) field('Days for code #' + id, '3')
    expect(button('Download .rzx')).toBeEnabled()
  })
  it('can position an object with the keyboard, undo and redo, and validate scene timing', () => {
    renderWithProviders(<GameStudio />)
    const field = () => screen.getByRole('spinbutton', { name: 'X' })
    expect(field()).toHaveValue(270)
    fireEvent.keyDown(button('Scene canvas'), { key: 'ArrowRight', shiftKey: true })
    expect(field()).toHaveValue(320)
    click('Undo')
    expect(field()).toHaveValue(270)
    click('Redo')
    expect(field()).toHaveValue(320)
    click('Duplicate scene')
    expect(screen.getByRole('combobox', { name: 'Scenes · 2 / 8' })).toHaveValue('1')
    click('Rules')
    fireEvent.change(screen.getByRole('combobox', { name: 'Gesture' }), { target: { value: 'launch' } })
    expect(screen.getByRole('spinbutton', { name: 'Bounce, %' })).toBeVisible()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Actions per round' }), { target: { value: '200' } })
    expect(button('studio.json')).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Allow more time')
    click('Delete scene')
    expect(button('studio.json')).toBeEnabled()
  })
  it('paints a new frame without a pointer and changes the tournament mode without creating a live game', () => {
    const post = vi.spyOn(api,'post')
    renderWithProviders(<GameStudio />)
    click('Sprites')
    click('New sprite')
    expect(button('studio.json')).toBeDisabled()
    click('Draw sprite')
    expect(button('studio.json')).toBeEnabled()
    click('Copy frame')
    expect(button('Frame 2')).toHaveAttribute('aria-pressed','true')
    click('Tournament')
    fireEvent.change(screen.getByRole('combobox', { name: 'Scoring' }), { target: { value: 'sum' } })
    click('Add place')
    expect(screen.getByRole('spinbutton', { name: 'Place 4 · reward #' })).toHaveValue(4)
    click('Build')
    expect(screen.getByText(/node src\/cli.mjs studio my-game/)).toBeVisible()
    expect(post).not.toHaveBeenCalled()
  })
  it('replays a complete keyboard round with the same seed and scoring as the host', () => {
    const onReady = vi.fn()
    const scene = { ...makeScene([]), shots: 2, goal: 20 }
    renderWithProviders(<Practice scene={scene} sprites={[]} onReady={onReady} />)
    fireEvent.click(screen.getByText('Test by coordinates'))
    click('Add action')
    expect(onReady).not.toHaveBeenCalled()
    click('Add action')
    expect(onReady).toHaveBeenCalledWith({ seed: 1200, sceneId: scene.id, samples: [
      [500,500,500,500,0,0], [500,500,500,500,250,250],
    ] })
    expect(screen.getByText('Goal reached')).toBeVisible()
    click('Reset')
    expect(onReady).toHaveBeenLastCalledWith()
  })
})

const label = { ru: 'Звёзды', en: 'Stars' }
const game: Business35 = {
  schema: 1, moves: [{ label, cost: 0 }, { label, cost: 0 }], leaderboard: true,
  events: ['schedule'], readUser: false, readSubscription: false,
  rewards: [{ kind: 'points.credit', label, amount: 1 }],
  studio: { scenes: [{ ...makeScene([]), shots: 1, goal: 10 }], sprites: [] },
}
const manifest = {
  id: 'org.test.stars', publisher: 'test', apiVersion: '3.7', name: label, version: '1.0.0',
  permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(game)],
}
const current = {
  manifest, ui: { business: game, slots: ['cabinet.profile'], component: 'compute',
    compute: { modules: ['modules/main.wasm'], action: label, parameters: [],
      inputs: [{ label, initial: 1, min: 1, max: 2 }], outputs: Array.from({ length: 4 }, () => ({ label })) } },
  sha256: 'a'.repeat(64), unsupported: [],
}
const effectiveSettings = { tone: 'info', message: label }
it('requires the Studio version, explicit game.studio and every other exact grant', async () => {
  const post = vi.spyOn(api,'post')
  const review = { ...current, review: 'local', installationId: null, currentVersion: null, effectiveSettings, operation: 'install' }
  const sample = new File([], 'sample.rzx')
  post.mockResolvedValueOnce({ data: review })
  expect((await extensionsApi.inspect(sample)).ui.business?.studio).toEqual(game.studio)
  for (const bad of [{ ...manifest, apiVersion: '3.5' }, { ...manifest, permissions: manifest.permissions.filter(g => g !== 'game.studio') },
    { ...manifest, permissions: [...manifest.permissions,'subscription.extend'] }]) {
    post.mockResolvedValueOnce({ data: { ...review, manifest: bad } })
    await expect(extensionsApi.inspect(sample)).rejects.toThrow()
  }
})
it('previews samples with the approved 3.7 contract and drops them before simulating a scheduled event', async () => {
  usePermissionStore.setState({ loaded: true, role: 'DEV', extensionsPreview: true })
  const id = 'f570c878-9375-4c64-8235-0ca546afd082'
  const url = '/admin/extensions/installations/' + id + '/business'
  vi.spyOn(api,'get').mockImplementation(async path => ({ data: path === url ?
    { generation: 1, plans: [], policy: null, paused: false, journal: [] } :
    { id, extensionId: manifest.id, currentVersion: manifest.version, previousVersion: null, current,
      enabled: false, removed: false, generation: 1, grants: [], effectiveSettings } }))
  const post = vi.spyOn(api,'post').mockResolvedValue({ data: { state: [0,0,0], reward: 0, cost: 0, reason: null } })
  renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Plugin Playground' }), { button: 0 })
  fireEvent.click(await screen.findByText('Test by coordinates'))
  expect(button('Test action')).toBeDisabled()
  click('Add action')
  click('Test action')
  await waitFor(() => expect(post).toHaveBeenCalledWith(url + '/preview', expect.objectContaining({
    seed: 1200, move: 1, sceneId: 'scene1', samples: [[500,500,500,500,0,0]],
  })))
  await waitFor(() => expect(button('Test action')).toBeEnabled())
  fireEvent.change(screen.getByRole('combobox', { name: 'Test a scene or event' }), { target: { value: 'schedule' } })
  click('Test action')
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  const payload = JSON.parse(JSON.stringify(post.mock.calls[1][1]))
  expect(payload).toMatchObject({ event: 'schedule', move: 0 })
  expect(payload).not.toHaveProperty('sceneId')
  expect(payload).not.toHaveProperty('seed')
  expect(payload).not.toHaveProperty('samples')
})
