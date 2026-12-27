import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { studioPalette, studioBackdrop } from '@/components/reactbits/studio-theme'
import { describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { DEFAULT_BRANDING_DRAFT, type PlanCardStyleDraft } from './branding-form-schema'
import { ShaderStudio } from './shader-studio'
import { assignShader, previewFor } from './shader-settings'
import { CARD_EFFECT_REGISTRY, getCardEffectDefaults } from './card-effect-registry'

vi.mock('@/features/plans/plans-api', () => ({
  usePlans: () => ({ data: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }),
}))
vi.mock('./branding-preview', () => ({ BrandingPreview: () => null }))
const pro = { cardEffect: 'studioWater', cardEffectProps: { speed: .5 }, cardEffectOpacity: .8 }
type Styles = Record<string, PlanCardStyleDraft>

describe('Shader Studio', () => {
  it('ships a local still for every effect without live contexts in the gallery', () => {
    for (const { id } of CARD_EFFECT_REGISTRY) {
      const file = readFileSync(join(__dirname, '../../../public/shader-studio', id + '.jpg'))
      expect(file.readUInt16BE(0), id).toBe(0xffd8)
      expect(file.readUInt16BE(file.length - 2), id).toBe(0xffd9)
    }
  })

  it('keeps the original palette available when following a theme and restores full highlights', () => {
    const colors = ['#abcdef', '#bbccdd', '#ffeecc']
    const themed = studioPalette('#fa3', colors)
    expect(themed[1]).toBe('#ffaa33')
    expect(studioPalette(undefined, colors)).toEqual(colors)
    expect(studioPalette('untrusted', colors)).toEqual(colors)
    expect(studioBackdrop('studioHolographic', { colors })).not.toEqual(
      studioBackdrop('studioHolographic', { colors, softHighlights: false }),
    )
    expect(studioBackdrop('silk', { colors })).toBeUndefined()
  })

  it('never applies an audition until the operator explicitly chooses a slide', () => {
    const update = vi.fn()
    const { container } = renderWithProviders(
      <ShaderStudio active values={{ ...DEFAULT_BRANDING_DRAFT, cardEffect: 'NONE' }}
        planId="" selectPlan={vi.fn()} update={update} readStyles={() => ({})} saveStyles={vi.fn()} />,
    )
    fireEvent.change(container.querySelector('input[type="search"]')!, { target: { value: 'Neon Logo' } })
    fireEvent.click(container.querySelector('[data-shader-tour]')!)
    expect(document.querySelector('[data-shader-slide]')).toHaveAttribute('data-shader-slide', 'studioNeonLogo')
    expect(update).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('[data-shader-apply]')!)
    expect(update).toHaveBeenCalledWith({cardEffect: 'studioNeonLogo'})
    expect(update).toHaveBeenCalledWith({cardEffectProps: getCardEffectDefaults('studioNeonLogo')})
  })

  it('detaches an assignment without clearing storefront artwork, other plans or the global design', () => {
    const styles = { a: { cardEffect: 'silk' }, b: { subscriptionEffect: pro } }
    const next = assignShader(styles, 'a', pro)
    expect(next.a?.subscriptionEffect).toEqual(pro)
    expect(assignShader(next, 'a')).toEqual(styles)
    expect(assignShader(next, 'b').b).toBeUndefined()
    const preview = previewFor(DEFAULT_BRANDING_DRAFT, pro)
    expect(preview.cardEffect).toBe('studioWater')
    expect(preview.cardEffectsByIndex).toEqual([])
    expect(previewFor(DEFAULT_BRANDING_DRAFT)).toBe(DEFAULT_BRANDING_DRAFT)
  })

  it('lets a plan choose from the full gallery and explicitly disable animation', () => {
    let latest: Styles = { a: { subscriptionEffect: pro }, b: { subscriptionEffect: pro } }
    const update = vi.fn()
    function Host() {
      const [styles, set] = useState(latest)
      return <ShaderStudio active={false} values={{ ...DEFAULT_BRANDING_DRAFT, planCardStyles: styles }}
        planId="a" selectPlan={vi.fn()} update={update} readStyles={() => latest}
        saveStyles={value => { latest = value; set(value) }} />
    }
    const { container } = renderWithProviders(<Host />)
    const tiles = () => container.querySelectorAll('[data-shader-choice]')
    expect(tiles()).toHaveLength(CARD_EFFECT_REGISTRY.length)
    const search = container.querySelector('input[type="search"]')!
    fireEvent.change(search, { target: { value: 'Neon Logo' } })
    expect(tiles()).toHaveLength(1)
    fireEvent.click(tiles()[0]!)
    expect(latest.a?.subscriptionEffect).toEqual({ ...pro, cardEffect: 'studioNeonLogo', cardEffectProps: getCardEffectDefaults('studioNeonLogo') })
    fireEvent.click(container.querySelector('[data-shader-choice]')!.previousElementSibling!)
    expect(latest.a?.subscriptionEffect?.cardEffect).toBe('NONE')
    expect(latest.a?.subscriptionEffect?.cardEffectProps).toEqual({})
    expect(latest.b?.subscriptionEffect).toEqual(pro)
    expect(update).not.toHaveBeenCalled()
  })
})
