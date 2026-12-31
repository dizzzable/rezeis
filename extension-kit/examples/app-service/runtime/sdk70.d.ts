// RZX-generated route types, body SHA-256 2c2a3e7d62ecf25488a90a51ac61d1465ec27f2a5e8eb6d0bca72b7a301726ed
// Contract SHA-256 be561b6d193f9ae74a1eeb273cb365faedfa760ac300d75f1491279546ecc4b0
// Regenerate from the project directory with rzx types <project>.
interface SdkTable_topics {
  id: string
  "topic": string | null
}
interface SdkRouteMap {
  "load": { args: readonly []; rows: [SdkTable_topics[]] }
  "save": { args: readonly [arg0_topic: string]; rows: [SdkTable_topics[]] }
  "lookup": { args: readonly [arg0_topic: string]; rows: [[{ "status": string; "message": string }]] }
}
type SdkReadRoute = "load"
type SdkArgs<R extends keyof SdkRouteMap> = {
  [K in R]: (args: SdkRouteMap[K]['args']) => void
}[R] extends (args: infer A) => void ? A : never
// Authoring only. The runtime injects sdk into the isolated worker.
// The app receives only this projection, never internal API DTOs.
interface Player70 {
  readonly state: readonly [number, number, number]
  readonly remaining: number
  /** Moves are blocked if the action is busy or no move attempts remain. */
  readonly locked: boolean
  /** A host action is in progress. Writes still require a fresh user gesture. */
  readonly busy: boolean
  readonly mediaEnabled: boolean
  readonly locale: "ru" | "en"
  readonly theme: Readonly<Record<"accent" | "surface" | "text" | "muted" | "accentText", string>>
  readonly reducedMotion: boolean
  readonly inventoryValues: readonly number[]
  readonly room: { readonly id: number, readonly version: number, readonly values: readonly number[] } | null
  readonly serverNow: number
  readonly lastMoveAt: number | null
}
interface Events70 {
  state: Player70
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
type Scalar70 = string | number | boolean
interface Response70 {
  rows: Record<string, Scalar70 | null>[][]
}
type Attribute70 = 'class' | 'id' | 'disabled' | 'hidden'
interface Click70 {
  readonly type: 'click'
  readonly button: 0
  readonly target: Element70
  readonly currentTarget: Element70
  readonly bubbles: true
  readonly defaultPrevented?: boolean
  readonly cancelBubble?: boolean
  composedPath(): Element70[]
  preventDefault(): void
  stopPropagation(): void
}
type ClickHandler70 = (this: Element70, event: Click70) => void
interface ClickTarget70 {
  addEventListener(name:'click', fn:ClickHandler70, options?:boolean | {capture?:boolean}): void
  removeEventListener(name:'click', fn:ClickHandler70): void
}
interface Selectors70 {
  /** A single tag, .class or #id. No compound selectors. */
  querySelector(selector:string): Element70 | null
  querySelectorAll(selector:string): Element70[]
}
interface Element70 extends Selectors70, ClickTarget70 {
  readonly tagName: string
  readonly localName: string
  readonly nodeType: 1 | 3 | 8 | 11
  readonly nodeName: string
  readonly ownerDocument: Document70
  readonly childNodes: readonly Element70[]
  readonly children: readonly Element70[]
  readonly firstChild: Element70 | null
  readonly lastChild: Element70 | null
  readonly parentElement: Element70 | null
  readonly parentNode: Element70 | null
  readonly nextSibling: Element70 | null
  id: string
  className: string
  readonly classList: {
    add(...names:string[]):void
    remove(...names:string[]):void
    contains(name:string):boolean
    toggle(name:string, show?:boolean):boolean
  }
  textContent: string
  nodeValue: string | null
  data: string
  disabled: boolean
  hidden: boolean
  onclick: ClickHandler70 | null
  setAttribute(name:Attribute70, value:string): void
  getAttribute(name:Attribute70): string | null
  hasAttribute(name:Attribute70): boolean
  removeAttribute(name:Attribute70): void
  append(...items:(Element70|string)[]): void
  appendChild(item:Element70): Element70
  insertBefore(item:Element70, reference:Element70|null): Element70
  before(item:Element70): void
  after(item:Element70): void
  contains(item:Element70): boolean
  cloneNode(deep?:boolean): Element70
  remove():void
  removeChild(item:Element70): Element70
  replaceChildren(...items:(Element70|string)[]):void
}
type Tag70 = 'div'|'span'|'p'|'strong'|'h1'|'h2'|'h3'|'small'|'em'|'button'|'main'|'header'|'footer'|
  'article'|'section'|'nav'|'aside'|'ul'|'ol'|'li'|'figure'|'figcaption'|'b'|'i'|'code'|'pre'|'blockquote'|'time'|'h4'|'h5'|'h6'
interface Document70 extends Selectors70, ClickTarget70 {
  readonly body: Element70
  readonly documentElement: Element70
  createElement(tag:Tag70): Element70
  createTextNode(value:string): Element70
  createComment(value:string): Element70
  createDocumentFragment(): Element70
  importNode(item:Element70, deep?:boolean): Element70
  getElementById(id:string): Element70 | null
}
interface ExtensionSDK70 {
  /** Supplied only in dom and hybrid modes. */
  readonly document: Document70
  api<R extends keyof SdkRouteMap>(route: R,
    ...params: SdkRouteMap[R]['args'] extends readonly [] ? [args?: readonly []] : [args: SdkArgs<R>]
  ): Promise<{rows: SdkRouteMap[R]['rows']}>
  watch<R extends SdkReadRoute>(route: R, args: SdkArgs<R>,
    fn: (result: {rows: SdkRouteMap[R]['rows']} | null) => void, intervalMs?: number): () => void
  readonly router: {
    readonly path: string
    push(path: string): void
    replace(path: string): void
    back(): void
    subscribe(fn: (path:string) => void): () => void
  }
  media(id: string, kind: 'image/png'|'image/jpeg'|'image/webp'|'video/mp4'|'video/webm'|
    'audio/mpeg'|'audio/ogg'|'font/woff2'|'path', base64OrSvgPath: string, caption?: string): void
  /** On older WebKit only the portable 2D command subset is available. */
  readonly canvas: null
  readonly surface: "none"
  on<K extends keyof Events70>(event: K, handler: (value: Events70[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
}
declare const sdk: ExtensionSDK70
