// Authoring only. The runtime injects sdk into the game worker.
// The game receives only this projection, never internal API DTOs.
interface Player50 {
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
interface Events50 {
  state: Player50
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
type Scalar50 = string | number | boolean
interface Response50 {
  rows: Record<string, Scalar50 | null>[][]
}
interface Element50 {
  readonly tagName: string
  id: string
  className: string
  classList: { add(name:string):void, remove(name:string):void, contains(name:string):boolean }
  textContent: string
  disabled: boolean
  hidden: boolean
  onclick: (() => void) | null
  addEventListener(name:'click', fn:() => void): void
  append(...items:(Element50|string)[]): void
  appendChild(item:Element50): Element50
  insertBefore(item:Element50, reference:Element50|null): Element50
  remove():void
  removeChild(item:Element50): Element50
  replaceChildren(...items:Element50[]):void
}
interface Document50 {
  body: Element50
  createElement(tag:'div'|'span'|'p'|'strong'|'h1'|'h2'|'h3'|'small'|'em'|'button'): Element50
  createTextNode(value:string): Element50
  querySelector(selector:string): Element50 | null
  getElementById(id:string): Element50 | null
}
declare const sdk: {
  readonly document?: Document50
  api(route:string, args?:Scalar50[]):Promise<Response50>
  watch(route:string, args:Scalar50[], fn:(result:Response50 | null) => void, intervalMs?:number):() => void
  readonly canvas: OffscreenCanvas | null
  readonly surface: "2d" | "webgl2"
  on<K extends keyof Events50>(event: K, handler: (value: Events50[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
  move(index: number, values?: number[]): void
}
