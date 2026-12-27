import type { HttpService } from '@nestjs/axios';
import type { PaymentGateway } from '@prisma/client';
import { firstValueFrom } from 'rxjs';
import { isGatewayConfigured, readGatewaySettings } from './payment-gateway-settings.util';
import { requireSetting, requireYookassaSecretKey } from '../services/payment-provider-execution.helpers';

export type ProbeResult = {
  status: 'AUTHORIZED' | 'DENIED' | 'NOT_CONFIGURED' | 'UNSUPPORTED' | 'UNAVAILABLE' | 'NO_REFERENCE';
};

// A probe is deliberately read-only. Never echo Axios errors, credentials, the
// tested payment reference, provider response or any payment/customer field.
export async function probeGateway(
  http: HttpService,
  gateway: Pick<PaymentGateway, 'settings' | 'type'>,
  plategaReference: string | null,
): Promise<ProbeResult> {
  if (!isGatewayConfigured(gateway.type, gateway.settings)) return { status: 'NOT_CONFIGURED' };
  const settings = readGatewaySettings(gateway.settings);
  const options = {
    timeout: 5000,
    signal: AbortSignal.timeout(5500),
    maxRedirects: 0,
    maxContentLength: 128 * 1024,
    validateStatus: () => true,
  };
  try {
    let url: string;
    let headers: Record<string, string>;
    let expected: string;
    if (gateway.type === 'YOOKASSA') {
      // https://yookassa.ru/developers/api#get_me
      expected = requireSetting(settings, 'shopId');
      url = 'https://api.yookassa.ru/v3/me';
      const text = expected + ':' + requireYookassaSecretKey(settings);
      headers = { Authorization: 'Basic ' + Buffer.from(text).toString('base64') };
    } else if (gateway.type === 'PLATEGA') {
      if (!plategaReference || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(plategaReference)) {
        return { status: 'NO_REFERENCE' };
      }
      expected = plategaReference;
      url = 'https://app.platega.io/transaction/' + expected;
      headers = {
        'X-MerchantId': requireSetting(settings, 'merchantId'),
        'X-Secret': requireSetting(settings, 'secret'),
      };
    } else return { status: 'UNSUPPORTED' };
    const response = await firstValueFrom(http.get<Record<string, unknown>>(url, { ...options, headers }));
    if (response.status === 401 || response.status === 403) return { status: 'DENIED' };
    if (response.status === 404 && gateway.type === 'PLATEGA') return { status: 'NO_REFERENCE' };
    const data = response.data;
    const id = gateway.type === 'YOOKASSA' ? data?.account_id : (data?.id ?? data?.transactionId);
    if (response.status !== 200 || id !== expected) return { status: 'UNAVAILABLE' };
    return { status: 'AUTHORIZED' };
  } catch {
    return { status: 'UNAVAILABLE' };
  }
}
