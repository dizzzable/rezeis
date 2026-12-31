const d = sdk.document
const list = d.getElementById('list')
const picker = d.getElementById('picker')
const feedback = d.getElementById('feedback')
const summary = d.getElementById('summary')
const choices = [
  ['install', 'Установить приложение', 'Install the app'],
  ['connect', 'Подключить подписку', 'Connect a subscription'],
  ['network', 'Проверить соединение', 'Check the connection'],
  ['alerts', 'Настроить уведомления', 'Set up notifications'],
  ['backup', 'Добавить второе устройство', 'Add a second device']
]
let ru = true, loaded = false, pending = false, error = false
let rows = []
let rendered = ''
const text = (a,b) => ru ? a : b
function button(parent, id, label, style, onclick) {
  const b = d.createElement('button')
  b.id = id
  b.textContent = label
  b.className = style
  b.disabled = pending || !loaded
  b.onclick = onclick
  parent.appendChild(b)
}
function render() {
  const key = JSON.stringify([ru, loaded, pending, error, rows])
  if (rendered === key) return
  rendered = key
  const completed = rows.filter(r => r.done).length
  summary.textContent = text('Готово · ', 'Done · ') + completed + ' / ' + rows.length
  feedback.textContent = error ? text('Не удалось обновить список', 'Could not refresh tasks')
    : pending ? text('Сохраняем…', 'Saving…')
    : !loaded ? text('Загружаем…', 'Loading…')
    : rows.length < choices.length ? text('Добавьте задачу', 'Add a task')
    : text('Все задачи добавлены', 'All tasks added')
  list.replaceChildren()
  picker.replaceChildren()
  if (!loaded) return
  for (const [id, native, translated] of choices) {
    const row = rows.find(item => item.id === id)
    const label = text(native, translated)
    if (!row) {
      button(picker, 'add-' + id, '+ ' + label, 'action', () => save('save', [id,false]))
      continue
    }
    const group = d.createElement('div')
    group.className = 'pair'
    list.appendChild(group)
    button(group, 'toggle-' + id, (row.done ? '✓ ' : '○ ') + label, row.done ? 'action done' : 'action',
      () => save('save', [id,!row.done]))
    button(group, 'remove-' + id, text('Убрать', 'Remove'), 'remove', () => save('remove', [id]))
  }
}
function accept(data, index) {
  const result = data?.rows[index]
  error = !Array.isArray(result)
  if (!error) {
    rows = result.filter(row => choices.some(c => c[0] === row.id))
    loaded = true
  }
  render()
}
async function save(route, args) {
  if (!loaded || pending) return
  pending = true
  render()
  try { accept(await sdk.api(route, args), 1) }
  catch { error = true }
  finally { pending = false; render() }
}
sdk.on('state', next => { ru = next.locale === 'ru'; render() })
sdk.watch('list', [], data => { if (!pending) accept(data, 0) })
