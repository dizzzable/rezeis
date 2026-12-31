// Authoring only. The runtime injects sdk into the game worker.
// The game receives only this projection, never internal API DTOs.
interface Player60 {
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
interface Events60 {
  state: Player60
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
type Scalar60 = string | number | boolean
interface Response60 {
  rows: Record<string, Scalar60 | null>[][]
}
interface Element60 {
  readonly tagName: string
  id: string
  className: string
  classList: { add(name:string):void, remove(name:string):void, contains(name:string):boolean }
  textContent: string
  disabled: boolean
  hidden: boolean
  onclick: (() => void) | null
  addEventListener(name:'click', fn:() => void): void
  append(...items:(Element60|string)[]): void
  appendChild(item:Element60): Element60
  insertBefore(item:Element60, reference:Element60|null): Element60
  remove():void
  removeChild(item:Element60): Element60
  replaceChildren(...items:Element60[]):void
}
interface Document60 {
  body: Element60
  createElement(tag:'div'|'span'|'p'|'strong'|'h1'|'h2'|'h3'|'small'|'em'|'button'|'main'|'header'|'footer'|
    'article'|'section'|'nav'|'aside'|'ul'|'ol'|'li'|'figure'|'figcaption'|'b'|'i'|'code'|'pre'|'blockquote'|'time'|'h4'|'h5'|'h6'): Element60
  createTextNode(value:string): Element60
  querySelector(selector:string): Element60 | null
  getElementById(id:string): Element60 | null
}
declare const sdk: {
  readonly document?: Document60
  api(route:string, args?:Scalar60[]):Promise<Response60>
  watch(route:string, args:Scalar60[], fn:(result:Response60 | null) => void, intervalMs?:number):() => void
  readonly router: {
    readonly path: string
    push(path: string): void
    replace(path: string): void
    back(): void
    subscribe(fn: (path:string) => void): () => void
  }
  media(id: string, kind: 'image/png'|'image/jpeg'|'image/webp'|'video/mp4'|'video/webm'|
    'audio/mpeg'|'audio/ogg'|'font/woff2'|'path', base64OrSvgPath: string, caption: string): void
  readonly canvas: OffscreenCanvas | null
  readonly surface: "2d" | "webgl2"
  on<K extends keyof Events60>(event: K, handler: (value: Events60[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
  move(index: number, values?: number[]): void
}
