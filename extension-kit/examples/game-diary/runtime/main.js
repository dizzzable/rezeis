const d = sdk.document
const journal = d.getElementById('journal')
const progress = d.getElementById('progress')
const status = d.getElementById('status')
const ctx = sdk.canvas?.getContext('2d')
let state, pinned = false, writing = false, personalReady = false, team = null
const text = (ru, en) => state?.locale === 'ru' ? ru : en
function element(tag, id, style) {
  const item = d.createElement(tag)
  item.id = id
  if (style) item.className = style
  journal.appendChild(item)
  return item
}
const check = element('button', 'check', 'action')
const pin = element('button', 'pin', 'option')
const group = element('span', 'group')
function paint() {
  if (!state) return
  const days = state.state[0]
  progress.textContent = text('Дней отмечено · ', 'Days logged · ') + days
  status.textContent = personalReady
    ? text('Входов · ', 'Visits · ') + state.state[2] + text('   Попыток · ', '   Attempts · ') + state.remaining
    : text('Дневник временно недоступен', 'Journal unavailable')
  const done = state.lastMoveAt !== null && Math.floor(state.lastMoveAt / 86400000) === Math.floor(state.serverNow / 86400000)
  check.disabled = done || state.locked
  check.textContent = done ? text('На сегодня готово', 'Done today') : text('Отметить день', 'Check in')
  pin.textContent = pinned ? text('Убрать закладку', 'Remove bookmark') : text('Добавить закладку', 'Bookmark')
  pin.disabled = writing || !personalReady
  group.textContent = team === null ? text('Таблица недоступна', 'Scores unavailable') :
    text('Лидеры · ', 'Top scores · ') + (team.length ? team.join(' · ') : '—')
}
sdk.on('state', next => { state = next; paint() })
check.onclick = () => sdk.move(1)
pin.onclick = async () => {
  if (writing || !personalReady) return
  writing = true
  const desired = !pinned
  try {
    const data = await sdk.api('pin', [desired])
    pinned = data.rows[0][0].pinned === true
  } catch { personalReady = false }
  writing = false
  paint()
}
sdk.watch('today', [], data => {
  if (writing) return
  personalReady = !!data
  if (data) pinned = !!data.rows[0]?.[0]?.pinned
  paint()
})
sdk.watch('team', [], data => {
  team = data ? (data.rows[0] || []).map(row => row.score) : null
  paint()
})
sdk.frame(ms => {
  if (!ctx || !state) return
  const { theme, reducedMotion } = state
  const total = state.state[0]
  const filled = total === 0 ? 0 : (total - 1) % 7 + 1
  ctx.fillStyle = theme.surface
  ctx.fillRect(0,0,640,200)
  ctx.strokeStyle = theme.muted
  ctx.fillStyle = theme.accent
  ctx.lineWidth = 3
  for (let i=0; i<7; i++) {
    const y = 100 + (reducedMotion ? 0 : 6 * Math.sin(ms / 900 + i * 0.6))
    ctx.beginPath()
    ctx.arc(62 + i * 86, y, 29, 0, Math.PI * 2)
    if (i < filled) ctx.fill()
    else ctx.stroke()
  }
})
