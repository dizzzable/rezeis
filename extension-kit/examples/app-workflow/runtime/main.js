/* @rzx-client */
// Only a private preference crosses this bridge. The host owns the form.
const byId = id => sdk.document.getElementById(id)
const tip = {"ru": "Укажите устройство и шаги, после которых возникла ошибка. Скройте коды, ссылки и платёжные данные на снимке.", "en": "Include your device and steps to reproduce the issue. Hide codes, links and payment details in the image."}
let outcome = ''
const receipts = {
  accepted: {ru:'Заявка принята', en:'Request accepted'},
  declined: {ru:'Заявка отклонена', en:'Request declined'},
  withdrawn: {ru:'Заявка отозвана', en:'Request withdrawn'}
}
let locale = 'en'
let expanded = false
let pending = true
let failed = false
function draw() {
  byId('outcome').textContent = receipts[outcome]?.[locale] || ''
  byId('outcome').hidden = !outcome
  const ru = locale === 'ru'
  byId('title').textContent = ru ? 'Перед отправкой' : 'Before submitting'
  byId('toggle').textContent = expanded ? (ru ? 'Свернуть' : 'Show less') : (ru ? 'Как заполнить' : 'Show tips')
  byId('toggle').disabled = pending
  byId('details').textContent = tip[locale]
  byId('details').hidden = !expanded
  byId('status').textContent = failed
    ? (ru ? 'Настройка действует до закрытия' : 'Preference kept for this session')
    : (ru ? 'Формой управляет кабинет' : 'The cabinet manages the form')
}
sdk.onRequest(receipt => {
  if (receipt.form !== 'support' || !receipts[receipt.state]) return
  outcome = receipt.state
  draw()
})
sdk.on('state',state => {
  if (state.locale !== locale) { locale = state.locale; draw() }
})
byId('toggle').onclick = async () => {
  if (pending) return
  expanded = !expanded
  pending = true
  draw()
  try { await client.routes.save(expanded); failed = false }
  catch { failed = true }
  finally { pending = false; draw() }
}
draw()
client.routes.load().then(({rows}) => {
  expanded = rows[0][0]?.expanded === true
}).catch(() => {failed = true}).finally(() => { pending = false; draw() })
