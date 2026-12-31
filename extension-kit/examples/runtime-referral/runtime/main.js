const ctx = sdk.canvas?.getContext('2d')
let snapshot
sdk.on('state', next => {
  snapshot = next
  const ru = next.locale === 'ru'
  const stars = next.inventoryValues[0] ?? 0
  sdk.text('stars', (ru ? 'Мои звёзды · ' : 'My stars · ') + stars)
  sdk.text('hint', ru ? 'Приглашайте друзей через раздел приглашений.' : 'Invite friends using the invitations page.')
  sdk.text('theme', !next.remaining
    ? (ru ? 'Попытки закончились' : 'No attempts left')
    : (ru ? 'Сменить стиль · 1 попытка' : 'Switch style · 1 attempt'))
})
sdk.on('click', id => {
  if (id === 'theme' && snapshot && !snapshot.locked) sdk.move(1)
})
sdk.frame(ms => {
  if (!ctx || !snapshot) return
  const { theme, state, reducedMotion } = snapshot
  const time = reducedMotion ? 0 : ms / 900
  ctx.fillStyle = theme.surface
  ctx.fillRect(0, 0, 640, 280)
  const lit = Math.min(24, state[0])
  for (let i = 0; i < 24; i++) {
    const x = 68 + (i % 6) * 100
    const y = 50 + Math.floor(i / 6) * 60 + Math.sin(i + time) * 4
    ctx.strokeStyle = theme.muted
    ctx.fillStyle = theme.accent
    ctx.lineWidth = 2
    ctx.beginPath()
    const vertices = state[1] ? 8 : 10
    for (let j = 0; j < vertices; j++) {
      const angle = j * Math.PI * 2 / vertices - Math.PI / 2
      const length = j % 2 ? 9 : 22
      ctx.lineTo(x + length * Math.cos(angle), y + length * Math.sin(angle))
    }
    ctx.closePath()
    if (i < lit) ctx.fill()
    else ctx.stroke()
  }
})
