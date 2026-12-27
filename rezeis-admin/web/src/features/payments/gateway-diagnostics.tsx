import { useTranslation } from 'react-i18next';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleCheck, TriangleAlert, RefreshCw } from 'lucide-react';
import { adminQueryKeys } from '@/lib/admin-query-keys';
import { api } from '@/lib/api';
import { useHasPermission } from '@/features/rbac';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import type { Form, GatewayPolicy } from './gateway-policy';

export function GatewayLimits({
  currency,
  policy,
  update,
  changed,
}: {
  currency: string;
  policy: Form;
  update: (next: Form) => void;
  changed: boolean;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">
        {t('paymentGateways.diagnostics.limits', { defaultValue: 'Сумма одного платежа' })} · {currency}
      </legend>
      <div className="grid grid-cols-2 gap-3">
        {(['min', 'max'] as const).map((key) => (
          <label key={key} className="min-w-0 space-y-1 text-xs">
            <span>
              {key === 'min'
                ? t('paymentGateways.diagnostics.min', { defaultValue: 'Минимум' })
                : t('paymentGateways.diagnostics.max', { defaultValue: 'Максимум' })}
            </span>
            <Input
              inputMode="decimal"
              maxLength={21}
              value={policy[key]}
              onChange={(event) => update({ ...policy, [key]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {t('paymentGateways.diagnostics.limitHelp', {
          defaultValue:
            'Укажите границы из договора с провайдером. Проверяем итог после скидок. Пустое поле снимает ограничение. Бесплатные услуги доступны как обычно.',
        })}
      </p>
      {changed && (
        <p className="text-xs font-medium" role="status">
          {t('paymentGateways.diagnostics.currency', {
            defaultValue: 'Валюта изменилась. Укажите границы заново или оставьте поля пустыми.',
          })}
        </p>
      )}
    </fieldset>
  );
}

type Delivery = { receivedAt: string | null; processedAt: string | null; status: string | null };
export function GatewayDiagnostics({
  gateway,
  policy,
  update,
  dirty,
}: {
  gateway: GatewayPolicy & { type: string; id: string; updatedAt: string };
  policy: Form;
  update: (next: Form) => void;
  dirty: boolean;
}) {
  const { t, i18n } = useTranslation();
  const canView = useHasPermission('payment_webhooks', 'view');
  const delivery = useQuery({
    queryKey: [...adminQueryKeys.payments.webhooks.all, 'delivery', gateway.type],
    queryFn: async ({ signal }) =>
      (
        await api.get<Delivery>(
          '/admin/payments/webhooks/events/delivery/' + encodeURIComponent(gateway.type),
          { signal },
        )
      ).data,
    enabled: canView,
    retry: false,
    staleTime: 15_000,
  });
  const probe = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ status: string }>(
          '/admin/payments/gateways/' + encodeURIComponent(gateway.id) + '/probe',
        )
      ).data,
    retry: false,
  });
  const outcome = probe.isError ? 'UNAVAILABLE' : probe.data?.status;
  const time = (stamp: string) => new Date(stamp).toLocaleString(i18n?.language || 'ru');
  const testable = ['PLATEGA', 'YOOKASSA'].includes(gateway.type);
  return (
    <div className="space-y-2 rounded-lg border p-3 text-xs">
      {gateway.webhookReview === 'NO_HTTPS' ? (
        <p className="text-destructive">
          {t('paymentGateways.diagnostics.missing', {
            defaultValue: 'Для уведомлений нужен публичный адрес HTTPS.',
          })}
        </p>
      ) : gateway.webhookReview === 'CONFIRMED' ? (
        <p className="flex items-center gap-1">
          <CircleCheck className="size-4" aria-hidden />
          {t('paymentGateways.diagnostics.verified', { defaultValue: 'Адрес сверен вручную.' })}
        </p>
      ) : (
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            checked={policy.confirm}
            onChange={(event) => update({ ...policy, confirm: event.target.checked })}
          />
          {t('paymentGateways.diagnostics.acknowledge', {
            defaultValue: 'Я сверил адрес с настройками провайдера',
          })}
        </label>
      )}
      {canView && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-medium">
              {t('paymentGateways.diagnostics.status', { defaultValue: 'Уведомления об оплате' })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={delivery.isFetching}
              onClick={() => void delivery.refetch()}
            >
              <RefreshCw className="size-3.5" />
              {t('paymentGateways.diagnostics.refresh', { defaultValue: 'Обновить статус' })}
            </Button>
          </div>
          {delivery.isError ? (
            <p role="status">
              {t('paymentGateways.diagnostics.deliveryError', {
                defaultValue: 'Не удалось прочитать журнал.',
              })}
            </p>
          ) : (
            delivery.data && (
              <div className="space-y-1 text-muted-foreground">
                <p>
                  {delivery.data.processedAt ? (
                    <>
                      {t('paymentGateways.diagnostics.last', {
                        defaultValue: 'Последняя успешная обработка',
                      })}{' '}
                      · {time(delivery.data.processedAt)}
                    </>
                  ) : (
                    t('paymentGateways.diagnostics.noData', {
                      defaultValue: 'С начала наблюдения нет обработанных входящих уведомлений.',
                    })
                  )}
                </p>
                {delivery.data.receivedAt && delivery.data.status !== 'PROCESSED' && (
                  <p className="flex items-center gap-1">
                    <TriangleAlert className="size-4 shrink-0" aria-hidden />
                    {delivery.data.status === 'FAILED'
                      ? t('paymentGateways.diagnostics.failed', {
                          defaultValue: 'Последнее уведомление не обработано',
                        })
                      : t('paymentGateways.diagnostics.waiting', {
                          defaultValue: 'Последнее уведомление в очереди',
                        })}{' '}
                    · {time(delivery.data.receivedAt)}
                  </p>
                )}
              </div>
            )
          )}
        </div>
      )}
      {testable ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={dirty || probe.isPending}
            onClick={() => probe.mutate()}
          >
            <RefreshCw className={probe.isPending ? 'size-4 animate-spin' : 'size-4'} />
            {t('paymentGateways.diagnostics.test', { defaultValue: 'Проверить подключение' })}
          </Button>
          <p className="text-muted-foreground">
            {dirty
              ? t('paymentGateways.diagnostics.checkFirst', {
                  defaultValue: 'Сохраните изменения перед проверкой.',
                })
              : t('paymentGateways.diagnostics.probeHint', {
                  defaultValue: 'Запрос чтения без создания счёта. Доставку уведомлений проверяйте отдельно.',
                })}
          </p>
          {!dirty && !probe.isPending && outcome && (
            <p role="status" className="font-medium">
              {outcome === 'AUTHORIZED'
                ? t('paymentGateways.diagnostics.authorized', {
                    defaultValue: 'Шлюз подтвердил доступ к API.',
                  })
                : outcome === 'DENIED'
                  ? t('paymentGateways.diagnostics.denied', {
                      defaultValue: 'Шлюз отказал в доступе. Проверьте ключи и разрешённые IP.',
                    })
                  : outcome === 'NO_REFERENCE'
                    ? t('paymentGateways.diagnostics.reference', {
                        defaultValue:
                          'Для проверки нужен завершённый платёж Platega с доступным номером операции.',
                      })
                    : outcome === 'NOT_CONFIGURED'
                      ? t('paymentGateways.diagnostics.configure', {
                          defaultValue: 'Укажите и сохраните ключи шлюза.',
                        })
                      : t('paymentGateways.diagnostics.unavailable', {
                          defaultValue: 'Шлюз не подтвердил доступ. Проверьте соединение и настройки.',
                        })}
            </p>
          )}
        </>
      ) : (
        gateway.type !== 'ANTILOPAY' && (
          <p className="text-muted-foreground">
            {t('paymentGateways.diagnostics.noProbe', {
              defaultValue: 'Отдельная проверка API для этого способа недоступна.',
            })}
          </p>
        )
      )}
    </div>
  );
}
