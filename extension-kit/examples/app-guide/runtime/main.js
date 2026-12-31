const byId = id => sdk.document.getElementById(id)
const devices = ['ios', 'android', 'desktop']
let ru = true
let saved = null
let loading = true
let saving = false
let error = false
const t = (a, b) => ru ? a : b
function current() {
  const page = sdk.router.path.replace(/^\/help\//, '')
  return devices.includes(page) ? page : saved || 'ios'
}
function render() {
  const page = current()
  byId('title').textContent = t('Первый запуск', 'Getting started')
  byId('desktop').textContent = t('ПК', 'Desktop')
  for (const id of devices) byId(id).className = page === id ? 'tab selected' : 'tab'
  const tips = {
    ios: [
      t('Добавьте приложение на экран', 'Add to Home Screen'),
      t('В Safari откройте меню «Поделиться» и выберите «На экран Домой».', 'Open Share in Safari, then choose Add to Home Screen.')
    ],
    android: [
      t('Создайте ярлык', 'Create a shortcut'),
      t('В меню Chrome выберите «Добавить на главный экран».', 'Choose Add to Home screen from the Chrome menu.')
    ],
    desktop: [
      t('Сохраните закладку', 'Save a bookmark'),
      t('Откройте кабинет в браузере. Нажмите Ctrl+D или ⌘+D на Mac.', 'Open the portal in your browser. Press Ctrl+D or ⌘+D on a Mac.')
    ]
  }
  byId('subject').textContent = tips[page][0]
  byId('details').textContent = tips[page][1]
  byId('save').disabled = loading || saving || saved === page
  byId('save').textContent = t('Запомнить', 'Remember')
  byId('status').textContent = loading ? t('Загрузка…', 'Loading…') : saving ? t('Сохраняем…', 'Saving…')
    : error ? t('Повторите попытку', 'Try again') : saved === page ? t('Сохранено', 'Saved') : ''
}
sdk.media('compass', 'path', 'M12 2 A10 10 0 1 1 12 22 A10 10 0 1 1 12 2 Z M18 6 L9 9 L6 18 L15 15 Z', '')
for (const id of devices) byId(id).onclick = () => {
  error = false
  sdk.router.push('/help/' + id)
}
sdk.router.subscribe(render)
byId('save').onclick = async () => {
  if (loading || saving || saved === current()) return
  const choice = current()
  saving = true
  error = false
  render()
  try {
    await sdk.api('save', [choice])
    saved = choice
  } catch { error = true } finally { saving = false; render() }
}
sdk.on('state', next => { if (next.locale !== (ru ? 'ru' : 'en')) { ru = !ru; render() } })
render()
sdk.api('load').then(({ rows }) => {
  const choice = rows[0][0]?.device
  if (devices.includes(choice)) saved = choice
}).catch(() => { error = true }).finally(() => { loading = false; render() })
