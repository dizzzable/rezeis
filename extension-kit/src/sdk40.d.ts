// Authoring only. The runtime injects sdk into the game worker.
// The game receives only this projection, never internal API DTOs.
interface Player40 {
  readonly state: readonly [number, number, number]
  readonly remaining: number
  readonly locked: boolean
  readonly locale: "ru" | "en"
  readonly theme: Readonly<Record<"accent" | "surface" | "text" | "muted" | "accentText", string>>
  readonly reducedMotion: boolean
  readonly inventoryValues: readonly number[]
  readonly room: { readonly id: number, readonly version: number, readonly values: readonly number[] } | null
  readonly serverNow: number
  readonly lastMoveAt: number | null
}
interface Events40 {
  state: Player40
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
declare const sdk: {
  readonly canvas: OffscreenCanvas | null
  readonly surface: "2d" | "webgl2"
  on<K extends keyof Events40>(event: K, handler: (value: Events40[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
  move(index: number, values?: number[]): void
}
