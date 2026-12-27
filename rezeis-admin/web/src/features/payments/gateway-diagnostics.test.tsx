import { describe, expect, it } from 'vitest';
import { initialPolicy, limitPatch } from './gateway-policy';

describe('gateway amount options', () => {
  const gateway = { amountLimits: { currency: 'RUB', min: '100', max: '19000' } };
  it('only sends changes and accepts decimal commas', () => {
    const policy = initialPolicy(gateway);
    expect(limitPatch(gateway, policy, 'RUB')).toEqual({});
    expect(limitPatch(gateway, { ...policy, min: '100,05' }, 'RUB')).toEqual({
      amountLimits: { currency: 'RUB', min: '100.05', max: '19000' },
    });
  });
  it('explicitly clears a previous range, and never enables a limit by default', () => {
    expect(limitPatch(gateway, initialPolicy({}), 'USD')).toEqual({ amountLimits: null });
    expect(limitPatch({}, initialPolicy({}), 'RUB')).toEqual({});
  });
});
