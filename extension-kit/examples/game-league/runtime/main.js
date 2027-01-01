/* @rzx-client */
// No DOM, imports, network, credentials or score submission. The host supplies sdk.
const ctx = sdk.canvas?.getContext('2d')
let game, ends = 0, selected = 2, previousStatus = '', phase = ''
const text = (ru, en) => game.locale === 'ru' ? ru : en
const active = () => game.inventoryValues[0] === 1 && ends > performance.now()
function status() {
  const left = Math.max(0, Math.ceil((ends - performance.now()) / 1000))
  const lane = game.inventoryValues[1] + 1
  const nextPhase = active() && game.remaining ? 'throw' : game.remaining >= 2 ? 'start' : 'finished'
  if (nextPhase !== phase) {
    phase = nextPhase
    sdk.visible('start', phase === 'start')
    sdk.visible('lanes', phase === 'throw')
  }
  const label = !game.remaining ? text('Попытки закончились', 'No attempts left')
    : game.locked ? text('Подождите…', 'Please wait…')
    : active() ? text('Сектор ' + lane + ' · ' + left + ' с', 'Sector ' + lane + ' · ' + left + 's')
    : game.remaining < 2 ? text('Нужно две попытки', 'Two attempts required')
    : game.lastMoveAt && game.inventoryValues[0] === 1 ? text('Время вышло', 'Time is up')
    : game.lastMoveAt ? game.state[2] ? text('Точно в цель! +1', 'On target! +1') : text('Мимо', 'Missed')
    : text('Выберите подсвеченный сектор', 'Choose the highlighted sector')
  if (label !== previousStatus) {
    previousStatus = label
    sdk.text('status', label)
  }
}
sdk.on('state', next => {
  const won = game && next.state[0] > game.state[0]
  const deadline = next.lastMoveAt === null ? 0 : performance.now() + 30000 - (next.serverNow - next.lastMoveAt)
  // Repeated snapshots (theme, mute, retry) cannot give extra time.
  ends = game && game.lastMoveAt === next.lastMoveAt ? Math.min(ends, deadline) : deadline
  game = next
  sdk.text('start', game.lastMoveAt ? text('Ещё раунд', 'Play again') : text('Начать раунд', 'Start round'))
  sdk.text('streak', text('Серия ', 'Streak ') + game.state[2])
  sdk.text('score', text('Счёт ', 'Score ') + game.state[0])
  if (won) sdk.sound(660, 120)
  status()
})
function start() {
  if (!game || game.locked || game.remaining < 2 || active()) return
  client.move(1, [0])
}
function shoot(x) {
  if (!game || game.locked || !game.remaining || !active()) return
  client.move(2, [Math.floor(Math.max(0, Math.min(999, x)))])
}
sdk.on('pointer', ({ x, type }) => {
  if (type !== 'up') return
  shoot(x * 1000 / 720)
})
sdk.on('click', id => {
  if (id === 'start') start()
  else if (/^lane[1-5]$/.test(id)) shoot((Number(id.slice(-1)) - 1) * 200 + 100)
})
sdk.on('key', ({ key, down }) => {
  if (!game || !down) return
  if (key === 'ArrowLeft') selected = (selected + 4) % 5
  if (key === 'ArrowRight') selected = (selected + 1) % 5
  if (key === 'Enter' || key === ' ') {
    if (active()) shoot(selected * 200 + 100)
    else start()
  }
})
sdk.frame(time => {
  if (!game) return
  status()
  if (!ctx) return // HUD buttons remain usable without OffscreenCanvas.
  const { accent, surface, text: ink, accentText } = game.theme
  const t = game.reducedMotion ? 0 : time / 1000
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, 720, 380)
  ctx.fillStyle = surface
  ctx.fillRect(0, 0, 720, 380)
  ctx.fillStyle = accent
  ctx.globalAlpha = 0.3
  for (let i = 0; i < 95; i++) {
    ctx.fillRect((i * 53 + t * (i % 7 + 4)) % 720, i * 139 % 380, i % 3 + 1, i % 3 + 1)
  }
  ctx.globalAlpha = 1
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold 32px sans-serif'
  for (let i = 0; i < 5; i++) {
    const target = active() && i === game.inventoryValues[1]
    ctx.save()
    ctx.translate(72 + 144 * i, 180 + Math.sin(t * 2 + i * 1.4) * 12)
    ctx.strokeStyle = target ? accent : ink
    ctx.lineWidth = i === selected ? 5 : 2
    ctx.globalAlpha = target || i === selected ? 1 : 0.48
    ctx.beginPath()
    ctx.arc(0, 0, 51, 0, Math.PI * 2)
    ctx.stroke()
    if (target) {
      ctx.fillStyle = accent
      ctx.fill()
      ctx.rotate(t)
      for (let j = 0; j < 5; j++) {
        ctx.rotate(Math.PI * 2 / 5)
        ctx.beginPath()
        ctx.arc(62, 0, 4, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.rotate(-t)
    }
    ctx.fillStyle = target ? accentText : ink
    ctx.fillText(String(i + 1), 0, 2)
    ctx.restore()
  }
  ctx.fillStyle = accent
  ctx.fillRect(28, 338, active() ? 664 * Math.min(1, (ends - performance.now()) / 30000) : 0, 5)
})

// Shared figures are informational. Only the server can settle the podium.
client.watch('overview', [], value => {
  if (!value || !game) return
  const count = value.rows[0][0].value
  const high = value.rows[1][0].value ?? 0
  sdk.text('total', text('Игроков: ', 'Players: ') + count + text(' · Рекорд: ', ' · Best: ') + high)
})
