import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { api } from '@/lib/api';
import { renderWithProviders } from '@/test/test-utils';
import { toast } from 'sonner';
import PromocodesPage from './promocodes-page';

vi.mock('@/lib/api', () => ({
  api: {
    delete: vi.fn(),
    get: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

describe('PromocodesPage archive flow', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      data: [
        {
          id: 'promo-cuid-1',
          code: 'GIFT-ABC',
          rewardType: 'SUBSCRIPTION',
          reward: '30',
          availability: 'ALL',
          isActive: true,
          maxActivations: 1,
          lifetime: null,
          activationsCount: 1,
          plan: { id: 'plan-1', name: 'Premium' },
        },
      ],
    } as never);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('keeps the dialog open and shows the backend error when archive fails', async () => {
    const user = userEvent.setup();
    vi.mocked(api.delete).mockRejectedValue({
      response: { data: { message: 'Archive temporarily unavailable' } },
    });

    renderWithProviders(<PromocodesPage />);

    await user.click(await screen.findByRole('button', { name: 'Archive promocode' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive promocode?' });
    expect(dialog).toHaveTextContent('Activation history will be preserved.');

    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));

    await waitFor(() => {
      expect(api.delete).toHaveBeenCalledWith('/admin/promocodes/promo-cuid-1');
      expect(toast.error).toHaveBeenCalledWith('Archive temporarily unavailable');
    });
    expect(screen.getByRole('dialog', { name: 'Archive promocode?' })).toBeInTheDocument();
  });

  it('edits a code in place through the form the server already accepted', async () => {
    // `PromocodeForm` has always rendered «Update» for a `promo`, and the page
    // mounted it only for creation: term, activation limit, rewards and plan
    // binding were fixed at creation, and changing one meant archiving the code
    // the customers already hold.
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/plans') {
        return {
          data: [
            {
              id: 'plan-1',
              name: 'Premium',
              type: 'TRAFFIC',
              isArchived: false,
              trafficLimit: 100,
              deviceLimit: 3,
              trafficLimitStrategy: 'MONTH',
              internalSquads: [],
              externalSquad: null,
              tag: null,
              description: null,
              durations: [{ id: 'dur-1', days: 30, isActive: true, prices: [] }],
            },
          ],
        };
      }
      return {
        data: [
          {
            id: 'promo-cuid-1',
            code: 'GIFT-ABC',
            rewardType: 'SUBSCRIPTION',
            reward: null,
            availability: 'ALL',
            isActive: true,
            maxActivations: 1,
            lifetime: null,
            activationsCount: 1,
            // The snapshot the code grants, WITH its term — the editor seeds
            // both, so a save cannot blank the plan it hands out.
            plan: { id: 'plan-1', name: 'Premium', duration: 30 },
            actions: [{ type: 'SUBSCRIPTION', value: null }],
            allowedTelegramIds: [],
            allowedPlanIds: [],
          },
        ],
      };
    }) as never);
    vi.mocked(api.patch).mockResolvedValue({ data: {} } as never);

    renderWithProviders(<PromocodesPage />);

    await user.click(await screen.findByRole('button', { name: 'Edit promocode' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit promocode' });
    // Seeded from the code, not blank.
    expect(within(dialog).getByDisplayValue('GIFT-ABC')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Update promocode' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.patch).mock.calls[0]?.[0]).toBe('/admin/promocodes/promo-cuid-1');
    expect(vi.mocked(api.patch).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        code: 'GIFT-ABC',
        availability: 'ALL',
        isActive: true,
        // The plan is re-sent, so the PATCH keeps the subscription it grants
        // instead of leaving the server's snapshot as the only copy.
        plan: expect.objectContaining({ id: 'plan-1', duration: 30 }),
      }),
    );
    expect(toast.success).toHaveBeenCalledWith('Promocode saved');
  });

  it('shows who redeemed a code — the route existed, the drawer did not', async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/promocodes/activations/by-user') {
        return {
          data: {
            total: 1,
            entries: [
              {
                id: 'act-1',
                userId: 'user-cuid-1',
                promocodeCode: 'GIFT-ABC',
                rewardType: 'SUBSCRIPTION',
                rewardValue: 1,
                targetSubscriptionId: null,
                activatedAt: '2026-11-01T10:00:00.000Z',
                user: { telegramId: '555000111', username: 'ivan', name: 'Иван' },
              },
            ],
          },
        };
      }
      return {
        data: [
          {
            id: 'promo-cuid-1',
            code: 'GIFT-ABC',
            rewardType: 'SUBSCRIPTION',
            reward: '30',
            availability: 'ALL',
            isActive: true,
            maxActivations: 1,
            lifetime: null,
            activationsCount: 1,
            plan: { id: 'plan-1', name: 'Premium' },
          },
        ],
      };
    }) as never);

    renderWithProviders(<PromocodesPage />);

    await user.click(await screen.findByRole('button', { name: 'Promocode activation history' }));

    expect(await screen.findByRole('dialog', { name: 'Activations GIFT-ABC' })).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/admin/promocodes/activations/by-user', {
      params: { promocodeId: 'promo-cuid-1', limit: 100 },
    });
    expect(await screen.findByText('Иван')).toBeInTheDocument();
    expect(screen.getByText('Telegram 555000111')).toBeInTheDocument();
  });

  it('applies a code to a customer through the route the button always called', async () => {
    const user = userEvent.setup();
    vi.mocked(api.post).mockResolvedValue({
      data: { step: 'ACTIVATED', rewardType: 'SUBSCRIPTION' },
    } as never);

    renderWithProviders(<PromocodesPage />);

    await user.click(await screen.findByRole('button', { name: 'Apply promocode to user' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText('123456789'), '555000111');
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/admin/promocodes/apply-by-code', {
        code: 'GIFT-ABC',
        telegramId: '555000111',
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('says which extra step a redemption needs instead of a bare failure', async () => {
    const user = userEvent.setup();
    vi.mocked(api.post).mockResolvedValue({
      data: { step: 'SELECT_SUBSCRIPTION' },
    } as never);

    renderWithProviders(<PromocodesPage />);

    await user.click(await screen.findByRole('button', { name: 'Apply promocode to user' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText('123456789'), '555000111');
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('needs a specific subscription'),
      ),
    );
    // Still open: the operator has to change what they sent, not retype it.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
