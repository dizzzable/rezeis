/* @rzx-client */
const byId = id => sdk.document.getElementById(id)
let russian = true, busy = true, total = 0, sum = '0', revision, rows = [], message = '', failed = false
const t = (ru, en) => russian ? ru : en
function draw() {
  byId('title').textContent = t('Баллы · ', 'Points · ') + sum
  const list = byId('rows')
  list.replaceChildren()
  for (const row of rows) {
    const line = sdk.document.createElement('span')
    line.textContent = '#' + Number(row.id) + ' · +' + row.points
    list.appendChild(line)
  }
  if (!rows.length) list.textContent = t('Здесь появятся отметки', 'Your entries appear here')
  byId('add').textContent = t('Добавить', 'Add')
  byId('first').textContent = t('Обновить', 'Refresh')
  byId('next').textContent = t('Далее', 'Next')
  byId('tip').textContent = t('Запросить подсказку сервиса', 'Request a service tip')
  byId('message').textContent = message
  byId('status').textContent = busy ? t('Проверяем…', 'Checking…') : failed
    ? t('Обновите список перед следующим действием', 'Refresh before the next action')
    : t('Всего отметок · ', 'Total entries · ') + total
  byId('add').disabled = busy || !revision || failed
  byId('next').disabled = busy || !rows.length || Number(rows.at(-1)?.id) >= total || failed
  byId('first').disabled = byId('tip').disabled = busy
}
async function load(cursor = '') {
  busy = true
  draw()
  try {
    const result = await client.routes.read(cursor)
    const observed = result.rows[0][0].revision
    if (cursor && observed !== revision) throw Error()
    revision = observed
    rows = result.rows[1]
    total = result.rows[2][0].value
    sum = result.rows[3][0].value ?? '0'
    failed = false
  } catch { failed = true }
  finally { busy = false; draw() }
}
byId('first').onclick = () => { if (!busy) void load() }
byId('next').onclick = () => { if (!busy && rows.length) void load(rows.at(-1).id) }
byId('add').onclick = async () => {
  if (busy || failed || !revision) return
  busy = true
  draw()
  try {
    await client.routes.record(revision,String(total+1).padStart(6,'0'),5)
    await load()
  } catch { failed = true; busy = false; draw() }
}
byId('tip').onclick = async () => {
  if (busy) return
  busy = true
  draw()
  try { message = (await client.routes.lookup('device')).rows[0][0].message }
  catch { message = t('Сервис подсказок недоступен', 'Tip service unavailable') }
  finally { busy = false; draw() }
}
sdk.on('state',state => {
  if (russian !== (state.locale === 'ru')) { russian = !russian; draw() }
})
void load()
