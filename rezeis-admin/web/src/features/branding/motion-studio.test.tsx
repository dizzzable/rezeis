import { useState } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/test-utils';
import { i18n, i18nReady } from '@/i18n/i18n';
import { defaultStudio, isMotionStudio, type MotionStudio } from '@/lib/motion-studio';
import { DEFAULT_BRANDING_DRAFT, createInitialBrandingDraft } from './branding-form-schema';
import Studio from './motion-studio';

vi.mock('@/features/plans/plans-api', () => ({ usePlans: () => ({ data: [{ id: 'p1', name: 'VIP' }] }) }));
vi.mock('./branding-preview', () => ({
  BrandingPreview: () => <div data-preview-card-artwork="static">Card</div>,
}));
beforeAll(async () => {
  await i18nReady;
  await i18n.changeLanguage('en');
});
function TestStudio() {
  const [studio, update] = useState<MotionStudio>(defaultStudio);
  return (
    <>
      <Studio values={{ ...DEFAULT_BRANDING_DRAFT, motionStudio: studio }} update={update} />
      <output data-testid="data">{JSON.stringify(studio)}</output>
    </>
  );
}
const read = () => JSON.parse(screen.getByTestId('data').textContent!) as MotionStudio;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
it('keeps 20 effects on each side, pools, plan rules and comparison independent', () => {
  renderWithProviders(<TestStudio />);
  expect(document.querySelectorAll('[data-effect-name]')).toHaveLength(21);
  click('Particles');
  click('Random pool · Iris');
  expect(read().create.effects).toEqual(['particles', 'iris']);
  click('Compare');
  fireEvent.change(screen.getByLabelText('Compare with'), { target: { value: 'glass' } });
  expect(read().create.effects).toEqual(['particles', 'iris']);
  click('Use B');
  expect(read().create.effects).toEqual(['glass']);
  click('Add rule');
  fireEvent.change(screen.getByLabelText('Plan'), { target: { value: 'p1' } });
  fireEvent.change(screen.getByLabelText('Screen'), { target: { value: 'mobile' } });
  click('Zipper');
  expect(read().rules[0]).toMatchObject({ planId: 'p1', device: 'mobile', track: { effects: ['zip'] } });
  click('Deletion · 20');
  click('Domino');
  expect(read().remove.effects).toEqual(['domino']);
  expect(read().create.effects).toEqual(['glass']);
  fireEvent.click(screen.getByRole('switch', { name: 'Reduce motion' }));
  expect(read().reduced).toBe(true);
  click('Add rule');
  click('Wind');
  click('Creation · 20');
  click('Add rule');
  click('Portal');
  click('Up 2');
  expect(read().rules.map((row) => row.track.effects[0])).toEqual(['portal', 'wind', 'zip']);
  expect(screen.getByRole('button', { name: 'Up 1' })).toBeDisabled();
  click('Down 1');
  expect(read().rules.map((row) => row.track.effects[0])).toEqual(['zip', 'wind', 'portal']);
  expect(isMotionStudio(read())).toBe(true);
  expect(createInitialBrandingDraft({ motionStudio: read() }).motionStudio).toEqual(read());
}, 15000);
