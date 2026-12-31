// Only a private preference crosses this bridge. The host owns the form.
const byId = id => sdk.document.getElementById(id)
const tip = {"ru": "Используйте игровой псевдоним. Для одиночного участия укажите одного игрока.", "en": "Use a nickname. For a solo entry, set the number of players to one."}
let locale = 'en'
let expanded = false
let pending = true
let failed = false
function draw() {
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
sdk.on('state',state => {
  if (state.locale !== locale) { locale = state.locale; draw() }
})
byId('toggle').onclick = async () => {
  if (pending) return
  expanded = !expanded
  pending = true
  draw()
  try { await sdk.api('save',[expanded]); failed = false }
  catch { failed = true }
  finally { pending = false; draw() }
}
draw()
sdk.api('load').then(({rows}) => {
  expanded = rows[0][0]?.expanded === true
}).catch(() => {failed = true}).finally(() => { pending = false; draw() })
