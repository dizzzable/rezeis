// RZX-generated route types, body SHA-256 4bc89d9dfd5b832b5025eaacbe45fc51eb2ceeacc515589ba3c6696184add545
// Contract SHA-256 21815c6e17e5cf92321f3708f74507720cc7c5b1a57d503e51694531fa75b247
// Regenerate from the project directory with rzx types <project>.
interface SdkTable_tips {
  id: string
  "expanded": boolean | null
}
interface SdkRouteMap {
  "load": { args: readonly []; rows: [SdkTable_tips[]] }
  "save": { args: readonly [arg0_expanded: boolean]; rows: [SdkTable_tips[]] }
}
type SdkReadRoute = "load"
type SdkArgs<R extends keyof SdkRouteMap> = {
  [K in R]: (args: SdkRouteMap[K]['args']) => void
}[R] extends (args: infer A) => void ? A : never
// Authoring only. The runtime injects sdk into the isolated worker.
// The app receives only this projection, never internal API DTOs.
interface Player80 {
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
interface Events80 {
  state: Player80
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
type Scalar80 = string | number | boolean
interface Response80 {
  rows: Record<string, Scalar80 | null>[][]
}
type Attribute80 = 'class' | 'id' | 'disabled' | 'hidden'
interface Click80 {
  readonly type: 'click'
  readonly button: 0
  readonly target: Element80
  readonly currentTarget: Element80
  readonly bubbles: true
  readonly defaultPrevented?: boolean
  readonly cancelBubble?: boolean
  composedPath(): Element80[]
  preventDefault(): void
  stopPropagation(): void
}
type ClickHandler80 = (this: Element80, event: Click80) => void
interface ClickTarget80 {
  addEventListener(name:'click', fn:ClickHandler80, options?:boolean | {capture?:boolean}): void
  removeEventListener(name:'click', fn:ClickHandler80): void
}
interface Selectors80 {
  /** A single tag, .class or #id. No compound selectors. */
  querySelector(selector:string): Element80 | null
  querySelectorAll(selector:string): Element80[]
}
interface Element80 extends Selectors80, ClickTarget80 {
  readonly tagName: string
  readonly localName: string
  readonly nodeType: 1 | 3 | 8 | 11
  readonly nodeName: string
  readonly ownerDocument: Document80
  readonly childNodes: readonly Element80[]
  readonly children: readonly Element80[]
  readonly firstChild: Element80 | null
  readonly lastChild: Element80 | null
  readonly parentElement: Element80 | null
  readonly parentNode: Element80 | null
  readonly nextSibling: Element80 | null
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
  onclick: ClickHandler80 | null
  setAttribute(name:Attribute80, value:string): void
  getAttribute(name:Attribute80): string | null
  hasAttribute(name:Attribute80): boolean
  removeAttribute(name:Attribute80): void
  append(...items:(Element80|string)[]): void
  appendChild(item:Element80): Element80
  insertBefore(item:Element80, reference:Element80|null): Element80
  before(item:Element80): void
  after(item:Element80): void
  contains(item:Element80): boolean
  cloneNode(deep?:boolean): Element80
  remove():void
  removeChild(item:Element80): Element80
  replaceChildren(...items:(Element80|string)[]):void
}
type Tag80 = 'div'|'span'|'p'|'strong'|'h1'|'h2'|'h3'|'small'|'em'|'button'|'main'|'header'|'footer'|
  'article'|'section'|'nav'|'aside'|'ul'|'ol'|'li'|'figure'|'figcaption'|'b'|'i'|'code'|'pre'|'blockquote'|'time'|'h4'|'h5'|'h6'
interface Document80 extends Selectors80, ClickTarget80 {
  readonly body: Element80
  readonly documentElement: Element80
  createElement(tag:Tag80): Element80
  createTextNode(value:string): Element80
  createComment(value:string): Element80
  createDocumentFragment(): Element80
  importNode(item:Element80, deep?:boolean): Element80
  getElementById(id:string): Element80 | null
}
interface ExtensionSDK80 {
  /** Supplied only in dom and hybrid modes. */
  readonly document: Document80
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
  on<K extends keyof Events80>(event: K, handler: (value: Events80[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
}
declare const sdk: ExtensionSDK80
