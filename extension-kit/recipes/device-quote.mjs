// Offline author example. A quote never changes a subscription or initiates a payment.
import { buildHot } from '../src/hot.mjs';

export function buildDeviceQuote(privateKey, { publisher, extensionId, version, priceRub }) {
  // A bounded integer constant keeps every total inside the signed i32 range.
  if (!Number.isInteger(priceRub) || priceRub < 1 || priceRub > 1000000) {
    throw new RangeError('priceRub must be a whole number from 1 to 1000000');
  }
  const manifest = {
    sdk: '3.1', publisher, extensionId, version,
    slots: ['admin.dashboard', 'cabinet.profile'],
    operations: [],
    title: { ru: 'Дополнительные устройства', en: 'Extra devices' },
    message: {
      ru: `Цена за устройство — ${priceRub} ₽. Расчёт не меняет подписку.`,
      en: `Each extra device costs ${priceRub} RUB. This quote leaves your subscription unchanged.`,
    },
    compute: {
      action: { ru: 'Рассчитать', en: 'Calculate' },
      inputs: [{
        label: { ru: 'Количество устройств', en: 'Number of devices' },
        min: 0, max: 20, initial: 1,
      }],
      outputs: [{ label: { ru: 'Стоимость, ₽', en: 'Price in RUB' } }],
    },
  };
  // Parameter 0 selects the output. Parameter 1 is the first input.
  const source = `(module (func (export "compute")
    (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32)
    local.get 1 i32.const ${priceRub} i32.mul))`;
  return buildHot(manifest, source, privateKey);
}
