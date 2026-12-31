const byId = id => sdk.document.getElementById(id)
let ru = true, renewed = false
const t = (a, b) => ru ? a : b
function render() {
  byId('tag').textContent = t('Пример акции', 'Sample offer')
  byId('title').textContent = t('Продление со скидкой до 12,5%', 'Save up to 12.5% on renewal')
  byId('details').textContent = t(
    'Только для тестового тарифа. Скидка зависит от суммы и настроек сервиса. Проверьте цену перед оплатой.',
    'Test plan only. The discount depends on the amount and service settings. Check the price before paying.'
  )
  byId('last').textContent = renewed
    ? t('Зафиксировано продление', 'Renewal recorded')
    : t('Скидки не суммируются', 'Discounts cannot be combined')
}
sdk.on('state', next => {
  const language = next.locale === 'ru'
  if (ru !== language) { ru = language; render() }
})
render()
sdk.api('last').then(({ rows }) => {
  renewed = rows[0].length > 0
  render()
}).catch(() => {})
