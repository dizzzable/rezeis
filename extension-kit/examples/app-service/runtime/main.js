const byId = id => sdk.document.getElementById(id)
const topics = ['billing', 'device']
const t = (ru, en) => russian ? ru : en
let russian = true
let topic = 'billing'
let pending = true
let outcome = ''
let message = ''
function render() {
  byId('title').textContent = t('Выберите тему', 'Choose a topic')
  byId('billing').textContent = t('Оплата', 'Payment')
  byId('device').textContent = t('Устройство', 'Device')
  for (const id of topics) {
    byId(id).className = topic === id ? 'tab selected' : 'tab'
    byId(id).disabled = pending
  }
  byId('details').textContent = message || (topic === 'billing'
    ? t('Проверьте статус оплаты в истории операций.', 'Check your payment status in transaction history.')
    : t('Откройте подписку, чтобы посмотреть подключённые устройства.', 'Open the subscription to check connected devices.'))
  byId('save').textContent = t('Запомнить', 'Remember')
  byId('lookup').textContent = t('Запросить подсказку', 'Request a tip')
  byId('save').disabled = byId('lookup').disabled = pending
  byId('status').textContent = pending ? t('Проверяем…', 'Checking…')
    : outcome === 'error' ? t('Сейчас недоступно. Повторите позже.', 'Unavailable. Try again later.')
    : outcome === 'save' ? t('Сохранено в профиле', 'Saved in your profile')
    : outcome === 'lookup' ? t('Ответ сервиса', 'Service response')
    : t('Для запроса передаётся только тема', 'The request sends your topic only')
}
for (const id of topics) byId(id).onclick = () => {
  if (pending) return
  topic = id
  message = outcome = ''
  render()
}
async function request(action) {
  pending = true
  message = outcome = ''
  render()
  try {
    const data = await sdk.api(action, action === 'load' ? [] : [topic])
    const row = data.rows[0][0]
    if (action === 'lookup') {
      if (row?.status !== 'ok' || typeof row.message !== 'string' || !row.message) throw Error()
      message = row.message
    } else if (action === 'load' && topics.includes(row?.topic)) topic = row.topic
    outcome = action
  } catch { outcome = 'error' }
  finally { pending = false; render() }
}
for (const action of ['lookup','save']) byId(action).onclick = () => {
  if (!pending) void request(action)
}
sdk.on('state', next => {
  if (russian !== (next.locale === 'ru')) { russian = !russian; render() }
})
void request('load')
